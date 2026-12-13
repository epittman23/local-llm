"""The Agents tab's backend (docs/plans/chat-visibility.md, Phase 3): listing a chat's sub-agents, writing to a
running one, and continuing one after it ends."""

import asyncio
from types import SimpleNamespace

import pytest
from fastapi import HTTPException

from local_llm.routers import chats as chats_router
from local_llm.tools import builtin
from local_llm.utils import middleware, subagent_inbox, subagents
from local_llm.utils.misc import OWNER_MESSAGE_TYPE, convert_output_to_messages


class FakeRedis:
    """Just the commands the inbox uses; `eval` runs the push-if-open script's logic."""

    def __init__(self):
        self.values, self.lists = {}, {}

    async def set(self, key, value, ex=None):
        self.values[key] = value

    async def get(self, key):
        return self.values.get(key)

    async def delete(self, *keys):
        for key in keys:
            self.values.pop(key, None)
            self.lists.pop(key, None)

    async def llen(self, key):
        return len(self.lists.get(key, []))

    async def lpop(self, key, count):
        items = self.lists.get(key, [])
        taken, self.lists[key] = items[:count], items[count:]
        return taken or None

    async def eval(self, script, numkeys, open_key, queue_key, message, ttl):
        assert script == subagent_inbox._PUSH_IF_OPEN
        if open_key not in self.values:
            return 0
        self.lists.setdefault(queue_key, []).append(message)
        return 1


def run(coro):
    return asyncio.run(coro)


# --- the inbox ------------------------------------------------------------------------------------------


def test_a_message_is_queued_only_while_the_inbox_is_open():
    redis = FakeRedis()
    assert run(subagent_inbox.push_message(redis, 'c1', 'too early', 'u1')) is False
    run(subagent_inbox.open_inbox(redis, 'c1'))
    assert run(subagent_inbox.push_message(redis, 'c1', 'Use the 2024 file', 'u1')) is True
    items = run(subagent_inbox.drain_messages(redis, 'c1'))
    assert [(i['type'], i['text']) for i in items] == [(OWNER_MESSAGE_TYPE, 'Use the 2024 file')]
    assert run(subagent_inbox.drain_messages(redis, 'c1')) == []


def test_closing_reports_a_message_that_arrived_and_reopens_to_take_it():
    redis = FakeRedis()
    run(subagent_inbox.open_inbox(redis, 'c1'))
    assert run(subagent_inbox.close_inbox(redis, 'c1')) is False
    # Closed: refused.
    assert run(subagent_inbox.push_message(redis, 'c1', 'late', 'u1')) is False
    run(subagent_inbox.open_inbox(redis, 'c1'))
    run(subagent_inbox.push_message(redis, 'c1', 'one more thing', 'u1'))
    assert run(subagent_inbox.close_inbox(redis, 'c1')) is True
    assert run(subagent_inbox.push_message(redis, 'c1', 'and another', 'u1')) is True
    run(subagent_inbox.shut_inbox(redis, 'c1'))
    assert run(subagent_inbox.push_message(redis, 'c1', 'after a failed request', 'u1')) is False
    run(subagent_inbox.mark_running(redis, 'c1'))
    run(subagent_inbox.discard_inbox(redis, 'c1'))
    assert run(subagent_inbox.is_running(redis, 'c1')) is False
    assert run(subagent_inbox.push_message(redis, 'c1', 'after the end', 'u1')) is False
    assert run(redis.llen('subagent:inbox:c1')) == 0


# --- the reply ------------------------------------------------------------------------------------------


def test_an_owner_message_is_a_user_message_where_it_arrived():
    output = [
        {'type': 'function_call', 'call_id': 'k1', 'name': 'bash', 'arguments': '{}', 'status': 'completed'},
        {'type': 'function_call_output', 'call_id': 'k1', 'output': [{'type': 'input_text', 'text': 'ok'}]},
        {'type': OWNER_MESSAGE_TYPE, 'text': 'Use the 2024 file'},
    ]
    messages = convert_output_to_messages(output)
    assert [m['role'] for m in messages] == ['assistant', 'tool', 'user']
    assert messages[-1]['content'].endswith('Use the 2024 file')


class _Reply:
    """Just what the inbox methods and _continuation_form_data read."""

    def __init__(self, redis, inbox='c1', chat_id='c1'):
        self.request = SimpleNamespace(
            app=SimpleNamespace(state=SimpleNamespace(redis=redis)),
            state=SimpleNamespace(subagent_inbox=inbox),
        )
        self.metadata = {'chat_id': chat_id}
        self.form_data = {'messages': [{'role': 'user', 'content': 'Find the totals'}]}
        self.model, self.model_id = {}, 'm'
        self.output, self.prior_output = [], []
        self.replayed_items, self.last_response_id = 0, None
        self.events, self.saved = [], 0

        async def emit(event):
            self.events.append(event)

        self.event_emitter = emit

    def full_output(self):
        return self.prior_output + self.output

    async def _save_steps(self):
        self.saved += 1

    _subagent_inbox = middleware._StreamingReply._subagent_inbox
    _trim_empty_trailing_message = staticmethod(middleware._StreamingReply._trim_empty_trailing_message)
    _take_owner_messages = middleware._StreamingReply._take_owner_messages
    _owner_messages_waiting = middleware._StreamingReply._owner_messages_waiting
    _continuation_form_data = middleware._StreamingReply._continuation_form_data


def test_a_steer_message_reaches_the_next_request_and_every_one_after():
    redis = FakeRedis()
    run(subagent_inbox.open_inbox(redis, 'c1'))
    run(subagent_inbox.push_message(redis, 'c1', 'Use the 2024 file', 'u1'))
    reply = _Reply(redis)
    run(reply._take_owner_messages())
    assert reply.saved == 1 and reply.events[-1]['data']['output'][-1]['type'] == OWNER_MESSAGE_TYPE
    first = reply._continuation_form_data()['messages']
    assert first[-1]['role'] == 'user' and first[-1]['content'].endswith('Use the 2024 file')
    # The next round adds steps after it; the message is still there.
    reply.output.append({'type': 'message', 'content': [{'type': 'output_text', 'text': 'Switching to 2024.'}]})
    second = reply._continuation_form_data()['messages']
    assert any(m['role'] == 'user' and 'Use the 2024 file' in str(m['content']) for m in second)
    assert second[-1]['role'] == 'assistant'


def test_a_message_sent_as_the_reply_ends_keeps_it_going():
    redis = FakeRedis()
    run(subagent_inbox.open_inbox(redis, 'c1'))
    reply = _Reply(redis)
    assert run(reply._owner_messages_waiting()) is False
    run(subagent_inbox.open_inbox(redis, 'c1'))
    run(subagent_inbox.push_message(redis, 'c1', 'Also plot it', 'u1'))
    assert run(reply._owner_messages_waiting()) is True


def test_only_a_sub_agents_own_run_reads_an_inbox():
    redis = FakeRedis()
    run(subagent_inbox.open_inbox(redis, 'c1'))
    run(subagent_inbox.push_message(redis, 'c1', 'hello', 'u1'))
    # Another chat's reply (or one with no inbox) never takes it.
    for reply in (_Reply(redis, inbox=None), _Reply(redis, inbox='c1', chat_id='c2')):
        run(reply._take_owner_messages())
        assert reply.output == [] and run(reply._owner_messages_waiting()) is False
    assert run(redis.llen('subagent:inbox:c1')) == 1


# --- the endpoints --------------------------------------------------------------------------------------


def _chat(chat_id='s1', user_id='owner', meta=None, title='Sub-agent: Sum the sales', created=100, updated=160):
    return SimpleNamespace(
        id=chat_id,
        user_id=user_id,
        title=title,
        created_at=created,
        updated_at=updated,
        chat={'history': {'currentId': 'a1'}},
        meta={'internal': True, 'type': 'subagent', 'parent_chat_id': 'p1', 'mode': 'background'}
        if meta is None
        else meta,
    )


def _request(redis):
    return SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(redis=redis)))


@pytest.fixture
def chats(monkeypatch):
    state = {'owner': 'owner', 'chat': _chat(), 'running': set(), 'messages': {}, 'streams': {}}

    async def is_chat_owner(chat_id, user_id):
        return user_id == state['owner']

    async def get_subagent_chats_by_parent_id(parent, user_id):
        return [state['chat']]

    async def get_chat_by_id(chat_id):
        return state['chat'] if state['chat'] and state['chat'].id == chat_id else None

    async def get_message(chat_id, message_id):
        return state['messages'].get((chat_id, message_id))

    async def has_active_tasks(redis, chat_id):
        return chat_id in state['running']

    async def streams(redis, chat_id):
        return state['streams'].get(chat_id, [])

    monkeypatch.setattr(chats_router.Chats, 'is_chat_owner', is_chat_owner)
    monkeypatch.setattr(chats_router.Chats, 'get_subagent_chats_by_parent_id', get_subagent_chats_by_parent_id)
    monkeypatch.setattr(chats_router.Chats, 'get_chat_by_id', get_chat_by_id)
    monkeypatch.setattr(chats_router.Chats, 'get_message_by_id_and_message_id', get_message)
    monkeypatch.setattr(chats_router, 'has_active_tasks', has_active_tasks)
    monkeypatch.setattr(chats_router, 'get_response_streams_by_chat_id', streams)
    return state


def test_a_sub_agent_stopped_from_the_list_shows_as_cancelled(chats):
    """The per-message table has no `stopped`: the row reads it from the chat's history, which a stop writes."""
    chats['chat'].chat = {'history': {'currentId': 'a1', 'messages': {'a1': {'done': True, 'stopped': True}}}}
    chats['messages'][('s1', 'a1')] = {'done': True, 'output': []}
    (row,) = run(chats_router.get_chat_subagents('p1', _request(FakeRedis()), user=SimpleNamespace(id='owner')))
    assert row['state'] == 'cancelled'

    # A message that carries its own mark keeps it; a history with no messages changes nothing.
    chats['messages'][('s1', 'a1')] = {'done': True, 'stopped': False, 'output': []}
    (row,) = run(chats_router.get_chat_subagents('p1', _request(FakeRedis()), user=SimpleNamespace(id='owner')))
    assert row['state'] == 'done'
    chats['messages'][('s1', 'a1')] = {'done': True, 'output': []}
    chats['chat'].chat = {'history': {'currentId': 'a1'}}
    (row,) = run(chats_router.get_chat_subagents('p1', _request(FakeRedis()), user=SimpleNamespace(id='owner')))
    assert row['state'] == 'done'

    # A reply that ran to its end has no mark, or a false one: still done.
    chats['chat'].chat = {'history': {'currentId': 'a1', 'messages': {'a1': {'done': True, 'stopped': False}}}}
    (row,) = run(chats_router.get_chat_subagents('p1', _request(FakeRedis()), user=SimpleNamespace(id='owner')))
    assert row['state'] == 'done'


def test_the_list_shows_a_finished_sub_agent(chats):
    chats['messages'][('s1', 'a1')] = {
        'done': True,
        'output': [{'type': 'message', 'id': 'o1'}],
        'context': {'used': 900, 'window': 8192},
    }
    rows = run(chats_router.get_chat_subagents('p1', _request(FakeRedis()), user=SimpleNamespace(id='owner')))
    assert rows == [
        {
            'id': 's1',
            'title': 'Sub-agent: Sum the sales',
            'task': 'Sum the sales',
            'mode': 'background',
            'state': 'done',
            'started_at': 100,
            'duration': 60,
            'context': {'used': 900, 'window': 8192},
            'last_step': {'type': 'message', 'id': 'o1'},
        }
    ]


def test_a_running_sub_agent_shows_its_live_step_and_latest_reading(chats):
    redis = FakeRedis()
    _running(redis, chats)
    chats['messages'][('s1', 'a1')] = {'done': False, 'output': []}
    chats['streams']['s1'] = [{'message_id': 'a1', 'output': [{'type': 'function_call', 'name': 'bash'}]}]
    run(subagent_inbox.store_context(redis, 's1', {'used': 3000, 'window': 8192}))
    (row,) = run(chats_router.get_chat_subagents('p1', _request(redis), user=SimpleNamespace(id='owner')))
    assert row['state'] == 'running' and row['duration'] >= 0
    assert row['last_step'] == {'type': 'function_call', 'name': 'bash'}
    assert row['context'] == {'used': 3000, 'window': 8192}


@pytest.mark.parametrize(
    ('message', 'state'),
    [
        ({'done': True, 'error': {'content': 'Sub-agent cancelled.'}}, 'cancelled'),
        ({'done': True, 'error': {'content': 'boom'}}, 'failed'),
        ({'done': True, 'stopped': True}, 'cancelled'),
        ({'done': False}, 'failed'),
        (None, 'failed'),
    ],
)
def test_a_sub_agents_state(message, state):
    assert chats_router._subagent_state(False, message) == state


def test_only_the_owner_sees_the_list_an_admin_included(chats):
    admin = SimpleNamespace(id='admin', role='admin')
    with pytest.raises(HTTPException) as e:
        run(chats_router.get_chat_subagents('p1', _request(FakeRedis()), user=admin))
    assert e.value.status_code == 404


def _send(redis, user_id, content='Use the 2024 file', chat_id='s1'):
    form = chats_router.SubagentMessageForm(content=content)
    return run(chats_router.send_subagent_message(chat_id, form, _request(redis), user=SimpleNamespace(id=user_id)))


def _running(redis, chats, chat_id='s1'):
    chats['running'].add(chat_id)
    run(subagent_inbox.mark_running(redis, chat_id))
    run(subagent_inbox.open_inbox(redis, chat_id))


def test_the_owner_writes_to_a_running_sub_agent(chats):
    redis = FakeRedis()
    _running(redis, chats)
    assert _send(redis, 'owner') == {'queued': True}
    assert [i['text'] for i in run(subagent_inbox.drain_messages(redis, 's1'))] == ['Use the 2024 file']


def test_a_finished_sub_agent_refuses_the_queue(chats):
    with pytest.raises(HTTPException) as e:
        _send(FakeRedis(), 'owner')
    assert e.value.status_code == 409 and 'as usual' in e.value.detail


def test_a_background_sub_agent_waking_its_parent_has_finished(chats):
    # Its chat task goes on after its run (to wake the parent): the run's own marker says it has ended.
    redis = FakeRedis()
    chats['running'].add('s1')
    chats['messages'][('s1', 'a1')] = {'done': True, 'output': []}
    (row,) = run(chats_router.get_chat_subagents('p1', _request(redis), user=SimpleNamespace(id='owner')))
    assert row['state'] == 'done'
    with pytest.raises(HTTPException) as e:
        _send(redis, 'owner')
    assert e.value.status_code == 409


def test_an_inbox_left_open_by_a_run_that_died_takes_nothing(chats):
    redis = FakeRedis()
    run(subagent_inbox.mark_running(redis, 's1'))
    run(subagent_inbox.open_inbox(redis, 's1'))
    with pytest.raises(HTTPException) as e:
        _send(redis, 'owner')
    assert e.value.status_code == 409
    assert run(redis.llen('subagent:inbox:s1')) == 0


@pytest.mark.parametrize(
    ('user_id', 'chat'),
    [
        ('admin', _chat()),
        ('owner', _chat(meta={'internal': True, 'type': 'timer', 'parent_chat_id': 'p1'})),
        ('owner', _chat(meta={})),
        ('owner', None),
    ],
)
def test_nobody_else_and_no_other_chat_takes_a_steer_message(chats, user_id, chat):
    chats['chat'] = chat
    redis = FakeRedis()
    _running(redis, chats)
    with pytest.raises(HTTPException) as e:
        _send(redis, user_id)
    assert e.value.status_code == 404
    assert run(redis.llen('subagent:inbox:s1')) == 0


def test_an_empty_message_is_refused(chats):
    redis = FakeRedis()
    _running(redis, chats)
    with pytest.raises(HTTPException) as e:
        _send(redis, 'owner', content='   ')
    assert e.value.status_code == 422


# --- continuing one after it ends -----------------------------------------------------------------------


@pytest.mark.parametrize(
    ('chat', 'user_id', 'sandbox'),
    [
        (_chat(), 'owner', 'p1'),
        (_chat(), 'admin', None),
        (_chat(meta={}), 'owner', None),
        (None, 'owner', None),
    ],
)
def test_a_message_in_a_finished_sub_agents_chat_uses_its_parents_sandbox(monkeypatch, chat, user_id, sandbox):
    async def get_chat_by_id(chat_id):
        return chat

    monkeypatch.setattr(builtin.Chats, 'get_chat_by_id', get_chat_by_id)
    request = SimpleNamespace(state=SimpleNamespace())
    run(builtin.adopt_parent_sandbox(request, 's1', {'id': user_id}))
    assert getattr(request.state, 'sandbox_chat_id', None) == sandbox


def test_the_parent_sandbox_is_looked_up_once_and_never_over_a_sub_agents_own(monkeypatch):
    looked: list[str] = []

    async def get_chat_by_id(chat_id):
        looked.append(chat_id)
        return _chat()

    monkeypatch.setattr(builtin.Chats, 'get_chat_by_id', get_chat_by_id)
    request = SimpleNamespace(state=SimpleNamespace())
    run(builtin.adopt_parent_sandbox(request, 's1', {'id': 'owner'}))
    run(builtin.adopt_parent_sandbox(request, 's1', {'id': 'owner'}))
    assert looked == ['s1'] and request.state.sandbox_chat_id == 'p1'
    # A running sub-agent's own request already names its parent's sandbox: nothing to look up.
    running = SimpleNamespace(state=SimpleNamespace(sandbox_chat_id='p0'))
    run(builtin.adopt_parent_sandbox(running, 's1', {'id': 'owner'}))
    assert looked == ['s1'] and running.state.sandbox_chat_id == 'p0'


# --- stopping a sub-agent from the Agents tab -------------------------------------------------------------


def _sub_agent_run(monkeypatch, handler):
    """A sub-agent run whose completion is `handler(request)`, and the messages it writes to its chat."""
    written = []

    async def upsert(chat_id, message_id, data):
        written.append(data)

    async def nothing(*args, **kwargs):
        return None

    async def completion(request, form_data, user=None):
        await handler(request)

    monkeypatch.setattr(subagents.Chats, 'upsert_message_to_chat_by_id_and_message_id', upsert)
    for name in ('mark_running', 'open_inbox', 'discard_inbox', 'notify_parent'):
        monkeypatch.setattr(subagents, name, nothing)
    monkeypatch.setattr(subagents, '_build_request', lambda source, user_id, *, internal: _child_request())
    app = SimpleNamespace(state=SimpleNamespace(redis=None, CHAT_COMPLETION_HANDLER=completion))
    sub_agent = subagents._SubagentRun(
        task='t', context='', background=False, run={'model_id': 'm1'}, limits=(1, 1, 3, None), config={},
        request=SimpleNamespace(app=app, state=SimpleNamespace()), user_data={}, parent_chat_id='p1',
        parent_message_id='m0',
    )  # fmt: skip
    sub_agent.user = SimpleNamespace(id='owner')
    sub_agent.chat_id, sub_agent.assistant_message_id = 's1', 'a1'
    sub_agent.prompt, sub_agent.user_message = 't', {}
    return sub_agent, written


def _child_request():
    return SimpleNamespace(state=SimpleNamespace())


def test_a_sub_agent_stopped_while_replying_is_left_stopped_not_failed(monkeypatch):
    """The reply saved itself as stopped, as in any chat: no "Sub-agent cancelled." error on top of it."""

    async def stopped_reply(request):
        request.state.reply_ended_by_stop = True
        raise asyncio.CancelledError

    sub_agent, written = _sub_agent_run(monkeypatch, stopped_reply)
    with pytest.raises(asyncio.CancelledError):
        run(sub_agent.run_reserved())
    assert written == []


def test_a_sub_agent_stopped_before_its_reply_began_records_the_cancel(monkeypatch):
    async def never_started(request):
        raise asyncio.CancelledError

    sub_agent, written = _sub_agent_run(monkeypatch, never_started)
    with pytest.raises(asyncio.CancelledError):
        run(sub_agent.run_reserved())
    assert written == [{'done': True, 'error': {'content': 'Sub-agent cancelled.'}}]
