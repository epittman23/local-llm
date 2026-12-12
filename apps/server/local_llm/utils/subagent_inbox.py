"""Messages the owner sends a running sub-agent, and what its parent chat's Agents tab needs to know of it.

docs/plans/chat-visibility.md, Phase 3. A sub-agent's run opens its inbox
(`subagent:inbox:{chat id}:open`) as it starts. The steer endpoint pushes a
message only while the inbox is open, in one Lua step, so a message is
either refused or queued, never queued after the reply stopped looking. The
reply drains the queue before each continuation; as it ends it closes the
inbox and looks once more, continuing if a message arrived meanwhile.
"""

import time

from local_llm.utils.json_codec import JSONCodec
from local_llm.utils.misc import OWNER_MESSAGE_TYPE

#: How long an open inbox lasts without its run closing it (a run killed with the process).
INBOX_TTL = 24 * 3600
#: How long a running sub-agent's latest context reading is kept for its parent's Agents tab.
CONTEXT_TTL = 24 * 3600

_PUSH_IF_OPEN = """
if redis.call('exists', KEYS[1]) == 0 then return 0 end
redis.call('rpush', KEYS[2], ARGV[1])
redis.call('expire', KEYS[2], ARGV[2])
return 1
"""


def _queue_key(chat_id: str) -> str:
    return f'subagent:inbox:{chat_id}'


def _open_key(chat_id: str) -> str:
    return f'subagent:inbox:{chat_id}:open'


def _running_key(chat_id: str) -> str:
    return f'subagent:running:{chat_id}'


def _context_key(chat_id: str) -> str:
    return f'subagent:context:{chat_id}'


async def open_inbox(redis, chat_id: str) -> None:
    await redis.set(_open_key(chat_id), '1', ex=INBOX_TTL)


async def mark_running(redis, chat_id: str) -> None:
    """The sub-agent's own run started: until it ends, the Agents tab shows it running and it takes messages.

    Its chat task can outlive the run (a background sub-agent's task goes on
    to wake its parent), so the task alone does not say the run is going.
    """
    await redis.set(_running_key(chat_id), '1', ex=INBOX_TTL)


async def is_running(redis, chat_id: str) -> bool:
    return bool(await redis.get(_running_key(chat_id)))


async def close_inbox(redis, chat_id: str) -> bool:
    """Close the inbox; True when messages are still waiting (the inbox is then open again, to drain them)."""
    await redis.delete(_open_key(chat_id))
    if await redis.llen(_queue_key(chat_id)):
        await open_inbox(redis, chat_id)
        return True
    return False


async def shut_inbox(redis, chat_id: str) -> None:
    """Take no more messages; any still queued are dropped when the run ends."""
    await redis.delete(_open_key(chat_id))


async def discard_inbox(redis, chat_id: str) -> None:
    """At the end of a run, stopped or not: it no longer runs, nothing more is taken, and nothing left is kept."""
    await redis.delete(_running_key(chat_id), _open_key(chat_id), _queue_key(chat_id))


async def push_message(redis, chat_id: str, content: str, user_id: str) -> bool:
    """Queue the owner's message for the running sub-agent; False when its inbox is closed (it has ended)."""
    message = JSONCodec.dumps({'content': content, 'user_id': user_id, 'timestamp': int(time.time())})
    pushed = await redis.eval(_PUSH_IF_OPEN, 2, _open_key(chat_id), _queue_key(chat_id), message, INBOX_TTL)
    return bool(pushed)


async def drain_messages(redis, chat_id: str) -> list[dict]:
    """Take every queued message, oldest first, as output items for the reply."""
    key = _queue_key(chat_id)
    raw = await redis.lpop(key, 1000) or []
    items = []
    for entry in raw:
        try:
            message = JSONCodec.loads(entry)
        except Exception:
            continue
        content = str(message.get('content') or '').strip()
        if content:
            items.append(
                {
                    'type': OWNER_MESSAGE_TYPE,
                    'text': content,
                    'timestamp': message.get('timestamp') or int(time.time()),
                }
            )
    return items


async def store_context(redis, chat_id: str, context: dict) -> None:
    await redis.set(_context_key(chat_id), JSONCodec.dumps(context), ex=CONTEXT_TTL)


async def read_context(redis, chat_id: str) -> dict | None:
    raw = await redis.get(_context_key(chat_id))
    if not raw:
        return None
    try:
        value = JSONCodec.loads(raw)
    except Exception:
        return None
    return value if isinstance(value, dict) else None


async def notify_parent(user_id: str, parent_chat_id: str, child_chat_id: str, change: dict) -> None:
    """Tell the parent chat's page that one of its sub-agents changed (`chat:subagents`)."""
    from local_llm.socket.main import sio

    await sio.emit(
        'events',
        {
            'chat_id': parent_chat_id,
            'message_id': None,
            'data': {'type': 'chat:subagents', 'data': {'id': child_chat_id, **change}},
        },
        room=f'user:{user_id}',
    )
