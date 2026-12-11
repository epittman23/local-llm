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
    now = int(dt.datetime.now(dt.UTC).timestamp())
    claims = {'id': AGENT_USER_ID, 'iat': now}
    if lifetime is not None:
        claims['exp'] = now + int(lifetime.total_seconds())
    token = _raw_token(claims)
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
def guarded(redis):
    """The guard as main.py stacks it: AppHTTPMiddleware outside, routes that resolve the user."""
    from fastapi.responses import PlainTextResponse

    from local_llm.utils.agent_account import AgentGuardMiddleware
    from local_llm.utils.asgi_middleware import AppHTTPMiddleware
    from local_llm.utils.auth import get_verified_user

    app = FastAPI()
    app.state.redis = redis
    app.add_middleware(AgentGuardMiddleware)
    app.add_middleware(AppHTTPMiddleware)
    connection = {
        'OPENAI_API_BASE_URLS': ['https://openrouter.ai/api/v1'],
        'OPENAI_API_KEYS': ['sk-or-real'],
        'OPENAI_API_CONFIGS': {
            '0': {'key': 'bearer-real', 'max_tokens': 5, 'enable': True, 'headers': {'X-Api-Token': 'h-real'}}
        },
        'oauth.google.client_secret': 'oauth-real',
        'AUTOMATIC1111_API_AUTH': 'user:pass',
        'empty_password': '',
    }

    @app.get('/openai/config')
    async def openai_config(user=Depends(get_admin_user)):
        return connection

    @app.get('/api/v1/retrieval/embedding')
    async def embedding(user=Depends(get_admin_user)):
        return {'openai_config': {'url': 'https://api.example', 'key': 'emb-real'}}

    @app.get('/api/events/webhooks')
    async def webhooks(user=Depends(get_admin_user)):
        return [{'id': 'w1', 'url': 'https://hooks.example/T0/secret', 'events': ['chat']}]

    @app.get('/api/v1/users/')
    async def users(user=Depends(get_admin_user)):
        ui = {
            'directConnections': {'OPENAI_API_BASE_URLS': ['https://api.example'], 'OPENAI_API_KEYS': ['sk-personal']},
            'notifications': {'webhook_url': 'https://hooks.example/me'},
        }
        return [{'id': 'owner', 'settings': {'ui': ui}}]

    @app.get('/api/v1/functions/export')
    async def export(user=Depends(get_admin_user)):
        return [{'id': 'f1', 'valves': {'OPENAI_API_KEY': 'sk-valve', 'priority': 0}}]

    @app.get('/api/v1/functions/id/f1/valves/spec')
    async def spec(user=Depends(get_admin_user)):
        return {'properties': {'OPENAI_API_KEY': {'type': 'string', 'title': 'Key'}}}

    @app.get('/api/v1/configs/plain')
    async def plain(user=Depends(get_admin_user)):
        return PlainTextResponse('api_key=sk-or-real')

    @app.get('/api/v1/chats/')
    async def chats(user=Depends(get_verified_user)):
        return [{'title': 'mine', 'token': 'kept: not a settings path'}]

    for path in (
        '/openai/config/update',
        '/api/v1/auths/add',
        '/api/v1/users/u1/update',
        '/api/v1/configs/import',
        '/api/v1/retrieval/embedding/update',
        '/api/v1/knowledge/external/connections',
        '/api/events/webhooks',
        '/api/v1/functions/id/f1/valves/user/update',
    ):

        @app.post(path)
        async def write(user=Depends(get_admin_user)):
            return {'written': True}

    @app.delete('/api/v1/users/{user_id}')
    async def delete_user(user_id: str, user=Depends(get_admin_user)):
        return True

    @app.post('/api/v1/chats/new')
    async def new_chat(user=Depends(get_verified_user)):
        return {'id': 'c1'}

    return TestClient(app)


def _raw_token(claims: dict) -> str:
    """A token signed as create_token signs, without its cap on the agent's lifetime."""
    import jwt

    from local_llm.utils.auth import ALGORITHM, SESSION_SECRET

    return jwt.encode({'jti': uuid.uuid4().hex, **claims}, SESSION_SECRET, algorithm=ALGORITHM)


def test_the_agent_reads_settings_with_their_secrets_blanked(guarded, agent):
    body = guarded.get('/openai/config', headers=_bearer(_agent_token())).json()
    assert body['OPENAI_API_KEYS'] == ['']
    assert body['OPENAI_API_CONFIGS']['0'] == {
        'key': '',
        'max_tokens': 5,
        'enable': True,
        'headers': {'X-Api-Token': ''},
    }
    assert body['oauth.google.client_secret'] == ''
    assert body['AUTOMATIC1111_API_AUTH'] == ''
    assert body['OPENAI_API_BASE_URLS'] == ['https://openrouter.ai/api/v1']


def test_the_agent_gets_embedding_keys_webhook_urls_and_exports_blanked(guarded, agent):
    headers = _bearer(_agent_token())
    assert guarded.get('/api/v1/retrieval/embedding', headers=headers).json() == {
        'openai_config': {'url': 'https://api.example', 'key': ''}
    }
    assert guarded.get('/api/events/webhooks', headers=headers).json() == [{'id': 'w1', 'url': '', 'events': ['chat']}]
    assert guarded.get('/api/v1/functions/export', headers=headers).json() == [
        {'id': 'f1', 'valves': {'OPENAI_API_KEY': '', 'priority': 0}}
    ]


def test_webhook_urls_and_search_keys_are_blanked_in_the_config_export():
    """The export is keyed by dotted names: `events.webhooks` is a list of webhooks, each with its URL."""
    export = {
        'events.webhooks': [{'id': 'w1', 'url': 'https://hooks.example/T0/secret', 'events': ['chat']}],
        'webhook_url': 'https://hooks.example/global',
        'web.search.sougou_api_sid': 'sid-real',
        'web.search.sougou_api_sk': 'sk-real',
        'ui.default_url': 'https://kept.example',
    }
    assert agent_account.redact_secrets(export) == {
        'events.webhooks': [{'id': 'w1', 'url': '', 'events': ['chat']}],
        'webhook_url': '',
        'web.search.sougou_api_sid': '',
        'web.search.sougou_api_sk': '',
        'ui.default_url': 'https://kept.example',
    }


def test_other_users_settings_come_back_without_their_keys(guarded, agent):
    body = guarded.get('/api/v1/users/', headers=_bearer(_agent_token())).json()
    settings = body[0]['settings']['ui']
    assert settings['directConnections']['OPENAI_API_KEYS'] == ['']
    assert settings['notifications']['webhook_url'] == ''
    assert settings['directConnections']['OPENAI_API_BASE_URLS'] == ['https://api.example']


def test_a_valves_spec_keeps_its_schema(guarded, agent):
    body = guarded.get('/api/v1/functions/id/f1/valves/spec', headers=_bearer(_agent_token())).json()
    assert body == {'properties': {'OPENAI_API_KEY': {'type': 'string', 'title': 'Key'}}}


def test_the_owner_reads_settings_as_they_are(guarded, owner):
    token = create_token({'id': owner.id}, dt.timedelta(minutes=5))
    assert guarded.get('/openai/config', headers=_bearer(token)).json()['OPENAI_API_KEYS'] == ['sk-or-real']
    assert guarded.get('/api/events/webhooks', headers=_bearer(token)).json()[0]['url'].endswith('/secret')


# Every way the backend takes a token from a request: the guard goes by the
# user it resolved, so none of them gets around it.
_TOKEN_CARRIERS = {
    'bearer header': lambda t: ({'Authorization': f'Bearer {t}'}, {}),
    'x-api-key header': lambda t: ({'x-api-key': t}, {}),
    'basic scheme': lambda t: ({'Authorization': f'Basic {t}'}, {}),
    'token scheme': lambda t: ({'Authorization': f'Token {t}'}, {}),
    'cookie': lambda t: ({}, {'token': t}),
    'quoted cookie': lambda t: ({}, {'token': f'"{t}"'}),
}


@pytest.mark.parametrize('carrier', list(_TOKEN_CARRIERS))
def test_the_guard_holds_however_the_token_is_sent(guarded, agent, carrier):
    headers, cookies = _TOKEN_CARRIERS[carrier](_agent_token())
    guarded.cookies.clear()
    for name, value in cookies.items():
        guarded.cookies.set(name, value)
    r = guarded.get('/openai/config', headers=headers)
    if r.status_code == 200:
        assert r.json()['OPENAI_API_KEYS'] == ['']
    else:
        assert r.status_code == 401
    assert guarded.post('/api/v1/auths/add', headers=headers).status_code in (401, 403)


def _raw_request(client, method: str, path: str, header_pairs: list[tuple[bytes, bytes]]):
    """A request with repeated headers, which TestClient's dict of headers cannot send."""
    import anyio

    sent: list[dict] = []

    async def receive():
        return {'type': 'http.request', 'body': b'', 'more_body': False}

    async def send(message):
        sent.append(message)

    scope = {
        'type': 'http',
        'asgi': {'version': '3.0'},
        'http_version': '1.1',
        'method': method,
        'scheme': 'http',
        'path': path,
        'raw_path': path.encode(),
        'query_string': b'',
        'root_path': '',
        'headers': header_pairs,
        'client': ('127.0.0.1', 1),
        'server': ('testserver', 80),
        'state': {},
    }
    anyio.run(client.app, scope, receive, send)
    status = next(m['status'] for m in sent if m['type'] == 'http.response.start')
    body = b''.join(m.get('body', b'') for m in sent if m['type'] == 'http.response.body')
    return status, body


@pytest.mark.parametrize(
    'header_pairs',
    [
        lambda t: [(b'authorization', f'Bearer {t}'.encode()), (b'authorization', b'Bearer junk')],
        lambda t: [(b'authorization', b'Bearer junk'), (b'authorization', f'Bearer {t}'.encode())],
        lambda t: [(b'cookie', f'token=junk; token={t}'.encode())],
        lambda t: [(b'cookie', f'token={t}; token=junk'.encode())],
    ],
    ids=['agent header first', 'agent header last', 'agent cookie last', 'agent cookie first'],
)
def test_repeated_headers_and_cookies_do_not_get_around_the_guard(guarded, agent, header_pairs):
    import json as json_module

    pairs = header_pairs(_agent_token())
    status, body = _raw_request(guarded, 'GET', '/openai/config', pairs)
    assert status == 401 or json_module.loads(body)['OPENAI_API_KEYS'] == ['']
    status, _ = _raw_request(guarded, 'POST', '/api/v1/auths/add', pairs)
    assert status in (401, 403)


@pytest.mark.parametrize(
    ('method', 'path'),
    [
        ('post', '/openai/config/update'),
        ('post', '/api/v1/auths/add'),
        ('post', '/api/v1/users/u1/update'),
        ('delete', '/api/v1/users/u1'),
        ('post', '/api/v1/configs/import'),
        ('post', '/api/v1/retrieval/embedding/update'),
        ('post', '/api/v1/knowledge/external/connections'),
        ('post', '/api/events/webhooks'),
    ],
)
def test_the_agent_may_not_write_settings_connections_or_users(guarded, owner, agent, method, path):
    r = guarded.request(method, path, headers=_bearer(_agent_token()))
    assert r.status_code == 403 and r.json()['detail'] == agent_account.AGENT_REFUSAL
    owner_token = create_token({'id': owner.id}, dt.timedelta(minutes=5))
    assert guarded.request(method, path, headers=_bearer(owner_token)).status_code == 200


def test_a_refusal_keeps_the_agents_session_cookie(guarded, agent):
    guarded.cookies.set('token', _agent_token())
    r = guarded.post('/api/v1/auths/add')
    assert r.status_code == 403
    assert 'token=' not in r.headers.get('set-cookie', '')


def test_the_agent_works_normally_everywhere_else(guarded, agent):
    headers = _bearer(_agent_token())
    assert guarded.get('/api/v1/chats/', headers=headers).json()[0]['token'] == 'kept: not a settings path'
    assert guarded.post('/api/v1/chats/new', headers=headers).json() == {'id': 'c1'}
    assert guarded.get('/api/v1/configs/plain', headers=headers).text == 'api_key=sk-or-real'
    assert guarded.post('/api/v1/functions/id/f1/valves/user/update', headers=headers).json() == {'written': True}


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


@pytest.mark.parametrize('lifetime', [dt.timedelta(weeks=4), dt.timedelta(hours=12), None])
def test_any_token_issued_for_the_agent_lives_an_hour_at_most(lifetime):
    claims = decode_token(create_token({'id': AGENT_USER_ID}, lifetime))
    assert claims['exp'] - claims['iat'] == AGENT_TOKEN_MAX.total_seconds()


def test_other_users_tokens_are_issued_as_asked(owner):
    claims = decode_token(create_token({'id': owner.id}, dt.timedelta(weeks=4)))
    assert claims['exp'] - claims['iat'] == dt.timedelta(weeks=4).total_seconds()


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
