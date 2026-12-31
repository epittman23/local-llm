from __future__ import annotations

import asyncio
import logging
import re
import time
from dataclasses import dataclass
from typing import Any
from uuid import uuid4

import aiohttp
from fastapi.responses import JSONResponse

from local_llm.env import AIOHTTP_CLIENT_SESSION_SSL
from local_llm.models.chats import Chats
from local_llm.models.config import Config
from local_llm.utils.chat_id import is_saved_chat_id
from local_llm.utils.json_codec import JSONCodec
from local_llm.utils.misc import (
    STEPS_SUMMARY_TYPE,
    convert_output_to_messages,
    get_content_from_message,
    get_last_user_message,
    get_message_list,
    get_output_text,
    steps_since_summary,
)
from local_llm.utils.payload import apply_params_to_form_data
from local_llm.utils.task import fill_task_template

log = logging.getLogger(__name__)

DEFAULT_CONTEXT_COMPACTION_PROMPT = """### Task:
Summarize the conversation history that will be compacted out of the active chat context.

### Instructions:
- Preserve key decisions, user preferences, and constraints.
- Preserve files, artifacts, tool results, and code changes that matter going forward.
- Preserve the current task state, unresolved questions, and next steps.
- Be factual and specific. Do not invent details.
- Keep the summary concise, but complete enough for the assistant to continue without the removed messages.

### Previous Summary:
{{PREVIOUS_SUMMARY}}

### Messages Being Compacted:
{{COMPACTED_MESSAGES}}

### Recent Messages Kept In Context:
{{RECENT_MESSAGES}}"""


#: Compaction summarizes only what is worth at least this fraction (1/N) of the threshold.
MIN_COMPACTED_SHARE = 8


async def compaction_status(event_emitter, description: str, *, done: bool, error: bool = False) -> None:
    """A line on the reply's status (shown by the chat and stored with the reply), best-effort."""
    if not event_emitter:
        return
    try:
        await event_emitter(
            {
                'type': 'status',
                'data': {
                    'action': 'context_compaction',
                    'description': description,
                    'done': done,
                    **({'error': True} if error else {}),
                },
            }
        )
    except Exception:
        log.exception('could not emit the compaction status')


async def compact_messages_for_request(
    request,
    user,
    messages: list[dict],
    metadata: dict,
    model_id: str,
    models: dict,
    system_prompt: str = '',
) -> tuple[list[dict], str | None, bool]:
    """The chat's messages to send, the summary of those left out (None without one), and whether it was written now.

    Past the threshold, the messages before the cut (_find_compaction_boundary)
    are summarized, and the summary is stored on the first one kept, where the
    next request starts from. A summary that fails leaves the messages as they
    were, still starting from the last summary.
    """
    config = await _load_config()
    if not config['enable']:
        return messages, None, False

    system_messages = [messages[0]] if messages and messages[0].get('role') == 'system' else []
    messages = messages[1:] if system_messages else messages

    messages, previous_summary = _apply_latest_summary_checkpoint(messages)
    unchanged = [*system_messages, *messages], previous_summary, False
    # Kept with the reply's context reading: which summary the request it measures started from.
    metadata['context_summary_at'] = messages[0].get('id') if previous_summary else None
    if len(messages) < 3:
        return unchanged
    model = (models or {}).get(model_id)
    window = await context_window(request, model)
    token_threshold = _resolve_token_threshold(
        config['token_threshold'],
        config['token_cap'],
        metadata,
        window=window,
        reserve=answer_reserve(model, metadata.get('params') or {}, window) if window else None,
    )
    size = await _request_tokens(metadata.get('chat_id'), messages, system_prompt, previous_summary)
    if token_threshold <= 0 or size <= token_threshold:
        return unchanged

    boundary = _find_compaction_boundary(messages, config['retention_percentage'], token_threshold)
    compacted_messages = messages[:boundary]
    recent_messages = messages[boundary:]
    if not compacted_messages:
        # What fills the request is in the part kept: a summary would cost a request and free nothing.
        return unchanged

    event_emitter = None
    if metadata.get('chat_id') and metadata.get('message_id'):
        from local_llm.socket.main import get_event_emitter

        event_emitter = await get_event_emitter(metadata)

    await compaction_status(event_emitter, 'Summarizing earlier messages', done=False)
    try:
        summary = await _generate_summary(
            request,
            user,
            model_id,
            models,
            compacted_messages,
            recent_messages,
            previous_summary,
            config['prompt_template'],
            char_budget=token_threshold * 2,
        )
    except asyncio.CancelledError:
        # The reply was stopped: its status line must not go on saying so.
        await compaction_status(event_emitter, 'Earlier messages not summarized', done=True)
        raise
    except Exception:
        log.exception(
            'Context compaction failed for chat=%s; sending the messages as they are', metadata.get('chat_id')
        )
        await compaction_status(event_emitter, 'Earlier messages not summarized', done=True, error=True)
        return unchanged

    chat_id = metadata.get('chat_id')
    checkpoint_message_id = (
        recent_messages[0].get('id') or metadata.get('user_message_id') or metadata.get('message_id')
    )
    if is_saved_chat_id(chat_id) and checkpoint_message_id:
        await Chats.upsert_message_to_chat_by_id_and_message_id(
            chat_id,
            checkpoint_message_id,
            {'contextSummary': summary},
            touch=False,
        )

    log.info(
        'Compacted chat context for chat=%s checkpoint=%s response=%s dropped=%d kept=%d summary_chars=%d',
        chat_id,
        checkpoint_message_id,
        metadata.get('message_id'),
        len(compacted_messages),
        len(recent_messages),
        len(summary),
    )
    metadata['context_summary_at'] = checkpoint_message_id
    await compaction_status(event_emitter, 'Earlier messages summarized', done=True)

    return [*system_messages, *recent_messages], summary, True


#: The least a reply's steps hold, in tokens, for `/compact` to summarize them: under it a summary saves little.
MIN_STEPS_TOKENS = 500


async def compact_chat_branch(request, user, chat: Any, model_id: str, models: dict) -> dict:
    """Compact a saved chat now, whatever its size (the chat's `/compact`).

    The last question and its answer stay. What comes before them is
    summarized as compact_messages_for_request does, with the summary stored
    on that question; and the answer's own tool steps are summarized as
    compact_output_steps does, with a summary item before its final text.
    The result says what was done, and holds the context reading now stored
    on the answer, an estimate until the next request measures it.
    """
    config = await _load_config()
    if not config['enable']:
        return {'ok': True, 'compacted': False, 'reason': 'disabled'}

    chat_data = chat.chat or {}
    history = chat_data.get('history') or {}
    current_id = getattr(chat, 'current_message_id', None) or history.get('currentId')
    if not current_id:
        return {'ok': True, 'compacted': False, 'reason': 'too_short'}

    messages_map = await Chats.get_messages_map_by_chat_id(chat.id) or history.get('messages') or {}
    messages, previous_summary = _apply_latest_summary_checkpoint(get_message_list(messages_map, current_id))
    boundary = next((idx for idx in reversed(range(len(messages))) if messages[idx].get('role') == 'user'), 0)
    compacted_messages, recent_messages = messages[:boundary], messages[boundary:]
    reply = recent_messages[-1] if recent_messages and recent_messages[-1].get('role') == 'assistant' else None
    steps, cut, steps_summary = _finished_steps(reply)
    if not compacted_messages and not steps:
        return {'ok': True, 'compacted': False, 'reason': 'too_short'}

    window = await context_window(request, (models or {}).get(model_id))
    metadata = {'params': chat_data.get('params') or {}}
    threshold = _resolve_token_threshold(config['token_threshold'], config['token_cap'], metadata, window=window)

    async def summarize_history() -> str | None:
        if not compacted_messages:
            return None
        return await _generate_summary(
            request,
            user,
            model_id,
            models,
            compacted_messages,
            recent_messages,
            previous_summary,
            config['prompt_template'],
            char_budget=threshold * 2,
        )

    async def summarize_reply() -> str | None:
        if not steps:
            return None
        task = get_last_user_message(recent_messages) or ''
        return await summarize_steps(
            request, user, model_id, models, task, steps, steps_summary, char_budget=threshold * 2
        )

    summary, new_steps_summary = await asyncio.gather(summarize_history(), summarize_reply())

    # The chat may have changed meanwhile. Storing on a deleted message would make a new, empty one.
    now = await Chats.get_messages_map_by_chat_id(chat.id) or {}
    if recent_messages[0]['id'] not in now:
        raise ValueError('the last question was deleted while the chat was compacted')
    # An edited reply's steps are left as they are now stored.
    stored = now.get(reply['id']) if reply else None
    context = None
    if reply and stored and all(stored.get(key) == reply.get(key) for key in ('content', 'output')):
        update = {'content': reply.get('content')}
        if new_steps_summary:
            output = reply['output']
            item = steps_summary_item(new_steps_summary, len(steps))
            update['output'] = [*output[:cut], item, *output[cut:]]
        context = _context_after_compaction(
            chat_data, [*recent_messages[:-1], {**reply, **update}], summary or previous_summary, window, threshold
        )
        await Chats.upsert_message_to_chat_by_id_and_message_id(
            chat.id, reply['id'], {**update, 'context': context}, touch=False
        )
    if summary:
        await Chats.upsert_message_to_chat_by_id_and_message_id(
            chat.id, recent_messages[0]['id'], {'contextSummary': summary}, touch=False
        )

    return {
        'ok': True,
        'compacted': True,
        'dropped_messages': len(compacted_messages),
        'kept_messages': len(recent_messages),
        'summarized_steps': len(steps),
        'summary_chars': len(summary or '') + len(new_steps_summary or ''),
        'context': context,
    }


def _finished_steps(reply: dict | None) -> tuple[list[dict], int, str | None]:
    """A finished reply's steps up to its final text, for `/compact`: (steps, index after them, their last summary).

    No steps when there is little in them, or when the reply still waits for
    something (an approval, an answer), since it resumes from them.
    """
    output = (reply or {}).get('output')
    if not isinstance(output, list) or (reply or {}).get('done') is False:
        return [], 0, None
    ends = [idx + 1 for idx, item in enumerate(output) if item.get('type') in _ROUND_END_TYPES]
    summaries = [idx for idx, item in enumerate(output) if item.get('type') == STEPS_SUMMARY_TYPE]
    start = summaries[-1] + 1 if summaries else 0
    cut = ends[-1] if ends else 0
    steps = output[start:cut]
    if estimate_steps_tokens(steps) < MIN_STEPS_TOKENS:
        return [], 0, None
    return steps, cut, output[summaries[-1]].get('text') if summaries else None


def _context_after_compaction(
    chat_data: dict, messages: list[dict], summary: str | None, window: int | None, threshold: int
) -> dict:
    """The context reading of a chat just compacted: its last one with the messages estimated anew.

    The system prompt and the tools are taken from the last reading, since
    they are only known while a request is made.
    """
    stored = ((chat_data.get('history') or {}).get('messages') or {}).get(messages[-1]['id']) or {}
    last = stored.get('context') or {}
    parts = last.get('breakdown') or {}
    breakdown = {
        'system': parts.get('system') or 0,
        'tools': parts.get('tools') or 0,
        'messages': _estimate_history_tokens(messages) + _estimate_tokens(summary),
        'steps': 0,
        'summary': 0,
    }
    used = sum(breakdown.values())
    return {
        'used': used,
        'estimated': used,
        'measured': False,
        'window': window or last.get('window'),
        'threshold': last.get('threshold') or threshold,
        'breakdown': breakdown,
        **({'summary_at': messages[0]['id']} if summary else {}),
    }


async def _load_config() -> dict:
    values = await Config.get_many(
        'chat.context_compaction.enable',
        'chat.context_compaction.token_threshold',
        'chat.context_compaction.token_cap',
        'chat.context_compaction.retention_percentage',
        'chat.context_compaction.prompt_template',
    )
    token_threshold = _parse_positive_int(values.get('chat.context_compaction.token_threshold')) or 80000
    return {
        'enable': bool(values.get('chat.context_compaction.enable', False)),
        'token_threshold': token_threshold,
        'token_cap': _parse_positive_int(values.get('chat.context_compaction.token_cap')) or token_threshold,
        'retention_percentage': _clamp_retention_percentage(values.get('chat.context_compaction.retention_percentage')),
        'prompt_template': values.get('chat.context_compaction.prompt_template', '') or '',
    }


def _parse_positive_int(value: Any) -> int | None:
    try:
        parsed = int(value)
    except (TypeError, ValueError):
        return None
    return parsed if parsed > 0 else None


def _clamp_retention_percentage(value: Any) -> int:
    try:
        parsed = int(value)
    except (TypeError, ValueError):
        parsed = 40
    return min(50, max(10, parsed))


def _resolve_token_threshold(
    global_threshold: int,
    global_cap: int,
    metadata: dict,
    *,
    window: int | None = None,
    reserve: int | None = None,
) -> int:
    """The entry's or global threshold, capped, and below the model's window less the room kept for its answer.

    A reserve over half the window (a `max_tokens` near or past the window's
    size) takes a quarter of it instead, so the threshold never drops so low
    that every request compacts.
    """
    configured_threshold = _parse_positive_int((metadata.get('params') or {}).get('compact_token_threshold'))
    threshold = min(configured_threshold or global_threshold, global_cap)
    if window:
        if reserve is None or reserve > window // 2:
            reserve = window // 4
        threshold = min(threshold, window - reserve)
    return threshold


def answer_reserve(model: dict | None, body: dict, context_length: int) -> int:
    """Tokens kept for the answer, the system prompt and the tool schemas.

    The request's own `max_tokens` (a chat's Advanced Params), then the
    entry's, else a quarter of the window. Zero and the slider's negative
    settings (no limit, fill the context) take the quarter.
    """
    params = ((model or {}).get('info') or {}).get('params') or {}
    for value in (body.get('max_tokens'), body.get('max_completion_tokens'), params.get('max_tokens')):
        if isinstance(value, int) and not isinstance(value, bool) and value > 0:
            return value
    return context_length // 4


# --- the model's context window ------------------------------------------------

#: How long a served window is trusted: serving another profile restarts llama-server with another window.
SERVED_WINDOW_TTL = 60.0
#: How long a connection that answers without a window (OpenRouter's 404 for /props) is not asked again.
NO_SERVED_WINDOW_TTL = 600.0
#: How long an unreachable or failing connection (llama-server down or loading) is not asked again.
UNREACHABLE_WINDOW_TTL = 15.0
_PROPS_TIMEOUT = aiohttp.ClientTimeout(total=2)
_served_windows: dict[str, tuple[float, int | None]] = {}
#: Each `/props` URL's image-input answer, read with its window: True, False or None (not reported).
_served_vision: dict[str, bool | None] = {}
#: Each `/props` URL's reasoning controls, read with its window; None when it reports none.
_served_reasoning: dict[str, ReasoningControls | None] = {}
_props_locks: dict[str, asyncio.Lock] = {}


@dataclass(frozen=True)
class ReasoningControls:
    """What a served model's chat template does with a request's `reasoning_effort`."""

    #: The levels that change its prompt, in llama-server's order; empty when it has none.
    levels: tuple[str, ...]
    #: Whether `none` turns its thinking off.
    off: bool


def _connection_index(model: dict | None, lookup) -> int | None:
    """The OpenAI connection (`urlIdx`) serving a model, through its base model for a workspace preset."""
    seen = set()
    while isinstance(model, dict) and model.get('id') not in seen:
        seen.add(model.get('id'))
        idx = model.get('urlIdx')
        if isinstance(idx, int) and not isinstance(idx, bool):
            return idx
        base_model_id = (model.get('info') or {}).get('base_model_id')
        model = lookup(base_model_id) if base_model_id else None
    return None


def _props_url(base_url: str) -> str:
    base = base_url.rstrip('/')
    return f'{base[:-3] if base.endswith("/v1") else base}/props'


def _window_from_props(props: Any) -> int | None:
    if not isinstance(props, dict):
        return None
    settings = props.get('default_generation_settings')
    for value in ((settings or {}).get('n_ctx') if isinstance(settings, dict) else None, props.get('n_ctx')):
        if isinstance(value, int) and not isinstance(value, bool) and value > 0:
            return value
    return None


async def _props_target(request, model: dict | None) -> tuple[str, str] | None:
    """(`/props` URL, API key) of the OpenAI connection serving a model; None when no connection serves it."""
    state = getattr(getattr(request, 'app', None), 'state', None)
    tables = [getattr(state, 'MODELS', None) or {}, getattr(state, 'OPENAI_MODELS', None) or {}]
    idx = _connection_index(model, lambda model_id: next((t[model_id] for t in tables if model_id in t), None))
    if idx is None:
        return None

    from local_llm.routers.openai import get_openai_connection

    try:
        url, key, _ = await get_openai_connection(idx)
    except Exception:
        return None
    return _props_url(url), key


async def served_context_length(request, model: dict | None) -> int | None:
    """The window the model's connection serves, read from llama-server's `GET /props`; None when it reports none.

    Cached per connection URL: a window for SERVED_WINDOW_TTL; a definite
    answer without one (a 404, a 401) for NO_SERVED_WINDOW_TTL, so a cloud
    connection is asked at most once per ten minutes; a connection error, a
    timeout or a 5xx (a model still loading) for UNREACHABLE_WINDOW_TTL, so
    a model served a moment later is seen. Concurrent requests for one URL
    wait for one answer.
    """
    target = await _props_target(request, model)
    return await _read_props(*target) if target else None


async def served_vision(request, model: dict | None) -> bool | None:
    """Whether the model's connection takes images, from `/props`' `modalities` (llama-server); None when unknown.

    llama-server reports `vision: false` when it was started without a
    multimodal projector (`--mmproj`), and then refuses any request that
    holds an image. Read and cached with the window (`served_context_length`).
    """
    target = await _props_target(request, model)
    if not target:
        return None
    await _read_props(*target)
    return _served_vision.get(target[0])


def _vision_from_props(props: Any) -> bool | None:
    modalities = props.get('modalities') if isinstance(props, dict) else None
    vision = modalities.get('vision') if isinstance(modalities, dict) else None
    return vision if isinstance(vision, bool) else None


async def served_reasoning(request, model: dict | None) -> ReasoningControls | None:
    """The reasoning controls of the model its connection serves; None when it reports none (a cloud connection).

    A llama-server is asked each time, not answered from the cache: another
    profile may have been served since, with other levels. A connection that
    reported no window is still left alone until its entry expires.
    """
    target = await _props_target(request, model)
    if not target:
        return None
    url = target[0]
    cached, vision = _served_windows.get(url), _served_vision.get(url)
    if cached and cached[1]:
        _served_windows.pop(url, None)
    window = await _read_props(*target)
    if cached and cached[1] and window is None:
        # Too busy to answer, say: a chat's compaction still needs the window known until now.
        _served_windows[url], _served_vision[url] = cached, vision
    return _served_reasoning.get(url)


#: Every level llama-server tries on a template (common/jinja/caps.cpp, build 13085).
_PROBED_LEVELS = frozenset({'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'})


def _reasoning_from_props(props: Any) -> ReasoningControls | None:
    """The controls in `/props`: the levels llama-server found by rendering the template, and whether it can go without.

    A template that only writes the level into its prompt (gpt-oss) renders
    every probed level differently, so all of them are reported, though the
    model knows low, medium and high: those three are kept, and `none` is not
    taken as Off, because the model still thinks under it (measured
    2026-12-24). Otherwise thinking can be turned off when the template reads
    `enable_thinking`, which llama-server sets for `none`, or lists `none`.
    """
    caps = props.get('chat_template_caps') if isinstance(props, dict) else None
    if not isinstance(caps, dict):
        return None
    reported = caps.get('reasoning_effort_levels')
    levels = [level for level in reported if isinstance(level, str)] if isinstance(reported, list) else []
    template = props.get('chat_template')
    switchable = isinstance(template, str) and 'enable_thinking' in template
    if _PROBED_LEVELS.issubset(levels):
        return ReasoningControls(levels=('low', 'medium', 'high'), off=switchable)
    return ReasoningControls(
        levels=tuple(level for level in levels if level != 'none'), off=switchable or 'none' in levels
    )


async def _read_props(props_url: str, key: str) -> int | None:
    """The window at `props_url`, from the cache or asked once per expiry; records its other answers beside it."""
    cached = _served_windows.get(props_url)
    if cached and cached[0] > time.monotonic():
        return cached[1]

    async with _props_locks.setdefault(props_url, asyncio.Lock()):
        cached = _served_windows.get(props_url)
        if cached and cached[0] > time.monotonic():
            return cached[1]
        window, vision, reasoning, ttl = None, None, None, UNREACHABLE_WINDOW_TTL
        try:
            async with aiohttp.ClientSession(timeout=_PROPS_TIMEOUT, trust_env=True) as session:
                async with session.get(
                    props_url,
                    headers={'Authorization': f'Bearer {key}'} if key else {},
                    ssl=AIOHTTP_CLIENT_SESSION_SSL,
                    allow_redirects=False,
                ) as response:
                    if response.status == 200:
                        props = await response.json(content_type=None, loads=JSONCodec.loads)
                        window, vision = _window_from_props(props), _vision_from_props(props)
                        reasoning = _reasoning_from_props(props)
                    if response.status < 500:
                        ttl = SERVED_WINDOW_TTL if window else NO_SERVED_WINDOW_TTL
        except Exception as e:
            log.debug('No served context window at %s: %s', props_url, e)
        _served_windows[props_url] = (time.monotonic() + ttl, window)
        _served_vision[props_url] = vision
        _served_reasoning[props_url] = reasoning
        return window


async def model_takes_images(request, model: dict | None) -> bool:
    """False when the model's entry has Vision turned off, or its llama-server was started without image input.

    Unknown counts as yes: a cloud connection has no `/props`, and its
    entry's Vision setting is on unless turned off.
    """
    capabilities = (((model or {}).get('info') or {}).get('meta') or {}).get('capabilities')
    if isinstance(capabilities, dict) and capabilities.get('vision') is False:
        return False
    return await served_vision(request, model) is not False


def _entry_context_length(model: dict | None) -> int | None:
    value = (((model or {}).get('info') or {}).get('meta') or {}).get('contextLength')
    return value if isinstance(value, int) and not isinstance(value, bool) and value > 0 else None


async def context_window(request, model: dict | None) -> int | None:
    """The model's context window: what its connection serves, else its entry's `contextLength`, else None."""
    return await served_context_length(request, model) or _entry_context_length(model)


def _usage_token_count(usage: dict) -> int:
    prompt_tokens = int(usage.get('prompt_tokens') or usage.get('prompt_eval_count') or 0)
    if not prompt_tokens and (usage.get('prompt_n') is not None or usage.get('cache_n') is not None):
        prompt_tokens = int(usage.get('prompt_n') or 0) + int(usage.get('cache_n') or 0)
    if not prompt_tokens:
        prompt_tokens = int(usage.get('input_tokens') or 0)

    completion_tokens = int(
        usage.get('completion_tokens')
        or usage.get('output_tokens')
        or usage.get('eval_count')
        or usage.get('predicted_n')
        or 0
    )
    return prompt_tokens + completion_tokens


async def get_chat_context_usage(chat: Any, model_id: str | None = None) -> dict | None:
    chat_data = chat.chat or {}
    history = chat_data.get('history') or {}
    current_id = getattr(chat, 'current_message_id', None) or history.get('currentId')
    if not current_id:
        current_id = chat_data.get('currentId') or chat_data.get('branchPointMessageId')
    if not current_id and isinstance(chat_data.get('messages'), list) and chat_data['messages']:
        current_id = chat_data['messages'][-1].get('id')
    if not current_id:
        return None

    messages_map = await Chats.get_messages_map_by_chat_id(chat.id)
    messages = get_message_list(messages_map or history.get('messages') or {}, current_id)
    if not messages:
        return None

    config = await _load_config()
    if not config['enable']:
        return None

    params = ((chat.chat or {}).get('params') or {}).copy()
    if model_id:
        params['model'] = model_id
    threshold = _resolve_token_threshold(config['token_threshold'], config['token_cap'], {'params': params})
    messages, previous_summary = _apply_latest_summary_checkpoint(messages)

    return _build_context_usage(_history_tokens(messages, '', previous_summary), threshold)


def _build_context_usage(tokens: int, threshold: int) -> dict:
    return {
        'tokens': tokens,
        'estimated_tokens': tokens,
        'threshold': threshold,
        'percent': round((tokens / threshold) * 100) if threshold > 0 else 0,
        'source': 'estimated',
    }


def _apply_latest_summary_checkpoint(messages: list[dict]) -> tuple[list[dict], str | None]:
    summary = None
    summary_idx = None

    for idx, message in enumerate(messages):
        value = message.get('contextSummary') or message.get('context_summary')
        if isinstance(value, str) and value.strip():
            summary = value
            summary_idx = idx

    if summary_idx is None:
        return messages, None
    return messages[summary_idx:], summary


async def _request_tokens(chat_id: str | None, messages: list[dict], system_prompt: str, summary: str | None) -> int:
    """The size of the chat's next request, from the reading its context meter shows when there is one.

    A reply stores the size of its last request (`context`), tools and files
    included. It counts when that request started where this one does: from
    the same summary (`summary_at`, the message that holds it), or from none.
    Otherwise the messages are estimated, and the last reading gives the
    system prompt's and the tools' share.
    """
    chat = await Chats.get_chat_by_id(chat_id) if chat_id and is_saved_chat_id(chat_id) else None
    history = (chat.chat or {}).get('history') if chat else None
    stored = (history or {}).get('messages') or {}
    start = messages[0].get('id') if summary else None
    for idx in range(len(messages) - 1, -1, -1):
        reading = (stored.get(messages[idx].get('id')) or {}).get('context')
        if not isinstance(reading, dict) or not isinstance(reading.get('used'), int) or reading['used'] <= 0:
            continue
        if reading.get('summary_at') == start:
            answer = _estimate_tokens(get_content_from_message(messages[idx]))
            return reading['used'] + answer + _estimate_history_tokens(messages[idx + 1 :])
        parts = reading.get('breakdown') or {}
        fixed = (parts.get('system') or 0) + (parts.get('tools') or 0)
        return max(fixed, _estimate_tokens(system_prompt)) + _history_tokens(messages, '', summary)
    return _history_tokens(messages, system_prompt, summary)


def _history_tokens(messages: list[dict], system_prompt: str, summary: str | None) -> int:
    """The size of a request holding `messages`: from the last reply whose usage measured one, else estimated.

    A reply that ran tools made a request per round, and its stored usage is
    their sum: ten rounds of 30,000 tokens read as 300,000. Such a reply is
    estimated from the messages it is sent as. So are all of them after a
    compaction, since a reply kept whole may have measured the chat before it.
    """
    for idx in range(-1 if summary else len(messages) - 1, -1, -1):
        usage = messages[idx].get('usage') or (messages[idx].get('info') or {}).get('usage')
        if _ran_steps(messages[idx]) or not isinstance(usage, dict):
            continue
        if tokens := _usage_token_count(usage):
            return tokens + _estimate_history_tokens(messages[idx + 1 :])
    return _estimate_tokens(system_prompt) + _estimate_tokens(summary or '') + _estimate_history_tokens(messages)


def _ran_steps(message: dict) -> bool:
    output = message.get('output')
    return isinstance(output, list) and any(
        isinstance(item, dict) and item.get('type') in _ROUND_END_TYPES for item in output
    )


def _estimate_history_tokens(messages: list[dict]) -> int:
    """Stored messages' size, about as they are sent: a reply as its text, calls and results, from its last steps
    summary on, not as its stored items beside their text. Its thinking is left out, which llama.cpp is also sent."""
    sent = []
    for message in messages:
        output = message.get('output')
        replayed = convert_output_to_messages(output, flatten_tool_images=True) if isinstance(output, list) else []
        sent += replayed or [{key: value for key, value in message.items() if key != 'output'}]
    return _estimate_messages_tokens(sent)


def _find_compaction_boundary(messages: list[dict], retention_percentage: int, threshold: int) -> int:
    """Where to cut the chat, always at a user message; 0 when no cut is worth a summary.

    It is the last one that leaves the newest part (the retention
    percentage, at least two messages) whole. When too little comes before
    it, or what it keeps is past the threshold by itself (one huge reply
    near the end), a later one is taken: the first that is worth it and
    fits, else the last that is worth it.
    """
    retention_percentage = _clamp_retention_percentage(retention_percentage)
    keep_count = max(2, len(messages) * retention_percentage // 100)
    target = max(1, len(messages) - keep_count)
    boundaries = [idx for idx, message in enumerate(messages) if message.get('role') == 'user' and idx > 0]
    preferred = max((idx for idx in boundaries if idx <= target), default=0)
    worth = [
        idx
        for idx in boundaries
        if idx >= preferred and _estimate_history_tokens(messages[:idx]) >= threshold // MIN_COMPACTED_SHARE
    ]
    fitting = (idx for idx in worth if _estimate_history_tokens(messages[idx:]) <= threshold)
    return next(fitting, worth[-1] if worth else 0)


def _summary_view(messages: list[dict], char_budget: int | None) -> list[dict]:
    """Messages as the summary prompt shows them: a reply with its steps (calls, paths, results), not only its text.

    With `char_budget` they fit in it together: the longest are cut in the
    middle, and what the short ones leave goes to them.
    """
    view = []
    for message in messages:
        if _ran_steps(message):
            content = _steps_text(steps_since_summary(message['output']), char_budget or 40_000)
        else:
            content = get_content_from_message(message) or ''
        view.append({'role': message.get('role', 'unknown'), 'content': content})
    if char_budget:
        left = char_budget
        for rest, item in enumerate(sorted(view, key=lambda m: len(m['content']))):
            item['content'] = _clip_middle(item['content'], max(200, left // (len(view) - rest)))
            left -= len(item['content'])
    return view


async def _generate_summary(
    request,
    user,
    model_id: str,
    models: dict,
    compacted_messages: list[dict],
    recent_messages: list[dict],
    previous_summary: str | None,
    summary_prompt_template: str,
    char_budget: int | None = None,
) -> str:
    """A summary of `compacted_messages`, written by the compaction model; raises when it writes none.

    `char_budget` bounds the messages summarized, so the request stays inside
    the window it is meant to protect; the recent ones get an eighth of it.
    """
    summary_prompt_template = summary_prompt_template.strip() or DEFAULT_CONTEXT_COMPACTION_PROMPT
    compacted = _summary_view(compacted_messages, char_budget)
    recent = _summary_view(recent_messages, char_budget // 8 if char_budget else None)
    all_messages = [*compacted, *recent]
    prompt = await fill_task_template(
        summary_prompt_template,
        user,
        get_last_user_message(all_messages),
        all_messages,
        literals={'{{PREVIOUS_SUMMARY}}': previous_summary or ''},
        message_variables={'COMPACTED_MESSAGES': compacted, 'RECENT_MESSAGES': recent},
    )
    summary = await _summary_completion(request, user, model_id, models, prompt)
    if not summary:
        raise ValueError('The compaction model wrote no summary')
    return summary


#: The answer room for a summary written without thinking, when the task model sets none.
SUMMARY_MAX_TOKENS = 4096
#: The room for a summary by a model that thinks first: its thinking counts too.
THINKING_SUMMARY_MAX_TOKENS = 16_384


async def _summary_completion(request, user, model_id: str, models: dict, prompt: str) -> str:
    """A summary by the compaction model (else the chat's): its finished answer, or '' when it wrote none.

    A thinking model can spend the whole answer on its thinking and write
    nothing (qwen3.8-flash did, at 4,096 tokens), so it is asked first with
    thinking off, or at its lowest level when it cannot go without. When that
    is refused or gives no answer it is asked once more its usual way, with
    room to think. Task model params set by the admin apply to both.
    """
    task_config = await Config.get_many(
        'task.model.params',
        'chat.context_compaction.model',
    )
    context_compaction_model = task_config.get('chat.context_compaction.model')
    task_model_id = context_compaction_model if context_compaction_model in models else model_id
    if task_model_id not in models:
        raise ValueError('No available model for context compaction')
    model = models[task_model_id]

    task_params = task_config.get('task.model.params') or {}
    if not isinstance(task_params, dict):
        task_params = {}
    task_params = {key: value for key, value in task_params.items() if value is not None and value != ''}

    window = await context_window(request, model)
    room = min(THINKING_SUMMARY_MAX_TOKENS, window // 4) if window else THINKING_SUMMARY_MAX_TOKENS
    usual = task_params or {'max_tokens': room}
    attempts = [usual]
    if 'reasoning_effort' not in task_params and (effort := await _least_effort(request, model)):
        attempts.insert(
            0, {**(task_params or {'max_tokens': min(SUMMARY_MAX_TOKENS, room)}), 'reasoning_effort': effort}
        )

    for number, params in enumerate(attempts, start=1):
        last = number == len(attempts)
        try:
            summary, problem = _read_summary(
                await _summary_request(request, user, model, task_model_id, prompt, params)
            )
        except Exception as e:
            if last:
                raise
            summary, problem = '', str(e)
        if summary:
            return summary
        log.warning('Summary attempt %d of %d by %s gave no answer: %s', number, len(attempts), task_model_id, problem)
    return ''


async def _least_effort(request, model: dict) -> str | None:
    """The `reasoning_effort` that makes the model think least: `none`, or the lowest level of one that must think.

    None when its server says it has no control. A cloud connection reports
    nothing and is asked for `none`; one that refuses it is asked again without.
    """
    controls = await served_reasoning(request, model)
    if controls is None or controls.off:
        return 'none'
    return controls.levels[0] if controls.levels else None


async def _summary_request(request, user, model: dict, model_id: str | None, prompt: str, params: dict) -> Any:
    from local_llm.utils.chat import generate_chat_completion

    payload = {
        'model': model_id,
        'messages': [{'role': 'user', 'content': prompt}],
        'stream': False,
        'metadata': {
            **(request.state.metadata if hasattr(request.state, 'metadata') else {}),
            'task': 'context_compaction',
        },
    }
    payload = apply_params_to_form_data(payload, model, params)
    return await generate_chat_completion(request, form_data=payload, user=user)


def _read_summary(response: Any) -> tuple[str, str]:
    """(the finished answer of a completion or '', why there is none). Thinking is never taken for the answer."""
    if isinstance(response, list) and len(response) == 1:
        response = response[0]

    if isinstance(response, JSONResponse):
        try:
            response = JSONCodec.loads(response.body.decode('utf-8', 'replace'))
        except Exception:
            return '', 'the answer could not be read'

    if not isinstance(response, dict):
        return '', 'the answer could not be read'
    if response.get('error') or response.get('detail'):
        return '', f'the model server refused: {str(response.get("error") or response.get("detail"))[:300]}'

    choices = response.get('choices') or []
    if choices:
        if choices[0].get('finish_reason') == 'length':
            return '', 'it was cut off by its length'
        text = str((choices[0].get('message') or {}).get('content') or '').strip()
        return text, '' if text else 'the answer was empty'

    # The Responses API: the text of its messages, not of its reasoning items.
    if response.get('status') == 'incomplete':
        return '', 'it was cut off'
    text = get_output_text(response.get('output')).strip()
    return text, '' if text else 'the answer was empty'


def _estimate_messages_tokens(messages: list[dict]) -> int:
    total = 0
    for message in messages:
        total += 4
        content = message.get('content')
        if isinstance(content, list):
            for item in content:
                if not isinstance(item, dict):
                    total += _estimate_tokens(item)
                elif item.get('type') in {'image', 'image_url'}:
                    total += 1000
                else:
                    total += _estimate_tokens(item.get('text') or item.get('content') or item)
        else:
            total += _estimate_tokens(content)

        total += _estimate_tokens(message.get('output'))
        total += _estimate_tokens(message.get('tool_calls'))
        total += _estimate_tokens(message.get('files'))
    return total


def _estimate_tokens(value: Any) -> int:
    if value is None:
        return 0

    if not isinstance(value, str):
        try:
            value = JSONCodec.dumps(value, ensure_ascii=False)
        except Exception:
            value = str(value)

    if not value:
        return 0

    return max(1, len(value) // 4)


# --- compaction inside one reply (docs/plans/in-reply-compaction.md) -------------

#: Item types after which a reply's step round is complete: a cut there never parts a call from its result.
_ROUND_END_TYPES = {'function_call_output', 'open_webui:code_interpreter'}

DEFAULT_STEPS_COMPACTION_PROMPT = """### Task:
Summarize the earlier steps of an assistant's reply that is still in progress, so the assistant can go on without them.

### Instructions:
- Keep what the work still needs: files read and written (with their paths), facts, figures and results
  found, decisions taken, errors met, and what is left to do.
- Quote exact values, names and paths. Do not invent anything.
- Write it as the assistant's own working notes: concise, but complete enough to continue.

### The request being worked on:
{{TASK}}

### Previous summary of earlier steps:
{{PREVIOUS_SUMMARY}}

### Steps being summarized:
{{STEPS}}"""


async def steps_compaction_threshold(
    request, model: dict | None, metadata: dict, body: dict | None = None
) -> tuple[int, int] | None:
    """(threshold, retention percentage) for compaction inside a reply; None when compaction is off.

    `body` is the request about to be sent, for its `max_tokens`.
    """
    config = await _load_config()
    if not config['enable']:
        return None
    window = await context_window(request, model)
    threshold = _resolve_token_threshold(
        config['token_threshold'],
        config['token_cap'],
        metadata,
        window=window,
        reserve=answer_reserve(model, body or {}, window) if window else None,
    )
    return threshold, config['retention_percentage']


def estimate_request_tokens(form_data: dict) -> int:
    """A request's size in tokens, estimated: its messages and its tool schemas."""
    return _estimate_messages_tokens(form_data.get('messages') or []) + _estimate_tokens(form_data.get('tools'))


def request_breakdown(form_data: dict, reply_messages: int = 0, summary: str | None = None) -> dict[str, int]:
    """A request's estimated tokens by part, for the chat's context meter (docs/plans/chat-visibility.md, Phase 2).

    `system`: the system messages; `tools`: the tool schemas; `messages`: the
    conversation before this reply; `steps`: the reply's own tool rounds, the
    last `reply_messages` messages; `summary`: the summary of its older steps
    (`summary`, its text), which sits among those. The parts add up to
    estimate_request_tokens(form_data).
    """
    messages = form_data.get('messages') or []
    split = max(0, len(messages) - max(0, reply_messages))
    head, steps = messages[:split], messages[split:]
    steps_tokens = _estimate_messages_tokens(steps)
    summary_tokens = min(_estimate_tokens(summary), steps_tokens) if summary else 0
    return {
        'system': _estimate_messages_tokens([m for m in head if m.get('role') == 'system']),
        'tools': _estimate_tokens(form_data.get('tools')),
        'messages': _estimate_messages_tokens([m for m in head if m.get('role') != 'system']),
        'steps': steps_tokens - summary_tokens,
        'summary': summary_tokens,
    }


async def context_snapshot(
    request,
    model: dict | None,
    metadata: dict,
    form_data: dict,
    *,
    reply_messages: int = 0,
    summary: str | None = None,
    measured: int | None = None,
) -> dict:
    """What the context meter shows for one request: its size against the window and the compaction threshold.

    `used` is `measured` (the size the provider reported for the request,
    llama-server's prompt plus cache, or `prompt_tokens`) when given, else the
    estimate. `window` is the served window, else the entry's Context window,
    else None; `threshold` is where compaction starts, None when it is off;
    `summary_at`, only with a summary, is the message that holds the one the
    request started from.
    """
    summary_at = metadata.get('context_summary_at')
    breakdown = request_breakdown(form_data, reply_messages, summary)
    estimated = sum(breakdown.values())
    window = await context_window(request, model)
    settings = await steps_compaction_threshold(request, model, metadata, form_data)
    return {
        'used': measured if measured else estimated,
        'estimated': estimated,
        'measured': bool(measured),
        'window': window,
        'threshold': settings[0] if settings else None,
        'breakdown': breakdown,
        **({'summary_at': summary_at} if summary_at else {}),
    }


def estimate_steps_tokens(items: list[dict]) -> int:
    """Output items' size in tokens, estimated from their JSON (calls, results and code count, not only text)."""
    return sum(_estimate_tokens(item) for item in items)


def find_steps_cut(output: list[dict], retention_percentage: int) -> tuple[int | None, int] | None:
    """Where to summarize a reply's steps: (index of the last steps summary or None, index to cut at), or None.

    Cuts only where a round of tool calls or a code block has ended, keeps
    the newest steps (at least the latest round, and about the retention
    percentage of the steps' size), and needs two finished rounds to
    summarize, or one more beside an earlier summary.
    """
    summary_idx = next(
        (idx for idx in range(len(output) - 1, -1, -1) if output[idx].get('type') == STEPS_SUMMARY_TYPE), None
    )
    start = 0 if summary_idx is None else summary_idx + 1
    ends = [
        idx
        for idx in range(start + 1, len(output) + 1)
        if output[idx - 1].get('type') in _ROUND_END_TYPES
        and (idx == len(output) or output[idx].get('type') != 'function_call_output')
    ]
    sizes = [_estimate_tokens(item) for item in output]
    keep = sum(sizes[start:]) * _clamp_retention_percentage(retention_percentage) // 100
    eligible = [end for end in ends[:-1] if sum(sizes[end:]) >= keep]
    if not eligible:
        return None
    cut = eligible[-1]
    rounds = len([end for end in ends if end <= cut])
    if rounds < (2 if summary_idx is None else 1):
        return None
    return summary_idx, cut


def _clip(text: str, limit: int) -> str:
    return text if len(text) <= limit else f'{text[:limit]} [... {len(text) - limit} more characters]'


def _clip_middle(text: str, limit: int) -> str:
    """Text cut to about `limit` characters, keeping its start and end."""
    if len(text) <= limit:
        return text
    half = max(1, limit // 2)
    return f'{text[:half]}\n[... {len(text) - 2 * half} characters left out ...]\n{text[-half:]}'


def _step_line(item: dict, limit: int) -> str:
    item_type = item.get('type')
    if item_type == 'message':
        text = get_output_text([item])
        return f'Assistant wrote: {_clip(text, limit)}' if text.strip() else ''
    if item_type == 'function_call':
        return f'Called {item.get("name", "?")} with {_clip(str(item.get("arguments", "")), limit)}'
    if item_type == 'function_call_output':
        text = ''.join(
            part.get('text', '')
            for part in item.get('output') or []
            if isinstance(part, dict) and part.get('type') == 'input_text'
        )
        return f'Result ({item.get("status", "completed")}): {_clip(text, limit)}'
    if item_type == 'open_webui:code_interpreter':
        result = item.get('output')
        stdout = result.get('stdout', '') if isinstance(result, dict) else str(result or '')
        return f'Ran code: {_clip(str(item.get("code", "")), limit)}\nIts output: {_clip(stdout, limit)}'
    if item_type == STEPS_SUMMARY_TYPE:
        return f'Summary of earlier steps: {_clip(str(item.get("text", "")), limit)}'
    return ''


def steps_summary_item(text: str, compacted_items: int) -> dict:
    """The output item that stands for the steps before it when a reply is sent again."""
    return {
        'type': STEPS_SUMMARY_TYPE,
        'id': f'ss_{uuid4().hex[:24]}',
        'text': text,
        'compacted_items': compacted_items,
        'status': 'completed',
    }


def _steps_text(items: list[dict], char_budget: int) -> str:
    """The steps as plain lines for the summary prompt, within `char_budget` characters in all.

    Each item gets an even share of the budget (at least 400 characters),
    and the whole is cut in the middle if the shares still overrun it.
    """
    per_item = max(400, char_budget // max(1, len(items)))
    lines = [line for line in (_step_line(item, per_item) for item in items) if line]
    return _clip_middle('\n\n'.join(lines), char_budget)


def _fill(template: str, values: dict[str, str]) -> str:
    """The template with each `{{NAME}}` replaced once, so a value holding a placeholder is left as it is."""
    return re.sub(r'\{\{([A-Z_]+)\}\}', lambda m: values.get(m.group(1), m.group(0)), template)


async def summarize_steps(
    request,
    user,
    model_id: str,
    models: dict,
    task: str,
    steps: list[dict],
    previous_summary: str | None,
    char_budget: int,
) -> str:
    """A summary of a reply's earlier steps, written by the compaction model; raises when it writes none.

    `char_budget` bounds the steps; the task (which may hold whole files) and
    the previous summary get an eighth of it each, so the request stays well
    inside the window it is meant to protect.
    """
    side_budget = max(2000, char_budget // 8)
    prompt = _fill(
        DEFAULT_STEPS_COMPACTION_PROMPT,
        {
            'TASK': _clip_middle(task or '', side_budget),
            'PREVIOUS_SUMMARY': _clip_middle(previous_summary or '(none)', side_budget),
            'STEPS': _steps_text(steps, char_budget),
        },
    )
    summary = await _summary_completion(request, user, model_id, models, prompt)
    if not summary:
        raise ValueError('The compaction model wrote no summary')
    return summary
