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
    """False for an agent token without an expiry, or living longer than AGENT_TOKEN_MAX, and for any benchmark token.

    Nobody signs in as the benchmark account (utils/benchmark_account.py): the
    harness calls the chat pipeline in this process, which checks no token.
    Every other user's token passes: the global `auth.jwt_expiry` governs them.
    """
    from local_llm.utils.benchmark_account import is_benchmark_user

    if is_benchmark_user(decoded.get('id')):
        return False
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
# session expiry, repoint a connection, or read the connection keys.
#
# Both halves go by the user the backend resolved, never by headers read a
# second time: the backend takes a token from a Bearer header, the cookie, or
# `x-api-key` and any other scheme (AppHTTPMiddleware), so a second parser
# would miss some of them.
# - `refuse_agent_request`, called by `get_current_user` once the user is
#   known, refuses with 403 before the route runs: writes to settings and
#   connections (any `config`, `configs`, `oauth`, `valves`, `embedding`,
#   `connections` or `webhooks` path, except the agent's own user valves),
#   and creating, updating or deleting users.
# - `AgentGuardMiddleware` reads the resolved user when the response starts
#   and blanks secret-looking fields in what those paths and the exports
#   return. A blanked key is never written back, because the writes are
#   refused.

_SETTINGS_SEGMENT = re.compile(r'^(configs?|oauth|valves|embedding|connections|webhooks)$')
# Exports carry the same settings (function and tool valves, the whole config).
# A user's own `settings` carry personal connection keys (Direct Connections) and a notification webhook.
_REDACTED_SEGMENT = re.compile(r'^(configs?|oauth|valves|export|embedding|connections|webhooks|users)$')
# The agent's own per-user valves are its own settings, not the server's.
_OWN_VALVES = re.compile(r'/valves/user/update/?$')
_USER_WRITES = (
    re.compile(r'^/api/v1/auths/add/?$'),
    re.compile(r'^/api/v1/users/[^/]+/update/?$'),
    re.compile(r'^/api/v1/users/[^/]+/?$'),
)
_SECRET_FIELD = re.compile(
    r'(^|_)(api_?keys?|keys?|secrets?|password|passwd|token|tokens|credentials?|api_?auth|authorization|headers'
    r'|sk|sid|webhook_?url)$',
    re.IGNORECASE,
)
# A webhook's URL is its credential (a Slack or Discord URL carries the token):
# `url` is blanked under a `webhooks` key, wherever it appears (the config
# export has `events.webhooks`), and on a `webhooks` path.
_WEBHOOK_FIELD = re.compile(r'^(url|webhook_url)$', re.IGNORECASE)
_WEBHOOKS_KEY = re.compile(r'(^|_)webhooks$', re.IGNORECASE)
_READ_METHODS = {'GET', 'HEAD', 'OPTIONS'}


def _segments(path: str) -> list[str]:
    return path.lower().split('/')


def _settings_path(path: str) -> bool:
    return any(_SETTINGS_SEGMENT.match(segment) for segment in _segments(path))


def _redacted_path(path: str) -> bool:
    """A path whose answer may carry secrets. A valves `spec` is a JSON schema, never a value."""
    segments = _segments(path.rstrip('/'))
    return segments[-1] != 'spec' and any(_REDACTED_SEGMENT.match(segment) for segment in segments)


def refused_for_agent(method: str, path: str) -> bool:
    if method.upper() in _READ_METHODS or _OWN_VALVES.search(path.lower()):
        return False
    return _settings_path(path) or any(pattern.match(path) for pattern in _USER_WRITES)


def refuse_agent_request(request, user) -> None:
    """403 for the agent account on a route it may not use (see above); nothing for anyone else."""
    if user is not None and is_agent(getattr(user, 'id', None)) and refused_for_agent(request.method, request.url.path):
        from fastapi import HTTPException

        raise HTTPException(status_code=403, detail=AGENT_REFUSAL)


AGENT_REFUSAL = 'The test agent account may not change settings, connections or users.'


def _secret_field(name, webhook: bool = False) -> bool:
    if not isinstance(name, str):
        return False
    last = name.rsplit('.', 1)[-1]
    return bool(_SECRET_FIELD.search(last) or (webhook and _WEBHOOK_FIELD.match(last)))


def _webhooks_key(name) -> bool:
    return isinstance(name, str) and bool(_WEBHOOKS_KEY.search(name.rsplit('.', 1)[-1]))


def redact_secrets(value, webhook: bool = False):
    """`value` with every non-empty string under a secret-looking field name blanked."""
    if isinstance(value, dict):
        return {
            key: _blank(item) if _secret_field(key, webhook) else redact_secrets(item, webhook or _webhooks_key(key))
            for key, item in value.items()
        }
    if isinstance(value, list):
        return [redact_secrets(item, webhook) for item in value]
    return value


def _blank(value):
    if isinstance(value, str):
        return ''
    if isinstance(value, list):
        return [_blank(item) for item in value]
    if isinstance(value, dict):
        return {key: _blank(item) for key, item in value.items()}
    return value


class AgentGuardMiddleware:
    """Blanks secrets in the settings the agent account reads; `refuse_agent_request` refuses its writes."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        path = scope.get('path', '')
        if scope['type'] != 'http' or not _redacted_path(path):
            await self.app(scope, receive, send)
            return

        # Shared with every copy of the scope below, so the user that
        # get_current_user resolves (request.state.user) is visible here.
        state = scope.setdefault('state', {})
        webhook = 'webhooks' in _segments(path)
        start: dict = {}
        body = bytearray()
        agent = False

        async def guarded(message):
            nonlocal agent
            if message['type'] == 'http.response.start':
                agent = is_agent(getattr(state.get('user'), 'id', None))
                if agent:
                    start.update(message)
                    return
            elif agent and message['type'] == 'http.response.body':
                body.extend(message.get('body', b''))
                if not message.get('more_body'):
                    await _send_redacted(send, start, bytes(body), webhook)
                return
            await send(message)

        await self.app(scope, receive, guarded)


async def _send_redacted(send, start: dict, body: bytes, webhook: bool = False) -> None:
    import json

    headers = list(start.get('headers') or [])
    content_type = next((v for k, v in headers if k.lower() == b'content-type'), b'')
    if b'json' in content_type and body:
        try:
            body = json.dumps(redact_secrets(json.loads(body), webhook)).encode()
        except ValueError:
            body = b'{}'
    headers = [(k, v) for k, v in headers if k.lower() != b'content-length']
    headers.append((b'content-length', str(len(body)).encode()))
    await send({**start, 'headers': headers})
    await send({'type': 'http.response.body', 'body': body})
