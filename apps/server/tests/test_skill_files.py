"""A skill is a folder: its files, their rules and limits, and uploading skills (docs/plans/skills.md, Phase 2).

`SKILL.md` stays in `skill.content`; every other file is a `skill_file` row.
The path rules and the limits hold on every write, and an upload is read entry
by entry counting the bytes actually read. Requests go through the real router
and auth dependency against the test run's migrated SQLite database; only the
user permissions and the event publisher are faked. The limits are lowered per
test (they are read from `utils.skill_files` when a check runs), so no test
allocates megabytes. Pinned:

- each path refusal, and NFC twins;
- frontmatter: the flags land in meta, malformed YAML is a 400 naming the line;
- every limit (count, per file, per skill), a zip whose declared sizes lie,
  and a reader that stops once past its cap however much the stream holds;
- symlink and `..` zip entries; a folder, several skills in one zip, one `.md`;
- the preview writes nothing; Replace keeps grants, is_active and tags;
  a non-writer is refused; a name held by a different id is refused;
- the file routes (list, bytes, add, replace, delete), `file_count`, the zip
  download round trip, and the files going with a deleted skill.

Run from apps/server:

    python -m pytest tests/test_skill_files.py
"""

from __future__ import annotations

import asyncio
import copy
import datetime as dt
import io
import stat
import struct
import uuid
import zipfile
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError

from local_llm.config import DEFAULT_USER_PERMISSIONS
from local_llm.internal.db import get_async_db
from local_llm.models import skills as skills_model
from local_llm.models.access_grants import AccessGrants
from local_llm.models.config import Config
from local_llm.models.groups import GroupForm, Groups
from local_llm.models.skills import SkillFile, SkillFiles, SkillForm, Skills
from local_llm.models.users import Users
from local_llm.routers import skills as skills_router
from local_llm.utils import skill_files, user_purge
from local_llm.utils.auth import create_token
from local_llm.utils.skill_files import SkillFileError


def _run(coro):
    return asyncio.run(coro)


def _user(prefix: str) -> SimpleNamespace:
    uid = f'{prefix}-{uuid.uuid4().hex[:10]}'
    _run(Users.insert_new_user(uid, prefix, f'{uid}@example.com', role='user'))
    token = create_token({'id': uid}, dt.timedelta(minutes=30))
    return SimpleNamespace(id=uid, headers={'Authorization': f'Bearer {token}'})


@pytest.fixture(scope='module')
def owner():
    return _user('skill-files-owner')


@pytest.fixture(scope='module')
def stranger():
    return _user('skill-files-stranger')


@pytest.fixture(scope='module')
def group(owner):
    return _run(Groups.insert_new_group(owner.id, GroupForm(name=f'g-{uuid.uuid4().hex[:6]}', description='')))


@pytest.fixture
def client(monkeypatch):
    permissions = copy.deepcopy(DEFAULT_USER_PERMISSIONS)
    permissions['workspace']['skills'] = True
    permissions['workspace']['skills_export'] = True
    permissions['sharing']['skills'] = True
    permissions['sharing']['public_skills'] = False
    real_get = Config.get

    async def get(key, default=None):
        return permissions if key == 'user.permissions' else await real_get(key, default)

    async def nothing(*_a, **_k):
        return None

    monkeypatch.setattr(Config, 'get', get)
    monkeypatch.setattr(skills_router, 'publish_event', nothing)
    app = FastAPI()
    app.include_router(skills_router.router, prefix='/skills')
    return TestClient(app)


def _uid() -> str:
    return uuid.uuid4().hex[:10]


def _skill_md(name: str, *extra: str) -> bytes:
    return '\n'.join(['---', f'name: {name}', 'description: does a thing', *extra, '---', '', 'Do it.']).encode()


def _zip(entries: dict[str, bytes]) -> bytes:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, 'w', zipfile.ZIP_DEFLATED) as archive:
        for name, data in entries.items():
            archive.writestr(name, data)
    return buffer.getvalue()


def _upload(client, user, files, confirm=False, replace=()):
    return client.post(
        '/skills/upload',
        files=[('files', (name, data)) for name, data in files],
        data={'confirm': 'true' if confirm else 'false', 'replace': list(replace)},
        headers=user.headers,
    )


def _stored_files(skill_id: str) -> list[str]:
    return [f.path for f in _run(SkillFiles.list_files(skill_id))]


def _new_skill(owner, **kw) -> str:
    skill_id = kw.pop('id', f'sf-{_uid()}')
    form = SkillForm(
        id=skill_id,
        name=kw.pop('name', f'Skill {skill_id}'),
        description='d',
        content=kw.pop('content', 'old instructions'),
        **kw,
    )
    assert _run(Skills.insert_new_skill(owner.id, form))
    return skill_id


####################
# Path rules
####################


@pytest.mark.parametrize(
    ('path', 'why'),
    [
        ('', 'empty path'),
        ('/etc/passwd', 'absolute'),
        ('C:/x.txt', 'drive'),
        ('c:x.txt', 'drive'),
        ('scripts\\run.py', 'backslash'),
        ('a/../b.txt', '.. component'),
        ('..', '.. component'),
        ('./a.txt', '. component'),
        ('a//b.txt', 'empty folder name'),
        ('a/', 'empty folder name'),
        ('a\x07b.txt', 'control character'),
        ('a\x00b.txt', 'control character'),
        ('x' * 256, 'longer than 255'),
        ('/'.join(['d' * 200] * 6), 'longer than 1024'),
        ('SKILL.md', 'instructions'),
    ],
    ids=[
        'empty',
        'absolute',
        'drive-slash',
        'drive-bare',
        'backslash',
        'dotdot-inside',
        'dotdot-alone',
        'dot',
        'double-slash',
        'trailing-slash',
        'bell',
        'nul',
        'long-component',
        'long-path',
        'skill-md',
    ],
)
def test_a_path_is_refused(path, why):
    with pytest.raises(SkillFileError, match=why):
        skill_files.check_path(path)


def test_plain_relative_paths_pass():
    for path in ('scripts/run.py', 'sub/SKILL.md', 'docs/caf\u00e9.md', 'x' * 255, 'skill.md'):
        skill_files.check_path(path)


def test_paths_equal_after_nfc_are_refused():
    with pytest.raises(SkillFileError, match='appears twice'):
        skill_files.check_distinct(['caf\u00e9.md', 'cafe\u0301.md'])
    with pytest.raises(SkillFileError, match='appears twice'):
        skill_files.check_distinct(['a.txt', 'a.txt'])
    skill_files.check_distinct(['a.txt', 'b.txt'])


####################
# Frontmatter
####################


def test_frontmatter_fields_and_defaults():
    fm = skill_files.parse_frontmatter(
        '\ufeff---\r\nname: pdf-tools\r\ndescription: Read PDFs\r\n'
        'disable-model-invocation: true\r\nuser-invocable: false\r\nother: kept in the text\r\n---\r\nbody'
    )
    assert (fm.name, fm.description, fm.disable_model_invocation, fm.user_invocable) == (
        'pdf-tools',
        'Read PDFs',
        True,
        False,
    )
    assert skill_files.parse_frontmatter('no frontmatter at all') == skill_files.Frontmatter()
    assert skill_files.parse_frontmatter('---\nname: x\n---').user_invocable is True


def test_malformed_frontmatter_names_its_line():
    with pytest.raises(SkillFileError, match='line 3'):
        skill_files.parse_frontmatter('---\nname: x\ndescription: [unclosed\n---\nbody')


def test_frontmatter_that_is_not_a_mapping_or_has_a_non_bool_flag_is_refused():
    with pytest.raises(SkillFileError, match='key: value'):
        skill_files.parse_frontmatter('---\n- a\n- b\n---\n')
    with pytest.raises(SkillFileError, match='user-invocable'):
        skill_files.parse_frontmatter('---\nuser-invocable: sometimes\n---\n')


def test_slug_and_readable_name():
    assert skill_files.slugify('  My PDF Tools!! v2 ') == 'my-pdf-tools-v2'
    assert skill_files.slugify('code_review') == 'code_review'
    assert skill_files.readable_name('code-review_guide') == 'Code Review Guide'


def test_create_stores_the_flags_and_fills_a_blank_name(client, owner):
    u = _uid()
    content = f'---\nname: flagged-{u}\ndescription: from the file\ndisable-model-invocation: true\n---\nbody'
    r = client.post(
        '/skills/create',
        json={'id': f'flagged-{u}', 'name': '', 'content': content, 'meta': {'tags': ['t']}},
        headers=owner.headers,
    )
    assert r.status_code == 200, r.text
    skill = _run(Skills.get_skill_by_id(f'flagged-{u}'))
    assert skill.name == skill_files.readable_name(f'flagged-{u}')
    assert skill.description == 'from the file'
    assert (skill.meta.tags, skill.meta.disable_model_invocation, skill.meta.user_invocable) == (['t'], True, True)

    # An update that sends tags but no flags keeps the flags the content sets.
    r = client.post(
        f'/skills/id/flagged-{u}/update',
        json={'id': f'flagged-{u}', 'name': skill.name, 'content': content, 'meta': {'tags': []}},
        headers=owner.headers,
    )
    assert r.status_code == 200, r.text
    skill = _run(Skills.get_skill_by_id(f'flagged-{u}'))
    assert (skill.meta.tags, skill.meta.disable_model_invocation) == ([], True)

    # New content resets them from its own frontmatter.
    r = client.post(
        f'/skills/id/flagged-{u}/update',
        json={'id': f'flagged-{u}', 'name': skill.name, 'content': '---\nuser-invocable: false\n---\nbody'},
        headers=owner.headers,
    )
    assert r.status_code == 200, r.text
    skill = _run(Skills.get_skill_by_id(f'flagged-{u}'))
    assert (skill.meta.disable_model_invocation, skill.meta.user_invocable) == (False, False)


def test_malformed_yaml_on_create_and_update_is_a_400_with_the_line(client, owner):
    u = _uid()
    bad = '---\nname: x\ndescription: [unclosed\n---\nbody'
    r = client.post(
        '/skills/create', json={'id': f'bad-{u}', 'name': f'Bad {u}', 'content': bad}, headers=owner.headers
    )
    assert r.status_code == 400
    assert 'line 3' in r.json()['detail']
    assert _run(Skills.get_skill_by_id(f'bad-{u}')) is None

    skill_id = _new_skill(owner)
    r = client.post(
        f'/skills/id/{skill_id}/update',
        json={'id': skill_id, 'name': f'Skill {skill_id}', 'content': bad},
        headers=owner.headers,
    )
    assert r.status_code == 400
    assert 'line 3' in r.json()['detail']
    assert _run(Skills.get_skill_by_id(skill_id)).content == 'old instructions'


####################
# Limits
####################


class _Endless(io.RawIOBase):
    """A stream that never ends, counting what is read from it: what a zip bomb looks like to a reader."""

    def __init__(self):
        self.given = 0

    def readable(self):
        return True

    def read(self, size=-1):
        n = 4096 if size is None or size < 0 else size
        self.given += n
        return b'\0' * n


def test_a_reader_stops_just_past_its_cap_however_much_the_stream_holds(monkeypatch):
    monkeypatch.setattr(skill_files, 'MAX_FILE_BYTES', 1000)
    stream = _Endless()
    with pytest.raises(SkillFileError, match='bomb.bin: larger than'):
        skill_files.read_file(stream, 'bomb.bin', budget=10**9)
    assert stream.given <= 1001

    stream = _Endless()
    with pytest.raises(SkillFileError, match='would total more than'):
        skill_files.read_file(stream, 'bomb.bin', budget=500)
    assert stream.given <= 501


def test_too_many_files_are_refused(client, owner, monkeypatch):
    monkeypatch.setattr(skill_files, 'MAX_FILES', 3)
    u = _uid()
    files = [(f'many-{u}/SKILL.md', _skill_md(f'many-{u}'))] + [(f'many-{u}/f{i}.txt', b'x') for i in range(3)]
    r = _upload(client, owner, files)
    assert r.status_code == 400
    assert '4 files' in r.json()['detail']


def test_a_file_over_the_per_file_limit_is_refused_by_name(client, owner, monkeypatch):
    monkeypatch.setattr(skill_files, 'MAX_FILE_BYTES', 100)
    u = _uid()
    r = _upload(client, owner, [(f'big-{u}/SKILL.md', _skill_md(f'big-{u}')), (f'big-{u}/big.bin', b'x' * 101)])
    assert r.status_code == 400
    assert f'big-{u}/big.bin' in r.json()['detail']


def test_a_skill_over_the_total_is_refused_counting_the_bytes_read(client, owner, monkeypatch):
    monkeypatch.setattr(skill_files, 'MAX_FILE_BYTES', 100)
    monkeypatch.setattr(skill_files, 'MAX_SKILL_BYTES', 250)
    u = _uid()
    files = [(f'total-{u}/SKILL.md', _skill_md(f'total-{u}'))] + [(f'total-{u}/f{i}.bin', b'x' * 90) for i in range(3)]
    r = _upload(client, owner, files)
    assert r.status_code == 400
    assert 'would total more than' in r.json()['detail']


def test_a_zip_over_the_limits_by_its_declared_sizes_is_refused_before_reading(client, owner, monkeypatch):
    monkeypatch.setattr(skill_files, 'MAX_FILE_BYTES', 1000)
    u = _uid()
    data = _zip({f'z-{u}/SKILL.md': _skill_md(f'z-{u}'), f'z-{u}/big.bin': b'\0' * 5000})
    r = _upload(client, owner, [(f'z-{u}.zip', data)])
    assert r.status_code == 400
    assert f'z-{u}/big.bin: larger than' in r.json()['detail']


def _lie_about_size(data: bytes, name: str, declared: int) -> bytes:
    """`data` (a zip) with `name`'s uncompressed size given as `declared` in both its headers."""
    out = bytearray(data)
    encoded = name.encode()
    for signature, size_at, name_len_at, name_at in ((b'PK\x03\x04', 22, 26, 30), (b'PK\x01\x02', 24, 28, 46)):
        start = 0
        while (i := out.find(signature, start)) >= 0:
            (n,) = struct.unpack_from('<H', out, i + name_len_at)
            if bytes(out[i + name_at : i + name_at + n]) == encoded:
                struct.pack_into('<I', out, i + size_at, declared)
            start = i + 4
    return bytes(out)


def test_a_zip_bomb_lying_about_its_size_stores_nothing(client, owner, monkeypatch):
    monkeypatch.setattr(skill_files, 'MAX_FILE_BYTES', 1000)
    u = _uid()
    name = f'bomb-{u}/bomb.bin'
    data = _lie_about_size(_zip({f'bomb-{u}/SKILL.md': _skill_md(f'bomb-{u}'), name: b'\0' * 200_000}), name, 10)
    assert zipfile.ZipFile(io.BytesIO(data)).getinfo(name).file_size == 10

    r = _upload(client, owner, [(f'bomb-{u}.zip', data)], confirm=True)
    assert r.status_code == 400
    assert name in r.json()['detail']
    assert _run(Skills.get_skill_by_id(f'bomb-{u}')) is None


def test_adding_files_counts_the_ones_already_there(client, owner, monkeypatch):
    skill_id = _new_skill(owner)
    r = client.post(
        f'/skills/id/{skill_id}/files',
        files=[('files', ('a.txt', b'a')), ('files', ('b.txt', b'b'))],
        headers=owner.headers,
    )
    assert r.status_code == 200, r.text
    monkeypatch.setattr(skill_files, 'MAX_FILES', 3)

    r = client.post(f'/skills/id/{skill_id}/files', files=[('files', ('c.txt', b'c'))], headers=owner.headers)
    assert r.status_code == 400
    assert '4 files' in r.json()['detail']
    # Replacing a path already there adds none.
    r = client.post(f'/skills/id/{skill_id}/files', files=[('files', ('a.txt', b'A'))], headers=owner.headers)
    assert r.status_code == 200, r.text

    monkeypatch.setattr(skill_files, 'MAX_SKILL_BYTES', len(b'old instructions') + 1 + 5)
    r = client.post(f'/skills/id/{skill_id}/files', files=[('files', ('a.txt', b'123456'))], headers=owner.headers)
    assert r.status_code == 400
    assert 'would total more than' in r.json()['detail']


####################
# Zip entries and upload shapes
####################


def test_a_symlink_in_a_zip_is_refused(client, owner):
    u = _uid()
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, 'w') as archive:
        archive.writestr(f'link-{u}/SKILL.md', _skill_md(f'link-{u}'))
        info = zipfile.ZipInfo(f'link-{u}/passwd')
        info.external_attr = (stat.S_IFLNK | 0o777) << 16
        archive.writestr(info, '/etc/passwd')
    r = _upload(client, owner, [(f'link-{u}.zip', buffer.getvalue())])
    assert r.status_code == 400
    assert 'symbolic link' in r.json()['detail']
    assert f'link-{u}/passwd' in r.json()['detail']


def test_a_dotdot_entry_in_a_zip_is_refused(client, owner):
    u = _uid()
    data = _zip({f'up-{u}/SKILL.md': _skill_md(f'up-{u}'), f'up-{u}/../escape.txt': b'x'})
    r = _upload(client, owner, [(f'up-{u}.zip', data)])
    assert r.status_code == 400
    assert '.. component' in r.json()['detail']
    assert f'up-{u}/../escape.txt' in r.json()['detail']


def test_a_folder_upload_previews_then_creates(client, owner):
    u = _uid()
    files = [
        (f'folder-{u}/SKILL.md', _skill_md(f'folder-{u}', 'user-invocable: false')),
        (f'folder-{u}/scripts/run.py', b'print(1)\n'),
        (f'folder-{u}/reference.md', b'# ref\n'),
    ]
    r = _upload(client, owner, files)
    assert r.status_code == 200, r.text
    size = sum(len(data) for _, data in files)
    assert r.json() == {
        'skills': [
            {
                'id': f'folder-{u}',
                'name': skill_files.readable_name(f'folder-{u}'),
                'description': 'does a thing',
                'files': 2,
                'size': size,
                'exists': False,
                'can_replace': False,
                'reason': None,
            }
        ]
    }
    # The preview wrote nothing.
    assert _run(Skills.get_skill_by_id(f'folder-{u}')) is None

    r = _upload(client, owner, files, confirm=True)
    assert r.status_code == 200, r.text
    assert r.json() == {'created': [f'folder-{u}'], 'replaced': [], 'skipped': []}
    skill = _run(Skills.get_skill_by_id(f'folder-{u}'))
    assert skill.content == files[0][1].decode()
    assert skill.user_id == owner.id
    assert skill.access_grants == []
    assert skill.meta.user_invocable is False
    assert _stored_files(f'folder-{u}') == ['reference.md', 'scripts/run.py']


def test_several_skills_in_one_zip_are_each_imported(client, owner):
    u = _uid()
    data = _zip(
        {
            f'one-{u}/': b'',
            f'one-{u}/SKILL.md': _skill_md(f'one-{u}'),
            f'one-{u}/a.txt': b'a',
            f'two-{u}/SKILL.md': _skill_md(f'two-{u}'),
            f'two-{u}/sub/SKILL.md': b'a nested SKILL.md is only a file',
        }
    )
    r = _upload(client, owner, [('bundle.zip', data)])
    assert r.status_code == 200, r.text
    assert [s['id'] for s in r.json()['skills']] == [f'one-{u}', f'two-{u}']

    r = _upload(client, owner, [('bundle.zip', data)], confirm=True)
    assert r.json()['created'] == [f'one-{u}', f'two-{u}']
    assert _stored_files(f'one-{u}') == ['a.txt']
    assert _stored_files(f'two-{u}') == ['sub/SKILL.md']


def test_a_file_outside_any_skill_folder_is_refused_by_name(client, owner):
    u = _uid()
    data = _zip({f'in-{u}/SKILL.md': _skill_md(f'in-{u}'), 'README.md': b'stray'})
    r = _upload(client, owner, [('stray.zip', data)])
    assert r.status_code == 400
    assert r.json()['detail'].startswith('README.md: outside any skill folder')


def test_an_upload_without_skill_md_is_refused(client, owner):
    r = _upload(client, owner, [('x/notes.txt', b'x'), ('x/more.txt', b'y')])
    assert r.status_code == 400
    assert 'No SKILL.md' in r.json()['detail']


def test_a_zip_at_its_root_takes_its_id_from_the_file_name(client, owner):
    u = _uid()
    data = _zip({'SKILL.md': b'---\ndescription: no name\n---\nbody', 'notes.txt': b'n'})
    r = _upload(client, owner, [(f'Root Zip {u}.zip', data)])
    assert r.status_code == 200, r.text
    assert r.json()['skills'][0]['id'] == f'root-zip-{u}'


def test_a_single_md_is_a_skill_without_files(client, owner):
    u = _uid()
    r = _upload(client, owner, [('whatever.md', _skill_md(f'single-{u}'))], confirm=True)
    assert r.status_code == 200, r.text
    assert r.json()['created'] == [f'single-{u}']
    assert _stored_files(f'single-{u}') == []

    r = _upload(client, owner, [(f'plain-{u}.md', b'no frontmatter')], confirm=True)
    assert r.json()['created'] == [f'plain-{u}']
    assert _run(Skills.get_skill_by_id(f'plain-{u}')).name == skill_files.readable_name(f'plain-{u}')


def test_malformed_yaml_in_an_upload_names_the_file_and_line(client, owner):
    u = _uid()
    r = _upload(client, owner, [(f'y-{u}/SKILL.md', b'---\nname: x\nbad: [\n---\n')])
    assert r.status_code == 400
    assert r.json()['detail'].startswith(f'y-{u}/SKILL.md: the frontmatter is not valid YAML at line')


####################
# Collisions
####################


def _grants(skill_id):
    return sorted(
        (g.principal_type, g.principal_id, g.permission)
        for g in _run(AccessGrants.get_grants_by_resource('skill', skill_id))
    )


def test_replace_swaps_content_and_files_and_keeps_grants_and_state(client, owner, group):
    u = _uid()
    skill_id = _new_skill(
        owner,
        id=f'rep-{u}',
        meta={'tags': ['kept']},
        is_active=False,
        access_grants=[{'principal_type': 'group', 'principal_id': group.id, 'permission': 'read'}],
    )
    _run(SkillFiles.put_files(skill_id, [('old.txt', b'old')]))
    files = [(f'rep-{u}/SKILL.md', _skill_md(f'rep-{u}', 'disable-model-invocation: true')), (f'rep-{u}/new.txt', b'n')]

    r = _upload(client, owner, files)
    assert (r.json()['skills'][0]['exists'], r.json()['skills'][0]['can_replace']) == (True, True)

    # Not named in replace: skipped, nothing changes.
    r = _upload(client, owner, files, confirm=True)
    assert r.json() == {'created': [], 'replaced': [], 'skipped': [skill_id]}
    assert _stored_files(skill_id) == ['old.txt']

    r = _upload(client, owner, files, confirm=True, replace=[skill_id])
    assert r.status_code == 200, r.text
    assert r.json() == {'created': [], 'replaced': [skill_id], 'skipped': []}
    skill = _run(Skills.get_skill_by_id(skill_id))
    assert skill.content == files[0][1].decode()
    assert skill.description == 'does a thing'
    assert skill.is_active is False
    assert (skill.meta.tags, skill.meta.disable_model_invocation) == (['kept'], True)
    assert _grants(skill_id) == [('group', group.id, 'read')]
    assert _stored_files(skill_id) == ['new.txt']


def test_a_non_writer_cannot_replace(client, owner, stranger):
    skill_id = _new_skill(owner, id=f'mine-{_uid()}')
    files = [(f'{skill_id}/SKILL.md', _skill_md(skill_id))]

    r = _upload(client, stranger, files)
    row = r.json()['skills'][0]
    assert (row['exists'], row['can_replace'], row['reason']) == (True, False, "You can't change this skill")

    r = _upload(client, stranger, files, confirm=True, replace=[skill_id])
    assert r.status_code == 403
    r = _upload(client, stranger, files, confirm=True)
    assert r.json() == {'created': [], 'replaced': [], 'skipped': [skill_id]}
    assert _run(Skills.get_skill_by_id(skill_id)).content == 'old instructions'


def test_a_name_held_by_a_different_id_is_refused(client, owner):
    u = _uid()
    _new_skill(owner, id=f'holder-{u}', name=skill_files.readable_name(f'taken-{u}'))
    files = [(f'taken-{u}/SKILL.md', _skill_md(f'taken-{u}'))]

    r = _upload(client, owner, files)
    row = r.json()['skills'][0]
    assert (row['exists'], row['can_replace']) == (False, False)
    assert row['reason'] == f'Another skill is already named {skill_files.readable_name(f"taken-{u}")}'

    # On confirm it is skipped, not created, and the rest of the upload goes ahead.
    clean = _skill_md(f'clean-{u}')
    data = _zip({f'taken-{u}/SKILL.md': files[0][1], f'clean-{u}/SKILL.md': clean})
    r = _upload(client, owner, [('mixed.zip', data)], confirm=True)
    assert r.status_code == 200, r.text
    assert r.json() == {'created': [f'clean-{u}'], 'replaced': [], 'skipped': [f'taken-{u}']}
    assert _run(Skills.get_skill_by_id(f'taken-{u}')) is None
    assert _run(Skills.get_skill_by_id(f'clean-{u}')).content == clean.decode()


def test_a_replace_that_would_take_a_name_held_by_another_id_is_refused(client, owner):
    u = _uid()
    skill_id = _new_skill(owner, id=f'mover-{u}', name=f'Before {u}')
    _new_skill(owner, id=f'holder-{u}', name=skill_files.readable_name(skill_id))
    files = [(f'{skill_id}/SKILL.md', _skill_md(skill_id))]

    row = _upload(client, owner, files).json()['skills'][0]
    assert (row['exists'], row['can_replace']) == (True, False)

    r = _upload(client, owner, files, confirm=True, replace=[skill_id])
    assert r.status_code == 400
    assert r.json()['detail'].startswith(f'{skill_id}: Another skill is already named')
    assert _run(Skills.get_skill_by_id(skill_id)).name == f'Before {u}'


def test_upload_needs_the_create_or_import_permission(client, owner, monkeypatch):
    permissions = copy.deepcopy(DEFAULT_USER_PERMISSIONS)
    permissions['workspace']['skills'] = False
    permissions['workspace']['skills_import'] = False

    async def get(key, default=None):
        return permissions

    monkeypatch.setattr(Config, 'get', get)
    r = _upload(client, owner, [('x.md', b'body')], confirm=True)
    assert r.status_code == 401


####################
# File routes
####################


def test_file_routes_add_list_read_replace_and_delete(client, owner, stranger):
    skill_id = _new_skill(owner)
    r = client.post(
        f'/skills/id/{skill_id}/files',
        files=[('files', ('scripts/run.py', b'print(1)\n')), ('files', ('page.html', b'<script>x</script>'))],
        headers=owner.headers,
    )
    assert r.status_code == 200, r.text
    listed = r.json()
    assert [(f['path'], f['size']) for f in listed] == [('page.html', 18), ('scripts/run.py', 9)]
    assert all(len(f['sha256']) == 64 and isinstance(f['updated_at'], int) for f in listed)
    assert client.get(f'/skills/id/{skill_id}/files', headers=owner.headers).json() == listed

    r = client.get(f'/skills/id/{skill_id}/files/scripts/run.py', headers=owner.headers)
    assert r.status_code == 200
    assert r.content == b'print(1)\n'
    assert r.headers['content-disposition'] == "attachment; filename*=UTF-8''run.py"
    assert r.headers['x-content-type-options'] == 'nosniff'
    # A page is never served as one.
    r = client.get(f'/skills/id/{skill_id}/files/page.html', headers=owner.headers)
    assert r.headers['content-type'] == 'text/plain; charset=utf-8'
    assert client.get(f'/skills/id/{skill_id}/files/nope.txt', headers=owner.headers).status_code == 404

    r = client.post(
        f'/skills/id/{skill_id}/files', files=[('files', ('scripts/run.py', b'print(2)\n'))], headers=owner.headers
    )
    assert client.get(f'/skills/id/{skill_id}/files/scripts/run.py', headers=owner.headers).content == b'print(2)\n'

    r = client.get(f'/skills/id/{skill_id}', headers=owner.headers)
    assert r.json()['file_count'] == 2

    assert client.delete(f'/skills/id/{skill_id}/files/page.html', headers=owner.headers).json() is True
    assert client.delete(f'/skills/id/{skill_id}/files/page.html', headers=owner.headers).status_code == 404
    assert _stored_files(skill_id) == ['scripts/run.py']

    # Someone without access reads and writes nothing.
    assert client.get(f'/skills/id/{skill_id}/files', headers=stranger.headers).status_code == 401
    r = client.post(f'/skills/id/{skill_id}/files', files=[('files', ('x.txt', b'x'))], headers=stranger.headers)
    assert r.status_code == 401
    assert client.delete(f'/skills/id/{skill_id}/files/scripts/run.py', headers=stranger.headers).status_code == 401


@pytest.mark.parametrize(
    'path',
    ['../x.txt', 'SKILL.md', '/abs.txt', 'a\\b.txt'],
    ids=['dotdot', 'skill-md', 'absolute', 'backslash'],
)
def test_adding_a_file_keeps_the_path_rules(client, owner, path):
    skill_id = _new_skill(owner)
    r = client.post(f'/skills/id/{skill_id}/files', files=[('files', (path, b'x'))], headers=owner.headers)
    assert r.status_code == 400
    assert _stored_files(skill_id) == []


def test_adding_an_nfc_twin_of_a_stored_path_is_refused(client, owner):
    skill_id = _new_skill(owner)
    client.post(f'/skills/id/{skill_id}/files', files=[('files', ('caf\u00e9.md', b'x'))], headers=owner.headers)
    r = client.post(f'/skills/id/{skill_id}/files', files=[('files', ('cafe\u0301.md', b'y'))], headers=owner.headers)
    assert r.status_code == 400
    assert 'appears twice' in r.json()['detail']


def test_export_counts_files(client, owner):
    skill_id = _new_skill(owner)
    _run(SkillFiles.put_files(skill_id, [('a.txt', b'a'), ('b/c.txt', b'c')]))
    r = client.get('/skills/export', headers=owner.headers)
    assert r.status_code == 200, r.text
    row = next(s for s in r.json() if s['id'] == skill_id)
    assert row['file_count'] == 2
    assert row['content'] == 'old instructions'


def test_the_download_zip_round_trips_through_upload(client, owner):
    u = _uid()
    skill_id = _new_skill(owner, id=f'trip-{u}', name=skill_files.readable_name(f'trip-{u}'), content=f'body {u}')
    _run(SkillFiles.put_files(skill_id, [('scripts/run.py', b'print(1)\n'), ('data.bin', b'\x00\xff')]))

    r = client.get(f'/skills/id/{skill_id}/download', headers=owner.headers)
    assert r.status_code == 200
    assert r.headers['content-type'] == 'application/zip'
    assert r.headers['content-disposition'] == f'attachment; filename="{skill_id}.zip"'
    archive = zipfile.ZipFile(io.BytesIO(r.content))
    assert sorted(archive.namelist()) == [f'{skill_id}/SKILL.md', f'{skill_id}/data.bin', f'{skill_id}/scripts/run.py']
    assert archive.read(f'{skill_id}/SKILL.md') == f'body {u}'.encode()

    assert client.delete(f'/skills/id/{skill_id}/delete', headers=owner.headers).json() is True
    r = _upload(client, owner, [(f'{skill_id}.zip', r.content)], confirm=True)
    assert r.json()['created'] == [skill_id]
    assert _run(Skills.get_skill_by_id(skill_id)).content == f'body {u}'
    assert _run(SkillFiles.get_file_data(skill_id, 'data.bin')) == b'\x00\xff'


async def _rows(skill_id: str) -> int:
    async with get_async_db() as db:
        return (await db.execute(select(func.count()).select_from(SkillFile).filter_by(skill_id=skill_id))).scalar()


def test_deleting_a_skill_deletes_its_files(client, owner):
    skill_id = _new_skill(owner)
    _run(SkillFiles.put_files(skill_id, [('a.txt', b'a'), ('b.txt', b'b')]))
    assert _run(_rows(skill_id)) == 2

    assert client.delete(f'/skills/id/{skill_id}/delete', headers=owner.headers).json() is True
    assert _run(_rows(skill_id)) == 0


####################
# Edges
####################


def test_skill_md_counts_toward_the_limits_on_create_and_update(client, owner, monkeypatch):
    skill_id = _new_skill(owner)
    _run(SkillFiles.put_files(skill_id, [('a.bin', b'x' * 50)]))
    monkeypatch.setattr(skill_files, 'MAX_FILE_BYTES', 100)
    monkeypatch.setattr(skill_files, 'MAX_SKILL_BYTES', 120)

    u = _uid()
    r = client.post(
        '/skills/create', json={'id': f'big-{u}', 'name': f'Big {u}', 'content': 'x' * 101}, headers=owner.headers
    )
    assert r.status_code == 400
    assert r.json()['detail'].startswith('SKILL.md: larger than')

    # 80 bytes fits a file, but not beside the 50 already stored.
    r = client.post(
        f'/skills/id/{skill_id}/update',
        json={'id': skill_id, 'name': f'Skill {skill_id}', 'content': 'x' * 80},
        headers=owner.headers,
    )
    assert r.status_code == 400
    assert 'total more than' in r.json()['detail']
    assert _run(Skills.get_skill_by_id(skill_id)).content == 'old instructions'


def test_the_list_carries_file_counts(client, owner):
    skill_id = _new_skill(owner)
    _run(SkillFiles.put_files(skill_id, [('a.txt', b'a')]))
    r = client.get('/skills/list', params={'query': skill_id}, headers=owner.headers)
    assert r.status_code == 200, r.text
    assert [(s['id'], s['file_count']) for s in r.json()['items']] == [(skill_id, 1)]


def test_an_unreadable_or_encrypted_zip_is_refused(client, owner):
    r = _upload(client, owner, [('broken.zip', b'not a zip at all')])
    assert r.status_code == 400
    assert r.json()['detail'].startswith('broken.zip: not a readable zip file')

    u = _uid()
    data = bytearray(_zip({f'enc-{u}/SKILL.md': _skill_md(f'enc-{u}')}))
    # Set the "encrypted" bit (general purpose flag bit 0) in the central directory entry.
    at = data.find(b'PK\x01\x02')
    struct.pack_into('<H', data, at + 8, struct.unpack_from('<H', data, at + 8)[0] | 0x1)
    r = _upload(client, owner, [(f'enc-{u}.zip', bytes(data))])
    assert r.status_code == 400
    assert 'is encrypted' in r.json()['detail']


def test_two_skills_with_the_same_id_in_one_upload_are_refused(client, owner):
    u = _uid()
    data = _zip({f'a-{u}/SKILL.md': _skill_md(f'same-{u}'), f'b-{u}/SKILL.md': _skill_md(f'same-{u}')})
    r = _upload(client, owner, [('pair.zip', data)])
    assert r.status_code == 400
    assert r.json()['detail'] == f'Two skills in the upload have the id same-{u}'


def test_upload_payload_edges():
    with pytest.raises(SkillFileError, match='No files were sent'):
        skill_files.read_upload([])
    with pytest.raises(SkillFileError, match='name must be text'):
        skill_files.parse_frontmatter('---\nname: [a, b]\n---\n')
    with pytest.raises(SkillFileError, match='no skill id'):
        skill_files.read_upload([('x.md', io.BytesIO(b'---\nname: "!!!"\n---\n'))])
    with pytest.raises(SkillFileError, match='not UTF-8'):
        skill_files.read_upload([('x.md', io.BytesIO(b'\xff\xfe\xfa'))])


def test_a_failed_save_says_what_was_saved_before_it(client, owner, monkeypatch):
    # The whole upload is one transaction: the second skill failing leaves the first unsaved too.
    u = _uid()
    real_row = skills_model._file_row

    def row(skill_id, path, data, now):
        if skill_id == f'second-{u}':
            raise RuntimeError('database went away')
        return real_row(skill_id, path, data, now)

    monkeypatch.setattr(skills_model, '_file_row', row)
    data = _zip(
        {
            f'first-{u}/SKILL.md': _skill_md(f'first-{u}'),
            f'first-{u}/a.txt': b'a',
            f'second-{u}/SKILL.md': _skill_md(f'second-{u}'),
            f'second-{u}/b.txt': b'b',
        }
    )
    r = _upload(client, owner, [('pair.zip', data)], confirm=True)
    assert r.status_code == 400
    assert r.json()['detail'] == f'second-{u}: could not be saved (RuntimeError); nothing was saved'
    assert _run(Skills.get_skill_by_id(f'first-{u}')) is None
    assert _run(Skills.get_skill_by_id(f'second-{u}')) is None
    assert _run(_rows(f'first-{u}')) == 0


def test_served_types():
    assert skills_router._media_type('a.png', b'\x89PNG') == 'image/png'
    assert skills_router._media_type('a.csv', b'a,b') == 'text/csv; charset=utf-8'
    assert skills_router._media_type('a.svg', b'<svg/>') == 'text/plain; charset=utf-8'
    assert skills_router._media_type('blob', b'\xff\xfe\x00') == 'application/octet-stream'
    assert skills_router._media_type('notes', b'plain words') == 'text/plain; charset=utf-8'


def test_file_routes_of_a_missing_skill_are_404(client, owner):
    missing = f'missing-{_uid()}'
    assert client.get(f'/skills/id/{missing}/files', headers=owner.headers).status_code == 404
    assert client.get(f'/skills/id/{missing}/files/a.txt', headers=owner.headers).status_code == 404
    assert client.get(f'/skills/id/{missing}/download', headers=owner.headers).status_code == 404
    assert client.delete(f'/skills/id/{missing}/files/a.txt', headers=owner.headers).status_code == 404


def test_a_finder_zip_imports_without_its_macos_litter(client, owner):
    u = _uid()
    data = _zip(
        {
            f'finder-{u}/SKILL.md': _skill_md(f'finder-{u}'),
            f'finder-{u}/notes.txt': b'kept',
            f'finder-{u}/.DS_Store': b'\x00\x00\x00\x01Bud1',
            f'__MACOSX/finder-{u}/._SKILL.md': b'\x00\x05\x16\x07',
            f'__MACOSX/finder-{u}/._notes.txt': b'\x00\x05\x16\x07',
        }
    )
    r = _upload(client, owner, [(f'finder-{u}.zip', data)], confirm=True)
    assert r.status_code == 200, r.text
    assert r.json()['created'] == [f'finder-{u}']
    assert _stored_files(f'finder-{u}') == ['notes.txt']


def test_an_upload_of_several_skills_is_held_to_one_skills_limits(client, owner, monkeypatch):
    monkeypatch.setattr(skill_files, 'MAX_FILE_BYTES', 100)
    monkeypatch.setattr(skill_files, 'MAX_SKILL_BYTES', 250)
    u = _uid()
    entries = {}
    for name in (f'a-{u}', f'b-{u}'):
        entries[f'{name}/SKILL.md'] = _skill_md(name)
        entries[f'{name}/x.bin'] = b'x' * 90
    # Each skill is about 150 bytes, under 250, but the two together are not.
    r = _upload(client, owner, [('bundle.zip', _zip(entries))], confirm=True)
    assert r.status_code == 400, r.text
    assert 'more than' in r.json()['detail']
    assert _stored_files(f'a-{u}') == [] and _stored_files(f'b-{u}') == []


####################
# Review fixes
####################


def test_a_file_and_a_folder_of_the_same_name_are_refused_in_an_upload(client, owner):
    u = _uid()
    files = [(f'nest-{u}/SKILL.md', _skill_md(f'nest-{u}')), (f'nest-{u}/a', b'file'), (f'nest-{u}/a/b', b'in folder')]
    r = _upload(client, owner, files)
    assert r.status_code == 400
    assert r.json()['detail'] == 'a: a file, but a/b needs it to be a folder'


@pytest.mark.parametrize(
    ('stored', 'sent'),
    [('a', 'a/b'), ('a/b', 'a'), ('caf\u00e9', 'cafe\u0301/x')],
    ids=['file-then-folder', 'folder-then-file', 'nfc'],
)
def test_adding_a_file_where_a_folder_is_or_the_other_way_is_refused(client, owner, stored, sent):
    skill_id = _new_skill(owner)
    _run(SkillFiles.put_files(skill_id, [(stored, b'x')]))
    r = client.post(f'/skills/id/{skill_id}/files', files=[('files', (sent, b'y'))], headers=owner.headers)
    assert r.status_code == 400
    assert stored in r.json()['detail'] or sent in r.json()['detail']
    assert 'needs it to be a folder' in r.json()['detail']
    assert _stored_files(skill_id) == [stored]


def test_a_sent_zip_larger_than_a_skill_could_be_is_refused_unopened(client, owner, monkeypatch):
    monkeypatch.setattr(skill_files, 'MAX_SKILL_BYTES', 100)
    monkeypatch.setattr(skill_files, 'ZIP_SLACK_BYTES', 10)

    def never(*_a, **_k):
        raise AssertionError('the zip was opened')

    monkeypatch.setattr(skill_files.zipfile, 'ZipFile', never)
    u = _uid()
    r = _upload(client, owner, [(f'huge-{u}.zip', b'P' * 111)])
    assert r.status_code == 400
    assert r.json()['detail'] == f'huge-{u}.zip: larger than {110 / (1024 * 1024):g} MiB as a zip'


def test_a_reader_may_read_files_but_not_change_them(client, owner, stranger):
    skill_id = _new_skill(
        owner, access_grants=[{'principal_type': 'user', 'principal_id': stranger.id, 'permission': 'read'}]
    )
    _run(SkillFiles.put_files(skill_id, [('a.txt', b'a')]))

    assert [f['path'] for f in client.get(f'/skills/id/{skill_id}/files', headers=stranger.headers).json()] == ['a.txt']
    assert client.get(f'/skills/id/{skill_id}/files/a.txt', headers=stranger.headers).content == b'a'
    assert client.get(f'/skills/id/{skill_id}/download', headers=stranger.headers).status_code == 200

    r = client.post(f'/skills/id/{skill_id}/files', files=[('files', ('b.txt', b'b'))], headers=stranger.headers)
    assert r.status_code == 401
    assert client.delete(f'/skills/id/{skill_id}/files/a.txt', headers=stranger.headers).status_code == 401

    files = [(f'{skill_id}/SKILL.md', _skill_md(skill_id))]
    row = _upload(client, stranger, files).json()['skills'][0]
    assert (row['exists'], row['can_replace'], row['reason']) == (True, False, "You can't change this skill")
    assert _upload(client, stranger, files, confirm=True, replace=[skill_id]).status_code == 403
    assert _stored_files(skill_id) == ['a.txt']
    assert _run(Skills.get_skill_by_id(skill_id)).content == 'old instructions'


def test_a_skills_files_survive_its_owner_being_purged(monkeypatch):
    leaving = _user('skill-files-leaving')
    admin = _user('skill-files-admin')
    _run(Users.update_user_role_by_id(admin.id, 'admin'))

    async def no_stored_data(*_a, **_k):
        return None

    monkeypatch.setattr(user_purge, '_remove_stored_data', no_stored_data)
    skill_id = _new_skill(leaving)
    _run(SkillFiles.put_files(skill_id, [('a.txt', b'a'), ('b/c.txt', b'c')]))

    assert _run(user_purge.purge_user(leaving.id)) is True
    skill = _run(Skills.get_skill_by_id(skill_id))
    assert skill is not None
    assert skill.user_id not in (leaving.id, None)
    assert _stored_files(skill_id) == ['a.txt', 'b/c.txt']
    assert _run(SkillFiles.get_file_data(skill_id, 'b/c.txt')) == b'c'


def test_a_concurrent_write_of_the_same_path_is_a_409(client, owner, monkeypatch):
    async def clash(*_a, **_k):
        raise IntegrityError('INSERT INTO skill_file', {}, Exception('duplicate key'))

    monkeypatch.setattr(SkillFiles, 'put_files', clash)
    skill_id = _new_skill(owner)
    r = client.post(f'/skills/id/{skill_id}/files', files=[('files', ('a.txt', b'a'))], headers=owner.headers)
    assert r.status_code == 409
    assert r.json()['detail'] == "Someone else changed this skill's files; try again"
