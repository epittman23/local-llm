"""Browsing a chat's workspace from the Files tab (docs/plans/chat-visibility.md, Phase 4).

GET /api/v1/sandbox/chats/{id}/tree, /file and /zip list one folder, serve
one file and zip a folder of the chat's /workspace (sandbox/browse.py).
These tests run the route functions against a FakeBackend, whose guest
emulates the listing and zip scripts, and a real SQLite database for the
chats and users, as test_sandbox_write_back.py does.

Run from apps/server:

    python -m pytest tests/test_sandbox_browse.py
"""

from __future__ import annotations

import asyncio
import importlib
import io
import json
import os
import uuid
import zipfile
from types import SimpleNamespace

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

from local_llm.models import chats as chats_model
from local_llm.models.chats import ChatForm, Chats
from local_llm.models.users import Users
from local_llm.routers import sandbox as sandbox_router
from local_llm.sandbox import browse
from local_llm.sandbox.fake import FakeBackend, FakeExecRequest, FakeFile, FakeRun, interpret
from local_llm.sandbox.manager import SandboxManager, SandboxSettings
from local_llm.sandbox.outputs import HTML_POLICY, SERVED_POLICY
from local_llm.sandbox.workspaces import MemoryWorkspaces
from local_llm.utils.auth import get_verified_user

# Importing the config runs the migrations on the test run's database.
importlib.import_module('local_llm.config')

W = '/workspace'


class _Chat:
    """A ChatLookup: every chat is usable unless `usable_chat` is False."""

    def __init__(self) -> None:
        self.usable_chat = True

    async def usable(self, chat_id, user):
        return self.usable_chat

    async def updated_at(self, chat_ids):
        return {}


async def _settings() -> SandboxSettings:
    return SandboxSettings()


class Rig:
    """A manager on a FakeBackend with a clock the test moves, three users, and the owner's saved chat."""

    def __init__(self, backend: FakeBackend | None = None) -> None:
        self.backend = backend or FakeBackend()
        self.now = 1000.0
        self.lookup = _Chat()
        self.app = FastAPI()
        self.app.state.sandbox = SandboxManager(
            self.backend,
            workspaces=MemoryWorkspaces(),
            chats=self.lookup,
            settings=_settings,
            clock=lambda: self.now,
        )
        tag = uuid.uuid4().hex[:8]
        self.owner = asyncio.run(Users.insert_new_user(f'br-o-{tag}', 'Owner', f'br-o-{tag}@example.invalid'))
        self.other = asyncio.run(Users.insert_new_user(f'br-x-{tag}', 'Other', f'br-x-{tag}@example.invalid'))
        self.admin = asyncio.run(
            Users.insert_new_user(f'br-a-{tag}', 'Admin', f'br-a-{tag}@example.invalid', role='admin')
        )
        self.chat_id = self.new_chat()

    def new_chat(self, meta: dict | None = None) -> str:
        chat_id = str(uuid.uuid4())
        form = ChatForm(chat={'title': 'B', 'history': {'messages': {}}})
        asyncio.run(Chats.insert_new_chat(chat_id, self.owner.id, form, internal_meta=meta))
        return chat_id

    @property
    def manager(self) -> SandboxManager:
        return self.app.state.sandbox

    def start(self, chat_id: str | None = None, image: str | None = None) -> None:
        """Run the chat's sandbox once, as a tool call would, so it has a workspace."""

        async def go():
            async with self.manager.session(chat_id or self.chat_id, self.owner, image=image):
                pass

        asyncio.run(go())

    def put(self, path: str, content: bytes | None = b'', *, mode: int = 0o644, link: str | None = None, **kw) -> None:
        """Put an entry straight into the chat's volume: a file, a folder (content None), a symlink or a FIFO."""
        box = self.backend.sandboxes[kw.pop('chat_id', self.chat_id)]
        box.files[path] = FakeFile(content=None if link else content, uid=1000, mode=mode, link=link, **kw)

    def files(self, chat_id: str | None = None) -> dict:
        return self.backend.sandboxes[chat_id or self.chat_id].files

    def call(self, route: str, path: str = '', *, user=None, chat_id: str | None = None, **kw):
        """The route's result, or (status, detail) for an HTTPException."""
        handler = {
            'tree': sandbox_router.get_workspace_tree,
            'file': sandbox_router.get_workspace_file,
            'zip': sandbox_router.get_workspace_zip,
        }[route]
        request = SimpleNamespace(app=self.app)
        if route == 'file':
            kw.setdefault('as_', None)
            kw.setdefault('max_bytes', None)
        try:
            return asyncio.run(handler(request, chat_id or self.chat_id, path=path, user=user or self.owner, **kw))
        except HTTPException as exc:
            return exc.status_code, exc.detail

    def execs(self, script: str) -> int:
        return sum(1 for name, args in self.backend.calls if name == 'exec' and script in args['argv'])


MOUNTS = ('uploads', 'skills')


def _names(tree: dict) -> list[tuple[str, str]]:
    # Every sandbox has the read-only uploads and skills mounts at /workspace/uploads and /workspace/skills; they are
    # listed like any folder.
    return [(e['name'], e['kind']) for e in tree['entries'] if tree['path'] != W or e['name'] not in MOUNTS]


# Parsing what the guest prints.


def test_a_record_parses_with_hostile_names_and_bad_records_are_dropped():
    assert browse.parse_record('f\t5\t1797115130.5\tline\nbreak') == browse.TreeEntry(
        'line\nbreak', 'file', 5, 1797115130.5
    )
    # The name is the last field, so a tab inside it stays in it.
    assert browse.parse_record('f\t1\t2\ttab\there').name == 'tab\there'
    assert browse.parse_record('d\t0\t2\tsub').kind == 'dir'
    assert browse.parse_record('l\t11\t2\tlnk').kind == 'link'
    assert browse.parse_record('p\t0\t2\tfifo').kind == 'other'
    # A name the guest could not encode as UTF-8 arrives with U+FFFD and is shown as it is.
    assert browse.parse_record('f\t1\t2\tbad�name').name == 'bad�name'
    for record in (
        'f\t1\t2\ta/b',
        'f\t1\t2\t',
        'f\t1\t2\t.',
        'f\t1\t2\t..',
        'f\tx\t2\tname',
        'f\t1\tnow\tname',
        'ff\t1\t2\tname',
        '9\t1\t2\tname',
        'f\t1\t2',
        '',
    ):
        assert browse.parse_record(record) is None, record


def test_a_page_keeps_only_whole_records_and_says_when_more_may_follow():
    assert browse.parse_page('f\t1\t2\ta\0f\t1\t2\tb\0') == (['f\t1\t2\ta', 'f\t1\t2\tb'], False)
    # Cut by `head -c`: the last record is not whole, so the next page starts with it.
    assert browse.parse_page('f\t1\t2\ta\0f\t1\t2\tb') == (['f\t1\t2\ta'], True)
    full = ('f\t1\t2\t' + 'x' * 100 + '\0') * (browse.TREE_PAGE_BYTES // 107 + 1)
    assert browse.parse_page(full)[1] is True
    assert browse.parse_page('') == ([], False)


@pytest.mark.parametrize(
    ('path', 'expected'),
    [('', W), ('/workspace', W), ('sub', f'{W}/sub'), ('/workspace/sub/', f'{W}/sub'), ('a/../b', f'{W}/b')],
)
def test_a_path_is_taken_under_the_workspace(path, expected):
    assert browse.browse_path(path) == expected


@pytest.mark.parametrize('path', ['..', '../etc', '/etc/passwd', '/workspace/../etc', 'a\0b', 'a\nb', '/'])
def test_a_path_outside_the_workspace_is_refused_before_anything_runs(path):
    rig = Rig()
    rig.start()
    before = len(rig.backend.calls)
    for route in ('tree', 'file', 'zip'):
        status, _ = rig.call(route, path)
        assert status == 422
    assert len(rig.backend.calls) == before


# The listing.


def test_the_listing_shows_one_folder_folders_first_with_kinds_and_never_follows_a_link():
    rig = Rig()
    rig.start()
    rig.put(f'{W}/sub', None, mode=0o755)
    rig.put(f'{W}/sub/inner.txt', b'deep')
    rig.put(f'{W}/b.txt', b'hello')
    rig.put(f'{W}/A.txt', b'x')
    rig.put(f'{W}/line\nbreak', b'1')
    rig.put(f'{W}/tab\there', b'1')
    rig.put(f'{W}/lnk', link='/etc')
    rig.put(f'{W}/fifo', b'', fifo=True)

    tree = rig.call('tree')

    assert tree['path'] == W and tree['truncated'] is False
    assert [e['name'] for e in tree['entries'][:3]] == ['skills', 'sub', 'uploads']
    assert _names(tree) == [
        ('sub', 'dir'),
        ('A.txt', 'file'),
        ('b.txt', 'file'),
        ('fifo', 'other'),
        ('line\nbreak', 'file'),
        ('lnk', 'link'),
        ('tab\there', 'file'),
    ]
    b = next(e for e in tree['entries'] if e['name'] == 'b.txt')
    assert b['size'] == 5 and isinstance(b['mtime'], float)
    # One level only: the folder's own files wait for a click on it.
    assert 'inner.txt' not in json.dumps(tree)
    assert _names(rig.call('tree', 'sub')) == [('inner.txt', 'file')]
    assert rig.call('tree', '/workspace/sub')['path'] == f'{W}/sub'


def test_the_apps_own_folder_is_left_out_of_the_listing_and_refused_as_a_path():
    rig = Rig()
    rig.start()
    rig.put(f'{W}/.lllm', None, mode=0o755)
    rig.put(f'{W}/.lllm/zip', None, mode=0o755)
    rig.put(f'{W}/.lllm/preview.png', b'x')
    rig.put(f'{W}/.hidden', b'1')
    rig.put(f'{W}/sub', None, mode=0o755)
    rig.put(f'{W}/sub/.lllm', b'1')

    # Only that folder: another dot-file, and a `.lllm` the chat made elsewhere, are the chat's own files.
    assert ('.lllm', 'dir') not in _names(rig.call('tree'))
    assert ('.hidden', 'file') in _names(rig.call('tree'))
    assert _names(rig.call('tree', 'sub')) == [('.lllm', 'file')]
    # Every spelling of it is refused once normalised, and one that normalises back to the root lists the root.
    for path in ('.lllm', '/workspace/.lllm', '.lllm/zip', '.lllm/missing', './.lllm', '.lllm/', 'sub/../.lllm'):
        status, detail = rig.call('tree', path)
        assert status == 422 and 'not listed' in detail
    assert ('.hidden', 'file') in _names(rig.call('tree', '.lllm/..'))
    assert rig.execs(browse.TREE_SCRIPT) == 4


def test_a_refused_scratch_path_starts_no_sandbox():
    rig = Rig()

    assert rig.call('tree', '.lllm')[0] == 422
    assert rig.backend.sandboxes == {}


def test_a_link_a_file_and_a_missing_path_are_not_listed():
    rig = Rig()
    rig.start()
    rig.put(f'{W}/real', None, mode=0o755)
    rig.put(f'{W}/real/x', b'1')
    rig.put(f'{W}/to-real', link='real')
    rig.put(f'{W}/to-etc', link='/etc')
    rig.put(f'{W}/file.txt', b'1')

    assert rig.call('tree', 'to-real')[0] == 422
    assert rig.call('tree', 'to-real/x')[0] == 422
    assert rig.call('tree', 'to-etc')[0] == 422
    assert rig.call('tree', 'file.txt')[0] == 422
    assert rig.call('tree', 'missing') == (404, 'Nothing is at that path')


def test_a_folder_the_sandbox_user_cannot_read_is_refused():
    rig = Rig()
    rig.start()
    rig.put(f'{W}/closed', None, mode=0o000)

    status, detail = rig.call('tree', 'closed')

    assert status == 422 and 'cannot' in detail


def test_the_listing_is_read_in_pages_and_comes_back_whole(monkeypatch):
    rig = Rig()
    rig.start()
    for n in range(30):
        rig.put(f'{W}/file-{n:02d}-{"x" * 40}', b'1')
    monkeypatch.setattr(browse, 'TREE_PAGE_BYTES', 300)

    tree = rig.call('tree')

    assert tree['truncated'] is False
    assert [name[:7] for name, _ in _names(tree)] == [f'file-{n:02d}' for n in range(30)]
    assert rig.execs(browse.TREE_SCRIPT) > 3


def test_the_listing_stops_at_the_entry_cap(monkeypatch):
    rig = Rig()
    rig.start()
    for n in range(10):
        rig.put(f'{W}/f{n}', b'1')
    # Twelve entries with the skills and uploads folders, which sort first as folders.
    monkeypatch.setattr(browse, 'TREE_MAX_ENTRIES', 12)
    assert rig.call('tree')['truncated'] is False
    monkeypatch.setattr(browse, 'TREE_MAX_ENTRIES', 5)

    tree = rig.call('tree')

    assert tree['truncated'] is True
    assert [e['name'] for e in tree['entries']] == ['skills', 'uploads', 'f0', 'f1', 'f2']


def test_the_listing_stops_at_the_byte_cap(monkeypatch):
    rig = Rig()
    rig.start()
    for n in range(10):
        rig.put(f'{W}/{n}{"y" * 60}', b'1')
    # About 250 bytes before the skills folder's record (some 35 bytes) was listed beside the uploads folder's.
    monkeypatch.setattr(browse, 'TREE_MAX_BYTES', 215)

    tree = rig.call('tree')

    assert tree['truncated'] is True
    assert 1 <= len(tree['entries']) <= 3


def test_records_that_do_not_parse_and_bytes_that_are_not_utf8_are_handled_as_untrusted():
    async def hostile(request: FakeExecRequest) -> FakeRun:
        if browse.TREE_SCRIPT in request.argv:
            return FakeRun(
                0,
                b'f\t1\t2.5\tbad\xffname\0f\t1\t2.5\tslash/inside\0garbage\0d\tNaN\t2.5\tsub\0f\t3\t2.5\tgood\0',
            )
        return await interpret(request)

    rig = Rig(FakeBackend(hostile))
    rig.start()

    tree = rig.call('tree')

    assert _names(tree) == [('bad�name', 'file'), ('good', 'file')]


def test_a_chat_whose_sandbox_never_ran_lists_empty_without_starting_one():
    rig = Rig()

    assert rig.call('tree') == {'path': W, 'entries': [], 'truncated': False}
    assert rig.call('tree', 'sub')[0] == 404
    assert rig.call('file', 'a.txt')[0] == 404
    assert rig.call('zip')[0] == 404
    assert not any(name == 'create' for name, _ in rig.backend.calls)
    assert rig.backend.sandboxes == {}


def test_a_stopped_sandbox_is_started_for_the_listing_and_stops_again_when_idle():
    rig = Rig()
    rig.start()
    rig.put(f'{W}/kept.txt', b'1')
    rig.now += 3600
    asyncio.run(rig.manager.reap_idle())
    assert rig.backend.sandboxes[rig.chat_id].running is False

    assert _names(rig.call('tree')) == [('kept.txt', 'file')]

    assert rig.backend.sandboxes[rig.chat_id].running is True
    rig.now += 3600
    asyncio.run(rig.manager.reap_idle())
    assert rig.backend.sandboxes[rig.chat_id].running is False


# Reading a file.


def test_a_file_downloads_as_an_attachment_never_sniffed_with_its_bytes():
    rig = Rig()
    rig.start()
    big = b'z' * (11 * 1024 * 1024)
    rig.put(f'{W}/data.csv', b'a,b\n1,2\n')
    rig.put(f'{W}/big.bin', big)
    rig.put(f'{W}/plot.png', b'\x89PNG\r\n\x1a\nrest')

    csv = rig.call('file', 'data.csv')
    assert csv.body == b'a,b\n1,2\n'
    assert csv.headers['content-disposition'] == "attachment; filename*=UTF-8''data.csv"
    assert csv.headers['x-content-type-options'] == 'nosniff'
    assert csv.headers['content-security-policy'] == SERVED_POLICY
    assert csv.headers['content-type'].startswith('text/csv')
    # Past the 10 MiB the canvas shows, a download still works.
    assert rig.call('file', 'big.bin').body == big
    assert rig.call('file', '/workspace/plot.png').headers['content-type'] == 'image/png'


@pytest.mark.parametrize('name', ['page.html', 'page.htm', 'page.xhtml', 'pic.svg', 'feed.xml', 'app.js'])
def test_a_document_or_script_is_never_served_as_one(name):
    rig = Rig()
    rig.start()
    rig.put(f'{W}/{name}', b'<script>alert(1)</script>')

    response = rig.call('file', name)

    assert response.headers['content-type'].startswith('text/plain')
    assert response.headers['content-disposition'].startswith('attachment;')
    assert response.headers['content-security-policy'] == SERVED_POLICY


def test_a_hostile_name_is_quoted_in_the_header():
    rig = Rig()
    rig.start()
    rig.put(f'{W}/a"b; cé.txt', b'1')

    response = rig.call('file', 'a"b; cé.txt')

    assert response.headers['content-disposition'] == "attachment; filename*=UTF-8''a%22b%3B%20c%C3%A9.txt"


def test_an_html_file_opens_as_a_document_with_its_policy_first():
    rig = Rig()
    rig.start()
    rig.put(f'{W}/report.html', b'<!doctype html><p>hi</p>')
    rig.put(f'{W}/notes.txt', b'hi')

    response = rig.call('file', 'report.html', as_='html')

    assert json.loads(response.body) == {'document': f'<!doctype html>{HTML_POLICY}<p>hi</p>'}
    assert response.headers['x-content-type-options'] == 'nosniff'
    assert rig.call('file', 'notes.txt', as_='html')[0] == 422
    assert rig.call('file', 'report.html', as_='text')[0] == 422


def test_an_html_document_over_its_limit_is_refused(monkeypatch):
    rig = Rig()
    rig.start()
    rig.put(f'{W}/big.html', b'<p>' + b'x' * 64)
    monkeypatch.setattr(sandbox_router, 'HTML_MAX_BYTES', 16)

    assert rig.call('file', 'big.html', as_='html')[0] == 413


def test_only_a_regular_file_the_sandbox_user_may_read_is_served(monkeypatch):
    rig = Rig()
    rig.start()
    rig.put(f'{W}/sub', None, mode=0o755)
    rig.put(f'{W}/target.txt', b'secret-ish')
    rig.put(f'{W}/lnk', link='target.txt')
    rig.put(f'{W}/passwd', link='/etc/passwd')
    rig.put(f'{W}/fifo', b'', fifo=True)
    rig.put(f'{W}/closed.txt', b'1', mode=0o000)
    rig.put(f'{W}/big.txt', b'0123456789')

    for path in ('', 'sub', 'lnk', 'passwd', 'fifo', 'closed.txt'):
        assert rig.call('file', path)[0] == 422, path
    assert rig.call('file', 'missing.txt') == (404, 'Nothing is at that path')
    monkeypatch.setattr(browse, 'BROWSE_MAX_BYTES', 5)
    status, detail = rig.call('file', 'big.txt')
    assert status == 413 and 'limit' in detail
    assert not any(name == 'get_files' and f'{W}/big.txt' in args['paths'] for name, args in rig.backend.calls)


# Zipping a folder.


def _zip(response) -> zipfile.ZipFile:
    return zipfile.ZipFile(io.BytesIO(response.body))


def test_a_folder_zips_without_links_or_special_files_and_the_zip_is_removed():
    rig = Rig()
    rig.start()
    rig.put(f'{W}/sub', None, mode=0o755)
    rig.put(f'{W}/sub/deep', None, mode=0o755)
    rig.put(f'{W}/sub/deep/f.txt', b'deep')
    rig.put(f'{W}/sub/a.txt', b'a')
    rig.put(f'{W}/sub/lnk', link='/etc/passwd')
    rig.put(f'{W}/sub/fifo', b'', fifo=True)
    rig.put(f'{W}/top.txt', b'top')

    response = rig.call('zip', 'sub')

    assert response.headers['content-type'] == 'application/zip'
    assert response.headers['content-disposition'] == "attachment; filename*=UTF-8''sub.zip"
    assert response.headers['x-content-type-options'] == 'nosniff'
    archive = _zip(response)
    assert sorted(archive.namelist()) == ['a.txt', 'deep/', 'deep/f.txt']
    assert archive.read('deep/f.txt') == b'deep'
    assert not any(path.startswith(browse.ZIP_DIR) for path in rig.files())

    whole = rig.call('zip')
    assert whole.headers['content-disposition'] == "attachment; filename*=UTF-8''workspace.zip"
    names = _zip(whole).namelist()
    assert 'top.txt' in names and 'sub/deep/f.txt' in names
    assert not any(name.startswith('.lllm') for name in names)
    assert not any(path.startswith(browse.ZIP_DIR) for path in rig.files())


def test_a_zip_over_the_cap_is_refused_and_still_removed(monkeypatch):
    rig = Rig()
    rig.start()
    rig.put(f'{W}/noise.bin', os.urandom(4000))
    monkeypatch.setattr(browse, 'BROWSE_MAX_BYTES', 1000)

    status, detail = rig.call('zip')

    assert status == 413 and 'limit' in detail
    assert not any(path.startswith(browse.ZIP_DIR) for path in rig.files())
    assert rig.execs(browse.CLEAN_SCRIPT) == 1


def test_a_link_a_file_the_scratch_folder_and_the_web_image_are_not_zipped():
    rig = Rig()
    rig.start()
    rig.put(f'{W}/real', None, mode=0o755)
    rig.put(f'{W}/to-real', link='real')
    rig.put(f'{W}/file.txt', b'1')

    assert rig.call('zip', 'to-real')[0] == 422
    assert rig.call('zip', 'file.txt')[0] == 422
    assert rig.call('zip', 'missing')[0] == 404
    assert rig.call('zip', '.lllm/zip')[0] == 422

    rig.start(image='web')
    status, detail = rig.call('zip', 'real')
    assert status == 503 and "'web' image" in detail
    assert rig.execs(browse.ZIP_SCRIPT) == 0


# Who may, which workspace, and a busy sandbox.


def test_only_the_owner_or_an_admin_may_browse(monkeypatch):
    rig = Rig()
    rig.start()
    rig.put(f'{W}/a.txt', b'1')

    assert _names(rig.call('tree', user=rig.admin)) == [('a.txt', 'file')]
    for route in ('tree', 'file', 'zip'):
        assert rig.call(route, 'a.txt' if route == 'file' else '', user=rig.other)[0] == 404
    monkeypatch.setattr(chats_model, 'ENABLE_ADMIN_CHAT_ACCESS', False)
    assert rig.call('tree', user=rig.admin)[0] == 404
    for chat_id in (str(uuid.uuid4()), 'temporary:x', 'channel:x', 'not-a-uuid'):
        assert rig.call('tree', chat_id=chat_id)[0] == 404
    # The manager asks too; a refusal there is the same 404.
    rig.lookup.usable_chat = False
    assert rig.call('tree')[0] == 404


def test_a_sub_agents_chat_shows_its_parents_workspace():
    rig = Rig()
    rig.start()
    rig.put(f'{W}/from-parent.txt', b'1')
    child = rig.new_chat({'internal': True, 'type': 'subagent', 'parent_chat_id': rig.chat_id})

    assert _names(rig.call('tree', chat_id=child)) == [('from-parent.txt', 'file')]
    assert rig.call('file', 'from-parent.txt', chat_id=child).body == b'1'
    assert child not in rig.backend.sandboxes
    # Another user reaches neither through it.
    assert rig.call('tree', chat_id=child, user=rig.other)[0] == 404


def test_a_sub_agents_chat_naming_another_users_parent_shows_its_own_workspace():
    rig = Rig()
    theirs = str(uuid.uuid4())
    asyncio.run(Chats.insert_new_chat(theirs, rig.other.id, ChatForm(chat={'title': 'T', 'history': {'messages': {}}})))
    child = rig.new_chat({'internal': True, 'type': 'subagent', 'parent_chat_id': theirs})
    # Not even whether their chat has a workspace: the Files tab shows the child's own, empty one.
    assert asyncio.run(sandbox_router._browse_chat(child, rig.owner)) == child
    assert rig.call('tree', chat_id=child)['entries'] == []


def test_a_viewer_s_lower_cap_refuses_a_large_file_before_reading_it():
    rig = Rig()
    rig.start()
    rig.put(f'{W}/big.bin', b'z' * (2 * 1024 * 1024))
    rig.put(f'{W}/small.txt', b'ok')
    reads = len([1 for name, _ in rig.backend.calls if name == 'get_files'])
    status, detail = rig.call('file', 'big.bin', max_bytes=1024 * 1024)
    assert status == 413 and 'for showing it' in detail
    assert len([1 for name, _ in rig.backend.calls if name == 'get_files']) == reads
    assert rig.call('file', 'small.txt', max_bytes=1024 * 1024).body == b'ok'


def test_a_busy_sandbox_answers_409_after_the_lock_wait(monkeypatch):
    rig = Rig()
    rig.start()
    rig.put(f'{W}/a.txt', b'1')
    monkeypatch.setattr(sandbox_router, 'BROWSE_LOCK_WAIT_S', 0.05)
    request = SimpleNamespace(app=rig.app)

    async def go():
        held = asyncio.Event()
        release = asyncio.Event()

        async def tool_call():
            async with rig.manager.session(rig.chat_id, rig.owner):
                held.set()
                await release.wait()

        task = asyncio.create_task(tool_call())
        await held.wait()
        try:
            await sandbox_router.get_workspace_tree(request, rig.chat_id, path='', user=rig.owner)
        except HTTPException as exc:
            busy = (exc.status_code, exc.detail)
        release.set()
        await task
        after = await sandbox_router.get_workspace_tree(request, rig.chat_id, path='', user=rig.owner)
        return busy, after

    busy, after = asyncio.run(go())

    assert busy == (409, 'The agent is using the workspace. Try again in a moment.')
    assert _names(after) == [('a.txt', 'file')]


def test_no_sandbox_on_the_server_is_503():
    rig = Rig()
    rig.app.state.sandbox = None

    for route in ('tree', 'file', 'zip'):
        assert rig.call(route) == (503, 'The sandbox is not running')


def test_the_lock_wait_does_not_time_a_slow_start(monkeypatch):
    class SlowStart(FakeBackend):
        async def create(self, chat_id, spec):
            await asyncio.sleep(0.2)
            await super().create(chat_id, spec)

    rig = Rig(SlowStart())
    rig.start()
    rig.put(f'{W}/a.txt', b'1')
    rig.now += 3600
    asyncio.run(rig.manager.reap_idle())
    monkeypatch.setattr(sandbox_router, 'BROWSE_LOCK_WAIT_S', 0.05)

    assert _names(rig.call('tree')) == [('a.txt', 'file')]


def test_the_routes_and_their_query_parameters_through_the_app():
    rig = Rig()
    rig.start()
    rig.put(f'{W}/sub', None, mode=0o755)
    rig.put(f'{W}/sub/report.html', b'<p>hi</p>')
    rig.app.include_router(sandbox_router.router, prefix='/api/v1/sandbox')
    rig.app.dependency_overrides[get_verified_user] = lambda: rig.owner
    client = TestClient(rig.app)
    base = f'/api/v1/sandbox/chats/{rig.chat_id}'

    tree = client.get(f'{base}/tree', params={'path': 'sub'})
    page = client.get(f'{base}/file', params={'path': '/workspace/sub/report.html', 'as': 'html'})
    raw = client.get(f'{base}/file', params={'path': 'sub/report.html'})
    archive = client.get(f'{base}/zip', params={'path': 'sub'})
    outside = client.get(f'{base}/tree', params={'path': '../etc'})

    assert tree.status_code == 200 and _names(tree.json()) == [('report.html', 'file')]
    assert page.json() == {'document': f'{HTML_POLICY}<p>hi</p>'}
    assert raw.content == b'<p>hi</p>' and raw.headers['content-type'].startswith('text/plain')
    assert zipfile.ZipFile(io.BytesIO(archive.content)).namelist() == ['report.html']
    assert outside.status_code == 422
