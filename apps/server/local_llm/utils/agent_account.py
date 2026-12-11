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
    if await Auths.insert_new_auth(
        email=AGENT_EMAIL,
        password=hashed,
        name=AGENT_NAME,
        role='admin',
        user_id=AGENT_USER_ID,
    ):
        log.info('Created the agent account (%s)', AGENT_USER_ID)
    else:
        log.error('Could not create the agent account')
