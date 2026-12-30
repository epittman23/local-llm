"""Which devices are told about a reply, what they are told, and when a device is forgotten.

Against the test run's migrated SQLite database; nothing is sent.

Run from apps/server:

    python -m pytest tests/test_push_notifications.py
"""

from __future__ import annotations

import asyncio
import os
import uuid
from types import SimpleNamespace

import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy.exc import IntegrityError

from local_llm import main
from local_llm.models.push_subscriptions import MAX_DEVICES_PER_USER, PushSubscriptionModel, PushSubscriptions
from local_llm.routers import push
from local_llm.socket import main as socket_main
from local_llm.utils import auth, middleware, push_notifications, web_push
from local_llm.utils.auth import get_verified_user

NOW = 1_000_000.0
_point = ec.generate_private_key(ec.SECP256R1()).public_key()
# A device's keys as a browser gives them, new for each run.
KEYS = {
    'p256dh': web_push.b64url_encode(
        _point.public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)
    ),
    'auth': web_push.b64url_encode(os.urandom(16)),
}


def _device(id='phone', user_id='u1'):
    return PushSubscriptionModel(
        id=id, user_id=user_id, endpoint=f'https://web.push.apple.com/{id}', label=id, origin='', created_at=1, **KEYS
    )


def _page(*, visible=True, age=0.0, idle=0.0, device=None):
    return {'visible': visible, 'at': NOW - age, 'used_at': NOW - age - idle, 'device': device}


def _told(pages, asked_from='asker', devices=('phone', 'tablet')):
    chosen = push_notifications.devices_to_tell([_device(d) for d in devices], pages, asked_from, NOW)
    return [device.id for device in chosen]


def test_nobody_is_told_while_the_page_that_asked_is_in_use():
    assert _told({'asker': _page(idle=30)}) == []


@pytest.mark.parametrize(
    'asker',
    [
        _page(visible=False),
        _page(idle=push_notifications.IN_USE_SECONDS + 1),
        # Frozen before its "hidden" report left: the last one said visible, a while ago.
        _page(age=push_notifications.ON_SCREEN_SECONDS + 1),
    ],
    ids=['hidden', 'left open', 'frozen'],
)
def test_everyone_is_told_when_the_page_that_asked_is_away(asker):
    assert _told({'asker': asker}) == ['phone', 'tablet']


def test_a_laptop_left_open_does_not_silence_a_question_from_the_phone():
    assert _told({'laptop': _page(), 'asker': _page(visible=False, device='phone')}) == ['phone', 'tablet']


def test_a_device_showing_the_app_is_not_told_itself():
    assert _told({'other': _page(device='phone')}) == ['tablet']
    assert _told({'other': _page(device='phone', visible=False)}) == ['phone', 'tablet']


def test_everyone_is_told_when_the_page_that_asked_is_gone():
    assert _told({}, asked_from=None) == ['phone', 'tablet']


def test_joining_after_the_first_report_keeps_it(monkeypatch):
    # The page reports as soon as it connects, and the join it sent just before finishes later.
    monkeypatch.setattr(socket_main, 'SESSION_POOL', {'s1': {'id': 'u1'}})
    asyncio.run(socket_main.page_state('s1', {'visible': True, 'idle': 0}))
    socket_main._renew_session('s1', {'id': 'u1', 'name': 'Ann'})
    assert socket_main.SESSION_POOL['s1']['name'] == 'Ann'
    assert socket_main.SESSION_POOL['s1']['page']['visible']


@pytest.mark.parametrize(
    'data', [None, 'x', {}, {'visible': 'yes'}, {'idle': 'soon'}, {'idle': 10**400}, {'device': 5}]
)
def test_a_malformed_page_report_never_counts_as_on_screen_and_in_use(data):
    page = socket_main._page_state(data, NOW)
    assert not page['visible']
    assert page['used_at'] == 0
    assert page['device'] is None


def test_a_heartbeat_keeps_what_the_page_reported(monkeypatch):
    pool = {'s1': {'id': 'u1'}, 's2': {'id': 'u2'}}
    monkeypatch.setattr(socket_main, 'SESSION_POOL', pool)
    monkeypatch.setattr(socket_main, 'get_session_ids_by_user_id', lambda user_id: ['s1', 's2'])

    async def yes(*args):
        return True

    async def user(sid):
        return {'id': 'u1'}

    monkeypatch.setattr(socket_main, 'session_token_still_valid', yes)
    monkeypatch.setattr(socket_main, 'get_socket_session_user', user)
    monkeypatch.setattr(socket_main.Users, 'update_last_active_by_id', yes)

    async def go():
        await socket_main.page_state('s1', {'visible': True, 'idle': 4, 'device': 'phone'})
        await socket_main.page_state('s2', {'visible': True, 'idle': 4})
        await socket_main.page_state('unknown', {'visible': True})
        await socket_main.heartbeat('s1', {})

    asyncio.run(go())
    pages = socket_main.get_user_pages('u1')
    # Only the user's own page, though both sessions were offered.
    assert list(pages) == ['s1']
    assert pages['s1']['visible'] and pages['s1']['device'] == 'phone'
    assert 'unknown' not in pool


def _user_id():
    return f'u-{uuid.uuid4().hex[:8]}'


async def _add(user_id, name='a'):
    return await PushSubscriptions.save(
        user_id, endpoint=f'https://web.push.apple.com/{user_id}-{name}', label=name, origin='', **KEYS
    )


def _notify(monkeypatch, *, role='user', status=201, event='chat.finished'):
    """Tell a user's one device about a reply. Returns what was sent and the devices left."""
    sent = []
    user_id = _user_id()

    async def send(endpoint, p256dh, auth, message, **kwargs):
        sent.append((message, kwargs))
        return status

    async def get_user(id):
        return SimpleNamespace(id=id, role=role)

    monkeypatch.setattr(web_push, 'send', send)
    monkeypatch.setattr(push_notifications.Users, 'get_user_by_id', get_user)
    monkeypatch.setattr(socket_main, 'get_user_pages', lambda user_id: {})

    async def go():
        await _add(user_id)
        await push_notifications.notify_reply('local-llm', event, user_id, 'chat-1', None)
        return await PushSubscriptions.list_for_user(user_id)

    return sent, asyncio.run(go())


@pytest.mark.parametrize('event', sorted(push_notifications.MESSAGES))
def test_the_message_says_how_it_ended_and_nothing_of_the_chat(monkeypatch, event):
    sent, devices = _notify(monkeypatch, event=event)
    message, options = sent[0]
    assert message == {
        'title': 'local-llm',
        'body': push_notifications.MESSAGES[event],
        'url': '/c/chat-1',
        'tag': 'chat:chat-1',
    }
    # The topic is not encrypted, so it does not name the chat.
    assert 'chat-1' not in options['topic'] and len(options['topic']) <= 32
    assert devices[0].last_sent_at


@pytest.mark.parametrize('status', [404, 410])
def test_a_device_its_push_service_forgot_is_removed(monkeypatch, status):
    sent, devices = _notify(monkeypatch, status=status)
    assert sent and devices == []


def test_a_refused_push_keeps_the_device(monkeypatch):
    assert len(_notify(monkeypatch, status=500)[1]) == 1


def test_a_user_waiting_for_approval_is_told_nothing(monkeypatch):
    sent, devices = _notify(monkeypatch, role='pending')
    assert sent == [] and len(devices) == 1


def test_revoking_a_users_sessions_forgets_their_devices():
    mine, other = _user_id(), _user_id()
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(redis=None)))

    async def go():
        await _add(mine, 'a')
        await _add(mine, 'b')
        await _add(other)
        await auth.revoke_user_tokens(request, mine)
        return await PushSubscriptions.list_for_user(mine), await PushSubscriptions.list_for_user(other)

    left, others = asyncio.run(go())
    assert left == [] and len(others) == 1


def test_a_browser_belongs_to_the_last_user_who_turned_it_on():
    first, second = _user_id(), _user_id()

    async def go():
        for user_id in (first, second):
            await PushSubscriptions.save(
                user_id, endpoint=f'https://web.push.apple.com/{first}', label='x', origin='', **KEYS
            )
        return await PushSubscriptions.list_for_user(first), await PushSubscriptions.list_for_user(second)

    before, after = asyncio.run(go())
    assert before == [] and len(after) == 1


def test_the_oldest_devices_make_room():
    user_id = _user_id()

    async def go():
        for n in range(MAX_DEVICES_PER_USER + 2):
            last = await _add(user_id, str(n))
        return last, await PushSubscriptions.list_for_user(user_id)

    last, devices = asyncio.run(go())
    assert len(devices) == MAX_DEVICES_PER_USER
    assert last.id in [device.id for device in devices]


@pytest.fixture
def client_for():
    def make(user_id):
        app = FastAPI()
        app.state.LLLM_NAME = 'local-llm'
        app.include_router(push.router)
        app.dependency_overrides[get_verified_user] = lambda: SimpleNamespace(id=user_id, role='user')
        return TestClient(app)

    return make


def test_a_user_adds_sees_and_removes_only_their_own_devices(client_for, monkeypatch):
    mine, theirs = _user_id(), _user_id()
    me, them = client_for(mine), client_for(theirs)
    form = {'endpoint': f'https://web.push.apple.com/{mine}', 'label': 'iPhone', **KEYS}
    added = me.post('/devices', json=form, headers={'Origin': 'https://laptop.example.ts.net'})
    assert added.status_code == 200
    # Never the endpoint or the keys.
    assert set(added.json()) == {'id', 'label', 'created_at', 'last_sent_at'}
    device_id = added.json()['id']
    saved = asyncio.run(PushSubscriptions.list_for_user(mine))[0]
    assert saved.origin == 'https://laptop.example.ts.net'

    monkeypatch.setattr(web_push, 'send', lambda *args, **kwargs: pytest.fail("another user's device was told"))
    assert them.get('/devices').json() == []
    assert them.delete(f'/devices/{device_id}').status_code == 404
    assert them.post(f'/devices/{device_id}/test').status_code == 404
    assert [d['id'] for d in me.get('/devices').json()] == [device_id]
    assert me.delete(f'/devices/{device_id}').status_code == 200
    assert me.get('/devices').json() == []


def test_a_test_says_when_the_push_service_forgot_the_device(client_for, monkeypatch):
    user_id = _user_id()
    client = client_for(user_id)
    device_id = client.post('/devices', json={'endpoint': f'https://web.push.apple.com/{user_id}', **KEYS}).json()['id']

    async def gone(*args, **kwargs):
        return 410

    monkeypatch.setattr(web_push, 'send', gone)
    answer = client.post(f'/devices/{device_id}/test')
    assert answer.status_code == 502 and 'no longer knows' in answer.json()['detail']
    assert client.get('/devices').json() == []


def test_an_address_that_is_no_push_service_is_refused(client_for):
    client = client_for(_user_id())
    assert client.post('/devices', json={'endpoint': 'https://127.0.0.1/x', **KEYS}).status_code == 400
    bad_keys = {'endpoint': 'https://web.push.apple.com/x', 'p256dh': 'AAAA', 'auth': 'AAAA'}
    assert client.post('/devices', json=bad_keys).status_code == 400


# --- which replies are announced ----------------------------------------------


def _announcements(monkeypatch, publish, *, internal=False, chat_id='c1'):
    """The events `publish` publishes, and what the devices are told."""
    events, told = [], []

    async def publish_event(request, event, **kwargs):
        events.append((event.name, kwargs['data']))

    async def config(key, *args):
        return ''

    async def no_emitter(*args, **kwargs):
        return None

    monkeypatch.setattr(middleware, 'publish_event', publish_event)
    monkeypatch.setattr(middleware.Config, 'get', config)
    monkeypatch.setattr(middleware, 'get_event_emitter', no_emitter)
    monkeypatch.setattr(middleware, 'tell_devices', lambda request, name, user_id, metadata: told.append(name))
    request = SimpleNamespace(state=SimpleNamespace(internal=internal))
    metadata = {'chat_id': chat_id, 'message_id': 'm1', 'session_id': 'secret-sid'}
    asyncio.run(publish(request, SimpleNamespace(id='u1'), metadata))
    return events, told


@pytest.mark.parametrize(
    ('name', 'publish'),
    [
        ('chat.failed', lambda r, u, m: middleware.publish_chat_failed(r, u, m, 'boom')),
        ('chat.needs_answer', lambda r, u, m: middleware.publish_chat_needs_answer(r, u, m)),
        ('chat.finished', lambda r, u, m: middleware.publish_chat_finished_event(r, u, m, 'T', 'text')),
    ],
)
def test_each_ending_is_published_and_told(monkeypatch, name, publish):
    events, told = _announcements(monkeypatch, publish)
    assert [event for event, _ in events] == told == [name]
    # Webhooks receive the event's data; the socket session is not theirs.
    assert 'secret-sid' not in str(events)
    # A sub-agent's reply, and a chat that is not saved, are nobody's news.
    assert _announcements(monkeypatch, publish, internal=True) == ([], [])
    assert _announcements(monkeypatch, publish, chat_id='local:x') == ([], [])


def test_a_reply_that_fails_while_streaming_is_announced_even_if_it_cannot_be_saved(monkeypatch):
    failed = []

    async def broken(*args, **kwargs):
        raise RuntimeError('database')

    async def record(request, user, metadata, message):
        failed.append(message)

    monkeypatch.setattr(main.Chats, 'upsert_message_to_chat_by_id_and_message_id', broken)
    monkeypatch.setattr(main, 'publish_chat_failed', record)
    asyncio.run(main._report_chat_error(None, None, {'chat_id': 'c1', 'message_id': 'm1'}, 'upstream closed'))
    assert failed == ['upstream closed']


def test_a_reply_is_announced_once_whatever_fails_after_it(monkeypatch):
    async def finish_then_fail(request, user, metadata):
        await middleware.publish_chat_finished_event(request, user, metadata, 'T', 'text')
        # The follow-up questions failed.
        await middleware.publish_chat_failed(request, user, metadata, 'boom')
        # Another model's reply to the same question is its own.
        await middleware.publish_chat_failed(request, user, {**metadata, 'message_id': 'm2'}, 'boom')

    assert _announcements(monkeypatch, finish_then_fail)[1] == ['chat.finished', 'chat.failed']


def test_two_requests_for_one_browser_at_once_leave_one_device():
    user_id = _user_id()

    async def go():
        real, calls = PushSubscriptions._replace, []

        async def lose_the_race(*args):
            calls.append(args)
            if len(calls) == 1:
                raise IntegrityError('insert', {}, Exception('unique'))
            return await real(*args)

        PushSubscriptions._replace = lose_the_race
        try:
            await _add(user_id)
        finally:
            del PushSubscriptions._replace
        return await PushSubscriptions.list_for_user(user_id)

    assert len(asyncio.run(go())) == 1
