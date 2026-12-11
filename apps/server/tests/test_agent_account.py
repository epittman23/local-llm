"""The test agents' admin account (utils/agent_account.py) and the short life of its tokens.

Requests go through the real dependency chain and the real auths router,
against users in the test run's migrated database, with a dict standing in
for Redis. Pinned:

- a token for the agent is accepted only with an expiry at most an hour (and
  a minute of slack) after it was issued; one with a longer life, as sign-in
  or `/auths/add` would issue at the global expiry, or with none, is refused,
  over HTTP and for the socket, while other users' long tokens still work;
- a revoked agent token is refused like any other;
- the agent can neither use nor create an API key;
- the account is created once, as an admin with the fixed id, never before
  the owner's own account and never over another user's email, a role an
  admin changed is left as it is, a failed insert never stops startup, and
  the account is never the primary admin;
- the agent may not write settings or users (no new admin, no password
  reset, no longer session expiry, no connection change), and reads settings
  with their secrets blanked; everyone else, and the agent elsewhere, is
  untouched.

Run from apps/server:

    python -m pytest tests/test_agent_account.py
"""

from __future__ import annotations

import asyncio
import copy
import datetime as dt
import uuid
from types import SimpleNamespace

import pytest
from fastapi import Depends, FastAPI
from fastapi.testclient import TestClient

from local_llm.config import DEFAULT_USER_PERMISSIONS
from local_llm.env import REDIS_KEY_PREFIX
from local_llm.models.auths import Auths
from local_llm.models.config import Config
from local_llm.models.users import Users
from local_llm.routers import auths as auths_router
from local_llm.utils import agent_account
from local_llm.utils.agent_account import (
    AGENT_EMAIL,
    AGENT_TOKEN_MAX,
    AGENT_USER_ID,
    ensure_agent_account,
    token_allowed_for_user,
)
from local_llm.utils.auth import create_token, decode_token, get_admin_user, get_verified_user_by_token


def _run(coro):
    return asyncio.run(coro)


class FakeRedis:
    def __init__(self):
        self.store: dict[str, str] = {}

    async def get(self, key):
        return self.store.get(key)

    async def set(self, key, value, ex=None):
        self.store[key] = value


@pytest.fixture(scope='module')
def owner():
    uid = f'owner-{uuid.uuid4().hex[:10]}'
    _run(Users.insert_new_user(uid, 'Owner', f'{uid}@example.com', role='admin'))
    return SimpleNamespace(id=uid)


@pytest.fixture(scope='module')
def agent(owner):
    """The real agent account, created the way startup creates it, and removed afterwards."""
    _run(ensure_agent_account())
    yield _run(Users.get_user_by_id(AGENT_USER_ID))
    _run(Auths.delete_auth_by_id(AGENT_USER_ID))


@pytest.fixture
def config(monkeypatch):
    overrides: dict = {'user.permissions': copy.deepcopy(DEFAULT_USER_PERMISSIONS), 'auth.enable_api_keys': True}
    real_get, real_get_many = Config.get, Config.get_many

    async def get(key, default=None):
        return overrides[key] if key in overrides else await real_get(key, default)

    async def get_many(*keys):
        values = await real_get_many(*keys)
        values.update({key: overrides[key] for key in keys if key in overrides})
        return values

    monkeypatch.setattr(Config, 'get', get)
    monkeypatch.setattr(Config, 'get_many', get_many)
    return overrides


@pytest.fixture
def redis():
    return FakeRedis()


@pytest.fixture
def client(monkeypatch, config, redis):
    async def nothing(*_a, **_k):
        return None

    monkeypatch.setattr(auths_router, 'publish_event', nothing)
    app = FastAPI()
    app.state.redis = redis
    app.include_router(auths_router.router, prefix='/auths')

    @app.get('/admin')
    async def admin(user=Depends(get_admin_user)):
        return {'id': user.id}

    return TestClient(app)


def _bearer(token):
    return {'Authorization': f'Bearer {token}'}


def _agent_token(lifetime=AGENT_TOKEN_MAX):
    return create_token({'id': AGENT_USER_ID, 'typ': 'agent'}, lifetime)


# --- the rule -------------------------------------------------------------------


@pytest.mark.parametrize(
    ('claims', 'allowed'),
    [
        ({'id': 'someone', 'iat': 0}, True),
        ({'id': 'someone', 'iat': 0, 'exp': 4 * 7 * 86400}, True),
        ({'id': AGENT_USER_ID, 'iat': 100, 'exp': 100 + 3600}, True),
        ({'id': AGENT_USER_ID, 'iat': 100, 'exp': 100 + 3660}, True),
        ({'id': AGENT_USER_ID, 'iat': 100, 'exp': 100 + 3661}, False),
        ({'id': AGENT_USER_ID, 'iat': 100, 'exp': 100 + 12 * 3600}, False),
        ({'id': AGENT_USER_ID, 'iat': 100}, False),
        ({'id': AGENT_USER_ID, 'exp': 100}, False),
    ],
)
def test_only_short_agent_tokens_pass_the_rule(claims, allowed):
    assert token_allowed_for_user(claims) is allowed


# --- HTTP and socket ------------------------------------------------------------


def test_a_short_agent_token_is_an_admin(client, agent):
    assert agent.role == 'admin' and agent.email == AGENT_EMAIL
    r = client.get('/admin', headers=_bearer(_agent_token()))
    assert r.status_code == 200 and r.json() == {'id': AGENT_USER_ID}
    assert client.get('/auths/', headers=_bearer(_agent_token())).json()['role'] == 'admin'


@pytest.mark.parametrize(
    'lifetime',
    [dt.timedelta(hours=2), dt.timedelta(weeks=4), None, dt.timedelta(seconds=-5)],
    ids=['two hours', 'the global four weeks of sign-in or add-user', 'no expiry', 'expired'],
)
def test_any_other_agent_token_is_refused(client, agent, lifetime):
    token = create_token({'id': AGENT_USER_ID}, lifetime)
    assert client.get('/admin', headers=_bearer(token)).status_code == 401
    assert _run(get_verified_user_by_token(token)) is None


def test_other_users_keep_their_long_tokens(client, owner, agent):
    token = create_token({'id': owner.id}, dt.timedelta(weeks=4))
    assert client.get('/admin', headers=_bearer(token)).json() == {'id': owner.id}
    assert _run(get_verified_user_by_token(token)).id == owner.id


def test_a_revoked_agent_token_is_refused(client, agent, redis):
    token = _agent_token()
    assert client.get('/admin', headers=_bearer(token)).status_code == 200
    redis.store[f'{REDIS_KEY_PREFIX}:auth:token:{decode_token(token)["jti"]}:revoked'] = '1'
    assert client.get('/admin', headers=_bearer(token)).status_code == 401
    assert _run(get_verified_user_by_token(token, redis)) is None


# --- API keys -------------------------------------------------------------------


def test_the_agent_cannot_create_an_api_key(client, agent, config):
    r = client.post('/auths/api_key', headers=_bearer(_agent_token()))
    assert r.status_code == 403
    assert _run(Users.get_user_api_key_by_id(AGENT_USER_ID)) is None


def test_an_agent_api_key_is_refused(client, agent, config):
    key = f'sk-{uuid.uuid4().hex}'
    _run(Users.update_user_api_key_by_id(AGENT_USER_ID, key))
    try:
        assert client.get('/admin', headers=_bearer(key)).status_code == 401
    finally:
        _run(Users.delete_user_api_key_by_id(AGENT_USER_ID))


# --- creating the account -------------------------------------------------------


def test_creating_the_account_is_idempotent_and_keeps_a_changed_role(agent):
    _run(ensure_agent_account())
    assert _run(Users.get_user_by_id(AGENT_USER_ID)).role == 'admin'
    _run(Users.update_user_role_by_id(AGENT_USER_ID, 'pending'))
    try:
        _run(ensure_agent_account())
        assert _run(Users.get_user_by_id(AGENT_USER_ID)).role == 'pending'
    finally:
        _run(Users.update_user_role_by_id(AGENT_USER_ID, 'admin'))


def _no_agent_yet(monkeypatch):
    real = Users.get_user_by_id

    async def get_user_by_id(user_id, db=None):
        return None if user_id == AGENT_USER_ID else await real(user_id, db=db)

    monkeypatch.setattr(Users, 'get_user_by_id', get_user_by_id)


def test_the_account_is_never_created_before_the_owners(monkeypatch):
    created = []
    _no_agent_yet(monkeypatch)

    async def no_users(db=None):
        return False

    async def insert_new_auth(**kwargs):
        created.append(kwargs)

    monkeypatch.setattr(Users, 'has_users', no_users)
    monkeypatch.setattr(Auths, 'insert_new_auth', insert_new_auth)
    _run(ensure_agent_account())
    assert created == []


def test_the_account_never_takes_another_users_email(monkeypatch):
    created = []
    _no_agent_yet(monkeypatch)

    async def has_users(db=None):
        return True

    async def get_user_by_email(email, db=None):
        return SimpleNamespace(id='someone-else') if email == AGENT_EMAIL else None

    async def insert_new_auth(**kwargs):
        created.append(kwargs)

    monkeypatch.setattr(Users, 'has_users', has_users)
    monkeypatch.setattr(Users, 'get_user_by_email', get_user_by_email)
    monkeypatch.setattr(Auths, 'insert_new_auth', insert_new_auth)
    _run(ensure_agent_account())
    assert created == []


def test_a_failed_insert_is_logged_not_raised(monkeypatch, caplog):
    _no_agent_yet(monkeypatch)

    async def has_users(db=None):
        return True

    async def get_user_by_email(email, db=None):
        return None

    async def insert_new_auth(**kwargs):
        assert kwargs['user_id'] == AGENT_USER_ID and kwargs['role'] == 'admin'
        assert kwargs['password'].startswith('$')
        return None

    monkeypatch.setattr(Users, 'has_users', has_users)
    monkeypatch.setattr(Users, 'get_user_by_email', get_user_by_email)
    monkeypatch.setattr(Auths, 'insert_new_auth', insert_new_auth)
    with caplog.at_level('ERROR', logger=agent_account.log.name):
        _run(ensure_agent_account())
    assert 'Could not create the agent account' in caplog.text


# --- what the admin agent may not do -------------------------------------------


@pytest.fixture
def guarded():
    from fastapi.responses import PlainTextResponse

    from local_llm.utils.agent_account import AgentGuardMiddleware

    app = FastAPI()
    app.add_middleware(AgentGuardMiddleware)
    connection = {
        'OPENAI_API_BASE_URLS': ['https://openrouter.ai/api/v1'],
        'OPENAI_API_KEYS': ['sk-or-real'],
        'OPENAI_API_CONFIGS': {'0': {'key': 'bearer-real', 'max_tokens': 5, 'enable': True}},
        'oauth.google.client_secret': 'oauth-real',
        'empty_password': '',
    }

    @app.get('/openai/config')
    async def openai_config():
        return connection

    @app.get('/api/v1/functions/export')
    async def export():
        return [{'id': 'f1', 'valves': {'OPENAI_API_KEY': 'sk-valve', 'priority': 0}}]

    @app.get('/api/v1/configs/plain')
    async def plain():
        return PlainTextResponse('api_key=sk-or-real')

    @app.get('/api/v1/chats/')
    async def chats():
        return [{'title': 'mine', 'token': 'kept: not a settings path'}]

    for path in ('/openai/config/update', '/api/v1/auths/add', '/api/v1/users/u1/update', '/api/v1/configs/import'):

        @app.post(path)
        async def write():
            return {'written': True}

    @app.delete('/api/v1/users/{user_id}')
    async def delete_user(user_id: str):
        return True

    @app.post('/api/v1/chats/new')
    async def new_chat():
        return {'id': 'c1'}

    return TestClient(app)


def test_the_agent_reads_settings_with_their_secrets_blanked(guarded):
    body = guarded.get('/openai/config', headers=_bearer(_agent_token())).json()
    assert body['OPENAI_API_KEYS'] == ['']
    assert body['OPENAI_API_CONFIGS']['0'] == {'key': '', 'max_tokens': 5, 'enable': True}
    assert body['oauth.google.client_secret'] == ''
    assert body['OPENAI_API_BASE_URLS'] == ['https://openrouter.ai/api/v1']


def test_the_agent_gets_exports_with_their_secrets_blanked(guarded):
    body = guarded.get('/api/v1/functions/export', headers=_bearer(_agent_token())).json()
    assert body == [{'id': 'f1', 'valves': {'OPENAI_API_KEY': '', 'priority': 0}}]


def test_the_owner_reads_settings_as_they_are(guarded, owner):
    token = create_token({'id': owner.id}, dt.timedelta(minutes=5))
    assert guarded.get('/openai/config', headers=_bearer(token)).json()['OPENAI_API_KEYS'] == ['sk-or-real']
    assert guarded.get('/openai/config').json()['OPENAI_API_KEYS'] == ['sk-or-real']


def test_an_agent_token_in_the_cookie_is_guarded_too(guarded):
    guarded.cookies.set('token', _agent_token())
    assert guarded.get('/openai/config').json()['OPENAI_API_KEYS'] == ['']
    assert guarded.post('/api/v1/auths/add').status_code == 403


@pytest.mark.parametrize(
    ('method', 'path'),
    [
        ('post', '/openai/config/update'),
        ('post', '/api/v1/auths/add'),
        ('post', '/api/v1/users/u1/update'),
        ('delete', '/api/v1/users/u1'),
        ('post', '/api/v1/configs/import'),
    ],
)
def test_the_agent_may_not_write_settings_or_users(guarded, owner, method, path):
    r = guarded.request(method, path, headers=_bearer(_agent_token()))
    assert r.status_code == 403 and 'may not change settings or users' in r.json()['detail']
    owner_token = create_token({'id': owner.id}, dt.timedelta(minutes=5))
    assert guarded.request(method, path, headers=_bearer(owner_token)).status_code == 200


def test_the_agent_works_normally_everywhere_else(guarded):
    headers = _bearer(_agent_token())
    assert guarded.get('/api/v1/chats/', headers=headers).json()[0]['token'] == 'kept: not a settings path'
    assert guarded.post('/api/v1/chats/new', headers=headers).json() == {'id': 'c1'}
    assert guarded.get('/api/v1/configs/plain', headers=headers).text == 'api_key=sk-or-real'


def test_a_settings_body_that_is_not_json_is_withheld(monkeypatch):
    import json as json_module

    from local_llm.utils import agent_account as guard

    sent = []

    async def send(message):
        sent.append(message)

    start = {'type': 'http.response.start', 'status': 200, 'headers': [(b'content-type', b'application/json')]}
    _run(guard._send_redacted(send, start, b'{"api_key": "sk-'))
    assert json_module.loads(sent[1]['body']) == {}
    assert (b'content-length', b'2') in sent[0]['headers']


def test_an_api_key_or_a_forged_token_is_not_taken_for_the_agent(guarded):
    from local_llm.utils.agent_account import _is_agent_request

    def scope(value):
        return {'headers': [(b'authorization', f'Bearer {value}'.encode())]}

    assert not _is_agent_request(scope('sk-anything'))
    assert not _is_agent_request(scope('not.a.jwt'))
    assert not _is_agent_request({'headers': []})
    assert _is_agent_request(scope(_agent_token()))


def test_the_agent_is_never_the_primary_admin(owner, agent):
    first = _run(Users.get_first_user())
    assert first is not None and first.id != AGENT_USER_ID


def test_an_insert_that_raises_does_not_stop_startup(monkeypatch, caplog):
    _no_agent_yet(monkeypatch)

    async def has_users(db=None):
        return True

    async def get_user_by_email(email, db=None):
        return None

    async def insert_new_auth(**kwargs):
        raise RuntimeError('duplicate key')

    monkeypatch.setattr(Users, 'has_users', has_users)
    monkeypatch.setattr(Users, 'get_user_by_email', get_user_by_email)
    monkeypatch.setattr(Auths, 'insert_new_auth', insert_new_auth)
    with caplog.at_level('ERROR', logger=agent_account.log.name):
        _run(ensure_agent_account())
    assert 'Could not create the agent account' in caplog.text
