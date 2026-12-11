"""The test agents' admin account, and the short life of its tokens.

Claude and other agents test against the owner's real stack as their own
admin user, a second concurrent user beside the owner. The account is keyed
by a fixed user id that nothing in the API can change, and every token for it
must carry an expiry at most an hour after it was issued. A token another path
would issue for it (sign-in, `/auths/add`, OAuth) at the global
`auth.jwt_expiry` is refused when it is used, not just never minted. Its API
key is refused too. docs/plans/agent-account.md has the whole design.

`utils/auth.py` imports this module, so its top level imports nothing from
the app; `ensure_agent_account` imports what it needs when it runs.
"""

from __future__ import annotations

import datetime as dt
import logging
import re

log = logging.getLogger(__name__)

AGENT_USER_ID = 'lllm-test-agent'
AGENT_EMAIL = 'agent@local-llm.test'
AGENT_NAME = 'Test agent'
AGENT_TOKEN_MAX = dt.timedelta(hours=1)
# Clock slack between minting and checking, so a token minted at exactly the
# limit is not refused by a rounding second.
AGENT_TOKEN_SLACK = dt.timedelta(seconds=60)


def is_agent(user_id: str | None) -> bool:
    return user_id == AGENT_USER_ID


def token_allowed_for_user(decoded: dict) -> bool:
    """False for an agent token without an expiry, or living longer than AGENT_TOKEN_MAX.

    Every other user's token passes: the global `auth.jwt_expiry` governs them.
    """
    if not is_agent(decoded.get('id')):
        return True
    exp = decoded.get('exp')
    iat = decoded.get('iat')
    if not isinstance(exp, (int, float)) or not isinstance(iat, (int, float)):
        return False
    return exp - iat <= (AGENT_TOKEN_MAX + AGENT_TOKEN_SLACK).total_seconds()


async def ensure_agent_account() -> None:
    """Create the agent account if it is missing (`LLLM_AGENT_ACCOUNT=true` at startup).

    Its role is set only here, at creation: an owner who sets it to `pending`
    in Admin > Users has switched it off, and nothing switches it back on. It
    is never created before the owner's own account, because the first user
    becomes the admin and the primary admin (`signup_handler`,
    `routers/users.py`'s primary-admin guard).
    """
    import secrets

    from local_llm.models.auths import Auths
    from local_llm.models.users import Users
    from local_llm.utils.auth import get_password_hash

    if await Users.get_user_by_id(AGENT_USER_ID) is not None:
        return
    if not await Users.has_users():
        log.info('Agent account not created: no owner account yet; the first start after one exists creates it')
        return
    other = await Users.get_user_by_email(AGENT_EMAIL)
    if other is not None:
        log.error('Agent account not created: %s belongs to another user (%s)', AGENT_EMAIL, other.id)
        return

    # A password nobody knows: the account works only with minted tokens.
    hashed = await get_password_hash(secrets.token_urlsafe(32))
    try:
        created = await Auths.insert_new_auth(
            email=AGENT_EMAIL,
            password=hashed,
            name=AGENT_NAME,
            role='admin',
            user_id=AGENT_USER_ID,
        )
    except Exception:
        # Another backend starting at the same moment, or a stray row with the id:
        # never a reason to keep the backend from starting.
        log.exception('Could not create the agent account')
        return
    if created:
        log.info('Created the agent account (%s)', AGENT_USER_ID)
    else:
        log.error('Could not create the agent account')


# ---------------------------------------------------------------------------
# What the admin agent may not do: mint credentials or read secrets
# ---------------------------------------------------------------------------
#
# The one-hour rule binds the agent's own account only, and the agent is an
# admin. Without this guard one call would let it create another admin (with
# a token at the global expiry), set another user's password, lengthen the
# session expiry, or read the connection keys. So, for a request carrying an
# agent token, it refuses:
# - writes to settings (any `config`, `configs`, `oauth` or `valves` path);
# - creating, updating or deleting users;
# and it blanks secret-looking fields (api keys, secrets, passwords, tokens)
# in what those settings paths, and the exports, return. A blanked key is never written back,
# because the writes are refused.

_SETTINGS_SEGMENT = re.compile(r'^(configs?|oauth|valves)$')
# Exports carry the same settings (function and tool valves, the whole config).
_REDACTED_SEGMENT = re.compile(r'^(configs?|oauth|valves|export)$')
_USER_WRITES = (
    re.compile(r'^/api/v1/auths/add/?$'),
    re.compile(r'^/api/v1/users/[^/]+/update/?$'),
    re.compile(r'^/api/v1/users/[^/]+/?$'),
)
_SECRET_FIELD = re.compile(
    r'(^|_)(api_?keys?|keys?|secrets?|password|passwd|token|tokens|credentials?)$', re.IGNORECASE
)
_READ_METHODS = {'GET', 'HEAD', 'OPTIONS'}


def _settings_path(path: str) -> bool:
    return any(_SETTINGS_SEGMENT.match(segment) for segment in path.lower().split('/'))


def _redacted_path(path: str) -> bool:
    return any(_REDACTED_SEGMENT.match(segment) for segment in path.lower().split('/'))


def refused_for_agent(method: str, path: str) -> bool:
    if method.upper() in _READ_METHODS:
        return False
    return _settings_path(path) or any(pattern.match(path) for pattern in _USER_WRITES)


def _secret_field(name) -> bool:
    return isinstance(name, str) and bool(_SECRET_FIELD.search(name.rsplit('.', 1)[-1]))


def redact_secrets(value):
    """`value` with every non-empty string under a secret-looking field name blanked."""
    if isinstance(value, dict):
        return {key: _blank(item) if _secret_field(key) else redact_secrets(item) for key, item in value.items()}
    if isinstance(value, list):
        return [redact_secrets(item) for item in value]
    return value


def _blank(value):
    if isinstance(value, str):
        return ''
    if isinstance(value, list):
        return [_blank(item) for item in value]
    if isinstance(value, dict):
        return {key: _blank(item) for key, item in value.items()}
    return value


def _request_token(scope) -> str | None:
    headers = {key.decode('latin-1').lower(): value.decode('latin-1') for key, value in scope.get('headers') or []}
    auth = headers.get('authorization', '')
    if auth[:7].lower() == 'bearer ':
        return auth[7:].strip()
    for part in headers.get('cookie', '').split(';'):
        name, _, value = part.strip().partition('=')
        if name == 'token' and value:
            return value
    return None


def _is_agent_request(scope) -> bool:
    from local_llm.utils.auth import decode_token

    token = _request_token(scope)
    if not token or token.startswith('sk-'):
        return False
    decoded = decode_token(token)
    return bool(decoded) and is_agent(decoded.get('id'))


class AgentGuardMiddleware:
    """Refuses the agent's credential and settings writes, and blanks secrets in the settings it reads."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope['type'] != 'http' or not _is_agent_request(scope):
            await self.app(scope, receive, send)
            return

        method, path = scope.get('method', 'GET'), scope.get('path', '')
        if refused_for_agent(method, path):
            await _send_json(send, 403, {'detail': 'The test agent account may not change settings or users.'})
            return
        if not _redacted_path(path):
            await self.app(scope, receive, send)
            return

        start: dict = {}
        body = bytearray()

        async def capture(message):
            if message['type'] == 'http.response.start':
                start.update(message)
                return
            if message['type'] == 'http.response.body':
                body.extend(message.get('body', b''))
                if message.get('more_body'):
                    return
                await _send_redacted(send, start, bytes(body))
                return
            await send(message)

        await self.app(scope, receive, capture)


async def _send_redacted(send, start: dict, body: bytes) -> None:
    import json

    headers = list(start.get('headers') or [])
    content_type = next((v for k, v in headers if k.lower() == b'content-type'), b'')
    if b'json' in content_type and body:
        try:
            body = json.dumps(redact_secrets(json.loads(body))).encode()
        except ValueError:
            body = b'{}'
    headers = [(k, v) for k, v in headers if k.lower() != b'content-length']
    headers.append((b'content-length', str(len(body)).encode()))
    await send({**start, 'headers': headers})
    await send({'type': 'http.response.body', 'body': body})


async def _send_json(send, status: int, payload: dict) -> None:
    import json

    body = json.dumps(payload).encode()
    await send(
        {
            'type': 'http.response.start',
            'status': status,
            'headers': [(b'content-type', b'application/json'), (b'content-length', str(len(body)).encode())],
        }
    )
    await send({'type': 'http.response.body', 'body': body})
