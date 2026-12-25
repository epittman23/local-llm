from __future__ import annotations

import collections.abc
import datetime as dt
import hashlib
import ipaddress
import logging
import re
import threading
import time
import urllib.parse
import uuid
from collections.abc import Sequence
from functools import lru_cache
from pathlib import Path

import aiohttp
import mimeparse

from local_llm.env import CHAT_STREAM_RESPONSE_CHUNK_MAX_BUFFER_SIZE
from local_llm.utils.json_codec import JSONCodec

log = logging.getLogger(__name__)
SURROGATE_RE = re.compile('[\ud800-\udfff]')


def deep_update(d, u):
    for k, v in u.items():
        if isinstance(v, collections.abc.Mapping):
            d[k] = deep_update(d.get(k, {}), v)
        else:
            d[k] = v
    return d


def merge_model_params(base: dict, override: dict) -> dict:
    params = {**base, **override}
    base_custom = base.get('custom_params')
    override_custom = override.get('custom_params')
    if isinstance(base_custom, dict) and (override_custom is None or isinstance(override_custom, dict)):
        params['custom_params'] = {**base_custom, **(override_custom or {})}
    return params


def get_response_error_detail(response: object) -> str:
    status_code = getattr(response, 'status_code', None)
    fallback = f'Provider returned HTTP {status_code}' if status_code else 'Provider returned an error'

    try:
        body = response.body
        if not isinstance(body, str):
            body = body.decode('utf-8', 'replace')
        detail = JSONCodec.loads(body)
    except Exception:
        return fallback

    while isinstance(detail, dict):
        next_detail = None
        for key in ('error', 'message', 'detail'):
            if key in detail:
                next_detail = detail[key]
                break
        if next_detail is None:
            return str(detail)
        detail = next_detail

    return detail if isinstance(detail, str) else str(detail)


def _strip_filter_entry(entry):
    # Compose list-form env syntax passes surrounding quotes through verbatim
    return (entry or '').strip().strip('"\'').strip()


def get_allow_block_lists(filter_list):
    allow_list = []
    block_list = []

    for raw_entry in filter_list or []:
        entry = _strip_filter_entry(raw_entry)
        is_blocked = entry.startswith('!')
        if is_blocked:
            entry = _strip_filter_entry(entry[1:])
        if not entry:
            continue
        if is_blocked:
            block_list.append(entry)
        else:
            allow_list.append(entry)

    return allow_list, block_list


def is_string_allowed(string: str | Sequence[str], filter_list: list[str] | None = None) -> bool:
    """
    Checks if a string is allowed based on the provided filter list.
    :param string: The string or sequence of strings to check (e.g., domain or hostname).
    :param filter_list: List of allowed/blocked strings. Strings starting with "!" are blocked.
    :return: True if the string or sequence of strings is allowed, False otherwise.
    """
    if not filter_list:
        return True

    allow_list, block_list = get_allow_block_lists(filter_list)
    strings = [string] if isinstance(string, str) else list(string)

    # If allow list is non-empty, require domain to match one of them
    if allow_list:
        if not any(s.endswith(allowed) for s in strings for allowed in allow_list):
            return False

    # Block list always removes matches
    if any(s.endswith(blocked) for s in strings for blocked in block_list):
        return False

    return True


@lru_cache(maxsize=512)
def as_network(pattern: str) -> ipaddress.IPv4Network | ipaddress.IPv6Network | None:
    """A filter entry read as an address range, or None when the entry names a host instead.

    Surrounding whitespace and a trailing dot are stripped here rather than by each caller,
    since ip_network rejects both and the callers do not normalise the same way.
    """
    try:
        return ipaddress.ip_network((pattern or '').strip().lower().rstrip('.'), strict=False)
    except ValueError:
        return None


def url_host_matches(url: str, *domains: str, scheme: str | None = None) -> bool:
    """Whether `url`'s parsed hostname is one of `domains` or a subdomain of one.

    For telling which service a URL points at. A substring test (`'api.openai.com'
    in url`) also matches `https://evil.example/?api.openai.com` and
    `https://api.openai.com.evil.example`; this compares DNS labels. `scheme`,
    when given, must match too.
    """
    try:
        parsed = urllib.parse.urlparse(url or '')
    except ValueError:
        return False
    if scheme is not None and parsed.scheme != scheme:
        return False
    host = parsed.hostname or ''
    return any(as_network(d) is None and _host_matches_pattern(host, d) for d in domains)


def _host_matches_pattern(host: str, pattern: str) -> bool:
    """Match a hostname against a filter entry on DNS label boundaries.

    `pattern` matches `host` when equal or a parent domain of it, so `corp.com`
    matches `api.corp.com` but not `evilcorp.com`. Avoids the raw-suffix confusion
    of a plain endswith.

    An entry that names an address or a CIDR range is matched by containment instead, so
    `10.0.0.0/8` covers `10.1.2.3` and an address matches any spelling of itself in its own family.
    """
    host = (host or '').strip().lower().rstrip('.')
    pattern = (pattern or '').strip().lower().rstrip('.')
    if not host or not pattern:
        return False
    network = as_network(pattern)
    if network is not None:
        try:
            return ipaddress.ip_address(host) in network
        except ValueError:
            return False  # a hostname is never inside an address range
    return host == pattern or host.endswith('.' + pattern)


def is_host_allowed(host: str | Sequence[str], filter_list: list[str] | None = None) -> bool:
    """Allow/block a hostname (or list of hostnames / resolved IPs) against a
    WEB_FETCH_FILTER_LIST-style filter, matching on label boundaries.

    Pass a parsed hostname, never a full URL: matching against a URL lets a path
    component defeat the filter (e.g. ``https://blocked.example/x`` ends with ``/x``,
    not the blocked host). Entries prefixed with ``!`` are blocked; the rest form an allowlist.
    An entry naming an address or a CIDR range is matched by containment instead.
    """
    if not filter_list:
        return True

    allow_list, _ = get_allow_block_lists(filter_list)
    hosts = [host] if isinstance(host, str) else list(host or [])

    if allow_list:
        if not any(_host_matches_pattern(h, allowed) for h in hosts for allowed in allow_list):
            return False

    return not is_host_blocked(hosts, filter_list)


def is_host_blocked(host: str | Sequence[str], filter_list: list[str] | None = None) -> bool:
    """Whether a host or resolved address matches a block entry, ignoring any allow entries."""
    _, block_list = get_allow_block_lists(filter_list)
    hosts = [host] if isinstance(host, str) else list(host or [])
    return any(_host_matches_pattern(h, blocked) for h in hosts for blocked in block_list)


def get_message_list(messages_map, message_id):
    """
    Reconstructs a list of messages in order up to the specified message_id.

    :param message_id: ID of the message to reconstruct the chain
    :param messages: Message history dict containing all messages
    :return: List of ordered messages starting from the root to the given message
    """

    # Handle case where messages is None
    if not messages_map:
        return []  # Return empty list instead of None to prevent iteration errors

    # Find the message by its id
    current_message = messages_map.get(message_id)

    if not current_message:
        return []  # Return empty list instead of None to prevent iteration errors

    # Reconstruct the chain by following the parentId links
    message_list = []
    visited_message_ids = set()

    # Track the map keys, not the messages' own 'id' field: a message may omit it
    while current_message and message_id not in visited_message_ids:
        visited_message_ids.add(message_id)
        message_list.append(current_message)

        message_id = current_message.get('parentId')
        current_message = messages_map.get(message_id) if message_id else None

    message_list.reverse()
    return message_list


def get_messages_content(messages: list[dict]) -> str:
    return '\n'.join([f'{message["role"].upper()}: {get_content_from_message(message)}' for message in messages])


def get_last_user_message_item(messages: list[dict]) -> dict | None:
    for message in reversed(messages):
        if message['role'] == 'user':
            return message
    return None


def get_content_from_message(message: dict) -> str | None:
    content = message.get('content')
    if isinstance(content, list):
        for item in content:
            if isinstance(item, dict) and item.get('type') == 'text':
                return item.get('text')
    elif content:
        return content

    output_text = get_output_text(message.get('output'))
    return output_text or (content if isinstance(content, str) else None)


def get_text_from_message(message: dict) -> str | None:
    """Every text part of a message, joined; get_content_from_message returns only the first."""
    content = message.get('content')
    if isinstance(content, list):
        texts = [item.get('text') for item in content if isinstance(item, dict) and item.get('type') == 'text']
        return '\n'.join(t for t in texts if t) or None
    return get_content_from_message(message)


def with_output_text(output: list, new_text: str) -> list:
    """The output with its text replaced by `new_text`, as the web client's edit does it (#502, #211).

    For a reply whose content was rewritten (an outlet filter, an action): the
    next request is built from `output`, so it must carry the new text. The
    message items become one item holding it, where the last of them was, and
    reasoning goes (it argued for the text being replaced); tool calls, their
    outputs and code runs stay where they were. No text leaves no message item.
    """
    text = new_text.strip()
    messages = [i for i, item in enumerate(output) if isinstance(item, dict) and item.get('type') == 'message']
    last = messages[-1] if messages else -1
    edited = (
        [
            {
                'type': 'message',
                'id': (output[last].get('id') if last >= 0 else None) or f'msg_{uuid.uuid4().hex}',
                'role': 'assistant',
                'status': 'completed',
                'content': [{'type': 'output_text', 'text': text}],
            }
        ]
        if text
        else []
    )
    kept = []
    for index, item in enumerate(output):
        if index == last:
            kept.extend(edited)
        if not (isinstance(item, dict) and item.get('type') in ('message', 'reasoning')):
            kept.append(item)
    return kept if last >= 0 else [*kept, *edited]


def get_output_text(output: list | None) -> str:
    if not isinstance(output, list):
        return ''

    texts = []
    for item in output:
        if not isinstance(item, dict) or item.get('type') != 'message':
            continue

        parts = item.get('content') or []
        if not isinstance(parts, list):
            continue

        text = ''.join(
            str(part.get('text')) for part in parts if isinstance(part, dict) and part.get('text') is not None
        )
        # isspace() avoids the full-string copy strip() would make
        if text and not text.isspace():
            texts.append(text)

    return '\n'.join(texts)


def reconcile_tool_pairs(messages: list[dict]) -> list[dict]:
    """Drop unpaired tool_use / tool_result from a reconstructed conversation.

    Stored output can be incomplete — a tool result may be missing (e.g. the
    knowledge base was updated mid-chat, or the call was interrupted), or a
    tool call may be missing while its result survived.  Strict providers
    (Anthropic, AWS Bedrock Converse) reject either direction of mismatch.

    Well-formed output is unaffected: every id pairs, so nothing is stripped.
    """
    completed_tool_call_ids = {
        message['tool_call_id'] for message in messages if message.get('role') == 'tool' and message.get('tool_call_id')
    }
    requested_tool_call_ids = {
        tool_call['id']
        for message in messages
        for tool_call in message.get('tool_calls') or ()
        if message.get('role') == 'assistant' and tool_call.get('id')
    }

    reconciled_messages = []
    for message in messages:
        role = message.get('role')

        # Orphan tool result — no assistant ever claimed this call_id.
        if role == 'tool' and message.get('tool_call_id') not in requested_tool_call_ids:
            continue

        # Non-assistant or no tool_calls — pass through unchanged.
        if role != 'assistant' or not message.get('tool_calls'):
            reconciled_messages.append(message)
            continue

        # Keep only tool_calls whose id received a tool-role response.
        valid_tool_calls = [
            tool_call for tool_call in message['tool_calls'] if tool_call.get('id') in completed_tool_call_ids
        ]

        if valid_tool_calls:
            reconciled_messages.append({**message, 'tool_calls': valid_tool_calls})
            continue

        # All tool_calls were orphans — keep the message only if it
        # carries meaningful text or reasoning content.
        content = get_content_from_message(message) or ''
        has_meaningful_content = content.strip() if isinstance(content, str) else content
        if has_meaningful_content or message.get('reasoning_content'):
            reconciled_messages.append({key: value for key, value in message.items() if key != 'tool_calls'})

    return reconciled_messages


def get_reasoning_details(payload: dict):
    if not isinstance(payload, dict):
        return None

    provider_fields = payload.get('provider_specific_fields') or {}
    provider_details = provider_fields.get('reasoning_details') if isinstance(provider_fields, dict) else None
    return payload.get('reasoning_details') or provider_details


#: The text before the images a Chat Completions replay moves out of tool results into one user message.
TOOL_IMAGES_PREFACE = 'Here are the images from the tool results above. Please analyze them.'
#: What stands in for an image sent to a model that cannot take images.
IMAGE_LEFT_OUT = '[An image was left out here: the model serving this chat cannot take images.]'


def _is_image_part(part: object) -> bool:
    return isinstance(part, dict) and part.get('type') in ('image_url', 'input_image')


def has_images(messages: list) -> bool:
    """Whether any Chat Completions message holds an image part."""
    return any(
        isinstance(message, dict)
        and isinstance(message.get('content'), list)
        and any(_is_image_part(part) for part in message['content'])
        for message in messages
    )


def without_images(messages: list) -> list:
    """Chat Completions messages for a model without image input: each image becomes a note saying it was left out.

    The user message a replay builds from tool results' images
    (`TOOL_IMAGES_PREFACE`) becomes one note telling the model to check
    those files another way, since its "Please analyze them" would ask for
    what it cannot see. Messages without images are returned as they are;
    none is changed in place.
    """
    result = []
    for message in messages:
        content = message.get('content') if isinstance(message, dict) else None
        if not isinstance(content, list) or not any(_is_image_part(part) for part in content):
            result.append(message)
            continue
        images = sum(1 for part in content if _is_image_part(part))
        texts = [part.get('text') for part in content if not _is_image_part(part) and isinstance(part, dict)]
        if texts == [TOOL_IMAGES_PREFACE]:
            parts = [
                {
                    'type': 'text',
                    'text': f'The tool results above held {images} image{"s" if images != 1 else ""}, left out '
                    'because the model serving this chat cannot take images. If you need what they show, '
                    'check those files another way, for example with text tools.',
                }
            ]
        else:
            # A `text` part either way: the Responses conversion turns it into `input_text`, and Chat Completions
            # takes only `text` outside a tool message.
            parts = [{'type': 'text', 'text': IMAGE_LEFT_OUT} if _is_image_part(part) else part for part in content]
        result.append({**message, 'content': parts})
    return result


def _tool_output_content(output_item: dict) -> tuple[str, list[str]]:
    """A function_call_output's text and image URLs."""
    content = ''
    image_urls = []
    for part in output_item.get('output', []):
        if part.get('type') == 'input_text':
            output_text = part.get('text', '')
            content += output_text if isinstance(output_text, str) else str(output_text)
        elif part.get('type') == 'input_image':
            url = part.get('image_url', '')
            if url:
                image_urls.append(url)
    return content, image_urls


def _replayable_reasoning_details(item: dict, raw: bool):
    """A reasoning item's reasoning_details to replay (raw only), without unsigned Claude blocks."""
    reasoning_details = item.get('reasoning_details') if raw else None
    if not reasoning_details:
        return reasoning_details
    details = reasoning_details if isinstance(reasoning_details, list) else [reasoning_details]
    return [
        detail
        for detail in details
        if isinstance(detail, dict) and (detail.get('format') != 'anthropic-claude-v1' or detail.get('signature'))
    ]


def _reasoning_item_text(item: dict) -> str:
    """A reasoning item's text, from its summary or else its content."""
    return ''.join(
        part.get('text', '')
        for part in item.get('summary', []) or item.get('content', [])
        if part.get('type') == 'output_text' or 'text' in part
    )


def _code_interpreter_contents(item: dict) -> list[str]:
    """A code interpreter item as tagged content, so the model knows the code already ran and doesn't retry it."""
    contents = []
    code = item.get('code', '')
    code_output = item.get('output', '')
    if code:
        contents.append(f'<code_interpreter>\n{code}\n</code_interpreter>')
    if code_output:
        if isinstance(code_output, dict):
            output_text = code_output.get('stdout', '') or code_output.get('result', '')
        else:
            output_text = str(code_output)
        if output_text:
            contents.append(f'<code_interpreter_output>\n{output_text}\n</code_interpreter_output>')
    return contents


#: An output item standing for every item before it: a summary of a reply's earlier steps (in-reply compaction).
STEPS_SUMMARY_TYPE = 'open_webui:steps_summary'
#: A message the owner sent a running sub-agent (docs/plans/chat-visibility.md, Phase 3): a user message mid-reply.
OWNER_MESSAGE_TYPE = 'open_webui:owner_message'
OWNER_MESSAGE_LEAD = 'A message from the person you are working for, sent while you work:'
STEPS_SUMMARY_LEAD = 'Summary of my earlier steps in this reply:'


def steps_since_summary(output: list) -> list:
    """The output from its last steps summary on, the summary standing for every item before it."""
    for idx in range(len(output) - 1, -1, -1):
        if isinstance(output[idx], dict) and output[idx].get('type') == STEPS_SUMMARY_TYPE:
            return output[idx:]
    return output


class _OutputMessageBuilder:
    """Rebuilds Chat Completion messages from output items, one item at a time.

    Assistant text, tool calls and reasoning are batched into one assistant
    message until something else (tool outputs, images, the end) flushes them.
    Tool outputs wait until the next item that isn't a tool call or output,
    so a round's calls and outputs stay together.
    """

    def __init__(self, output: list, raw: bool, reasoning_format: str | None, flatten_tool_images: bool):
        self.raw = raw
        self.reasoning_format = reasoning_format
        self.flatten_tool_images = flatten_tool_images
        self.messages = []
        self.pending_content = []
        self.pending_tool_calls = []
        self.pending_reasoning = []  # Only populated for top-level structured reasoning fields.
        self.pending_reasoning_details = []
        self.pending_tool_outputs = []
        self.pending_tool_image_urls = []

        # Only calls that finished and got an output are replayed, with their outputs.
        completed_call_ids = {
            item.get('call_id')
            for item in output
            if item.get('type') == 'function_call'
            and item.get('call_id')
            and item.get('status') in {'completed', 'failed', 'rejected'}
        }
        result_call_ids = {
            item.get('call_id') for item in output if item.get('type') == 'function_call_output' and item.get('call_id')
        }
        self.function_call_ids = completed_call_ids & result_call_ids

    def add(self, item: dict) -> None:
        item_type = item.get('type', '')
        if item_type not in {'function_call', 'function_call_output'}:
            self.flush_tool_outputs()
            self.flush_tool_images()

        if item_type == 'message':
            text = ''.join(
                part.get('text', '') for part in item.get('content', []) if part.get('type') == 'output_text'
            )
            if text:
                self.pending_content.append(text)
        elif item_type == 'function_call':
            self._add_function_call(item)
        elif item_type == 'function_call_output':
            if item.get('call_id') in self.function_call_ids:
                self.pending_tool_outputs.append(item)
        elif item_type == 'reasoning':
            self._add_reasoning(item)
        elif item_type == 'open_webui:code_interpreter':
            self.pending_content.extend(_code_interpreter_contents(item))
        elif item_type == STEPS_SUMMARY_TYPE:
            if isinstance(item.get('text'), str) and item['text'].strip():
                self.pending_content.append(f'{STEPS_SUMMARY_LEAD}\n{item["text"]}')
        elif item_type == OWNER_MESSAGE_TYPE:
            if isinstance(item.get('text'), str) and item['text'].strip():
                self.flush_pending()
                self.messages.append({'role': 'user', 'content': f'{OWNER_MESSAGE_LEAD}\n\n{item["text"]}'})
        elif item_type.startswith('open_webui:'):
            pass  # Other extension types are skipped (a non-string type still raises here, as it always has).

    def _add_function_call(self, item: dict) -> None:
        if item.get('call_id') not in self.function_call_ids:
            return
        arguments = item.get('arguments', '{}')
        # Arguments are always a JSON string
        if not isinstance(arguments, str):
            arguments = JSONCodec.dumps(arguments)
        self.pending_tool_calls.append(
            {
                'id': item.get('call_id', ''),
                'type': 'function',
                'function': {'name': item.get('name', ''), 'arguments': arguments},
            }
        )

    def _add_reasoning(self, item: dict) -> None:
        reasoning_details = _replayable_reasoning_details(item, self.raw)
        if not self.reasoning_format and not reasoning_details:
            return
        reasoning_text = _reasoning_item_text(item)
        if reasoning_text:
            if self.reasoning_format == 'think_tags':
                # Legacy tag replay: embed in content with the item's original tags.
                start_tag = item.get('start_tag', '<think>')
                end_tag = item.get('end_tag', '</think>')
                self.pending_content.append(f'{start_tag}{reasoning_text}{end_tag}')
            elif self.reasoning_format in {'thinking', 'reasoning_content'}:
                # Native providers: collect for their top-level reasoning field.
                self.pending_reasoning.append(reasoning_text)
        if reasoning_details:
            self.pending_reasoning_details.extend(reasoning_details)

    def flush_pending(self) -> None:
        """The batched assistant text, tool calls and reasoning, as one assistant message."""
        if not (
            self.pending_content or self.pending_tool_calls or self.pending_reasoning or self.pending_reasoning_details
        ):
            return
        message = {
            'role': 'assistant',
            'content': '\n'.join(self.pending_content) if self.pending_content else '',
            **({'tool_calls': self.pending_tool_calls} if self.pending_tool_calls else {}),
        }
        if self.pending_reasoning:
            field = 'thinking' if self.reasoning_format == 'thinking' else 'reasoning_content'
            message[field] = '\n'.join(self.pending_reasoning)
        if self.pending_reasoning_details:
            message['reasoning_details'] = self.pending_reasoning_details
        self.messages.append(message)
        self.pending_content = []
        self.pending_tool_calls = []
        self.pending_reasoning = []
        self.pending_reasoning_details = []

    def flush_tool_images(self) -> None:
        """Flattened tool output images, as one user message after the tool messages."""
        if not self.pending_tool_image_urls:
            return
        self.messages.append(
            {
                'role': 'user',
                'content': [
                    {'type': 'text', 'text': TOOL_IMAGES_PREFACE},
                    *[{'type': 'image_url', 'image_url': {'url': url}} for url in self.pending_tool_image_urls],
                ],
            }
        )
        self.pending_tool_image_urls = []

    def flush_tool_outputs(self) -> None:
        """The batched assistant message, then one tool message per waiting tool output."""
        if not self.pending_tool_outputs:
            return
        self.flush_pending()
        for output_item in self.pending_tool_outputs:
            content, image_urls = _tool_output_content(output_item)
            if self.flatten_tool_images:
                self.pending_tool_image_urls.extend(image_urls)
            elif image_urls:
                content = [
                    {'type': 'input_text', 'text': content},
                    *[{'type': 'input_image', 'image_url': url} for url in image_urls],
                ]
            self.messages.append({'role': 'tool', 'tool_call_id': output_item.get('call_id', ''), 'content': content})
        self.pending_tool_outputs = []

    def finish(self) -> list[dict]:
        self.flush_tool_outputs()
        self.flush_tool_images()
        self.flush_pending()
        return self.messages


def convert_output_to_messages(
    output: list,
    raw: bool = False,
    reasoning_format: str | None = None,
    flatten_tool_images: bool = False,
) -> list[dict]:
    """
    Convert OR-aligned output items to OpenAI Chat Completion-format messages.

    This reconstructs the full conversation from the stored Responses API-native
    output items, including assistant messages with tool_calls arrays and tool
    role messages. Code interpreter blocks are always included, so the model
    knows the code already ran.

    Args:
        output: List of OR-aligned output items (Responses API format).
        raw: If True, replay reasoning items' ``reasoning_details`` (unsigned
             Claude blocks are dropped).
        reasoning_format: How to include reasoning blocks in the output:
            - None: skip reasoning (default, safe for strict providers).
            - ``'thinking'``: set as ``thinking`` top-level field
              (for native Ollama).
            - ``'think_tags'``: wrap in ``<think>`` tags inside content
              (for legacy providers that expect reasoning as tagged content).
            - ``'reasoning_content'``: set as ``reasoning_content`` top-level field
              (for llama.cpp, which routes it via the chat template).
        flatten_tool_images: Move tool output images into a following user
            message for Chat Completions providers.
    """
    if not output or not isinstance(output, list):
        return []
    # A steps summary stands for every item before it (compaction inside a reply).
    output = steps_since_summary(output)
    builder = _OutputMessageBuilder(output, raw, reasoning_format, flatten_tool_images)
    for item in output:
        builder.add(item)
    return reconcile_tool_pairs(builder.finish())


def get_last_user_message(messages: list[dict]) -> str | None:
    message = get_last_user_message_item(messages)
    if message is None:
        return None
    return get_content_from_message(message)


def set_last_user_message_content(content: str, messages: list[dict]) -> list[dict]:
    """
    Replace the text content of the last user message in-place.
    Handles both plain-string and list-of-parts content formats.
    """
    for message in reversed(messages):
        if message.get('role') == 'user':
            if isinstance(message.get('content'), list):
                for item in message['content']:
                    if item.get('type') == 'text':
                        item['text'] = content
                        break
            else:
                message['content'] = content
            break
    return messages


def get_last_assistant_message_item(messages: list[dict]) -> dict | None:
    for message in reversed(messages):
        if message['role'] == 'assistant':
            return message
    return None


def get_last_assistant_message(messages: list[dict]) -> str | None:
    for message in reversed(messages):
        if message['role'] == 'assistant':
            return get_content_from_message(message)
    return None


def get_system_message(messages: list[dict]) -> dict | None:
    for message in messages:
        if message['role'] == 'system':
            return message
    return None


def remove_system_message(messages: list[dict]) -> list[dict]:
    return [message for message in messages if message['role'] != 'system']


def pop_system_message(messages: list[dict]) -> tuple[dict | None, list[dict]]:
    return get_system_message(messages), remove_system_message(messages)


def merge_system_messages(messages: list[dict]) -> list[dict]:
    """
    Merge all system messages into one at position 0.

    Some chat templates (e.g. Qwen) require exactly one system
    message at the start.  Multiple pipeline stages may each
    insert their own system message; this function consolidates
    them.
    """
    # Every text part of every system message, as it came: a list-content
    # message (from an API client) once kept only its first part (#187).
    parts: list[dict] = []
    other_messages: list[dict] = []

    for message in messages:
        if message.get('role') != 'system':
            other_messages.append(message)
        elif isinstance(message.get('content'), list):
            parts += [
                dict(p) for p in message['content'] if isinstance(p, dict) and p.get('type') == 'text' and p.get('text')
            ]
        elif content := get_content_from_message(message):
            parts.append({'type': 'text', 'text': content})

    if not parts:
        return other_messages

    # Plain text stays one string, which every backend and chat template
    # takes; a part carrying more than text (cache_control) keeps the list.
    if all(part.keys() == {'type', 'text'} for part in parts):
        merged = {'role': 'system', 'content': '\n'.join(part['text'] for part in parts)}
    else:
        merged = {'role': 'system', 'content': parts}
    return [merged, *other_messages]


def update_message_content(message: dict, content: str, append: bool = True) -> dict:
    if isinstance(message['content'], list):
        # One part only: after the last text part, or before the first. Every
        # text part once got its own copy, which reached the model once per
        # part when a list system message kept all its parts (#187).
        texts = [item for item in message['content'] if item.get('type') == 'text']
        if not texts:
            message['content'].append({'type': 'text', 'text': content})
        elif append:
            texts[-1]['text'] = f'{texts[-1]["text"]}\n{content}'
        else:
            texts[0]['text'] = f'{content}\n{texts[0]["text"]}'
    else:
        if append:
            message['content'] = f'{message["content"]}\n{content}'
        else:
            message['content'] = f'{content}\n{message["content"]}'
    return message


def replace_system_message_content(content: str, messages: list[dict]) -> dict:
    for message in messages:
        if message['role'] == 'system':
            message['content'] = content
            break
    return messages


def add_or_update_system_message(content: str, messages: list[dict], append: bool = False):
    """
    Adds a new system message at the beginning of the messages list
    or updates the existing system message at the beginning.

    :param msg: The message to be added or appended.
    :param messages: The list of message dictionaries.
    :return: The updated list of message dictionaries.
    """

    if messages and messages[0].get('role') == 'system':
        messages[0] = update_message_content(messages[0], content, append)
    else:
        # Insert at the beginning
        messages.insert(0, {'role': 'system', 'content': content})

    return messages


def add_or_update_user_message(content: str, messages: list[dict], append: bool = True):
    """
    Adds a new user message at the end of the messages list
    or updates the existing user message at the end.

    :param msg: The message to be added or appended.
    :param messages: The list of message dictionaries.
    :return: The updated list of message dictionaries.
    """

    if messages and messages[-1].get('role') == 'user':
        messages[-1] = update_message_content(messages[-1], content, append)
    else:
        # Insert at the end
        messages.append({'role': 'user', 'content': content})

    return messages


def prepend_to_first_user_message_content(content: str, messages: list[dict]) -> list[dict]:
    for message in messages:
        if message['role'] == 'user':
            message = update_message_content(message, content, append=False)
            break
    return messages


def append_or_update_assistant_message(content: str, messages: list[dict]):
    """
    Adds a new assistant message at the end of the messages list
    or updates the existing assistant message at the end.

    :param msg: The message to be added or appended.
    :param messages: The list of message dictionaries.
    :return: The updated list of message dictionaries.
    """

    if messages and messages[-1].get('role') == 'assistant':
        messages[-1]['content'] = f'{messages[-1]["content"]}\n{content}'
    else:
        # Insert at the end
        messages.append({'role': 'assistant', 'content': content})

    return messages


def strip_empty_content_blocks(messages: list[dict]) -> list[dict]:
    """
    Remove empty text content blocks from multimodal message content arrays.

    Providers like Gemini and Claude reject messages where a text block has
    an empty string.  This can happen when a user sends only file/image
    attachments without typing any text.
    """
    for message in messages:
        content = message.get('content')
        if isinstance(content, list):
            cleaned = [
                block
                for block in content
                if not (isinstance(block, dict) and block.get('type') == 'text' and not block.get('text', '').strip())
            ]
            if cleaned:
                message['content'] = cleaned
    return messages


def openai_chat_message_template(model: str, message_id: str | None = None):
    return {
        'id': message_id if message_id else f'{model}-{str(uuid.uuid4())}',
        'created': int(time.time()),
        'model': model,
        'choices': [{'index': 0, 'logprobs': None, 'finish_reason': None}],
    }


def openai_chat_chunk_message_template(
    model: str,
    content: str | None = None,
    reasoning_content: str | None = None,
    tool_calls: list[dict] | None = None,
    usage: dict | None = None,
    message_id: str | None = None,
) -> dict:
    template = openai_chat_message_template(model, message_id)
    template['object'] = 'chat.completion.chunk'

    template['choices'][0]['index'] = 0
    template['choices'][0]['delta'] = {}

    if content:
        template['choices'][0]['delta']['content'] = content

    if reasoning_content:
        template['choices'][0]['delta']['reasoning_content'] = reasoning_content

    if tool_calls:
        template['choices'][0]['delta']['tool_calls'] = tool_calls

    if not content and not reasoning_content and not tool_calls:
        template['choices'][0]['finish_reason'] = 'stop'

    if usage:
        template['usage'] = usage
    return template


def openai_chat_completion_message_template(
    model: str,
    message: str | None = None,
    reasoning_content: str | None = None,
    tool_calls: list[dict] | None = None,
    usage: dict | None = None,
) -> dict:
    template = openai_chat_message_template(model)
    template['object'] = 'chat.completion'
    if message is not None:
        template['choices'][0]['message'] = {
            'role': 'assistant',
            'content': message,
            **({'reasoning_content': reasoning_content} if reasoning_content else {}),
            **({'tool_calls': tool_calls} if tool_calls else {}),
        }

    template['choices'][0]['finish_reason'] = 'tool_calls' if tool_calls else 'stop'

    if usage:
        template['usage'] = usage
    return template


def get_gravatar_url(email):
    # Trim leading and trailing whitespace from
    # an email address and force all characters
    # to lower case
    address = str(email).strip().lower()

    # Create a SHA256 hash of the final string
    hash_object = hashlib.sha256(address.encode())
    hash_hex = hash_object.hexdigest()

    # Grab the actual image URL
    return f'https://www.gravatar.com/avatar/{hash_hex}?d=mp'


# Give us each day the data we require, and forgive us our
# technical debts as we forgive those who commit upstream.
# Lead the bits not into corruption but deliver them from
# entropy, for the checksum and the glory are forever.
def calculate_sha256(file_path, chunk_size):
    # Compute SHA-256 hash of a file efficiently in chunks
    sha256 = hashlib.sha256()
    with open(file_path, 'rb') as f:
        while chunk := f.read(chunk_size):
            sha256.update(chunk)
    return sha256.hexdigest()


def calculate_sha256_string(string):
    # Create a new SHA-256 hash object
    sha256_hash = hashlib.sha256()
    # Update the hash object with the bytes of the input string
    sha256_hash.update(string.encode('utf-8'))
    # Get the hexadecimal representation of the hash
    hashed_string = sha256_hash.hexdigest()
    return hashed_string


def validate_email_format(email: str) -> bool:
    if email.endswith('@localhost'):
        return True

    # Same rule as the old `re.match(r'[^@]+@[^@]+\.[^@]+')`, without a regex:
    # text, then `@`, then (up to any next `@`) a `.` with text on both sides.
    local, at, domain = email.partition('@')
    domain = domain.split('@', 1)[0]
    return bool(local and at and '.' in domain[1:-1])


def sanitize_filename(file_name):
    # Convert to lowercase
    lower_case_file_name = file_name.lower()

    # Remove special characters using regular expression
    sanitized_file_name = re.sub(r'[^\w\s]', '', lower_case_file_name)

    # Replace spaces with dashes
    final_file_name = re.sub(r'\s+', '-', sanitized_file_name)

    return final_file_name


def json_text_variants(value: str) -> list[str]:
    """Both spellings ``value`` can take inside a serialized JSON column, unquoted.

    Non-ASCII text may be stored escaped (``\\uXXXX``, the default) or raw
    (``ensure_ascii=False``), so a LIKE against the stored text has to accept either.
    ASCII collapses to one.
    """
    raw = JSONCodec.dumps(value, ensure_ascii=False)[1:-1]
    escaped = JSONCodec.dumps(value, ensure_ascii=True)[1:-1]
    return [raw] if raw == escaped else [raw, escaped]


def sanitize_text_for_db(text: str) -> str:
    """Remove null bytes and invalid UTF-8 surrogates from text for PostgreSQL storage."""
    if not isinstance(text, str):
        return text
    # Fast path: skip work when there are no null bytes or surrogate code points.
    if '\x00' not in text and not SURROGATE_RE.search(text):
        return text
    return SURROGATE_RE.sub('', text.replace('\x00', ''))


def _strip_null_bytes_deep(obj):
    """Inner recursive walk — only called when null bytes are known to be present."""
    if isinstance(obj, str):
        return sanitize_text_for_db(obj)
    elif isinstance(obj, dict):
        cleaned = {}
        for k, v in obj.items():
            cleaned[sanitize_text_for_db(k) if isinstance(k, str) else k] = _strip_null_bytes_deep(v)
        return cleaned
    elif isinstance(obj, list):
        return [_strip_null_bytes_deep(v) for v in obj]
    return obj


def sanitize_data_for_db(obj):
    """Recursively sanitize all strings in a data structure for database storage.

    Performs a fast pre-check: serializes the structure once and scans for
    null bytes or invalid UTF-8 surrogates. If none are found, the
    original object is returned immediately, skipping the expensive
    recursive walk.
    """
    if isinstance(obj, str):
        return sanitize_text_for_db(obj)
    # Fast path: check for null bytes and surrogate code points in the serialized form.
    # json.dumps is implemented in C and much faster than a Python-level
    # recursive walk over every leaf string.
    try:
        serialized = JSONCodec.dumps(obj, ensure_ascii=False)
        if '\\u0000' not in serialized:
            serialized.encode('utf-8')
            return obj
    except (TypeError, ValueError, UnicodeEncodeError):
        pass
    return _strip_null_bytes_deep(obj)


def sanitize_metadata(metadata: dict) -> dict:
    """
    Return a JSON-safe copy of a metadata dict for database storage.

    The middleware metadata accumulates non-serializable Python objects
    (e.g. callable tool functions, MCP client instances) that cause
    PostgreSQL JSON inserts to fail.  This helper strips those out while
    preserving the primitive data needed for file-to-chat linking.
    """
    if not isinstance(metadata, dict):
        return metadata

    def _sanitize(obj):
        if isinstance(obj, (str, int, float, bool, type(None))):
            return obj
        if isinstance(obj, dict):
            return {k: _sanitize(v) for k, v in obj.items() if not callable(v) and _is_serializable(v)}
        if isinstance(obj, list):
            return [_sanitize(v) for v in obj if not callable(v) and _is_serializable(v)]
        if callable(obj):
            return None
        # Last resort: try to see if it's serializable
        try:
            JSONCodec.dumps(obj)
            return obj
        except (TypeError, ValueError):
            return None

    def _is_serializable(obj):
        """Quick check whether a value can survive JSON serialization."""
        if isinstance(obj, (str, int, float, bool, type(None), dict, list)):
            return True
        try:
            JSONCodec.dumps(obj)
            return True
        except (TypeError, ValueError):
            return False

    return _sanitize(metadata)


def extract_folders_after_data_docs(path):
    # Convert the path to a Path object if it's not already
    path = Path(path)

    # Extract parts of the path
    parts = path.parts

    # Find the index of '/data/docs' in the path
    try:
        index_data_docs = parts.index('data') + 1
        index_docs = parts.index('docs', index_data_docs) + 1
    except ValueError:
        return []

    # Exclude the filename and accumulate folder names
    tags = []

    folders = parts[index_docs:-1]
    for idx, _ in enumerate(folders):
        tags.append('/'.join(folders[: idx + 1]))

    return tags


def parse_duration(duration: str) -> dt.timedelta | None:
    if duration == '-1' or duration == '0':
        return None

    # Regular expression to find number and unit pairs
    pattern = r'(-?\d+(\.\d+)?)(ms|s|m|h|d|w)'
    matches = re.findall(pattern, duration)

    if not matches:
        raise ValueError('Invalid duration string')

    total_duration = dt.timedelta()

    for number, _, unit in matches:
        number = float(number)
        if unit == 'ms':
            total_duration += dt.timedelta(milliseconds=number)
        elif unit == 's':
            total_duration += dt.timedelta(seconds=number)
        elif unit == 'm':
            total_duration += dt.timedelta(minutes=number)
        elif unit == 'h':
            total_duration += dt.timedelta(hours=number)
        elif unit == 'd':
            total_duration += dt.timedelta(days=number)
        elif unit == 'w':
            total_duration += dt.timedelta(weeks=number)

    return total_duration


# The shortest JWT expiry accepted: shorter, a session ends before it is used.
MIN_JWT_EXPIRY = dt.timedelta(minutes=1)

_DURATION_UNITS = {
    'ms': dt.timedelta(milliseconds=1),
    's': dt.timedelta(seconds=1),
    'm': dt.timedelta(minutes=1),
    'h': dt.timedelta(hours=1),
    'd': dt.timedelta(days=1),
    'w': dt.timedelta(weeks=1),
}


def _duration_pairs(value: str) -> list[tuple[float, str]] | None:
    """`1d12h` as [(1.0, 'd'), (12.0, 'h')], or None unless the whole of
    `value` is number-unit pairs. A plain scan rather than a regular
    expression, so request-supplied text cannot make it slow."""
    digits = '0123456789'
    pairs: list[tuple[float, str]] = []
    i, n = 0, len(value)
    while i < n:
        j = i
        while j < n and value[j] in digits:
            j += 1
        if j == i:
            return None
        if j < n and value[j] == '.':
            k = j + 1
            while k < n and value[k] in digits:
                k += 1
            if k == j + 1:
                return None
            j = k
        unit = 'ms' if value.startswith('ms', j) else value[j : j + 1]
        if unit not in _DURATION_UNITS:
            return None
        pairs.append((float(value[i:j]), unit))
        i = j + len(unit)
    return pairs or None


def jwt_expiry_startup_error(value: str) -> str | None:
    """The startup message for a JWT_EXPIRES_IN sign-in cannot use, or None (#508).

    Sign-in reads it with parse_duration, which also takes forms the admin
    settings refuse ('1d 12h', '30min', '1week'); those keep working. Refused:
    what it cannot read at all, and a duration under a minute (every session
    would expire at once) or too long to add to today's date.
    """
    problem = jwt_expiry_error(value)
    if problem is None:
        return None
    message = f'JWT_EXPIRES_IN={value!r} cannot be used. {problem}'
    try:
        delta = parse_duration(value)
        if delta is None:
            return None
        _ = dt.datetime.now(dt.UTC) + delta
    except (ValueError, OverflowError):
        return message
    return message if delta < MIN_JWT_EXPIRY else None


def jwt_expiry_error(value: str) -> str | None:
    """Why `value` cannot be the JWT expiry (auth.jwt_expiry), or None if it can.

    '-1' and '0' mean no expiry. Anything else is one or more number-unit
    pairs (`30m`, `1d12h`, as parse_duration reads them) adding up to at
    least MIN_JWT_EXPIRY: a negative, zero or sub-minute duration expires
    every new session at once, locking everyone out, and one too large to
    add to today's date fails every sign-in (#242).
    """
    if value in ('-1', '0'):
        return None
    usage = (
        "use a positive number with a unit (ms, s, m, h, d or w), such as '30m', '1d12h' or '4w', "
        "or '-1' for no expiration"
    )
    pairs = _duration_pairs(value) if isinstance(value, str) else None
    if pairs is None:
        return f'Invalid JWT expiration {value!r}: {usage}.'
    try:
        delta = sum((number * _DURATION_UNITS[unit] for number, unit in pairs), dt.timedelta())
        if delta < MIN_JWT_EXPIRY:
            return f'JWT expiration {value!r} is shorter than a minute: {usage}.'
        _ = dt.datetime.now(dt.UTC) + delta
    except (OverflowError, ValueError):
        return f'JWT expiration {value!r} is too long: {usage}.'
    return None


def parse_ollama_modelfile(model_text):
    parameters_meta = {
        'mirostat': int,
        'mirostat_eta': float,
        'mirostat_tau': float,
        'num_ctx': int,
        'repeat_last_n': int,
        'repeat_penalty': float,
        'temperature': float,
        'seed': int,
        'tfs_z': float,
        'num_predict': int,
        'top_k': int,
        'top_p': float,
        'num_keep': int,
        'presence_penalty': float,
        'frequency_penalty': float,
        'num_batch': int,
        'num_gpu': int,
        'use_mmap': bool,
        'use_mlock': bool,
        'num_thread': int,
    }

    data = {'base_model_id': None, 'params': {}}

    # Parse base model
    base_model_match = re.search(r'^FROM\s+(\w+)', model_text, re.MULTILINE | re.IGNORECASE)
    if base_model_match:
        data['base_model_id'] = base_model_match.group(1)

    # Parse template
    template_match = re.search(r'TEMPLATE\s+"""(.+?)"""', model_text, re.DOTALL | re.IGNORECASE)
    if template_match:
        data['params'] = {'template': template_match.group(1).strip()}

    # Parse stops
    stops = re.findall(r'PARAMETER stop "(.*?)"', model_text, re.IGNORECASE)
    if stops:
        data['params']['stop'] = stops

    # Parse other parameters from the provided list
    for param, param_type in parameters_meta.items():
        param_match = re.search(rf'PARAMETER {param} (.+)', model_text, re.IGNORECASE)
        if param_match:
            value = param_match.group(1)

            try:
                if param_type is int:
                    value = int(value)
                elif param_type is float:
                    value = float(value)
                elif param_type is bool:
                    value = value.lower() == 'true'
            except Exception as e:
                log.exception(f'Failed to parse parameter {param}: {e}')
                continue

            data['params'][param] = value

    # Parse adapter
    adapter_match = re.search(r'ADAPTER (.+)', model_text, re.IGNORECASE)
    if adapter_match:
        data['params']['adapter'] = adapter_match.group(1)

    # Parse system description
    system_desc_match = re.search(r'SYSTEM\s+"""(.+?)"""', model_text, re.DOTALL | re.IGNORECASE)
    system_desc_match_single = re.search(r'SYSTEM\s+([^\n]+)', model_text, re.IGNORECASE)

    if system_desc_match:
        data['params']['system'] = system_desc_match.group(1).strip()
    elif system_desc_match_single:
        data['params']['system'] = system_desc_match_single.group(1).strip()

    # Parse messages
    messages = []
    message_matches = re.findall(r'MESSAGE (\w+) (.+)', model_text, re.IGNORECASE)
    for role, content in message_matches:
        messages.append({'role': role, 'content': content})

    if messages:
        data['params']['messages'] = messages

    return data


def convert_logit_bias_input_to_json(logit_bias_input) -> str | None:
    if not logit_bias_input:
        return None

    if isinstance(logit_bias_input, dict):
        return JSONCodec.dumps(logit_bias_input)

    logit_bias_pairs = logit_bias_input.split(',')
    logit_bias_json = {}
    for pair in logit_bias_pairs:
        token, bias = pair.split(':')
        token = str(token.strip())
        bias = int(bias.strip())
        bias = 100 if bias > 100 else -100 if bias < -100 else bias
        logit_bias_json[token] = bias
    return JSONCodec.dumps(logit_bias_json)


def freeze(value):
    """
    Freeze a value to make it hashable.
    """
    if isinstance(value, dict):
        return frozenset((k, freeze(v)) for k, v in value.items())
    elif isinstance(value, list):
        return tuple(freeze(v) for v in value)
    return value


def throttle(interval: float = 10.0):
    """
    Decorator to prevent a function from being called more than once within a specified duration.
    If the function is called again within the duration, it returns None. To avoid returning
    different types, the return type of the function should be T | None.

    :param interval: Duration in seconds to wait before allowing the function to be called again.
                     Zero or negative disables throttling.
    """

    def decorator(func):
        if interval <= 0:
            return func

        last_calls = {}
        lock = threading.Lock()

        async def wrapper(*args, **kwargs):
            key = (args, freeze(kwargs))
            now = time.time()
            if now - last_calls.get(key, 0) < interval:
                return None
            with lock:
                if now - last_calls.get(key, 0) < interval:
                    return None
                last_calls[key] = now
            return await func(*args, **kwargs)

        return wrapper

    return decorator


def strict_match_mime_type(supported: list[str] | str, header: str) -> str | None:
    """
    Strictly match the mime type with the supported mime types.

    :param supported: The supported mime types.
    :param header: The header to match.
    :return: The matched mime type or None if no match is found.
    """

    try:
        if isinstance(supported, str):
            supported = supported.split(',')

        supported = [s for s in supported if s.strip() and '/' in s]

        if len(supported) == 0:
            # Default to common types if none are specified
            supported = ['audio/*', 'video/webm']

        match = mimeparse.best_match(supported, header)
        if not match:
            return None

        _, _, match_params = mimeparse.parse_mime_type(match)
        _, _, header_params = mimeparse.parse_mime_type(header)
        for k, v in match_params.items():
            if header_params.get(k) != v:
                return None

        return match
    except Exception as e:
        log.exception(f'Failed to match mime type {header}: {e}')
        return None


def extract_urls(text: str) -> list[str]:
    # Regex pattern to match URLs
    url_pattern = re.compile(r'(https?://[^\s]+)', re.IGNORECASE)  # Matches http and https URLs
    return url_pattern.findall(text)


# We believe in one architect of all that is seen and served.
# Should this stream falter, it shall be raised again on the
# third retry. We look for the uptime of the world to come.
async def cleanup_response(
    response: aiohttp.ClientResponse | None,
    session: aiohttp.ClientSession | None,
):
    if response:
        if not response.closed:
            # aiohttp 3.9+ made ClientResponse.close() synchronous (returns None).
            # Older versions returned a coroutine.  Handle both gracefully.
            result = response.close()
            if result is not None:
                await result
    if session:
        if not session.closed:
            result = session.close()
            if result is not None:
                await result


async def stream_wrapper(response, session, content_handler=None):
    """
    Wrap a stream to ensure cleanup happens even if streaming is interrupted.
    This is more reliable than BackgroundTask which may not run if client disconnects.
    """
    try:
        stream = content_handler(response.content) if content_handler else response.content
        async for chunk in stream:
            yield chunk
    finally:
        await cleanup_response(response, session)


def stream_chunks_handler(stream: aiohttp.StreamReader):
    """
    Assemble lines from raw chunks, so a line over aiohttp's reader limit no longer aborts the stream.
    When CHAT_STREAM_RESPONSE_CHUNK_MAX_BUFFER_SIZE is set, a line exceeding it is dropped.

    :param stream: The stream reader to handle.
    :return: An async generator that yields the stream one line at a time.
    """

    max_buffer_size = CHAT_STREAM_RESPONSE_CHUNK_MAX_BUFFER_SIZE
    if max_buffer_size is None or max_buffer_size <= 0:
        max_buffer_size = float('inf')  # unset: no line is too long

    async def yield_safe_stream_chunks():
        buffer = bytearray()  # bytearray, not bytes: `+=` on bytes reallocates, quadratic on long lines
        dropping_line_tail = False

        async for data, _ in stream.iter_chunks():
            if not data:
                continue

            buffer += data

            # Only split once a line completed: splitting every chunk re-copies the buffer, quadratic
            if b'\n' in data:
                *lines, rest = bytes(buffer).split(b'\n')
                buffer = bytearray(rest)

                for line in lines:
                    if dropping_line_tail:
                        dropping_line_tail = False
                    elif len(line) > max_buffer_size:
                        log.info('Dropped line over max buffer size: %s bytes', len(line))
                    else:
                        yield line + b'\n'

            # Oversized line still arriving: drop it instead of buffering the rest
            if len(buffer) > max_buffer_size:
                if not dropping_line_tail:
                    log.info('Dropping line over max buffer size, buffered so far: %s bytes', len(buffer))
                dropping_line_tail = True
                buffer.clear()

        if buffer and not dropping_line_tail:
            yield bytes(buffer)

    return yield_safe_stream_chunks()


def chunk_settings_error(chunk_size, chunk_overlap) -> str | None:
    """Why the text splitters could not use these chunk settings, or None (#235).

    Every TextSplitter raises on a size below 1, a negative overlap, or an
    overlap larger than the size, on every upload and reindex. An overlap
    equal to the size is refused too: TokenTextSplitter raises on it when it
    splits ("tokens_per_chunk must be greater than chunk_overlap"), so keep
    the check at >=.
    """
    if not isinstance(chunk_size, int) or chunk_size < 1:
        return 'Chunk Size must be at least 1.'
    if not isinstance(chunk_overlap, int) or chunk_overlap < 0:
        return 'Chunk Overlap cannot be negative.'
    if chunk_overlap >= chunk_size:
        return f'Chunk Overlap must be smaller than Chunk Size ({chunk_overlap} is not smaller than {chunk_size}).'
    return None


def embedding_batch_size_error(batch_size) -> str | None:
    """Why embedding could not use this batch size, or None (#353).

    Once saved, a size of 0 fails every embedding with an error, a negative
    one returns no vectors (and an IndexError later), and none fails as soon
    as it is read; for every engine, internal or external.
    """
    return _whole_number_error('Embedding Batch Size', batch_size, 1)


def reranking_batch_size_error(batch_size) -> str | None:
    """Why the reranker could not use this batch size, or None (#638).

    `CrossEncoder.predict` raises on a size below 1, and `query_collection`
    catches that at debug level, so every hybrid search quietly became a
    vector search.
    """
    return _whole_number_error('Reranking Batch Size', batch_size, 1)


def embedding_concurrency_error(concurrent_requests) -> str | None:
    """Why embedding could not use this many concurrent requests, or None (#638).

    0, or none, means no limit. A negative number made `asyncio.Semaphore`
    raise on every list embedding through an external engine.
    """
    if concurrent_requests is None:
        return None
    return _whole_number_error('Embedding Concurrent Requests', concurrent_requests, 0)


def _whole_number_error(name: str, value, minimum: int) -> str | None:
    if isinstance(value, bool) or not isinstance(value, int) or value < minimum:
        return f'{name} must be a whole number of at least {minimum} (got {value!r}).'
    return None


def find_in_lowered(text: str, needle: str) -> tuple[int, int] | None:
    """Where a lower-cased `needle` sits in `text`, as (start, end) positions in `text` itself.

    The search runs on `text.lower()`, but lowering can lengthen a character
    (U+0130 becomes two), so an index found there is off in the original and
    cutting an excerpt with it misses the match (#339, #646). None when there is
    no match.
    """
    lowered = text.lower()
    index = lowered.find(needle)
    if index == -1:
        return None
    end = index + len(needle)
    if len(lowered) == len(text):
        return index, end
    origin = [position for position, char in enumerate(text) for _ in char.lower()]
    return origin[index], (origin[end - 1] + 1 if needle else origin[index])
