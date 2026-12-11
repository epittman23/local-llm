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
  the owner's own account and never over another user's email, and a role an
  admin changed is left as it is.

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
