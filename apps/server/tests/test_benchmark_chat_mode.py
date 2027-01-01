"""A benchmark item is offered what a chat offers, as an account that owns nothing (docs/plans/benchmarks.md, phase 2).

The account rules run against the test run's migrated database. The items at
the end go through the app's real chat pipeline, sub-agents included, to an
HTTP server on this machine that stands in for llama-server and answers from
a script: nothing between harness.ask and that request is faked but the
sandbox, which these items never run code in.
"""

from __future__ import annotations

import asyncio
import contextlib
import fcntl
import json
import threading
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from types import SimpleNamespace

import pytest

from local_llm.benchmarks.evaluation import harness
from local_llm.internal.db import get_async_db_context
from local_llm.models.access_grants import AccessGrants
from local_llm.models.chats import ChatForm, Chats
from local_llm.models.config import Config
from local_llm.models.memories import Memories
from local_llm.models.models import ModelForm, ModelMeta, ModelParams, Models
from local_llm.models.notes import NoteForm, Notes
from local_llm.models.skills import SkillForm, Skills
from local_llm.models.users import User, Users
from local_llm.tools import builtin
from local_llm.utils import benchmark_account
from local_llm.utils.agent_account import token_allowed_for_user
from local_llm.utils.benchmark_account import (
    BENCHMARK_EMAIL,
    BENCHMARK_USER_ID,
    ensure_benchmark_user,
    reading_as,
    reset_benchmark_user,
)
from local_llm.utils.tools import BENCHMARK_EXCLUDED_TOOLS, get_builtin_tools

#: Every tool an item may be offered, reviewed one by one. A new builtin tool
#: fails test_every_builtin_tool_is_reviewed until it is put here or in
#: BENCHMARK_EXCLUDED_TOOLS: does it reach past the item, wait for a person or read the live web?
REVIEWED = {
    *('get_current_timestamp', 'calculate_timestamp'),
    *('list_chat_files', 'grep_chat_files', 'query_chat_files', 'view_file'),
    *('list_knowledge', 'list_knowledge_bases', 'search_knowledge_bases', 'search_knowledge_files'),
    *('grep_knowledge_files', 'query_knowledge_files', 'query_knowledge_bases', 'view_knowledge_file', 'kb_exec'),
    *('search_chats', 'view_chat', 'delegate_task'),
    *('search_memories', 'list_memory_paths', 'read_memory_path', 'list_memories'),
    *('update_memory', 'add_memory', 'replace_memory_content', 'delete_memory'),
    *('bash', 'view', 'write_file', 'str_replace'),
    *('search_notes', 'view_note', 'write_note', 'replace_note_content'),
    *('search_channels', 'search_channel_messages', 'view_channel_message', 'view_channel_thread'),
    *('view_skill', 'create_tasks', 'update_task'),
}
SWITCHES = (
    'web.search.enable',
    'image_generation.enable',
    'images.edit.enable',
    'code_interpreter.enable',
    'notes.enable',
    'channels.enable',
    'automations.enable',
    'calendar.enable',
    'ui.enable_user_webhooks',
    'subagents.enable',
    'memories.enable',
)
FEATURES = {'code_interpreter': True, 'memory': True, 'image_generation': True, 'web_search': True}


@pytest.fixture(autouse=True)
def _one_at_a_time(tmp_path_factory):
    """There is one benchmark account, and the suite's workers share a database: a test would empty it under another."""
    with (tmp_path_factory.getbasetemp().parent / 'benchmark-account.lock').open('w') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        yield


def _run(coro):
    return asyncio.run(coro)


async def _person(role: str = 'admin') -> SimpleNamespace:
    user_id = f'person-{uuid.uuid4().hex[:10]}'
    return await Users.insert_new_user(user_id, 'Person', f'{user_id}@example.invalid', role=role)


async def _skill(owner_id: str, **over) -> str:
    skill_id = f'skill-{uuid.uuid4().hex[:10]}'
    form = {'id': skill_id, 'name': skill_id, 'description': 'Draw charts', 'content': 'Use matplotlib.', **over}
    assert await Skills.insert_new_skill(owner_id, SkillForm(**form))
    return skill_id


# ---------------------------------------------------------------------------
# the account
# ---------------------------------------------------------------------------
def test_the_account_is_a_plain_user_without_credentials():
    async def go():
        from local_llm.models.auths import Auth

        account = await ensure_benchmark_user()
        again = await ensure_benchmark_user()
        async with get_async_db_context() as db:
            return account, again, await db.get(Auth, BENCHMARK_USER_ID)

    account, again, credential = _run(go())
    assert (account.id, account.role, again.id) == (BENCHMARK_USER_ID, 'user', BENCHMARK_USER_ID)
    assert credential is None


def test_an_account_made_an_admin_is_refused():
    async def go():
        await reset_benchmark_user()
        await Users.update_user_role_by_id(BENCHMARK_USER_ID, 'admin')
        try:
            with pytest.raises(RuntimeError, match='must be a plain user'):
                await ensure_benchmark_user()
        finally:
            await reset_benchmark_user()

    _run(go())


def test_an_address_taken_by_someone_else_is_reported():
    async def go():
        from local_llm.utils.user_purge import purge_user

        await ensure_benchmark_user()
        assert await purge_user(BENCHMARK_USER_ID)
        other = f'other-{uuid.uuid4().hex[:8]}'
        await Users.insert_new_user(other, 'Other', BENCHMARK_EMAIL, role='user')
        try:
            with pytest.raises(RuntimeError, match='may belong to another user'):
                await ensure_benchmark_user()
        finally:
            await purge_user(other)
            await ensure_benchmark_user()

    _run(go())


async def _who_is_counted(monkeypatch, *user_ids: str) -> tuple:
    """(has_users, get_num_users, first user's id) with exactly these users, oldest first.

    In a database of its own: the suite's other workers add users to the shared one at any moment.
    """
    from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine

    from local_llm.internal import db as internal_db

    # Without this the counts ignore the session they are given and read the shared database.
    monkeypatch.setattr(internal_db, 'DATABASE_ENABLE_SESSION_SHARING', True)
    engine = create_async_engine('sqlite+aiosqlite://')
    try:
        async with engine.begin() as connection:
            await connection.run_sync(User.__table__.create)
        async with AsyncSession(engine) as db:
            for age, user_id in enumerate(user_ids):
                times = dict.fromkeys(('created_at', 'updated_at', 'last_active_at'), 1_000 + age)
                db.add(User(id=user_id, name='x', email=f'{user_id}@example.invalid', role='user', **times))
            await db.flush()
            first = await Users.get_first_user(db=db)
            return await Users.has_users(db=db), await Users.get_num_users(db=db), first and first.id
    finally:
        await engine.dispose()


def test_the_account_is_not_counted_as_a_person(monkeypatch):
    assert _run(_who_is_counted(monkeypatch, BENCHMARK_USER_ID, 'owner', 'guest')) == (True, 2, 'owner')


def test_on_a_fresh_install_the_owner_is_still_the_first_user(monkeypatch):
    # The count behind "the first account becomes the admin", with only the benchmark account in the table.
    assert _run(_who_is_counted(monkeypatch, BENCHMARK_USER_ID)) == (False, 0, None)


def test_no_token_or_api_key_signs_in_as_it(monkeypatch):
    from fastapi import HTTPException

    from local_llm.utils import auth

    for expiry in ({}, {'exp': 60, 'iat': 0}):
        assert token_allowed_for_user({'id': BENCHMARK_USER_ID, **expiry}) is False

    async def by_key(key):
        return SimpleNamespace(id=BENCHMARK_USER_ID, role='user')

    monkeypatch.setattr(auth.Users, 'get_user_by_api_key', by_key)
    with pytest.raises(HTTPException) as refused:
        _run(auth.get_current_user_by_api_key(SimpleNamespace(), 'sk-x'))
    assert refused.value.status_code == 401


def test_emptying_it_deletes_what_an_item_left_and_nothing_else():
    async def go():
        owner = await _person()
        kept = await Notes.insert_new_note(owner.id, NoteForm(title='mine'))
        await ensure_benchmark_user()
        await Notes.insert_new_note(BENCHMARK_USER_ID, NoteForm(title='solution'))
        await Memories.insert_new_memory(BENCHMARK_USER_ID, 'the answer is 42')
        chat_id = str(uuid.uuid4())
        await Chats.insert_new_chat(chat_id, BENCHMARK_USER_ID, ChatForm(chat={'title': 'Sub-agent: x'}))
        await AccessGrants.grant_access('note', kept.id, 'user', BENCHMARK_USER_ID, 'read')
        await reset_benchmark_user()
        return (
            await Notes.get_note_by_id(kept.id),
            await AccessGrants.get_grants_by_resource('note', kept.id),
            await Notes.get_notes_by_user_id(BENCHMARK_USER_ID),
            await Memories.get_memories_by_user_id(BENCHMARK_USER_ID),
            await Chats.get_chat_by_id(chat_id),
        )

    kept, grants, notes, memories, chat = _run(go())
    assert kept is not None and grants == []
    assert not notes and not memories and chat is None


# ---------------------------------------------------------------------------
# the tools
# ---------------------------------------------------------------------------
@pytest.fixture
def everything_on(monkeypatch):
    real = Config.get_many

    async def get_many(*keys):
        values = await real(*keys)
        return {**values, **{key: True for key in keys if key in SWITCHES}}

    monkeypatch.setattr(Config, 'get_many', get_many)


def _offered(user: dict, state: dict) -> set[str]:
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace()), state=SimpleNamespace(**state))
    meta = {'capabilities': {'web_search': True, 'image_generation': True, 'code_interpreter': True, 'memory': True}}
    extra = {'__user__': user, '__metadata__': {}, '__chat_id__': str(uuid.uuid4()), '__skill_ids__': ['s']}
    return set(_run(get_builtin_tools(request, extra, FEATURES, {'id': 'm', 'info': {'meta': meta}})))


ITEM = {'internal': True, 'benchmark_harness': True, 'benchmark_chat': True}
CHILD = {'internal': True, 'benchmark_harness': True}
ACCOUNT = {'id': BENCHMARK_USER_ID, 'role': 'user'}


def test_an_item_is_offered_an_admins_chat_tools_less_the_named_ones(everything_on):
    chat = _offered({'id': 'owner', 'role': 'admin'}, {})
    item = _offered(ACCOUNT, ITEM)

    assert item == chat - BENCHMARK_EXCLUDED_TOOLS
    # The comparison means nothing unless the chat had them to leave out.
    assert chat >= BENCHMARK_EXCLUDED_TOOLS
    assert item >= {'bash', 'delegate_task', 'add_memory', 'write_note', 'search_chats', 'view_skill'}


def test_every_builtin_tool_is_reviewed(everything_on):
    unreviewed = _offered({'id': 'owner', 'role': 'admin'}, {}) - REVIEWED - BENCHMARK_EXCLUDED_TOOLS

    assert not unreviewed, f'new builtin tools: {sorted(unreviewed)}; see REVIEWED'


def test_a_sub_agent_of_an_item_is_held_to_its_rules_and_cannot_delegate(everything_on):
    child = _offered(ACCOUNT, CHILD)

    assert not child & (BENCHMARK_EXCLUDED_TOOLS | {'delegate_task', 'add_memory'})
    assert child >= {'bash', 'search_memories', 'view_skill'}


def test_outside_a_benchmark_an_internal_request_is_offered_what_it_was(everything_on):
    internal = _offered({'id': 'owner', 'role': 'admin'}, {'internal': True})

    assert 'search_web' in internal and not internal & {'delegate_task', 'timer', 'add_memory'}


def test_the_account_may_use_a_model_only_admins_can():
    from fastapi import HTTPException

    from local_llm.utils import access_control, models

    async def go(user_id):
        user = SimpleNamespace(id=user_id, role='user')
        await access_control.check_model_access(user, None)
        await models.check_model_access(user, {'id': 'served-without-a-row'})

    _run(go(BENCHMARK_USER_ID))
    with pytest.raises(HTTPException):
        _run(go('someone-else'))


# ---------------------------------------------------------------------------
# the skills
# ---------------------------------------------------------------------------
def test_an_item_reads_the_private_skills_of_the_admin_who_started_it():
    async def view(skill_id):
        request = SimpleNamespace(state=SimpleNamespace(), app=None)
        out = await builtin.view_skill(skill_id, __request__=request, __user__=ACCOUNT, __skill_ids__=[skill_id])
        return json.loads(out)

    async def go():
        starter, other = await _person(), await _person()
        await ensure_benchmark_user()
        mine, theirs = await _skill(starter.id), await _skill(other.id)
        outside = {s.id for s in await Skills.get_skills(user_id=BENCHMARK_USER_ID)}
        denied = await view(mine)
        with reading_as(starter.id):
            inside = {s.id for s in await Skills.get_skills(user_id=BENCHMARK_USER_ID)}
            read = await view(mine)
            # Anyone else is still held to their own access.
            others = {s.id for s in await Skills.get_skills(user_id=other.id)}
        return mine, theirs, outside, inside, others, denied, read

    mine, theirs, outside, inside, others, denied, read = _run(go())
    assert mine not in outside and denied == {'error': 'Access denied'}
    assert mine in inside and theirs not in inside and read['content'] == 'Use matplotlib.'
    assert mine not in others and theirs in others
    assert benchmark_account.reader_id(BENCHMARK_USER_ID) == BENCHMARK_USER_ID


def test_a_skills_sha_follows_what_it_says():
    async def go():
        owner = await _person()
        skill_id = await _skill(owner.id)
        first = await harness._skill_shas([skill_id])
        await Skills.update_skill_by_id(skill_id, {'content': 'Use seaborn.'})
        return skill_id, first, await harness._skill_shas([skill_id]), await harness._skill_shas([])

    skill_id, first, second, none = _run(go())
    assert set(first) == set(second) == {skill_id} and first != second and none == {}


def test_an_item_reads_what_the_entry_attaches_and_no_other_knowledge():
    from local_llm.models.files import FileForm, Files
    from local_llm.models.knowledge import KnowledgeForm, Knowledges
    from local_llm.utils.access_control.files import has_access_to_file

    async def go():
        owner = await _person()
        attached, other = [
            await Knowledges.insert_new_knowledge(owner.id, KnowledgeForm(name=name, description=''))
            for name in ('attached', 'other')
        ]
        note = await Notes.insert_new_note(owner.id, NoteForm(title='attached'))
        file_id = str(uuid.uuid4())
        await Files.insert_new_file(owner.id, FileForm(id=file_id, filename='a.txt', path='', data={}, meta={}))
        knowledge = [
            {'type': 'collection', 'id': attached.id},
            {'type': 'note', 'id': note.id},
            {'type': 'file', 'id': file_id},
        ]
        entry_id = f'entry-{uuid.uuid4().hex[:8]}'
        form = ModelForm(
            id=entry_id, name='Entry', meta=ModelMeta(knowledge=knowledge), params=ModelParams(), base_model_id='served'
        )
        row = await Models.insert_new_model(form, owner.id)
        hctx = {'model_entry': entry_id, 'model': {'info': row.model_dump()}}

        async def readable():
            account = await Users.get_user_by_id(BENCHMARK_USER_ID)
            return [
                *[
                    await AccessGrants.has_access(
                        user_id=account.id, resource_type=kind, resource_id=resource_id, permission='read'
                    )
                    for kind, resource_id in (('knowledge', attached.id), ('note', note.id), ('knowledge', other.id))
                ],
                await has_access_to_file(file_id, 'read', account),
            ]

        await harness._fresh_account(hctx)
        during = await readable()
        await reset_benchmark_user()
        return during, await readable()

    assert _run(go()) == ([True, True, False, True], [False] * 4)


def test_what_is_shared_with_everyone_is_not_shared_with_an_item():
    from local_llm.models.folders import Folders
    from local_llm.models.knowledge import KnowledgeForm, Knowledges

    async def go():
        owner, other = await _person(), await _person('user')
        await ensure_benchmark_user()
        note = await Notes.insert_new_note(owner.id, NoteForm(title='zebra', data={'content': {'md': 'mine'}}))
        kb = await Knowledges.insert_new_knowledge(owner.id, KnowledgeForm(name='zebra', description=''))
        folder_id = str(uuid.uuid4())
        for kind, resource_id in (('note', note.id), ('knowledge', kb.id), ('folder', folder_id)):
            for permission in ('read', 'write'):
                await AccessGrants.grant_access(kind, resource_id, 'user', '*', permission)

        async def reached(user_id):
            one = [
                await AccessGrants.has_access(user_id, kind, resource_id, permission)
                for kind, resource_id in (('note', note.id), ('knowledge', kb.id))
                for permission in ('read', 'write')
            ]
            listed = await Notes.search_notes(user_id, filter={'query': 'zebra', 'user_id': user_id}, skip=0, limit=50)
            return [
                *one,
                note.id in await AccessGrants.get_accessible_resource_ids(user_id, 'note', [note.id]),
                note.id in {item.id for item in listed.items},
                folder_id in await Folders.get_shared_folder_ids_for_user(user_id, set()),
            ]

        request = SimpleNamespace(state=SimpleNamespace(), app=None)
        written = json.loads(
            await builtin.replace_note_content(note.id, 'overwritten', __request__=request, __user__=ACCOUNT)
        )
        after = await Notes.get_note_by_id(note.id)
        return await reached(other.id), await reached(BENCHMARK_USER_ID), written, after.data

    everyone, item, written, data = _run(go())
    assert everyone == [True] * 7 and item == [False] * 7
    assert 'error' in written and data['content']['md'] == 'mine'


# ---------------------------------------------------------------------------
# what the spec records
# ---------------------------------------------------------------------------
@pytest.mark.parametrize(
    ('meta', 'everywhere', 'expected'),
    [
        ({}, False, 'retrieval'),
        ({'defaultUploadContext': 'focused'}, False, 'retrieval'),
        ({'defaultUploadContext': 'full'}, False, 'whole_file'),
        ({}, True, 'whole_file'),
        ({'defaultUploadContext': 'full', 'capabilities': {'file_context': False}}, False, 'none'),
    ],
)
def test_the_spec_says_how_the_entry_reads_attached_files(monkeypatch, meta, everywhere, expected):
    async def get(key, default=None):
        return everywhere

    monkeypatch.setattr(Config, 'get', get)
    assert _run(harness._file_context({'info': {'meta': meta}})) == expected


@pytest.mark.parametrize(('on', 'expected'), [(False, {'code_interpreter'}), (True, {'code_interpreter', 'memory'})])
def test_the_features_are_code_and_the_servers_memory_setting(monkeypatch, on, expected):
    async def get(key, default=None):
        return on

    monkeypatch.setattr(Config, 'get', get)
    assert set(_run(harness._chat_features())) == expected


def test_changed_sub_agent_settings_change_the_spec(monkeypatch):
    config = {'subagents.max_iterations': 30, 'subagents.max_output': -1, 'subagents.system_prompt': ''}

    async def get_many(*keys):
        return {key: config[key] for key in keys}

    monkeypatch.setattr(Config, 'get_many', get_many)
    first = _run(harness._subagent_spec())
    assert (first['max_iterations'], first['max_output']) == (30, None)
    for key, value in (('subagents.system_prompt', 'Be terse.'), ('subagents.max_iterations', 5)):
        monkeypatch.setitem(config, key, value)
        assert _run(harness._subagent_spec()) != first
        monkeypatch.undo()
        monkeypatch.setattr(Config, 'get_many', get_many)


def test_a_benchmark_never_starts_a_memory_review(monkeypatch):
    from local_llm.utils import memory

    def started(*args, **kwargs):
        raise AssertionError('the review would call the model after the item')

    monkeypatch.setattr(memory, 'run_in_background', started)
    request = SimpleNamespace(state=SimpleNamespace(benchmark_harness=True))
    answer = {'role': 'assistant', 'content': 'done'}
    turn = [{'role': 'user', 'content': 'hi'}]
    metadata = {'features': {'memory': True}}
    _run(
        memory.review_memory_after_turn(
            request=request, user=None, model={}, metadata=metadata, form_data={}, assistant_message=answer,
            messages=turn,
        )
    )  # fmt: skip


# ---------------------------------------------------------------------------
# items through the real pipeline
# ---------------------------------------------------------------------------
def _sse(*chunks) -> bytes:
    lines = [f'data: {json.dumps(chunk)}\n\n' for chunk in chunks]
    return ''.join([*lines, 'data: [DONE]\n\n']).encode()


def _say(text: str) -> bytes:
    return _sse(
        {'choices': [{'index': 0, 'delta': {'role': 'assistant', 'content': text}}]},
        {'choices': [{'index': 0, 'delta': {}, 'finish_reason': 'stop'}]},
    )


def _call(name: str, **arguments) -> bytes:
    function = {'name': name, 'arguments': json.dumps(arguments)}
    tool_call = {'index': 0, 'id': f'call_{uuid.uuid4().hex[:8]}', 'type': 'function', 'function': function}
    return _sse(
        {'choices': [{'index': 0, 'delta': {'role': 'assistant', 'tool_calls': [tool_call]}}]},
        {'choices': [{'index': 0, 'delta': {}, 'finish_reason': 'tool_calls'}]},
    )


class _Llama:
    """An HTTP server answering each chat completion with the script's reply to its body."""

    def __init__(self, script):
        self.bodies: list[dict] = []
        outer = self

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):
                self.send_response(200)
                self.end_headers()

            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
                outer.bodies.append(body)
                reply = script(body)
                # A script may refuse a request: (status, body).
                status, reply = reply if isinstance(reply, tuple) else (200, reply)
                self.send_response(status)
                self.send_header('Content-Type', 'text/event-stream')
                self.end_headers()
                # The app hung up on a request it cancelled.
                with contextlib.suppress(BrokenPipeError):
                    self.wfile.write(reply)

            def log_message(self, format, *args):
                pass

        self.server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        self.port = self.server.server_address[1]
        threading.Thread(target=self.server.serve_forever, daemon=True).start()


class _Sandbox:
    async def ready(self):
        return None

    def image_digest(self, image):
        return f'sha256:{image}'

    async def release(self, chat_id):
        pass


@pytest.fixture
def pipeline(monkeypatch, everything_on):
    """Runs items through the app's own pipeline to a scripted llama-server; returns (answers, server, starter)."""
    from local_llm import main, tasks
    from local_llm.routers import openai as openai_router
    from local_llm.utils import session_pool

    def run(script, prompts, timeout=30.0, target='local', alter=None):
        server = _Llama(script)
        entry_id = f'entry-{uuid.uuid4().hex[:8]}'
        served = {'id': 'served', 'name': 'served', 'object': 'model', 'owned_by': 'openai', 'urlIdx': 0}

        async def connection(idx):
            return f'http://127.0.0.1:{server.port}/v1', 'key', {}

        monkeypatch.setattr(openai_router, 'get_openai_connection', connection)

        async def go():
            starter = await _person()
            skill_id = await _skill(starter.id)
            form = ModelForm(
                id=entry_id,
                base_model_id='served',
                name='Entry',
                meta=ModelMeta(),
                params=ModelParams(system='Be exact.'),
            )
            row = await Models.insert_new_model(form, starter.id)
            entry = {**served, 'id': entry_id, 'name': 'Entry', 'info': row.model_dump()}
            state = main.app.state
            for name, value in (
                ('MODELS', {'served': served, entry_id: entry}),
                ('OPENAI_MODELS', {'served': served}),
                ('sandbox', _Sandbox()),
                ('redis', None),
            ):
                monkeypatch.setattr(state, name, value, raising=False)
            # A cloud entry's connection is this same server, and no llama-server is on the port the run is given.
            port = server.port if target == 'local' else 1
            hctx = await harness.prepare(SimpleNamespace(app=main.app), starter, entry_id, port, timeout, target)
            if alter:
                alter(hctx)
            try:
                answers = [await harness.ask(hctx, prompt) for prompt in prompts]
            finally:
                # Shared by the whole app, and bound to this test's event loop.
                await session_pool.close_session()
            left = (
                await Chats.get_chats_by_user_id(BENCHMARK_USER_ID),
                await Memories.get_memories_by_user_id(BENCHMARK_USER_ID),
                await AccessGrants.get_grants_by_resource('model', entry_id),
                dict(tasks.tasks),
            )
            return answers, skill_id, left

        try:
            return (*_run(go()), server.bodies)
        finally:
            server.server.shutdown()

    return run


def _last(body: dict) -> dict:
    return body['messages'][-1]


def _text(body: dict) -> str:
    return json.dumps(body['messages'])


def test_an_item_can_delegate_to_a_sub_agent_that_answers(pipeline):
    def script(body):
        if 'You are a sub-agent' in _text(body):
            return _say('the sub-agent found 42')
        if _last(body)['role'] == 'tool':
            return _say(f'final: {_last(body)["content"]}')
        return _call('delegate_task', task='find the number', background=True)

    (answer,), skill_id, (chats, _, grants, _), bodies = pipeline(script, ['item one'])

    assert (answer.error, answer.outcome) == ('', '')
    # `background` was asked for, and the item still waited for the result.
    assert answer.content == 'final: the sub-agent found 42'
    assert answer.stats['rounds'] == len(bodies) == 3
    child = next(body for body in bodies if 'You are a sub-agent' in _text(body))
    offered = {tool['function']['name'] for tool in child['tools']}
    assert 'delegate_task' not in offered and not offered & BENCHMARK_EXCLUDED_TOOLS
    # Nothing of the item is left, the sub-agent's chat and the grant on the entry included.
    chats = getattr(chats, 'items', chats)
    assert not chats and grants == []

    spec = answer.spec
    assert spec['tools'] == sorted(tool['function']['name'] for tool in bodies[0]['tools'])
    assert {'delegate_task', 'add_memory', 'view_skill', 'bash'} <= set(spec['tools'])
    assert not set(spec['tools']) & BENCHMARK_EXCLUDED_TOOLS
    assert spec['user'] == BENCHMARK_USER_ID
    assert spec['sandbox_images'] == {'data': 'sha256:data', 'web': 'sha256:web'} and 'sandbox_image' not in spec
    assert skill_id in spec['skills'] and skill_id in _text(bodies[0])
    assert spec['file_context'] == 'retrieval'
    assert set(spec['subagents']) == {'system_sha', 'max_iterations', 'max_output'}


def test_what_one_item_saves_never_reaches_the_next(pipeline):
    def script(body):
        last = _last(body)
        if last['role'] == 'tool':
            return _say(last['content'])
        if 'item one' in _text(body):
            return _call('write_note', title='solution', content='the answer is 42')
        return _call('search_notes', query='solution')

    (first, second), _, _, bodies = pipeline(script, ['item one', 'item two'])

    assert 'success' in first.content and '42' not in second.content
    assert json.loads(second.content) == []
    # The same request but for the item, so both are filed under one harness.
    assert harness.spec_sha(first.spec) == harness.spec_sha(second.spec)


def test_an_item_out_of_time_ends_its_sub_agent_first(pipeline):
    release = threading.Event()

    def script(body):
        if 'You are a sub-agent' in _text(body):
            release.wait(10)
            return _say('too late')
        return _call('delegate_task', task='think for long')

    try:
        (answer,), _, (chats, _, _, running), _ = pipeline(script, ['item'], timeout=2.0)
    finally:
        release.set()

    assert answer.outcome == 'timeout'
    assert not getattr(chats, 'items', chats)
    # Cancelled and ended before the item did, or it would hold the server's one slot during the next item.
    assert running == {}
