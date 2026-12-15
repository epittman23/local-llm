"""The skills a chat offers in the sandbox (docs/plans/skills.md, Phase 4): the sync into /workspace/skills.

Pins, without Docker or Kata, through the tools, SandboxManager and
FakeBackend:

- the first `bash` or `view` call copies the offered skills (SKILL.md and
  their files, nested folders included) into the read-only skills mount,
  files 0444 and folders 0755, and UID 1000 can change none of it while
  the rest of /workspace stays writable;
- a call whose skills (id, updated_at, each file's path and sha256) have
  not changed puts nothing and reads no file's bytes; a changed, added or
  removed skill puts the current set; a chat that offers no skills never
  puts;
- the record goes with the sandbox: a stop empties the mount, and the next
  start copies again;
- a skill not offered, gone, disabled or unreadable is absent; an admin in
  another user's chat copies only what the owner may read too (Q14);
- the order (as given) and the cap (uploads.MAX_TOTAL_BYTES together): a
  skill that does not fit is left out, with a note in the `bash` result's
  stderr after the command's own, and the skills after it are still tried;
- a failed put still runs the command, with a note, and the next call puts
  again, even an empty set;
- a request sharing its parent's sandbox (a sub-agent's) leaves the
  parent's skills as they are;
- the FakeBackend's put_skills keeps a skill whose folder already holds its
  files and replaces a changed one whole, and checks its arguments.

Run from apps/server:

    python -m pytest tests/test_sandbox_skills.py
"""

import asyncio
import hashlib
import json
from types import SimpleNamespace

import pytest

from local_llm.models.chats import Chats
from local_llm.models.skills import SkillFileModel, SkillFiles, Skills
from local_llm.models.users import Users
from local_llm.sandbox import SandboxError, SandboxManager, SandboxSettings, uploads, wrap_command
from local_llm.sandbox.backend import validate_put_skills
from local_llm.sandbox.fake import FakeBackend
from local_llm.sandbox.workspaces import MemoryWorkspaces
from local_llm.tools import builtin

CHAT = '11111111-1111-4111-8111-111111111111'
SKILLS = '/workspace/skills'
SYNC_FAILED = (
    'The skills could not be copied into /workspace/skills ({why}), so it may be missing skills or hold an older '
    'set; view_skill still reads their files'
)


def _over_cap(skill_id: str, mb: int) -> str:
    return (
        f"Skill '{skill_id}' is not in /workspace/skills: the skills offered come to more than {mb} MB together;"
        ' read its files with view_skill'
    )


class _Library:
    """Skills by id, as the skills tables would give them, with who may read each and how often bytes were read."""

    def __init__(self) -> None:
        self.skills: dict[str, SimpleNamespace] = {}
        self.files: dict[str, dict[str, bytes]] = {}
        self.readers: dict[str, set[str]] = {}
        self.data_reads: list[str] = []

    def add(self, skill_id, files=None, *, content=None, owner='owner', readers=(), active=True, name=None):
        self.skills[skill_id] = SimpleNamespace(
            id=skill_id,
            name=name or skill_id.upper(),
            content=f'{skill_id} instructions' if content is None else content,
            updated_at=1,
            is_active=active,
        )
        self.files[skill_id] = dict(files or {})
        self.readers[skill_id] = {owner, *readers}

    def change(self, skill_id, path, data):
        self.files[skill_id][path] = data
        self.skills[skill_id].updated_at += 1

    async def get_skills(self, user_id=None, ids=None, db=None):
        return [
            self.skills[i]
            for i in (ids if ids is not None else self.skills)
            if i in self.skills and user_id in self.readers[i]
        ]

    async def list_files_by_skill_ids(self, skill_ids, db=None):
        return {
            i: [
                SkillFileModel(path=p, size=len(d), sha256=hashlib.sha256(d).hexdigest(), updated_at=1)
                for p, d in sorted(self.files[i].items())
            ]
            for i in skill_ids
            if self.files.get(i)
        }

    async def get_files_with_data(self, skill_id, db=None):
        self.data_reads.append(skill_id)
        return sorted(self.files[skill_id].items())


@pytest.fixture
def library(monkeypatch):
    lib = _Library()
    monkeypatch.setattr(Skills, 'get_skills', lib.get_skills)
    monkeypatch.setattr(SkillFiles, 'list_files_by_skill_ids', lib.list_files_by_skill_ids)
    monkeypatch.setattr(SkillFiles, 'get_files_with_data', lib.get_files_with_data)
    return lib


class _Chats:
    async def usable(self, chat_id, user):
        return chat_id == CHAT and user.id in ('owner', 'admin')

    async def updated_at(self, chat_ids):
        return {}


async def _settings() -> SandboxSettings:
    return SandboxSettings()


class _Rig:
    """A manager on a FakeBackend on request.app.state.sandbox, with users `owner` (the chat's) and `admin`."""

    def __init__(self, monkeypatch: pytest.MonkeyPatch) -> None:
        self.backend = FakeBackend()
        self.manager = SandboxManager(self.backend, workspaces=MemoryWorkspaces(), chats=_Chats(), settings=_settings)
        self.request = SimpleNamespace(
            app=SimpleNamespace(state=SimpleNamespace(sandbox=self.manager)), state=SimpleNamespace()
        )

        async def get_user_by_id(user_id, db=None):
            roles = {'owner': 'user', 'admin': 'admin'}
            return SimpleNamespace(id=user_id, role=roles[user_id]) if user_id in roles else None

        async def is_chat_owner(chat_id, user_id, db=None):
            return chat_id == CHAT and user_id == 'owner'

        async def get_chat_by_id(chat_id, db=None):
            return SimpleNamespace(id=CHAT, user_id='owner', meta={}) if chat_id == CHAT else None

        monkeypatch.setattr(Users, 'get_user_by_id', get_user_by_id)
        monkeypatch.setattr(Chats, 'is_chat_owner', is_chat_owner)
        monkeypatch.setattr(Chats, 'get_chat_by_id', get_chat_by_id)

    async def bash(self, command: str, skill_ids: list | None = None, user: str = 'owner', request=None) -> dict:
        out = await builtin.bash(
            command=command,
            __request__=request or self.request,
            __user__={'id': user},
            __chat_id__=CHAT,
            __metadata__={'skill_ids': skill_ids} if skill_ids is not None else {},
        )
        return json.loads(out)

    async def view(self, path: str, skill_ids: list | None = None) -> str:
        return await builtin.view(
            path=path,
            __request__=self.request,
            __user__={'id': 'owner'},
            __chat_id__=CHAT,
            __metadata__={'skill_ids': skill_ids} if skill_ids is not None else {},
        )

    async def guest(self, command: str):
        """Run `command` as UID 1000 straight on the backend, with no sync before it."""
        return await self.backend.exec(CHAT, wrap_command(command, 60), 60)

    def puts(self) -> list[list[str]]:
        """The skills each put_skills call carried, by name."""
        return [[name for name, _ in args['skills']] for name, args in self.backend.calls if name == 'put_skills']

    def mount(self) -> dict[str, tuple[bytes | None, int, int]]:
        """What the skills mount holds, as the guest sees it: path -> (content, uid, mode)."""
        return {path: (e.content, e.uid, e.mode) for path, e in self.backend.sandboxes[CHAT].skills.items()}


# Copying.


def test_the_first_call_copies_the_offered_skills_read_only(library, monkeypatch):
    rig = _Rig(monkeypatch)
    library.add('pdf', {'scripts/run.py': b'print(1)\n', 'docs/a/b.md': b'deep'})
    result = asyncio.run(rig.bash('cat skills/pdf/SKILL.md skills/pdf/scripts/run.py', ['pdf']))

    assert (result['returncode'], result['stdout'], result['stderr']) == (0, 'pdf instructionsprint(1)\n', '')
    assert rig.puts() == [['pdf']]
    # A read-only mount: the files show as the backend's user's (1000 on the laptop), files 0444, folders 0755.
    assert rig.mount() == {
        SKILLS: (None, 1000, 0o755),
        f'{SKILLS}/pdf': (None, 1000, 0o755),
        f'{SKILLS}/pdf/SKILL.md': (b'pdf instructions', 1000, 0o444),
        f'{SKILLS}/pdf/docs': (None, 1000, 0o755),
        f'{SKILLS}/pdf/docs/a': (None, 1000, 0o755),
        f'{SKILLS}/pdf/docs/a/b.md': (b'deep', 1000, 0o444),
        f'{SKILLS}/pdf/scripts': (None, 1000, 0o755),
        f'{SKILLS}/pdf/scripts/run.py': (b'print(1)\n', 1000, 0o444),
    }


def test_the_sync_runs_inside_the_session_after_the_uploads_and_before_the_command(library, monkeypatch):
    rig = _Rig(monkeypatch)
    library.add('pdf')
    asyncio.run(rig.bash('printf hi', ['pdf']))
    names = [name for name, _ in rig.backend.calls]
    assert names[names.index('create') :] == [
        'create',
        'put_uploads',
        'put_skills',
        'stat',
        'exec',
        'kill_uid_1000',
        'stat',
    ]


def test_skills_already_copied_are_not_copied_again_nor_read(library, monkeypatch):
    rig = _Rig(monkeypatch)
    library.add('pdf', {'run.py': b'x'})

    async def go():
        for _ in range(3):
            await rig.bash('printf hi', ['pdf'])

    asyncio.run(go())
    assert rig.puts() == [['pdf']]
    assert library.data_reads == ['pdf']


def test_a_changed_skill_puts_the_set_again(library, monkeypatch):
    rig = _Rig(monkeypatch)
    library.add('pdf', {'run.py': b'old'})

    async def go():
        await rig.bash('printf hi', ['pdf'])
        library.change('pdf', 'run.py', b'new')
        return await rig.bash('cat skills/pdf/run.py', ['pdf'])

    assert asyncio.run(go())['stdout'] == 'new'
    assert rig.puts() == [['pdf'], ['pdf']]


def test_a_new_file_hash_alone_puts_again(library, monkeypatch):
    rig = _Rig(monkeypatch)
    library.add('pdf', {'run.py': b'old'})

    async def go():
        await rig.bash('printf hi', ['pdf'])
        # Same updated_at, new bytes: the record keeps each file's sha256 too.
        library.files['pdf']['run.py'] = b'new'
        return await rig.bash('cat skills/pdf/run.py', ['pdf'])

    assert asyncio.run(go())['stdout'] == 'new'
    assert len(rig.puts()) == 2


def test_a_skill_no_longer_offered_is_removed(library, monkeypatch):
    rig = _Rig(monkeypatch)
    library.add('a')
    library.add('b')

    async def go():
        first = await rig.bash('ls skills', ['a', 'b'])
        return first, await rig.bash('ls skills', ['b']), await rig.bash('ls skills', [])

    first, second, third = asyncio.run(go())
    assert (first['stdout'], second['stdout'], third['stdout']) == ('a\nb\n', 'b\n', '')
    assert rig.puts() == [['a', 'b'], ['b'], []]


def test_a_chat_that_offers_no_skills_never_puts(library, monkeypatch):
    rig = _Rig(monkeypatch)

    async def go():
        await rig.bash('printf hi')
        await rig.bash('printf hi', [])
        return await rig.bash('ls skills', ['gone'])

    assert asyncio.run(go())['stdout'] == ''
    assert rig.puts() == []


def test_stop_empties_the_skills_and_the_next_start_copies_them_again(library, monkeypatch):
    rig = _Rig(monkeypatch)
    library.add('pdf')

    async def go():
        await rig.bash('printf hi', ['pdf'])
        assert set(rig.manager._skills) == {CHAT}
        async with rig.manager._hold(CHAT):
            await rig.manager._stop(CHAT, destroy=False)
        # As kata.py's stop: the host directory is emptied, and the record goes with the sandbox.
        assert rig.mount() == {SKILLS: (None, 1000, 0o755)}
        assert rig.manager._skills == {}
        return await rig.bash('cat skills/pdf/SKILL.md', ['pdf'])

    assert asyncio.run(go())['stdout'] == 'pdf instructions'
    assert rig.puts() == [['pdf'], ['pdf']]


def test_view_syncs_too(library, monkeypatch):
    rig = _Rig(monkeypatch)
    library.add('pdf', {'notes.txt': b'hello\n'})
    shown = json.loads(asyncio.run(rig.view('skills/pdf/notes.txt', ['pdf'])))
    assert 'hello' in json.dumps(shown)
    assert rig.puts() == [['pdf']]


# What is copied.


def test_a_skill_not_offered_gone_disabled_or_unreadable_is_absent(library, monkeypatch):
    rig = _Rig(monkeypatch)
    library.add('offered')
    library.add('not-offered')
    library.add('disabled', active=False)
    library.add('theirs', owner='someone-else')
    result = asyncio.run(rig.bash('ls skills', ['offered', 'disabled', 'theirs', 'gone']))

    assert (result['stdout'], result['stderr']) == ('offered\n', '')
    assert rig.puts() == [['offered']]


def test_an_admin_in_another_users_chat_copies_only_what_the_owner_may_read_too(library, monkeypatch):
    rig = _Rig(monkeypatch)
    library.add('shared', owner='admin', readers=('owner',))
    library.add('admins-own', owner='admin')
    result = asyncio.run(rig.bash('ls skills', ['admins-own', 'shared'], user='admin'))

    assert result['stdout'] == 'shared\n'
    assert result['stderr'] == "Skill 'admins-own' is not in /workspace/skills: this chat's owner may not read it"


def test_skills_go_in_the_order_given_within_the_cap_and_the_rest_still_tried(library, monkeypatch):
    rig = _Rig(monkeypatch)
    monkeypatch.setattr(uploads, 'MAX_TOTAL_BYTES', 2 * 2**20 + 1024)
    # Each SKILL.md is 1 MiB, but `small`'s: the third does not fit, and `small` after it still does.
    for skill_id in ('chip', 'entry', 'other'):
        library.add(skill_id, content='x' * 2**20)
    library.add('small', content='tiny')
    result = asyncio.run(rig.bash('ls skills', ['chip', 'entry', 'other', 'small']))

    assert result['stdout'] == 'chip\nentry\nsmall\n'
    assert result['stderr'] == _over_cap('other', 2)
    assert rig.puts() == [['chip', 'entry', 'small']]


def test_the_cap_follows_the_order_not_the_names(library, monkeypatch):
    rig = _Rig(monkeypatch)
    monkeypatch.setattr(uploads, 'MAX_TOTAL_BYTES', 2**20)
    library.add('aaa', content='x' * 2**20)
    library.add('zzz', content='x' * 2**20)
    result = asyncio.run(rig.bash('ls skills', ['zzz', 'aaa']))
    assert (result['stdout'], result['stderr']) == ('zzz\n', _over_cap('aaa', 1))


def test_the_note_follows_the_commands_own_stderr_and_is_repeated(library, monkeypatch):
    rig = _Rig(monkeypatch)
    monkeypatch.setattr(uploads, 'MAX_TOTAL_BYTES', 10)
    library.add('big', content='x' * 11)

    async def go():
        return await rig.bash('printf hi', ['big']), await rig.bash('cat missing.txt', ['big'])

    quiet, loud = asyncio.run(go())
    assert (quiet['stdout'], quiet['stderr']) == ('hi', _over_cap('big', 0))
    assert loud['stderr'] == f'cat: missing.txt: No such file or directory\n\n{_over_cap("big", 0)}'
    # Nothing fits, and the sandbox started empty: nothing to put.
    assert rig.puts() == []


def test_a_skill_that_grew_past_the_cap_when_read_is_left_out_with_a_note(library, monkeypatch):
    rig = _Rig(monkeypatch)
    # Listed at 24 bytes each (SKILL.md's 14 and a 10-byte file), well within the cap.
    monkeypatch.setattr(uploads, 'MAX_TOTAL_BYTES', 120)
    library.add('a', {'f': b'x' * 10})
    library.add('b', {'f': b'y' * 10})
    real = library.get_files_with_data

    async def grown(skill_id, db=None):
        # `a`'s file listed at 10 bytes, read at 90: `b` no longer fits once `a` is read (104 + 24 > 120).
        return [('f', b'x' * 90)] if skill_id == 'a' else await real(skill_id)

    monkeypatch.setattr(SkillFiles, 'get_files_with_data', grown)

    async def go():
        return await rig.bash('ls skills', ['a', 'b']), await rig.bash('ls skills', ['a', 'b'])

    first, again = asyncio.run(go())
    assert first['stdout'] == 'a\n' and first['stderr'] == _over_cap('b', 0)
    # Repeated while nothing changes, without a second put.
    assert again['stderr'] == _over_cap('b', 0)
    assert rig.puts() == [['a']]


def test_a_skill_whose_names_the_sandbox_cannot_hold_is_left_out_with_a_note(library, monkeypatch):
    rig = _Rig(monkeypatch)
    library.add('ok')
    library.add('bad', {'a/../b': b'x'})
    result = asyncio.run(rig.bash('ls skills', ['bad', 'ok']))
    assert result['stdout'] == 'ok\n'
    assert result['stderr'] == "Skill 'bad' is not in /workspace/skills: a name in it cannot be a file name there"


# The mount is read-only; the rest of /workspace is not.


@pytest.mark.parametrize(
    ('command', 'stderr'),
    [
        ('printf x > skills/pdf/SKILL.md', 'bash: line 1: skills/pdf/SKILL.md: Read-only file system'),
        ('rm skills/pdf/SKILL.md', "rm: cannot remove 'skills/pdf/SKILL.md': Read-only file system"),
        ('chmod 666 skills/pdf/run.py', "chmod: changing permissions of 'skills/pdf/run.py': Read-only file system"),
        ('mkdir skills/new', "mkdir: cannot create directory 'skills/new': Read-only file system"),
        ('mv skills/pdf skills/x', "mv: cannot move 'skills/pdf' to 'skills/x': Read-only file system"),
    ],
)
def test_uid_1000_cannot_change_the_skills_but_writes_to_the_rest_of_the_workspace(
    library, monkeypatch, command, stderr
):
    rig = _Rig(monkeypatch)
    library.add('pdf', {'run.py': b'print(1)\n'})

    async def go():
        await rig.bash('printf hi', ['pdf'])
        attempt = await rig.guest(command)
        written = await rig.bash('printf out > out.txt', ['pdf'])
        return attempt, written, await rig.bash('cat out.txt skills/pdf/SKILL.md', ['pdf'])

    attempt, written, read = asyncio.run(go())
    assert attempt.returncode != 0
    assert attempt.stderr.strip() == stderr
    assert written['returncode'] == 0
    assert (read['returncode'], read['stdout']) == (0, 'outpdf instructions')
    assert rig.mount()[f'{SKILLS}/pdf/SKILL.md'] == (b'pdf instructions', 1000, 0o444)


# Failures.


def test_a_failed_put_still_runs_the_command_with_a_note_and_the_next_call_puts_again(library, monkeypatch):
    rig = _Rig(monkeypatch)
    library.add('pdf')
    real = rig.backend.put_skills
    failures = [SandboxError('docker said no at unix:///var/run/docker.sock /var/lib/docker/volumes/x')]

    async def flaky(chat_id, skill_list):
        if failures:
            raise failures.pop()
        await real(chat_id, skill_list)

    monkeypatch.setattr(rig.backend, 'put_skills', flaky)

    async def go():
        failed = await rig.bash('printf hi', ['pdf'])
        # A put that failed may have left part of it: even an empty set is put next.
        return failed, await rig.bash('ls skills', [])

    failed, after = asyncio.run(go())
    assert (failed['returncode'], failed['stdout']) == (0, 'hi')
    assert failed['stderr'] == SYNC_FAILED.format(why='the copy failed on the server')
    assert 'docker' not in json.dumps(failed)
    assert (after['stdout'], after['stderr']) == ('', '')
    assert rig.puts() == [[]]
    assert rig.manager._skills[CHAT].skills == ()


def test_a_request_sharing_its_parents_sandbox_leaves_the_parents_skills(library, monkeypatch):
    rig = _Rig(monkeypatch)
    library.add('parent')
    library.add('child')
    child_request = SimpleNamespace(
        app=rig.request.app, state=SimpleNamespace(sandbox_chat_id=CHAT, parent_sandbox_checked=True)
    )

    async def go():
        await rig.bash('printf hi', ['parent'])
        return await rig.bash('ls skills', ['child'], request=child_request)

    assert asyncio.run(go())['stdout'] == 'parent\n'
    assert rig.puts() == [['parent']]


@pytest.mark.parametrize('how', ['sub-agent', 'finished sub-agent chat'])
def test_view_skill_in_a_request_sharing_its_parents_sandbox_never_says_a_skill_is_mounted(library, monkeypatch, how):
    """Such a request syncs no skills, so /workspace/skills holds what the parent's calls copied: view_skill says so,
    and points at `ls`, rather than naming a folder that may not be there."""
    rig = _Rig(monkeypatch)
    library.add('child', {'scripts/run.py': b'print(1)'})
    sub = '22222222-2222-4222-8222-222222222222'

    async def get_skill_by_id(skill_id, db=None):
        skill = library.skills.get(skill_id)
        return None if skill is None else SimpleNamespace(**vars(skill), user_id='owner')

    async def list_files(skill_id, db=None):
        return [SimpleNamespace(path=p, size=len(d)) for p, d in sorted(library.files[skill_id].items())]

    async def get_chat_by_id(chat_id, db=None):
        if chat_id == sub:
            return SimpleNamespace(id=sub, user_id='owner', meta={'type': 'subagent', 'parent_chat_id': CHAT})
        return SimpleNamespace(id=CHAT, user_id='owner', meta={}) if chat_id == CHAT else None

    monkeypatch.setattr(Skills, 'get_skill_by_id', get_skill_by_id)
    monkeypatch.setattr(SkillFiles, 'list_files', list_files)
    monkeypatch.setattr(Chats, 'get_chat_by_id', get_chat_by_id)
    if how == 'sub-agent':
        request = SimpleNamespace(
            app=rig.request.app, state=SimpleNamespace(sandbox_chat_id=CHAT, parent_sandbox_checked=True)
        )
    else:
        request = SimpleNamespace(app=rig.request.app, state=SimpleNamespace())

    async def view_skill(request, chat_id):
        out = await builtin.view_skill(
            id='child',
            __request__=request,
            __user__={'id': 'owner', 'role': 'user'},
            __chat_id__=chat_id,
            __skill_ids__=['child'],
            __sandbox_tools__=True,
        )
        return json.loads(out)

    shared = asyncio.run(view_skill(request, sub))
    assert shared['sandbox'] == (
        "This request uses its parent chat's sandbox, whose /workspace/skills holds the skills the parent's calls"
        ' copied; run `ls /workspace/skills` with bash to see what is there. Read its files with view_skill and path.'
    )
    assert '/workspace/skills/child' not in json.dumps(shared)
    assert builtin.shares_parent_sandbox(request)
    # The same skill in the parent's own request is named where the parent's next call puts it.
    own = asyncio.run(view_skill(SimpleNamespace(app=rig.request.app, state=SimpleNamespace()), CHAT))
    assert own['sandbox'].startswith('Its files, SKILL.md included, are at /workspace/skills/child/ in the sandbox')
    assert rig.puts() == []


# The fake's put_skills.


def test_the_fake_keeps_an_unchanged_skill_and_replaces_a_changed_one_whole():
    backend = FakeBackend()

    async def go():
        from local_llm.sandbox import SandboxSpec

        await backend.create(CHAT, SandboxSpec(CHAT, 'data'))
        await backend.put_skills(CHAT, [('a', [('SKILL.md', b'A'), ('x/y', b'1')]), ('b', [('SKILL.md', b'B')])])
        kept = backend.sandboxes[CHAT].skills[f'{SKILLS}/a/SKILL.md']
        await backend.put_skills(CHAT, [('a', [('SKILL.md', b'A'), ('x/y', b'1')]), ('b', [('SKILL.md', b'B2')])])
        return kept

    kept = asyncio.run(go())
    table = backend.sandboxes[CHAT].skills
    assert table[f'{SKILLS}/a/SKILL.md'] is kept
    assert table[f'{SKILLS}/b/SKILL.md'].content == b'B2'
    assert sorted(table) == [SKILLS, f'{SKILLS}/a', f'{SKILLS}/a/SKILL.md', f'{SKILLS}/a/x', f'{SKILLS}/a/x/y'] + [
        f'{SKILLS}/b',
        f'{SKILLS}/b/SKILL.md',
    ]


@pytest.mark.parametrize(
    'bad',
    [
        [('a', [('SKILL.md', b'')]), ('a', [])],
        [('a/b', [])],
        [('..', [])],
        [('a', [('x/../y', b'')])],
        [('a', [('/abs', b'')])],
        [('a', [('x//y', b'')])],
        [('a', [('x', b''), ('x/y', b'')])],
        [('a', [('x', b''), ('x', b'')])],
    ],
)
def test_put_skills_refuses_names_and_paths_the_sandbox_cannot_hold(bad):
    with pytest.raises(ValueError):
        validate_put_skills(bad)


@pytest.mark.parametrize(
    'bad', ['not a list', [('a', 'not a list')], [('a', [('x', 'not bytes')])], [('a', [(1, b'')])], [(1, [])]]
)
def test_put_skills_refuses_arguments_of_the_wrong_type(bad):
    with pytest.raises(TypeError):
        validate_put_skills(bad)
