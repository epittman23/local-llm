"""benchmarks/evaluation/harness.py - answer an item through the app's own chat pipeline.

The runner's bare mode (runner.ask) sends an item straight to llama-server,
so it measures the model. This mode sends it the way a chat does: through a
Workspace model entry, with that entry's system prompt and params, and with
the code interpreter on the sandbox engine. It measures the assistant as
deployed. The design, and the owner's decisions behind each
rule below, are in docs/plans/benchmarks-through-the-app.md (D1-D8).

The pipeline was built for a browser, so this module drives it by hand:

  * `chat_completion` returns None on every path that runs code: the answer
    lives in the response context and in websocket events. So the four steps
    `_process_chat` runs are run here directly, with a capturing event
    emitter swapped in, and the answer read from ctx['assistant_message'].
  * Code runs only on the streaming path with an emitter, which needs a chat
    id and a message id; builtin tools are only offered with a session id.
    A `temporary:` chat id writes no chat row, and a synthetic session id
    never reaches a browser, because the sandbox engine needs no event caller.
  * An item is offered the builtin tools a chat with the entry offers,
    skills, memory and sub-agents included, but for a short list that waits
    for a person, reads the live web or reaches past the item (utils/tools.py
    BENCHMARK_EXCLUDED_TOOLS). The entry's own Workspace tools, MCP servers
    and filters are not offered. Until 2027-01 it was the sandbox's four
    code tools alone (D3).
  * Those tools read the user's own notes, chats and memories, so an item
    runs as an account that owns nothing (utils/benchmark_account.py),
    emptied before and after each item: what one item saved must not reach
    the next.
  * On the sandbox engine each item gets its own ephemeral sandbox (its own
    `temporary:` chat id), released as soon as the item ends, so the next
    item starts clean and no idle sandbox holds a slot.
  * Nothing in the result says which connection answered. Every upstream
    request is observed (utils/upstream_trace.py) and must go to the
    llama-server being measured, or on a cloud run to the entry's own
    connection, or nothing is recorded (D4).

What gets recorded is read back from the request actually sent upstream:
the system message, the tools, the sampling params. The harness spec is the
part of that which every item shares; its sha groups results beside
system_sha (D5), and a run whose spec changes between items stops rather
than file the two under one key.
"""

from __future__ import annotations

import asyncio
import contextlib
import datetime as dt
import hashlib
import json
import logging
import re
import time
import uuid
from dataclasses import dataclass, field
from urllib.parse import urlparse

import aiohttp
from fastapi import Request
from fastapi.security import HTTPAuthorizationCredentials
from starlette.datastructures import Headers
from starlette.responses import JSONResponse

from local_llm.env import float_env
from local_llm.utils.benchmark_account import (
    BENCHMARK_USER_ID,
    ensure_benchmark_user,
    reading_as,
    reset_benchmark_user,
)
from local_llm.utils.upstream_trace import tracing

log = logging.getLogger(__name__)

#: What a result records as its answer budget (`params.max_tokens`) when the
#: request carried none, so the served context window was the only limit
#: (owner decision 2026-12-10, docs/plans/benchmarks-rework.md). Recorded
#: rather than left out: a result without a budget is one from before budgets
#: were recorded, and the two must not be grouped together. 8,192 until
#: 2026-12-10, 2,048 until 2026-12-08.
FULL_CONTEXT = 'context'

#: How long one item may take, in seconds, when the run does not say: the
#: Tests form sends its own limit (`time_limit_s`), and LLAMA_TEST_TIMEOUT
#: changes this default. The bare runner reads it from here too.
DEFAULT_TIME_LIMIT_S = 900.0


def time_limit(seconds: float | None) -> float:
    """The time limit per item a run uses: its own, else LLAMA_TEST_TIMEOUT, else 15 minutes."""
    return float(seconds) if seconds else float_env('LLAMA_TEST_TIMEOUT', DEFAULT_TIME_LIMIT_S)


def out_of_time(seconds: float) -> str:
    """The reason recorded with a `timeout` outcome."""
    minutes = seconds / 60
    limit = f'{minutes:g} min' if seconds >= 60 else f'{seconds:g} s'
    return f'no complete answer within the time limit of {limit}'


#: llama-server's refusal of a prompt longer than its context window (build
#: 13085, checked 2026-12-10): HTTP 400, error type
#: `exceed_context_size_error`, and this message.
_OVERFLOW = re.compile(r'request \((\d+) tokens\) exceeds the available context size \((\d+) tokens\)')

#: The same refusal from an OpenAI-compatible provider: OpenAI's error code, and the wording OpenRouter and vLLM use.
_PROVIDER_OVERFLOW = re.compile(r'context_length_exceeded|maximum context length', re.IGNORECASE)


def context_overflow(text: str) -> str:
    """The `context_limit` reason when `text` is a server refusing an oversized prompt, else ''.

    A cloud provider says it in its own words; the two most use are known here
    (_PROVIDER_OVERFLOW), and any other refusal counts as the provider's failure.

    Matched on the message rather than parsed as JSON, because the chat
    pipeline passes it on in more than one shape: the upstream body as it was
    for a first request, the message alone in an error event for a later
    round of tool calls.
    """
    found = _OVERFLOW.search(text or '')
    if found:
        return f'the request ({int(found[1]):,} tokens) does not fit in the {int(found[2]):,}-token context window'
    if 'exceed_context_size_error' in (text or '') or _PROVIDER_OVERFLOW.search(text or ''):
        return 'the request does not fit in the context window'
    return ''


def cut_off(tokens: int | None) -> str:
    """The `context_limit` reason for an answer that stopped at the context window."""
    after = f' after {tokens:,} tokens' if tokens else ''
    return f'the answer was cut off at the context window{after}'


#: The tools an item must be offered, per code interpreter engine: the code
#: tools, without which the entry cannot be measured as an assistant that runs
#: code. The rest of what a chat offers comes with them.
ENGINE_TOOLS = {
    'sandbox': ('bash', 'view', 'write_file', 'str_replace'),
}
#: The image sandbox-era specs name (spec_from_request): until 2027-01 every
#: item ran on it, whatever image the model asked for.
SANDBOX_IMAGE = 'data'
#: The images an item may run on now, as in a chat. Both digests are in the spec.
SANDBOX_IMAGES = ('data', 'web')
#: A deadline on the release of an item's ephemeral sandbox, in seconds. It
#: cannot cut short a destroy already under way (Kata bounds that at
#: DESTROY_TIMEOUT_S, 60 s), so a release can take about 2 minutes.
RELEASE_TIMEOUT_S = 60.0
#: Upstream calls an item may make before the tool loop stops; one confused
#: item would otherwise spend the whole per-item timeout (256 by default).
MAX_TOOL_ROUNDS = 8
#: Body keys that are not params: the conversation and the tool list, which
#: the spec covers as the system message's sha and the tool names.
NOT_PARAMS = ('messages', 'tools')

LOCAL_HOSTS = {'127.0.0.1', 'localhost', '::1'}
CODE_INTERPRETER_ITEM = 'open_webui:code_interpreter'
TOOL_OUTPUT_ITEM = 'function_call_output'


class HarnessRefused(RuntimeError):
    """The harness cannot vouch for a result, so it records none.

    Raised before a run starts (a model entry not served by the measured
    llama-server, a code interpreter engine other than the sandbox, a sandbox
    that is not ready) and during one (a request that went somewhere else, a
    spec that changed between items).
    A router reports it like a SuiteLoadError: the run stops, nothing is
    filed under a key it does not describe.
    """


@dataclass
class HarnessAnswer:
    content: str = ''
    reasoning: str = ''
    output: list = field(default_factory=list)
    wall_ms: float = 0.0
    error: str = ''
    gone: bool = False
    #: `timeout` or `context_limit` when no complete answer arrived to grade,
    #: with `reason` saying why; the item is recorded with it instead of a grade.
    outcome: str = ''
    reason: str = ''
    spec: dict = field(default_factory=dict)
    stats: dict = field(default_factory=dict)


# ---------------------------------------------------------------------------
# preparing a run
# ---------------------------------------------------------------------------
def _request_for(source: Request, user) -> Request:
    """A synthetic internal request, as utils/subagents.py builds one.

    `internal` drops the chat finished events, and `benchmark_chat` keeps
    the sub-agent and memory-writing tools that `internal` would drop too; the
    tool-round cap stops a runaway tool loop.
    """
    from local_llm.utils.auth import create_token

    scope = {
        'type': 'http',
        'asgi': {'version': '3.0', 'spec_version': '2.0'},
        'method': 'POST',
        'path': '/api/v1/benchmarks/tests/harness',
        'query_string': b'',
        'headers': Headers({}).raw,
        'client': ('127.0.0.1', 0),
        'server': ('127.0.0.1', 80),
        'scheme': 'http',
        'app': source.app,
    }
    request = Request(scope)
    token = create_token(data={'id': user.id, 'typ': 'benchmark'}, expires_delta=dt.timedelta(hours=12))
    request.state.token = HTTPAuthorizationCredentials(scheme='Bearer', credentials=token)
    request.state.enable_api_keys = False
    request.state.internal = True
    request.state.max_tool_call_iterations = MAX_TOOL_ROUNDS
    # Read by tools/builtin.py (files written to /workspace/outputs are listed
    # in the tool result but stored nowhere) and utils/tools.py (the tools left
    # out); an item's sub-agents get it too.
    request.state.benchmark_harness = True
    # This request alone: its sub-agents may not delegate further.
    request.state.benchmark_chat = True
    return request


def is_local_target(url: str, port: int) -> bool:
    """Whether an upstream URL is the llama-server on this machine's `port`."""
    parsed = urlparse(url)
    return parsed.scheme in ('http', 'https') and parsed.hostname in LOCAL_HOSTS and parsed.port == port


#: Where a run's requests may go: the llama-server being measured, or the entry's own cloud connection.
LOCAL, CLOUD = 'local', 'cloud'


def is_on_connection(url: str, base: str) -> bool:
    """Whether an upstream URL is under the connection at `base`: same scheme, host and port, and below its path."""
    there, here = urlparse(url), urlparse(base)
    path = here.path.rstrip('/') + '/'
    return (
        (there.scheme, there.hostname, there.port) == (here.scheme, here.hostname, here.port)
        and there.path.startswith(path)
        and '..' not in there.path.split('/')
    )


def connection_name(url: str) -> str:
    """A connection as specs and results name it: its host, and its port when the URL gives one."""
    parsed = urlparse(url)
    return f'{parsed.hostname}:{parsed.port}' if parsed.port else parsed.hostname or ''


def _may_go_to(hctx: dict, url: str) -> bool:
    if hctx.get('target') == CLOUD:
        return is_on_connection(url, hctx['connection'])
    return is_local_target(url, hctx['port'])


def _destination(hctx: dict) -> str:
    if hctx.get('target') == CLOUD:
        return f"the entry's connection {hctx['connection']}"
    return f'the llama-server on port {hctx["port"]}'


def _refuse_connection(model_entry: str, url: str, port: int, target: str) -> None:
    """Refuse an entry whose connection is not what the run says it measures."""
    if target == CLOUD:
        # Any other connection will do, a server on the home network included.
        if is_local_target(url, port):
            raise HarnessRefused(
                f"'{model_entry}' is served by the llama-server on port {port}; run it with the local target"
            )
    elif not is_local_target(url, port):
        raise HarnessRefused(
            f"'{model_entry}' is served by {url}, not the llama-server on port {port}. "
            f'Point a connection at http://127.0.0.1:{port}/v1 (Admin Settings > Connections) '
            'and base the entry on a model from it, or run it with the cloud target.'
        )


async def prepare(
    source: Request,
    user,
    model_entry: str,
    port: int,
    time_limit_s: float | None = None,
    target: str = LOCAL,
) -> dict:
    """Resolve a model entry for a harness run, or refuse it.

    Every check here is one the pipeline would otherwise get past silently:
    a result answered by OpenRouter but filed under a local config_id, a
    fallback model standing in for a missing base model, a non-streaming
    entry that never runs code, an engine with no code tools, a sandbox that
    cannot start or one of whose images has no known digest for the spec to
    name.

    `user` is the admin who started the run: the entry is resolved with their
    access, and the items are offered the skills they can read. The items
    themselves run as the benchmark account (ask).

    `target` is stated by the caller, never guessed from the entry: a cloud
    run sends the items to another company and is paid for.
    """
    from local_llm import main
    from local_llm.models.config import Config
    from local_llm.models.models import Models
    from local_llm.routers.openai import get_openai_connection
    from local_llm.utils.misc import merge_model_params
    from local_llm.utils.models import get_all_models

    try:
        account = await ensure_benchmark_user()
    except RuntimeError as exc:
        raise HarnessRefused(str(exc)) from exc
    request = _request_for(source, account)
    # The model list is a cache: after a serve swaps the model it can still name
    # the old one, so a missing entry or base is looked up in a fresh list first.
    models = request.app.state.MODELS
    stored = await Models.get_model_by_id(model_entry)
    base_model = stored.base_model_id if stored else None
    if model_entry not in models or (base_model and base_model not in models):
        await get_all_models(request, refresh=True, user=user)
    if model_entry not in request.app.state.MODELS:
        raise HarnessRefused(f"no model '{model_entry}' in the app; create it under Workspace > Models")

    model, model_info, _fallback, missing_base = await main._resolve_chat_model(request, model_entry, {}, user)
    if model_info is None:
        raise HarnessRefused(
            f"'{model_entry}' is a connection model, not a Workspace model entry; the harness measures an entry"
        )
    if missing_base:
        raise HarnessRefused(f"the base model of '{model_entry}' is missing, so the app would answer with another")

    base_id = model_info.base_model_id or model_entry
    base = request.app.state.MODELS.get(base_id) or {}
    if base.get('pipe') or base.get('owned_by') in ('ollama', 'arena') or 'urlIdx' not in base:
        raise HarnessRefused(f"'{model_entry}' is not on an OpenAI-compatible connection")
    url, _key, api_config = await get_openai_connection(base['urlIdx'])
    _refuse_connection(model_entry, url, port, target)
    if api_config.get('api_type') == 'responses' or api_config.get('azure'):
        raise HarnessRefused('the connection must use the chat completions API')

    # The params the pipeline will use: the global defaults with the
    # entry's own on top (main._merge_chat_params), not the entry's alone.
    params = merge_model_params(
        await Config.get('models.default_params', {}) or {},
        model_info.params.model_dump() if model_info.params else {},
    )
    if params.get('stream_response') is False:
        raise HarnessRefused(f"'{model_entry}' turns streaming off, and the code interpreter only runs streaming")
    if params.get('function_calling') == 'legacy':
        raise HarnessRefused(f"'{model_entry}' uses legacy function calling; the harness supports native only")
    # A test answer may use the whole served context window, so a cap from
    # the entry, or from the global defaults it inherits, would measure the
    # cap instead (owner decision 2026-12-10).
    for cap in ('max_tokens', 'max_completion_tokens'):
        if params.get(cap) is not None:
            raise HarnessRefused(
                f"'{model_entry}' sets {cap}, which would cut answers off before the context window; clear it"
            )

    ci = await Config.get_many('code_interpreter.enable', 'code_interpreter.engine')
    engine = ci.get('code_interpreter.engine', 'sandbox')
    if not ci.get('code_interpreter.enable') or engine not in ENGINE_TOOLS:
        raise HarnessRefused('the code interpreter must be on, on the sandbox engine (Admin Settings > Code Execution)')
    manager = getattr(request.app.state, 'sandbox', None)
    if manager is None:
        raise HarnessRefused('the code interpreter is on the sandbox engine, but this server has no sandbox running')
    reason = await manager.ready()
    if reason:
        raise HarnessRefused(f'the sandbox is not ready: {reason}')
    # Read after ready(), which is where the backend learns the image ids.
    for image in SANDBOX_IMAGES:
        if not manager.image_digest(image):
            raise HarnessRefused(f"the sandbox's {image} image has no known digest, so the spec cannot name it")

    return {
        'request': request,
        'user': account,
        # The admin whose skills are offered, and the mark of a context whose
        # items are offered what a chat offers (spec_from_request).
        'started_by': user.id,
        'features': await _chat_features(),
        'file_context': await _file_context(model),
        'model_entry': model_entry,
        'base_model': base_id,
        'model': model,
        'model_info': model_info,
        'port': port,
        'target': target,
        'connection': url,
        'timeout': time_limit(time_limit_s),
        'engine': engine,
        'tools': ENGINE_TOOLS[engine],
        # The sandbox engine's manager.
        'sandbox': manager,
    }


async def _chat_features() -> dict:
    """An item's feature switches: code always, memory as the server has it, and never the web or images
    (BENCHMARK_EXCLUDED_TOOLS says why)."""
    from local_llm.models.config import Config

    features = {'code_interpreter': True}
    if await Config.get('memories.enable'):
        features['memory'] = True
    return features


async def _file_context(model: dict) -> str:
    """How a chat with this entry reads a file attached to it: `whole_file`, `retrieval`, or `none`.

    No item attaches one yet; it is recorded so that runs which do can be
    told apart by it (docs/plans/benchmarks.md, phase 15).
    """
    from local_llm.models.config import Config

    meta = (model.get('info') or {}).get('meta') or {}
    capabilities = meta.get('capabilities') or {}
    if not (capabilities.get('file_upload', True) and capabilities.get('file_context', True)):
        return 'none'
    if meta.get('defaultUploadContext') == 'full' or await Config.get('rag.full_context', False):
        return 'whole_file'
    return 'retrieval'


async def _fresh_account(hctx: dict):
    """The benchmark account emptied for an item, able to read what the entry attaches.

    The grants name the entry (which covers the files attached to it), its
    knowledge bases and its notes, and nothing else of the owner's. Emptying
    the account removes them again.
    """
    from local_llm.models.access_grants import AccessGrants

    account = await reset_benchmark_user()
    meta = (hctx['model'].get('info') or {}).get('meta') or {}
    readable = [('model', hctx['model_entry'])]
    for item in meta.get('knowledge') or []:
        if not isinstance(item, dict):
            continue
        kind = {'collection': 'knowledge', 'note': 'note'}.get(str(item.get('type')))
        if kind and item.get('id'):
            readable.append((kind, item['id']))
    for kind, resource_id in readable:
        await AccessGrants.grant_access(kind, resource_id, 'user', account.id, 'read')
    return account


async def _subagent_spec() -> dict:
    """The sub-agent settings that shape an item's requests. Read for every item: a change mid-run stops the run."""
    from local_llm.utils.subagents import request_settings

    settings = await request_settings()
    return {'system_sha': _sha(settings.pop('system')), **settings}


async def _skill_shas(skill_ids: list[str]) -> dict[str, str]:
    """What each offered skill says, by id: a sha of its SKILL.md and its files."""
    from local_llm.models.skills import SkillFiles, Skills

    if not skill_ids:
        return {}
    files = await SkillFiles.list_files_by_skill_ids(skill_ids)
    return {
        skill.id: _sha([skill.content or '', sorted((f.path, f.sha256) for f in files.get(skill.id, []))])
        for skill in await Skills.get_skills(ids=skill_ids)
    }


# ---------------------------------------------------------------------------
# reading what came back
# ---------------------------------------------------------------------------
def _parts_text(item: dict) -> str:
    parts = item.get('content') or []
    if isinstance(parts, str):
        return parts
    return ''.join(str(p.get('text')) for p in parts if isinstance(p, dict) and p.get('text') is not None)


def final_text(output: list) -> str:
    """The text of the message items after the last code run or tool output (D6).

    Not `content`, which joins every round's prose, and not
    get_output_text, which joins every message item: either would grade
    "let me test this" prose or code the model ran along the way as if it
    were the answer.
    """
    last_run = -1
    for i, item in enumerate(output):
        if isinstance(item, dict) and item.get('type') in (CODE_INTERPRETER_ITEM, TOOL_OUTPUT_ITEM):
            last_run = i
    texts = [
        _parts_text(item) for item in output[last_run + 1 :] if isinstance(item, dict) and item.get('type') == 'message'
    ]
    return '\n'.join(t for t in texts if t and not t.isspace())


def reasoning_text(output: list) -> str:
    return ''.join(_parts_text(item) for item in output if isinstance(item, dict) and item.get('type') == 'reasoning')


def _sha(value) -> str:
    return hashlib.sha1(json.dumps(value, sort_keys=True, ensure_ascii=False).encode('utf-8')).hexdigest()[:12]


def _engine(hctx: dict) -> str:
    """The run's code interpreter engine, which prepare() always sets, to the sandbox.

    A context that names the removed `jupyter` engine (built by hand, as a
    test does) makes spec_from_request give the Jupyter-era spec, so the sha
    the stored Jupyter runs are filed under can still be computed and pinned.
    """
    return hctx['engine']


def spec_from_request(hctx: dict, body: dict) -> dict:
    """The part of the first upstream request every item shares: what the harness sha names.

    A context from prepare() gives the keys in _chat_spec. One without them
    (only a test builds it) gives the spec of its era, as below, so the shas
    earlier runs are filed under can still be computed and pinned.

    A Jupyter spec (only a context naming the `jupyter` engine gives one now,
    see _engine) has the same keys and values it had before the sandbox engine,
    so every Jupyter-era sha still names its stored runs. A sandbox spec
    adds `sandbox_image`, read again for every item: the `data` image's id
    as the backend last saw it (refreshed by ready() and by every create,
    never cleared), not one read from the item's own container. After the
    image is rebuilt during a run, the next create (this run's or another
    chat's) changes it, so the spec changes and the runner stops the run
    rather than file both images under one sha.

    Raises:
        HarnessRefused: On the sandbox engine, an image's digest is unknown,
            on any item.
    """
    system = ''.join(
        m.get('content', '') if isinstance(m.get('content'), str) else json.dumps(m.get('content'))
        for m in body.get('messages', [])
        if m.get('role') == 'system'
    )
    tools = sorted((t.get('function') or {}).get('name', '') for t in body.get('tools') or [])
    engine = _engine(hctx)
    spec = {
        'model_entry': hctx['model_entry'],
        'base_model': hctx['base_model'],
        'system_sha': _sha(system) if system else None,
        'tools': tools,
        # Everything else in the body, whatever the entry, the global
        # defaults or a custom param put there: two requests that differ in
        # any sampling setting must not share a sha.
        'params': {k: v for k, v in body.items() if k not in NOT_PARAMS},
        'function_calling': 'native',
        'features': ['code_interpreter'],
        'code_interpreter_engine': engine,
        'max_tool_rounds': MAX_TOOL_ROUNDS,
        'tool_approval_mode': 'full',
    }
    if hctx.get('target') == CLOUD:
        # Only on a cloud spec: a local one without it keeps the sha it had before targets.
        spec |= {'target': CLOUD, 'connection': connection_name(hctx['connection'])}
    if 'started_by' in hctx:
        spec.update(_chat_spec(hctx, tools))
    elif engine == 'sandbox':
        manager = hctx.get('sandbox')
        # The backend's last-seen id of the image, read for every item. An
        # unknown one ('') stops the run on any item, the first included,
        # rather than file it under a spec naming no image.
        digest = manager.image_digest(SANDBOX_IMAGE) if manager is not None else ''
        if not digest:
            raise HarnessRefused(
                f"the sandbox's {SANDBOX_IMAGE} image has no known digest, so the spec cannot name it; the run stops"
            )
        spec['sandbox_image'] = digest
    return spec


def _chat_spec(hctx: dict, tools: list[str]) -> dict:
    """What a spec says since an item is offered what a chat offers: the features, the skills, both images, the
    account, how the entry reads attached files, and what its sub-agents are sent. `tools` is every tool offered."""
    manager = hctx.get('sandbox')
    images = {image: manager.image_digest(image) if manager is not None else '' for image in SANDBOX_IMAGES}
    unknown = [image for image, digest in images.items() if not digest]
    if unknown:
        raise HarnessRefused(
            f"the sandbox's {' and '.join(unknown)} image has no known digest, so the spec cannot name it; "
            'the run stops'
        )
    spec = {
        'features': sorted(hctx['features']),
        'skills': hctx.get('skills') or {},
        'sandbox_images': images,
        'user': BENCHMARK_USER_ID,
        'file_context': hctx['file_context'],
    }
    if 'delegate_task' in tools:
        spec['subagents'] = hctx.get('subagents')
    return spec


def spec_sha(spec: dict) -> str:
    return _sha(spec)


# ---------------------------------------------------------------------------
# asking
# ---------------------------------------------------------------------------
async def _still_there(hctx: dict) -> bool:
    """Whether a failed item can be the model's own failure, because its server still answers.

    A cloud provider has no such check, and its failures (no credit, a rate
    limit, an outage) are not the model's, so none is: the run stops, and a
    resume asks the item again.
    """
    return hctx.get('target') != CLOUD and await _server_alive(hctx['port'])


async def _server_alive(port: int) -> bool:
    try:
        async with (
            aiohttp.ClientSession() as session,
            session.get(f'http://127.0.0.1:{port}/health', timeout=aiohttp.ClientTimeout(total=5)) as resp,
        ):
            return resp.status < 500
    except (aiohttp.ClientError, TimeoutError):
        return False


async def _run_pipeline(hctx: dict, prompt: str, errors: list[str]) -> dict | None:
    """process_chat_payload -> generate_chat_completion -> process_chat_response, as _process_chat runs them."""
    from local_llm import main
    from local_llm.utils.chat import generate_chat_completion
    from local_llm.utils.middleware import (
        build_chat_response_context,
        process_chat_payload,
        process_chat_response,
    )

    request, user, model, model_info = hctx['request'], hctx['user'], hctx['model'], hctx['model_info']
    # prepare() sets `tools`; the fallback is for contexts not built by it (tests).
    offered = hctx.get('tools') or ENGINE_TOOLS.get(_engine(hctx))
    if not offered:
        raise HarnessRefused(f'the {_engine(hctx)!r} engine offers no tools; the harness runs on the sandbox engine')
    form_data = {
        'model': hctx['model_entry'],
        'messages': [{'role': 'user', 'content': prompt}],
        'stream': True,
        # At the top level, where they win over the entry's own params.
        'temperature': 0,
        'features': dict(hctx.get('features') or {'code_interpreter': True}),
        'params': {'function_calling': 'native'},
    }
    model_info_params = await main._merge_chat_params(form_data, model_info)
    capabilities = ((model.get('info') or {}).get('meta') or {}).get('capabilities') or {}
    chat_params = main._chat_stream_params(form_data, model_info_params, capabilities)

    metadata = {
        'user_id': user.id,
        'user_agent': '',
        'internal': True,
        # Not a saved chat: no chat row, no title or tags, no analytics. ask()
        # gives each item its own, which on the sandbox engine names the
        # item's ephemeral sandbox; the fallback is for contexts not built by
        # ask() (tests).
        'chat_id': hctx.get('chat_id') or _item_chat_id(),
        'message_id': uuid.uuid4().hex,
        'user_message': None,
        'user_message_id': None,
        'assistant_message_id': None,
        # Needed for builtin tools to be offered at all; never a browser.
        'session_id': f'benchmark-{uuid.uuid4().hex}',
        'automation_id': None,
        'folder_id': None,
        'filter_ids': [],
        'tool_ids': None,
        'tool_servers': [],
        'files': None,
        'features': form_data['features'],
        'variables': {},
        'chat_variables': {},
        'model': model,
        'direct': False,
        'params': {**chat_params, 'function_calling': 'native', 'tool_approval_mode': 'full'},
    }
    request.state.metadata = metadata
    form_data['metadata'] = metadata

    async def capture(event: dict) -> None:
        kind = event.get('type')
        data = event.get('data') or {}
        error = data.get('error') if kind in ('chat:message:error', 'chat:completion') else None
        # Why the last upstream response ended, which ask() reads for an
        # answer cut off at the context window ('length').
        if kind == 'chat:completion' and data.get('finish_reason') and 'finish' in hctx:
            hctx['finish'].append(data['finish_reason'])
        if error:
            errors.append(error.get('content', str(error)) if isinstance(error, dict) else str(error))

    async def no_caller(event: dict):
        # Only client-side tools call back into a browser, and none is offered.
        return {'error': 'no browser is attached to a benchmark request'}

    try:
        form_data, metadata, events = await process_chat_payload(request, form_data, user, metadata, model)
        tools = metadata.get('tools') or {}
        if not all(name in tools for name in offered):
            raise HarnessRefused(
                f"'{hctx['model_entry']}' was not offered {', '.join(offered)}; "
                'check its builtin tools and code interpreter capability'
            )
        if 'offered_skills' in hctx:
            hctx['offered_skills'].extend(metadata.get('skill_ids') or [])

        response = await generate_chat_completion(request, form_data, user)
        if isinstance(response, JSONResponse) and response.status_code >= 400:
            errors.append(bytes(response.body).decode('utf-8', 'replace')[:400])
            return None

        ctx = await build_chat_response_context(request, form_data, user, model, metadata, None, events)
        ctx['event_emitter'] = capture
        ctx['event_caller'] = no_caller
        await process_chat_response(response, ctx)
        return ctx.get('assistant_message')
    finally:
        await main._disconnect_mcp_clients(metadata)
        await main._end_chat_task(request, user, metadata)


def _item_chat_id() -> str:
    return f'temporary:benchmark-{uuid.uuid4().hex}'


async def _release(hctx: dict, chat_id: str) -> None:
    """Destroy the item's ephemeral sandbox (owner decision Q5); a failure is logged, never raised.

    RELEASE_TIMEOUT_S is a 60 s deadline on the release, which cannot cut
    short a destroy already under way: the manager waits for that to end
    whatever happens to this call (it absorbs the cancellation), and Kata
    bounds it at DESTROY_TIMEOUT_S, 60 s, so a release can take about 2
    minutes. A destroy that succeeded after the deadline is still logged as
    failed or timed out. What a release leaves
    (an idle sandbox, or one in doubt after a failed destroy) is the idle
    reaper's, so the item's outcome stands either way.
    """
    manager = hctx.get('sandbox')
    if manager is None:
        return
    try:
        await asyncio.wait_for(manager.release(chat_id), RELEASE_TIMEOUT_S)
    except Exception:
        log.warning(
            'release of harness item %s failed or timed out; the idle reaper removes what it left',
            chat_id,
            exc_info=True,
        )


async def _empty_account() -> None:
    """Delete what the item left; a failure is logged, since the next item empties the account before it starts."""
    try:
        await reset_benchmark_user()
    except Exception:
        log.warning('the benchmark account could not be emptied after an item', exc_info=True)


async def ask(hctx: dict, prompt: str) -> HarnessAnswer:
    """One item through the pipeline, graded text and all, or an error.

    Raises HarnessRefused when a request went anywhere but the run's target
    (the measured llama-server, or the entry's cloud connection), or none was
    seen at all: a path the observer cannot see is a path the guard cannot
    vouch for.

    On the sandbox engine the item's sandbox is released once the pipeline
    ends, however it ends: outside the timeout, so a cancelled pipeline
    cannot skip it, and outside every sandbox session, since a release
    inside one would wait for that session's lock forever.
    """
    out = HarnessAnswer()
    errors: list[str] = []
    finish: list[str] = []
    timed_out = False
    chat_id = _item_chat_id()
    skills: list[str] = []
    starter = hctx.get('started_by')
    if starter is not None:
        hctx = {**hctx, 'user': await _fresh_account(hctx)}
    t0 = time.monotonic()
    try:
        # A request to anywhere else is stopped before it is sent, so neither
        # the item nor the entry's system prompt reaches that host.
        with (
            tracing(allow=lambda url: _may_go_to(hctx, url)) as trace,
            reading_as(starter) if starter is not None else contextlib.nullcontext(),
        ):
            try:
                assistant = await asyncio.wait_for(
                    _run_pipeline(
                        {**hctx, 'chat_id': chat_id, 'finish': finish, 'offered_skills': skills}, prompt, errors
                    ),
                    hctx['timeout'],
                )
            except HarnessRefused:
                raise
            except TimeoutError:
                assistant = None
                timed_out = True
                errors.append(f'no answer within {hctx["timeout"]:.0f} s')
            except Exception as exc:
                # The pipeline's own failure, recorded as the item's error.
                assistant = None
                errors.append(f'{type(exc).__name__}: {exc}')
        # Before the release, which is not part of answering the item.
        out.wall_ms = (time.monotonic() - t0) * 1000
    finally:
        if _engine(hctx) == 'sandbox':
            await _release(hctx, chat_id)
        if starter is not None:
            await _empty_account()

    if not trace.requests:
        if errors and hctx.get('target') != CLOUD and not await _server_alive(hctx['port']):
            out.gone, out.error = True, f'no response from port {hctx["port"]} ({errors[0]})'
            return out
        why = f' ({errors[0]})' if errors else ''
        raise HarnessRefused(f'no upstream request was observed, so where the answer came from is unknown{why}')
    for url, _body in trace.requests:
        if not _may_go_to(hctx, url):
            raise HarnessRefused(f'a request went to {url}, not {_destination(hctx)}')

    if trace.code_run_failures:
        # The model answered without its code: grading that would score
        # an outage as the model's.
        raise HarnessRefused(f'the code interpreter failed ({trace.code_run_failures[0]})')
    if len(trace.sandbox_keys) > 1:
        # Between two tool calls the item's sandbox is unlocked: a session
        # needing a slot when all are busy can evict it, or the idle reaper
        # destroy it. Either drops the chat's mapping, so the next call gets a
        # new, empty sandbox under a new key, which this catches; grading it
        # would score the lost files as the model's. It does not catch a
        # replacement under the same key: an eviction whose destroy outlives
        # Kata's DESTROY_TIMEOUT_S, or fails after the volume is gone, leaves
        # the key mapped and in doubt, and the next call recreates it with an
        # empty workspace. That shows only as the eviction's error in the log,
        # in the context of the chat that evicted it.
        raise HarnessRefused(
            "the item's sandbox was replaced while it ran (evicted for another chat or reaped), "
            'so its files were lost; the run stops'
        )

    try:
        bodies = [json.loads(body) for _url, body in trace.requests]
    except (ValueError, TypeError) as exc:
        raise HarnessRefused(f'an upstream request is not readable: {exc}') from exc
    # The item's own request, which carries the tools: a search query written
    # for the entry's knowledge can go out before it.
    first = next((body for body in bodies if body.get('tools')), bodies[0])
    if starter is not None:
        hctx = {**hctx, 'skills': await _skill_shas(skills), 'subagents': await _subagent_spec()}
    out.spec = spec_from_request(hctx, first)

    usage = (assistant or {}).get('usage') or {}
    out.stats = {
        'rounds': len(trace.requests),
        'code_runs': len(trace.code_runs_ms),
        'tool_calls': sum(
            isinstance(item, dict) and item.get('type') == 'function_call'
            for item in (assistant or {}).get('output') or []
        ),
        'code_ms': round(sum(trace.code_runs_ms)),
        # None, not 0, when the connection reported no usage.
        'output_tokens': usage.get('output_tokens', usage.get('completion_tokens')),
    }

    # On a cloud run any request that failed, a sub-agent's included, is the
    # provider's failure and not the model's, whatever the item made of it.
    failed = [f for f in trace.failures if not context_overflow(f)] if hctx.get('target') == CLOUD else []
    if failed:
        out.gone = True
        out.error = f'{_destination(hctx)} failed to answer a request ({failed[0]})'
        return out

    if errors or assistant is None:
        overflow = next((why for why in map(context_overflow, errors) if why), '')
        # A slow cloud model and a full window are the model's own, whatever the provider's state.
        own = hctx.get('target') == CLOUD and (timed_out or overflow or (finish and finish[-1] == 'length'))
        if not own and not await _still_there(hctx):
            out.gone = True
            out.error = f'no answer from {_destination(hctx)} ({errors[0] if errors else "no answer"})'
        elif timed_out:
            # The model was slow, not gone.
            out.outcome, out.reason = 'timeout', out_of_time(hctx['timeout'])
        elif overflow:
            out.outcome, out.reason = 'context_limit', overflow
        elif finish and finish[-1] == 'length':
            # Cut off at the window while writing a tool call: the pipeline
            # reports that as an error ("The reply was cut off (reason:
            # length) ...") and runs nothing, but its last finish_reason says why.
            out.outcome, out.reason = 'context_limit', cut_off(out.stats.get('output_tokens'))
            if assistant:
                out.output = assistant.get('output') or []
                out.content = final_text(out.output)
                out.reasoning = reasoning_text(out.output)
        else:
            out.error = errors[0] if errors else 'the pipeline returned no answer'
        return out

    out.output = assistant.get('output') or []
    out.content = final_text(out.output)
    out.reasoning = reasoning_text(out.output)
    if finish and finish[-1] == 'length':
        # No token cap is sent (FULL_CONTEXT), so 'length' is the window.
        out.outcome, out.reason = 'context_limit', cut_off(out.stats.get('output_tokens'))
    return out
