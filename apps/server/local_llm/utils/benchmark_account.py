"""The account the benchmark harness answers items as.

A benchmark measures the model with the tools a chat offers, and those tools
read the user's own notes, chats, memories and knowledge. Run as the admin who
pressed Start, a result would depend on what that admin had saved. So items
run as this account, which owns nothing (docs/plans/benchmarks.md, phase 2).

It is a `User` row and nothing else: no password, no OAuth, no API key. Every
token for it is refused (`utils/auth.py`, `main.py`), so only code in this
process acts as it. That is why the access checks may let it through by its id
(`is_benchmark_user`): it can use any model, because the served one usually has
no Workspace row and only admins may use such a model, and every feature, as
the admin whose chat it stands in for may. What is shared with everyone is not
shared with it (`public_principal` in models/access_grants.py). Its sub-agents run as the same id,
so they are covered too. It is never an admin, which would open the other
users' data to its tools.

It is created when a harness run first needs it, not by a migration: the first
account on a fresh install becomes the admin, and a row already there would
take that from the owner. The counts behind that rule leave it out as well.

Its top level imports nothing from the app, as `utils/agent_account.py`.
"""

from __future__ import annotations

import logging
from collections.abc import Iterator
from contextlib import contextmanager
from contextvars import ContextVar

log = logging.getLogger(__name__)

BENCHMARK_USER_ID = 'lllm-benchmark'
BENCHMARK_EMAIL = 'benchmark@local-llm.test'
BENCHMARK_NAME = 'Benchmark'


def is_benchmark_user(user_id: str | None) -> bool:
    return user_id == BENCHMARK_USER_ID


#: The admin whose skills the items running now are offered. A ContextVar, so an item's sub-agents, which run in
#: tasks started inside it, read the same ones.
_reads_as: ContextVar[str | None] = ContextVar('benchmark_reads_as', default=None)


@contextmanager
def reading_as(user_id: str) -> Iterator[None]:
    """Let the benchmark account read the skills `user_id` can, for the block: what that admin's chat would offer."""
    token = _reads_as.set(user_id)
    try:
        yield
    finally:
        _reads_as.reset(token)


def reader_id(user_id: str) -> str:
    """Whose access decides what `user_id` may read: its own, except for the benchmark account inside `reading_as`."""
    return _reads_as.get() or user_id if is_benchmark_user(user_id) else user_id


async def ensure_benchmark_user():
    """The benchmark account, created if it is missing. Raises RuntimeError when it cannot be."""
    from sqlalchemy.exc import IntegrityError

    from local_llm.models.users import Users

    user = await Users.get_user_by_id(BENCHMARK_USER_ID)
    if user is None:
        try:
            await Users.insert_new_user(BENCHMARK_USER_ID, BENCHMARK_NAME, BENCHMARK_EMAIL, role='user')
            log.info('Created the benchmark account (%s)', BENCHMARK_USER_ID)
        except IntegrityError:
            # Another run created it at the same moment, or its address is taken: the read below tells which.
            log.warning('Could not insert the benchmark account')
        user = await Users.get_user_by_id(BENCHMARK_USER_ID)
    if user is None:
        raise RuntimeError(f'the benchmark account could not be created ({BENCHMARK_EMAIL} may belong to another user)')
    if user.role != 'user':
        raise RuntimeError(f'the benchmark account has the role {user.role!r}; it must be a plain user')
    return user


async def reset_benchmark_user():
    """Delete everything the benchmark account owns, and return it empty.

    Run before and after every item: a note, a memory or a sub-agent's chat
    left by one item would give the next one its work, and a saved memory
    enters the system prompt, which would change the run's harness sha.
    """
    from local_llm.models.users import Users
    from local_llm.utils.user_purge import purge_user

    if await Users.get_user_by_id(BENCHMARK_USER_ID) is not None and not await purge_user(BENCHMARK_USER_ID):
        raise RuntimeError('the benchmark account could not be emptied')
    return await ensure_benchmark_user()
