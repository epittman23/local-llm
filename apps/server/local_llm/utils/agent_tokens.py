"""The token service: the one holder of the signing key that agents ask for tokens.

Agents need not read `LLLM_SECRET_KEY` (until phase 3 nothing stops one that
tries). This small service does, from the
systemd user unit `lllm-agent-tokens` (infra/agent/), and answers on a unix
socket with a token for the agent account and nothing else: one per agent
session, living `AGENT_TOKEN_MAX` (an hour), which is all the backend accepts
for that account (utils/agent_account.py). It records each session's token
ids in Redis so that `revoke` can refuse them all when the session ends.

Only peers whose uid is allowed may connect (`SO_PEERCRED`). On the laptop
that is the owner's own uid; once agents run as their own Linux user
(docs/plans/agent-account.md, phase 3) it is theirs, and this service becomes
the only way they get a token at all.

    python -m local_llm.utils.agent_tokens serve

It imports nothing from the app beyond `utils/agent_account.py`, so it starts
without the database. Agents talk to it through `scripts/agent-account/agent-token`.
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import re
import socket
import struct
import time
import uuid
from pathlib import Path

from local_llm.utils.agent_account import AGENT_TOKEN_MAX, AGENT_TOKEN_SLACK, AGENT_USER_ID

log = logging.getLogger(__name__)

ALGORITHM = 'HS256'  # utils/auth.py's ALGORITHM
SESSION_RE = re.compile(r'^[A-Za-z0-9_-]{1,128}$')
MAX_REQUEST_BYTES = 4096
# A peer that connects and sends nothing does not hold a handler open.
READ_TIMEOUT_SECONDS = 5.0
# Redis keeps a session's token ids, and each revocation marker, as long as
# any token of the session could still be accepted.
MARKER_TTL = int((AGENT_TOKEN_MAX + AGENT_TOKEN_SLACK).total_seconds())


def runtime_dir() -> Path:
    base = os.environ.get('XDG_RUNTIME_DIR') or f'/run/user/{os.getuid()}'
    return Path(base) / 'lllm-agent'


def socket_path() -> Path:
    # The same override the client honours, so both always meet on one socket.
    return Path(os.environ.get('LLLM_AGENT_TOKEN_SOCKET') or runtime_dir() / 'tokens.sock')


class TokenService:
    def __init__(self, secret: str, redis, prefix: str, allowed_uids: set[int]):
        self.secret = secret
        self.redis = redis
        self.prefix = prefix
        self.allowed_uids = allowed_uids

    def _session_key(self, session: str) -> str:
        return f'{self.prefix}:agent:session:{session}:jtis'

    def _revoked_key(self, jti: str) -> str:
        # The key utils/auth.py's invalidate_token writes and is_valid_token reads.
        return f'{self.prefix}:auth:token:{jti}:revoked'

    async def mint(self, session: str) -> dict:
        import jwt

        now = int(time.time())
        jti = str(uuid.uuid4())
        expires_at = now + int(AGENT_TOKEN_MAX.total_seconds())
        token = jwt.encode(
            {'id': AGENT_USER_ID, 'typ': 'agent', 'sid': session, 'jti': jti, 'iat': now, 'exp': expires_at},
            self.secret,
            algorithm=ALGORITHM,
        )
        key = self._session_key(session)
        await self.redis.sadd(key, jti)
        await self.redis.expire(key, MARKER_TTL)
        log.info('Minted an agent token for session %s (expires %s)', session, expires_at)
        return {'token': token, 'expires_at': expires_at}

    async def revoke(self, session: str) -> dict:
        key = self._session_key(session)
        jtis = await self.redis.smembers(key)
        for jti in jtis:
            jti = jti.decode() if isinstance(jti, bytes) else jti
            await self.redis.set(self._revoked_key(jti), '1', ex=MARKER_TTL)
        await self.redis.delete(key)
        log.info('Revoked %s agent token(s) of session %s', len(jtis), session)
        return {'revoked': len(jtis)}

    async def answer(self, request: dict) -> dict:
        op, session = request.get('op'), request.get('session')
        if not isinstance(session, str) or not SESSION_RE.match(session):
            return {'ok': False, 'error': 'session must be 1-128 letters, digits, - or _'}
        try:
            if op == 'mint':
                return {'ok': True, **await self.mint(session)}
            if op == 'revoke':
                return {'ok': True, **await self.revoke(session)}
        except Exception as e:  # Redis down, mostly: say so instead of dropping the connection.
            log.exception('Agent token request failed')
            return {'ok': False, 'error': f'{type(e).__name__}: {e} (is Redis up? `make backend` starts it)'}
        return {'ok': False, 'error': 'op must be mint or revoke'}

    async def handle(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        try:
            uid = peer_uid(writer.get_extra_info('socket'))
            if uid not in self.allowed_uids:
                log.warning('Refused an agent token request from uid %s', uid)
                response = {'ok': False, 'error': f'uid {uid} may not ask for agent tokens'}
            else:
                try:
                    line = await asyncio.wait_for(reader.readline(), READ_TIMEOUT_SECONDS)
                    request = json.loads(line[:MAX_REQUEST_BYTES])
                except (TimeoutError, ValueError, asyncio.IncompleteReadError):
                    # Nothing in time, a line past the reader's limit, or not JSON.
                    request = None
                response = (
                    await self.answer(request)
                    if isinstance(request, dict)
                    else {'ok': False, 'error': 'send one JSON object per line'}
                )
            writer.write(json.dumps(response).encode() + b'\n')
            await writer.drain()
        finally:
            writer.close()


def peer_uid(sock) -> int | None:
    try:
        creds = sock.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, struct.calcsize('3i'))
    except (AttributeError, OSError):
        return None
    _pid, uid, _gid = struct.unpack('3i', creds)
    return uid


def allowed_uids_from_env() -> set[int]:
    raw = os.environ.get('LLLM_AGENT_TOKEN_UIDS', '').strip()
    if not raw:
        return {os.getuid()}
    return {int(part) for part in raw.split(',') if part.strip()}


def prepare_socket_dir(path: Path) -> None:
    """A private directory for the socket, and no stale socket from a previous run."""
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    os.chmod(path.parent, 0o700)
    path.unlink(missing_ok=True)


async def serve(service: TokenService, path: Path) -> None:
    server = await asyncio.start_unix_server(service.handle, path=str(path))
    os.chmod(path, 0o600)
    log.info('Agent token service listening on %s for uid(s) %s', path, sorted(service.allowed_uids))
    async with server:
        await server.serve_forever()


def main() -> int:
    """The systemd unit's entry point."""
    import redis.asyncio

    logging.basicConfig(level=logging.INFO, format='%(levelname)s %(message)s')
    secret = os.environ.get('LLLM_SECRET_KEY', '')
    if len(secret.encode()) < 32:
        raise SystemExit('agent-tokens: LLLM_SECRET_KEY is missing or shorter than 32 bytes')
    client = redis.asyncio.from_url(os.environ.get('REDIS_URL', 'redis://127.0.0.1:6379/0'))
    service = TokenService(secret, client, os.environ.get('REDIS_KEY_PREFIX', 'local-llm'), allowed_uids_from_env())
    path = socket_path()
    prepare_socket_dir(path)
    asyncio.run(serve(service, path))
    return 0


if __name__ == '__main__':
    import sys

    if sys.argv[1:] != ['serve']:
        raise SystemExit('usage: python -m local_llm.utils.agent_tokens serve')
    raise SystemExit(main())
