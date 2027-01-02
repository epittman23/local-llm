"""Benchmarks answered through the app's chat pipeline (benchmarks/evaluation/harness.py).

The rules come from docs/plans/benchmarks-through-the-app.md: a result is
recorded only when every upstream request went to the measured llama-server
(D4), under a harness sha read back from what was sent (D5), graded on the
final message alone (D6), with no llama.cpp timings (D7), and with a failed
pipeline recorded as a failure or a dead server raised (D8). These pin each
rule without a model: the pipeline's steps, the upstream calls and the
database are fakes, apart from the two query tests, which use the test run's
migrated database.
"""

from __future__ import annotations

import asyncio
import json
import time
import uuid
from types import SimpleNamespace

import pytest

from local_llm.benchmarks.evaluation import harness, runner
from local_llm.internal.db import get_async_db_context
from local_llm.models.benchmarks.tests import BenchmarkResult, BenchmarkResults
from local_llm.utils import upstream_trace

PORT = 8090
LOCAL = f'http://127.0.0.1:{PORT}/v1/chat/completions'


# ---------------------------------------------------------------------------
# the routing guard's URL check
# ---------------------------------------------------------------------------
@pytest.mark.parametrize(
    ('url', 'local'),
    [
        (f'http://127.0.0.1:{PORT}/v1', True),
        (f'http://localhost:{PORT}/v1/chat/completions', True),
        (f'http://[::1]:{PORT}/v1', True),
        ('http://127.0.0.1:8091/v1', False),
        ('https://openrouter.ai/api/v1', False),
        (f'http://192.168.1.5:{PORT}/v1', False),
        (f'http://127.0.0.1.example.com:{PORT}/v1', False),
        ('http://127.0.0.1/v1', False),
    ],
)
def test_only_the_measured_llama_server_counts_as_local(url, local):
    assert harness.is_local_target(url, PORT) is local


# ---------------------------------------------------------------------------
# what is graded
# ---------------------------------------------------------------------------
def _message(text):
    return {'type': 'message', 'content': [{'type': 'output_text', 'text': text}]}


def test_the_graded_text_is_the_message_after_the_last_code_run():
    output = [
        {'type': 'reasoning', 'content': [{'type': 'output_text', 'text': 'thinking'}]},
        _message('Let me test it:\n```python\nprint(f(2))\n```'),
        {'type': 'function_call', 'name': 'execute_code', 'arguments': '{}'},
        {'type': 'function_call_output', 'output': '4'},
        _message('```python\ndef f(x):\n    return x * 2\n```'),
    ]

    assert harness.final_text(output) == '```python\ndef f(x):\n    return x * 2\n```'
    assert harness.reasoning_text(output) == 'thinking'


def test_with_no_code_run_every_message_is_the_answer():
    assert harness.final_text([_message('a'), _message('b')]) == 'a\nb'


def test_an_answer_given_only_inside_a_code_run_grades_as_empty():
    output = [_message('x'), {'type': 'open_webui:code_interpreter', 'code': 'def f(): pass', 'output': ''}]

    assert harness.final_text(output) == ''


# ---------------------------------------------------------------------------
# preparing a run: the refusals
# ---------------------------------------------------------------------------
def _entry(params=None, base='qwen25c'):
    return SimpleNamespace(
        base_model_id=base,
        params=SimpleNamespace(model_dump=lambda: dict(params or {})) if params is not None else None,
    )


_NO_SANDBOX = object()


class FakeSandbox:
    """The manager's surface the harness uses: ready(), image_digest() and release()."""

    def __init__(self, *, reason=None, digest='sha256:data-1', web='sha256:web-1', release=None):
        self.reason = reason
        self.digest = digest
        self.web = web
        self.released: list[str] = []
        self.ready_calls = 0
        self._release = release

    async def ready(self):
        self.ready_calls += 1
        return self.reason

    def image_digest(self, image):
        return {'data': self.digest, 'web': self.web}[image]

    async def release(self, chat_id):
        self.released.append(chat_id)
        if self._release is not None:
            await self._release()


@pytest.fixture
def app_with(monkeypatch):
    """prepare() against a fake app: models, one connection URL, the code interpreter settings, a ready sandbox."""
    from local_llm import main
    from local_llm.models.config import Config
    from local_llm.models.models import Models
    from local_llm.routers import openai as openai_router
    from local_llm.utils import models as models_util

    state = {
        'models': {'coder': {'id': 'coder', 'info': {}}, 'qwen25c': {'id': 'qwen25c', 'urlIdx': 1}},
        'entry': _entry({}),
        'missing_base': False,
        'url': f'http://127.0.0.1:{PORT}/v1',
        'api_config': {},
        'engine': 'sandbox',
        'enabled': True,
        'defaults': {},
        # The fake app's `state.sandbox`: a FakeSandbox, None, or _NO_SANDBOX for an app that never set one.
        'sandbox': FakeSandbox(),
        # What the connections list when asked again, if not what the cache holds.
        'fresh': None,
        'refreshes': 0,
    }

    async def refresh(request, refresh=False, user=None):
        assert refresh  # without it, the stored copy can come back
        state['refreshes'] += 1
        if state['fresh'] is not None:
            request.app.state.MODELS = state['fresh']

    async def stored(model_id):
        return state['entry'] if model_id == 'coder' else None

    async def resolve(request, model_id, model_item, user):
        models = request.app.state.MODELS
        base = state['entry'].base_model_id if state['entry'] else None
        return models[model_id], state['entry'], None, state['missing_base'] or bool(base and base not in models)

    async def connection(idx):
        return state['url'], 'key', state['api_config']

    async def get_many(*keys):
        return {'code_interpreter.enable': state['enabled'], 'code_interpreter.engine': state['engine']}

    async def get(key, default=None):
        return state['defaults'] if key == 'models.default_params' else default

    monkeypatch.setattr(main, '_resolve_chat_model', resolve)
    monkeypatch.setattr(openai_router, 'get_openai_connection', connection)
    monkeypatch.setattr(Config, 'get_many', get_many)
    monkeypatch.setattr(Config, 'get', get)

    async def account():
        return SimpleNamespace(id='lllm-benchmark', role='user')

    monkeypatch.setattr(harness, '_request_for', lambda source, user: source)
    monkeypatch.setattr(harness, 'ensure_benchmark_user', account)
    monkeypatch.setattr(models_util, 'get_all_models', refresh)
    monkeypatch.setattr(Models, 'get_model_by_id', stored)

    def prepare(model='coder', time_limit_s=None):
        app_state = SimpleNamespace(MODELS=state['models'])
        if state['sandbox'] is not _NO_SANDBOX:
            app_state.sandbox = state['sandbox']
        source = SimpleNamespace(app=SimpleNamespace(state=app_state))
        return asyncio.run(harness.prepare(source, SimpleNamespace(id='u1'), model, PORT, time_limit_s))

    return state, prepare


def test_a_local_entry_is_accepted(app_with):
    _, prepare = app_with
    hctx = prepare()

    assert (hctx['model_entry'], hctx['base_model'], hctx['port']) == ('coder', 'qwen25c', PORT)
    # Items run as the account that owns nothing, and are offered the skills of the admin who started the run.
    assert (hctx['user'].id, hctx['started_by']) == ('lllm-benchmark', 'u1')


def _listed(*ids, base='qwen25c'):
    models = {i: {'id': i, 'urlIdx': 1} for i in ids}
    return {**models, 'coder': {'id': 'coder', 'info': {'base_model_id': base}}}


@pytest.mark.parametrize('stale', [_listed('old'), {'old': {'id': 'old', 'urlIdx': 1}}], ids=['base', 'entry'])
def test_a_stale_model_list_is_read_again_before_an_entry_is_refused(app_with, stale):
    # A serve swapped the model since the app last read its connections.
    state, prepare = app_with
    state.update(models=stale, fresh=_listed('qwen25c'))

    assert prepare()['base_model'] == 'qwen25c'
    assert state['refreshes'] == 1


def test_an_entry_moved_to_another_base_is_looked_up_by_its_stored_base(app_with):
    # The list still shows the entry on `old`, which it also still holds.
    state, prepare = app_with
    state.update(models=_listed('old', base='old'), fresh=_listed('qwen25c'))

    assert prepare()['base_model'] == 'qwen25c'
    assert state['refreshes'] == 1


def test_an_entry_is_refused_when_the_fresh_list_lacks_its_base_too(app_with):
    state, prepare = app_with
    state.update(models=_listed('old'), fresh=_listed('other'))

    with pytest.raises(harness.HarnessRefused, match='base model'):
        prepare()
    assert state['refreshes'] == 1


def test_a_list_that_has_the_entry_and_its_base_is_not_read_again(app_with):
    state, prepare = app_with
    state['models'] = _listed('qwen25c')
    prepare()
    assert state['refreshes'] == 0


def test_the_time_limit_is_the_runs_else_the_environments_else_15_minutes(app_with, monkeypatch):
    # The answer budget it replaced moved to the whole context window (docs/plans/benchmarks-rework.md).
    _, prepare = app_with
    monkeypatch.delenv('LLAMA_TEST_TIMEOUT', raising=False)
    assert 'max_tokens' not in prepare()
    assert prepare()['timeout'] == harness.DEFAULT_TIME_LIMIT_S == 900
    monkeypatch.setenv('LLAMA_TEST_TIMEOUT', '300')
    assert prepare()['timeout'] == 300
    assert prepare(time_limit_s=1800)['timeout'] == 1800


def test_the_bare_runner_sends_no_answer_budget_and_records_full_context(monkeypatch):
    monkeypatch.setenv('LLAMA_TEST_MAX_TOKENS', '512')  # no longer read
    body = runner.build_body('2+2', 'm', {}, False)
    assert 'max_tokens' not in body
    assert runner.params_of(body)['max_tokens'] == harness.FULL_CONTEXT == 'context'


@pytest.mark.parametrize(
    ('change', 'message'),
    [
        ({'url': 'https://openrouter.ai/api/v1'}, 'not the llama-server'),
        ({'url': 'http://127.0.0.1:8091/v1'}, 'not the llama-server'),
        ({'entry': None}, 'not a Workspace model entry'),
        ({'missing_base': True}, 'base model'),
        ({'entry': _entry({'stream_response': False})}, 'streaming'),
        ({'entry': _entry({'function_calling': 'legacy'})}, 'legacy'),
        ({'entry': _entry({'max_completion_tokens': 100})}, 'max_completion_tokens'),
        ({'entry': _entry({'max_tokens': 4096})}, 'sets max_tokens'),
        ({'engine': 'pyodide'}, 'sandbox engine'),
        ({'engine': 'jupyter'}, 'sandbox engine'),
        ({'enabled': False}, 'sandbox engine'),
        # The global defaults count too: the pipeline merges them under the entry's.
        ({'defaults': {'stream_response': False}}, 'streaming'),
        ({'defaults': {'max_completion_tokens': 64}}, 'max_completion_tokens'),
        ({'defaults': {'max_tokens': 64}}, 'sets max_tokens'),
        ({'api_config': {'api_type': 'responses'}}, 'chat completions'),
    ],
)
def test_an_entry_the_harness_cannot_vouch_for_is_refused(app_with, change, message):
    state, prepare = app_with
    state.update(change)

    with pytest.raises(harness.HarnessRefused, match=message):
        prepare()


def test_an_unknown_model_is_refused(app_with):
    _, prepare = app_with
    with pytest.raises(harness.HarnessRefused, match='no model'):
        prepare('nope')


def test_an_entry_on_a_non_openai_connection_is_refused(app_with):
    state, prepare = app_with
    state['models']['qwen25c'] = {'id': 'qwen25c', 'owned_by': 'ollama', 'urlIdx': 0}

    with pytest.raises(harness.HarnessRefused, match='OpenAI-compatible'):
        prepare()


# ---------------------------------------------------------------------------
# asking: the guard during the call, errors, the spec
# ---------------------------------------------------------------------------
HCTX = {
    'model_entry': 'coder',
    'base_model': 'qwen25c',
    'port': PORT,
    'timeout': 5,
    'engine': 'sandbox',
    'tools': ['bash', 'view', 'write_file', 'str_replace'],
    'sandbox': FakeSandbox(),
}

BODY = {
    'model': 'qwen25c',
    'messages': [{'role': 'system', 'content': 'Be precise.'}, {'role': 'user', 'content': 'item'}],
    'tools': [{'type': 'function', 'function': {'name': 'execute_code'}}],
    'temperature': 0,
    'max_tokens': 2048,
    'stream': True,
}


def _pipeline(monkeypatch, *, urls=(LOCAL,), assistant=None, errors=(), runs=(), raises=None, alive=True, finish=()):
    async def run(hctx, prompt, errs):
        for url in urls:
            upstream_trace.note_request(url, json.dumps(BODY))
        for ms in runs:
            upstream_trace.note_code_run(ms)
        errs.extend(errors)
        # What the pipeline's chat:completion events said about how each response ended.
        hctx['finish'].extend(finish)
        if raises:
            raise raises
        return assistant

    async def server_alive(port):
        return alive

    monkeypatch.setattr(harness, '_run_pipeline', run)
    monkeypatch.setattr(harness, '_server_alive', server_alive)


def test_an_answer_is_graded_on_its_final_message_with_stats_and_a_spec(monkeypatch):
    call = {'type': 'function_call', 'name': 'execute_code', 'arguments': '{}'}
    output = [_message('trying'), call, {'type': 'function_call_output', 'output': '4'}, _message('final')]
    _pipeline(
        monkeypatch,
        urls=(LOCAL, LOCAL),
        assistant={'output': output, 'usage': {'output_tokens': 31}},
        runs=(120.4, 80.2),
    )
    ans = asyncio.run(harness.ask(HCTX, 'item'))

    assert (ans.content, ans.error, ans.gone) == ('final', '', False)
    assert ans.stats == {
        'rounds': 2,
        'code_runs': 2,
        'code_ms': 201,
        'tool_calls': 1,
        'output_tokens': 31,
    }
    assert ans.spec['tools'] == ['execute_code']
    # Every key of the body but the conversation and the tools.
    assert ans.spec['params'] == {'model': 'qwen25c', 'temperature': 0, 'max_tokens': 2048, 'stream': True}
    assert ans.spec['system_sha'] == harness._sha('Be precise.')
    assert ans.spec['model_entry'] == 'coder'


def test_output_tokens_are_none_when_the_connection_reports_no_usage(monkeypatch):
    _pipeline(monkeypatch, assistant={'output': [_message('x')]})
    assert asyncio.run(harness.ask(HCTX, 'item')).stats['output_tokens'] is None


def test_a_request_anywhere_else_refuses_the_result(monkeypatch):
    _pipeline(monkeypatch, urls=(LOCAL, 'https://openrouter.ai/api/v1/chat/completions'), assistant={'output': []})

    with pytest.raises(harness.HarnessRefused, match='openrouter'):
        asyncio.run(harness.ask(HCTX, 'item'))


def test_no_observed_request_refuses_the_result(monkeypatch):
    _pipeline(monkeypatch, urls=(), assistant={'output': [_message('x')]})

    with pytest.raises(harness.HarnessRefused, match='no upstream request'):
        asyncio.run(harness.ask(HCTX, 'item'))


def test_the_refusal_names_the_pipelines_own_error(monkeypatch):
    _pipeline(monkeypatch, urls=(), errors=('Model not found',))

    with pytest.raises(harness.HarnessRefused, match='Model not found'):
        asyncio.run(harness.ask(HCTX, 'item'))


def test_a_request_elsewhere_is_stopped_before_it_is_sent():
    sent = []

    async def router(url):
        # What routers/openai.py does: note the request, then send it.
        upstream_trace.note_request(url, '{}')
        sent.append(url)

    async def go():
        with upstream_trace.tracing(allow=lambda url: harness.is_local_target(url, PORT)) as trace:
            await router(LOCAL)
            with pytest.raises(upstream_trace.UpstreamRefused):
                await router('https://openrouter.ai/api/v1/chat/completions')
        return trace.requests

    noted = asyncio.run(go())
    assert sent == [LOCAL]
    assert [url for url, _ in noted] == [LOCAL, 'https://openrouter.ai/api/v1/chat/completions']


def test_a_failed_code_interpreter_stops_the_run(monkeypatch):
    async def run(hctx, prompt, errs):
        upstream_trace.note_request(LOCAL, json.dumps(BODY))
        upstream_trace.note_code_run(5.0, failure='Cannot connect to host 127.0.0.1:8888')
        return {'output': [_message('answered without code')]}

    monkeypatch.setattr(harness, '_run_pipeline', run)
    with pytest.raises(harness.HarnessRefused, match='code interpreter failed'):
        asyncio.run(harness.ask(HCTX, 'item'))


def test_a_pipeline_error_with_the_server_up_is_the_items_failure(monkeypatch):
    _pipeline(monkeypatch, errors=('context window exceeded',), assistant=None)
    ans = asyncio.run(harness.ask(HCTX, 'item'))

    assert (ans.error, ans.gone, ans.content) == ('context window exceeded', False, '')


def test_a_pipeline_error_with_the_server_down_is_a_dead_server(monkeypatch):
    _pipeline(monkeypatch, errors=('Cannot connect',), assistant=None, alive=False)
    ans = asyncio.run(harness.ask(HCTX, 'item'))

    assert ans.gone and 'port 8090' in ans.error


def test_a_dead_server_before_any_request_is_a_dead_server_not_a_refusal(monkeypatch):
    _pipeline(monkeypatch, urls=(), raises=ConnectionError('refused'), alive=False)
    ans = asyncio.run(harness.ask(HCTX, 'item'))

    assert ans.gone


def test_an_exception_in_the_pipeline_is_recorded_as_the_error(monkeypatch):
    _pipeline(monkeypatch, raises=ValueError('bad chunk'))
    ans = asyncio.run(harness.ask(HCTX, 'item'))

    assert ans.error == 'ValueError: bad chunk' and not ans.gone


def test_an_answer_cut_off_at_the_context_window_is_a_context_limit_with_what_arrived(monkeypatch):
    _pipeline(
        monkeypatch,
        assistant={'output': [_message('half an ans')], 'usage': {'output_tokens': 65_000}},
        finish=('tool_calls', 'length'),
    )
    ans = asyncio.run(harness.ask(HCTX, 'item'))

    assert (ans.outcome, ans.reason, ans.content, ans.error) == (
        'context_limit',
        'the answer was cut off at the context window after 65,000 tokens',
        'half an ans',
        '',
    )


def test_a_tool_call_cut_off_at_the_window_is_a_context_limit_not_an_error(monkeypatch):
    # The pipeline runs no tool call from a cut-off reply and reports it as an error (utils/middleware.py).
    _pipeline(
        monkeypatch,
        assistant=None,
        errors=('The reply was cut off (reason: length), so its tool calls may be incomplete and were not run.',),
        finish=('length',),
    )
    ans = asyncio.run(harness.ask(HCTX, 'item'))

    assert (ans.outcome, ans.reason, ans.error) == ('context_limit', 'the answer was cut off at the context window', '')


def test_a_cut_off_tool_call_keeps_what_the_model_wrote_before_it(monkeypatch):
    _pipeline(
        monkeypatch,
        assistant={'output': [_message('let me run this')]},
        errors=('The reply was cut off (reason: length), so its tool calls may be incomplete and were not run.',),
        finish=('length',),
    )
    ans = asyncio.run(harness.ask(HCTX, 'item'))

    assert (ans.outcome, ans.content) == ('context_limit', 'let me run this')


def test_only_the_last_response_cut_off_makes_a_context_limit(monkeypatch):
    _pipeline(monkeypatch, assistant={'output': [_message('done')]}, finish=('length', 'stop'))
    assert asyncio.run(harness.ask(HCTX, 'item')).outcome == ''


OVERFLOW_MESSAGE = 'request (70000 tokens) exceeds the available context size (65536 tokens), try increasing it'


@pytest.mark.parametrize(
    'error',
    [
        # The first request's refusal, passed on as the upstream body.
        json.dumps({'error': {'code': 400, 'message': OVERFLOW_MESSAGE, 'type': 'exceed_context_size_error'}}),
        # A later round's, as the message alone in an error event.
        OVERFLOW_MESSAGE,
    ],
)
def test_a_request_too_long_for_the_window_is_a_context_limit(monkeypatch, error):
    _pipeline(monkeypatch, assistant=None, errors=(error,))
    ans = asyncio.run(harness.ask(HCTX, 'item'))

    assert (ans.outcome, ans.reason, ans.error) == (
        'context_limit',
        'the request (70,000 tokens) does not fit in the 65,536-token context window',
        '',
    )


def test_an_item_past_its_time_limit_is_a_timeout(monkeypatch):
    async def run(hctx, prompt, errs):
        upstream_trace.note_request(LOCAL, json.dumps(BODY))
        await asyncio.sleep(1)

    async def server_alive(port):
        return True

    monkeypatch.setattr(harness, '_run_pipeline', run)
    monkeypatch.setattr(harness, '_server_alive', server_alive)
    ans = asyncio.run(harness.ask({**HCTX, 'timeout': 0.05}, 'item'))

    assert (ans.outcome, ans.reason, ans.error, ans.gone) == (
        'timeout',
        'no complete answer within the time limit of 0.05 s',
        '',
        False,
    )


def test_requests_from_tasks_started_inside_the_call_are_seen():
    async def go():
        with upstream_trace.tracing() as trace:
            await asyncio.create_task(asyncio.to_thread(lambda: None))
            await asyncio.gather(asyncio.create_task(_note()))
        return trace.requests

    async def _note():
        upstream_trace.note_request(LOCAL, '{}')

    assert asyncio.run(go()) == [(LOCAL, '{}')]


def test_outside_tracing_nothing_is_noted():
    upstream_trace.note_request(LOCAL, '{}')
    upstream_trace.note_code_run(1.0)
    with upstream_trace.tracing() as trace:
        pass
    assert trace.requests == [] and trace.code_runs_ms == []


# ---------------------------------------------------------------------------
# the pipeline's four steps, run by hand
# ---------------------------------------------------------------------------
@pytest.fixture
def pipeline_steps(monkeypatch):
    from local_llm import main
    from local_llm.utils import chat, middleware

    calls = []
    offered = {name: {'spec': {'name': name}} for name in (*SANDBOX_TOOLS, 'search_notes')}

    async def merge(form_data, model_info):
        calls.append('merge_params')
        return {}

    def stream_params(form_data, model_info_params, capabilities):
        return {'stream_delta_chunk_size': None}

    async def payload(request, form_data, user, metadata, model):
        calls.append(('payload', metadata['chat_id'][:10], bool(metadata['session_id']), metadata['features']))
        metadata['tools'] = dict(offered)
        form_data['tools'] = [{'type': 'function', 'function': t['spec']} for t in offered.values()]
        return form_data, metadata, []

    async def generate(request, form_data, user):
        calls.append(('generate', [t['function']['name'] for t in form_data['tools']], form_data['temperature']))
        return 'stream'

    async def context(request, form_data, user, model, metadata, tasks, events):
        calls.append(('context', sorted(metadata['tools'])))
        return {'event_emitter': 'socket', 'event_caller': 'socket'}

    async def respond(response, ctx):
        calls.append(('respond', ctx['event_emitter'] != 'socket', ctx['event_caller'] != 'socket'))
        await ctx['event_emitter']({'type': 'chat:message:error', 'data': {'error': {'content': 'upstream 500'}}})
        ctx['assistant_message'] = {'output': [_message('done')]}

    async def cleanup(*args):
        calls.append('cleanup')

    monkeypatch.setattr(main, '_merge_chat_params', merge)
    monkeypatch.setattr(main, '_chat_stream_params', stream_params)
    monkeypatch.setattr(main, '_disconnect_mcp_clients', cleanup)
    monkeypatch.setattr(main, '_end_chat_task', cleanup)
    monkeypatch.setattr(middleware, 'process_chat_payload', payload)
    monkeypatch.setattr(middleware, 'build_chat_response_context', context)
    monkeypatch.setattr(middleware, 'process_chat_response', respond)
    monkeypatch.setattr(chat, 'generate_chat_completion', generate)
    return calls, offered


def _hctx():
    request = SimpleNamespace(state=SimpleNamespace())
    return {
        **HCTX,
        'engine': 'sandbox',
        'request': request,
        'user': SimpleNamespace(id='u1'),
        'model': {'info': {}},
        'model_info': None,
    }


def test_the_steps_run_in_order_with_every_tool_offered_and_a_capturing_emitter(pipeline_steps):
    calls, _ = pipeline_steps
    errors: list[str] = []
    assistant = asyncio.run(harness._run_pipeline(_hctx(), 'item', errors))

    assert calls == [
        'merge_params',
        ('payload', 'temporary:', True, {'code_interpreter': True}),
        ('generate', [*SANDBOX_TOOLS, 'search_notes'], 0),
        ('context', sorted([*SANDBOX_TOOLS, 'search_notes'])),
        ('respond', True, True),
        'cleanup',
        'cleanup',
    ]
    assert errors == ['upstream 500']
    assert assistant == {'output': [_message('done')]}


def test_a_harness_request_is_offered_every_skill_and_reports_which(pipeline_steps, monkeypatch):
    # As a chat is: the spec names them, so a changed library is a different harness.
    from local_llm.utils import middleware

    seen = []
    fake_payload = middleware.process_chat_payload

    async def payload(request, form_data, user, metadata, model):
        seen.append(metadata.get('offer_all_skills'))
        metadata['skill_ids'] = ['charts', 'sql']
        return await fake_payload(request, form_data, user, metadata, model)

    monkeypatch.setattr(middleware, 'process_chat_payload', payload)
    offered: list[str] = []
    asyncio.run(harness._run_pipeline({**_hctx(), 'offered_skills': offered}, 'item', []))
    assert seen == [None] and offered == ['charts', 'sql']


def test_a_model_not_offered_a_sandbox_tool_is_refused_and_cleaned_up(pipeline_steps):
    calls, offered = pipeline_steps
    del offered['bash']

    with pytest.raises(harness.HarnessRefused, match='bash'):
        asyncio.run(harness._run_pipeline(_hctx(), 'item', []))
    assert calls[-2:] == ['cleanup', 'cleanup']


@pytest.mark.parametrize('engine', [None, '', 'jupyter', 'other'])
def test_a_context_with_no_tools_and_no_live_engine_is_refused_not_a_key_error(pipeline_steps, engine):
    calls, _ = pipeline_steps
    hctx = _hctx()
    hctx.pop('tools', None)
    hctx['engine'] = engine

    with pytest.raises(harness.HarnessRefused, match='offers no tools'):
        asyncio.run(harness._run_pipeline(hctx, 'item', []))
    assert calls == []


# ---------------------------------------------------------------------------
# the runner: one harness sha per run, and what a harness row holds
# ---------------------------------------------------------------------------
def _spec(**over):
    return {**harness.spec_from_request(HCTX, BODY), **over}


def test_a_runs_sha_is_fixed_by_its_first_item_and_a_changed_spec_stops_it(monkeypatch):
    recorded = []

    async def record(sha, spec):
        recorded.append(sha)

    monkeypatch.setattr(runner.BenchmarkHarnesses, 'record', record)
    ctx = {'harness_spec': None, 'harness_sha': None}

    first = asyncio.run(runner._harness_sha(ctx, _spec()))
    assert asyncio.run(runner._harness_sha(ctx, _spec())) == first
    assert recorded == [first]
    with pytest.raises(harness.HarnessRefused, match='system_sha'):
        asyncio.run(runner._harness_sha(ctx, _spec(system_sha='other')))


def test_a_harness_row_holds_the_harness_and_no_llama_timings(monkeypatch):
    stored = {}

    async def ask(hctx, prompt):
        return harness.HarnessAnswer(
            content='answer',
            reasoning='hm',
            output=[_message('answer')],
            wall_ms=1234.5,
            spec=_spec(),
            stats={'rounds': 2, 'code_runs': 1, 'code_ms': 900, 'output_tokens': 40},
        )

    async def add_result(record, answer):
        stored.update(record=record, answer=answer)
        return 7

    async def record(sha, spec):
        pass

    monkeypatch.setattr(runner.harness, 'ask', ask)
    monkeypatch.setattr(runner, 'grade', lambda adapter, item, content: ('pass', ''))
    monkeypatch.setattr(runner, 'item_cluster', lambda adapter, item: None)
    monkeypatch.setattr(runner.BenchmarkResults, 'add_result', add_result)
    monkeypatch.setattr(runner.BenchmarkHarnesses, 'record', record)
    ctx = {
        'suite_run_id': 's1',
        'run_id': None,
        'model': 'qwen25c',
        'config_id': 'cfg',
        'profile': {'name': 'qwen25c'},
        'revisions': {'humaneval': 'r1'},
        'tier': 'smoke',
        'seed': 0,
        'harness': HCTX,
        'harness_spec': None,
        'harness_sha': None,
    }
    row = {'adapter': {'_sha': 'a1'}, 'item': {}, 'benchmark': 'humaneval', 'item_id': 'HumanEval/0'}
    asyncio.run(runner._run_harness_item(row, ctx, 'prompt'))

    rec = stored['record']
    assert rec['harness_sha'] == harness.spec_sha(_spec())
    assert rec['harness_stats']['rounds'] == 2
    assert rec['timings'] == {}
    # The request's own params, which here carry a budget, plus the run's time limit.
    assert rec['params'] == {**_spec()['params'], 'time_limit_s': harness.time_limit(None)}
    assert (rec['system_name'], rec['system_sha']) == ('', '')
    assert rec['outcome'] == 'pass'
    assert stored['answer']['output'] == [_message('answer')]


def test_a_dead_server_raises_server_gone_and_records_nothing(monkeypatch):
    async def ask(hctx, prompt):
        return harness.HarnessAnswer(gone=True, error='no response from port 8090')

    async def add_result(record, answer):
        raise AssertionError('nothing may be recorded')

    monkeypatch.setattr(runner.harness, 'ask', ask)
    monkeypatch.setattr(runner.BenchmarkResults, 'add_result', add_result)
    with pytest.raises(runner.ServerGone):
        asyncio.run(runner._run_harness_item({'adapter': {}, 'item': {}}, {'harness': HCTX}, 'prompt'))


def test_a_harness_run_brings_no_system_prompt_of_its_own(monkeypatch):
    async def profile(name):
        return {'name': 'qwen25c'}

    async def served(session, port, prof):
        return 'qwen25c'

    async def no_run(port):
        return None

    monkeypatch.setattr(runner.env_profile, 'profile', profile)
    monkeypatch.setattr(runner.env_profile, 'port', lambda prof: PORT)
    monkeypatch.setattr(runner.env_profile, 'served_model', served)
    monkeypatch.setattr(runner.BenchmarkRuns, 'get_active_run', no_run)

    with pytest.raises(runner.SuiteLoadError, match='system prompt'):
        asyncio.run(
            runner.context(
                None,
                profile_name=None,
                tier='smoke',
                seed=0,
                benches=[],
                system_name='assistant',
                harness_entry='coder',
                source_request=object(),
                user=object(),
            )
        )


# ---------------------------------------------------------------------------
# the queries: Compare's bare rows, and a resume in the same mode
# ---------------------------------------------------------------------------
def _insert(rows):
    async def go():
        async with get_async_db_context() as db:
            for r in rows:
                db.add(BenchmarkResult(**r))
            await db.commit()

    asyncio.run(go())


def _row(suite_run_id, at, harness_sha=None):
    return dict(
        suite_run_id=suite_run_id,
        at=at,
        model=f'harness-test-{RUN}',
        benchmark='humaneval',
        item_id=f'{suite_run_id}/0',
        dataset_revision='r',
        tier='smoke',
        seed=0,
        outcome='pass',
        harness_sha=harness_sha,
    )


RUN = uuid.uuid4().hex[:8]


def test_bare_only_leaves_out_harness_rows_and_resume_stays_in_its_mode():
    now = int(time.time())
    _insert([_row(f'bare-{RUN}', now), _row(f'app-{RUN}', now + 1, harness_sha='abc123')])
    model = f'harness-test-{RUN}'

    everything = asyncio.run(BenchmarkResults.list_results(model=model))
    bare = asyncio.run(BenchmarkResults.list_results(model=model, bare_only=True))
    assert {r.suite_run_id for r in everything} == {f'bare-{RUN}', f'app-{RUN}'}
    assert [r.suite_run_id for r in bare] == [f'bare-{RUN}']

    # The harness run is newer; a bare resume must still pick the bare run.
    assert asyncio.run(BenchmarkResults.latest_suite_run(model=model, tier='smoke')) == f'bare-{RUN}'
    assert asyncio.run(BenchmarkResults.latest_suite_run(model=model, tier='smoke', harness=True)) == f'app-{RUN}'


# ---------------------------------------------------------------------------
# resume, the runner's harness paths, the router
# ---------------------------------------------------------------------------
def test_a_resume_continues_under_the_recorded_spec_and_stops_on_a_changed_one(monkeypatch):
    spec = _spec()

    async def sha_of(suite_run_id):
        return 'sha-A'

    async def get(sha):
        return dict(spec) if sha == 'sha-A' else None

    monkeypatch.setattr(runner.BenchmarkResults, 'harness_sha_of', sha_of)
    monkeypatch.setattr(runner.BenchmarkHarnesses, 'get', get)
    ctx = {'harness_spec': None, 'harness_sha': None}
    asyncio.run(runner._resume_harness(ctx, 'run-A'))

    assert (ctx['harness_spec'], ctx['harness_sha']) == (spec, 'sha-A')
    assert asyncio.run(runner._harness_sha(ctx, _spec())) == 'sha-A'
    with pytest.raises(harness.HarnessRefused, match='system_sha'):
        asyncio.run(runner._harness_sha(ctx, _spec(system_sha='edited')))


def test_a_resume_of_a_run_with_no_recorded_harness_is_refused(monkeypatch):
    async def sha_of(suite_run_id):
        return None

    monkeypatch.setattr(runner.BenchmarkResults, 'harness_sha_of', sha_of)
    with pytest.raises(harness.HarnessRefused, match='no recorded harness'):
        asyncio.run(runner._resume_harness({}, 'run-A'))


def test_a_harness_sha_and_its_spec_are_read_back_from_the_database():
    from local_llm.models.benchmarks.tests import BenchmarkHarness, BenchmarkHarnesses

    sha = f'h{RUN}'
    _insert([_row(f'resume-{RUN}', int(time.time()), harness_sha=sha)])

    async def store():
        async with get_async_db_context() as db:
            db.add(BenchmarkHarness(harness_sha=sha, spec=_spec(), recorded_at=0))
            await db.commit()

    asyncio.run(store())
    assert asyncio.run(BenchmarkResults.harness_sha_of(f'resume-{RUN}')) == sha
    assert asyncio.run(BenchmarkResults.harness_sha_of(f'bare-none-{RUN}')) is None
    assert asyncio.run(BenchmarkHarnesses.get(sha)) == _spec()
    assert asyncio.run(BenchmarkHarnesses.get('missing')) is None


def _harness_ctx():
    return {
        'suite_run_id': 's1',
        'run_id': None,
        'model': 'qwen25c',
        'config_id': 'cfg',
        'profile': {'name': 'qwen25c'},
        'revisions': {},
        'tier': 'smoke',
        'seed': 0,
        'harness': HCTX,
        'harness_spec': None,
        'harness_sha': None,
    }


def test_run_items_sends_a_harness_run_through_the_pipeline_not_llama_server(monkeypatch):
    asked = []

    async def bare_ask(*args, **kwargs):
        raise AssertionError('a harness item must not go straight to llama-server')

    async def harness_ask(hctx, prompt):
        asked.append(prompt)
        return harness.HarnessAnswer(content='ok', spec=_spec(), stats={'rounds': 1})

    async def add_result(record, answer):
        return 1

    async def record(sha, spec):
        pass

    monkeypatch.setattr(runner, 'ask', bare_ask)
    monkeypatch.setattr(runner.harness, 'ask', harness_ask)
    monkeypatch.setattr(runner, 'render_prompt', lambda adapter, item: 'the item')
    monkeypatch.setattr(runner, 'grade', lambda adapter, item, content: ('pass', ''))
    monkeypatch.setattr(runner, 'item_cluster', lambda adapter, item: None)
    monkeypatch.setattr(runner.BenchmarkResults, 'add_result', add_result)
    monkeypatch.setattr(runner.BenchmarkHarnesses, 'record', record)
    rows = [{'adapter': {}, 'item': {}, 'benchmark': 'humaneval', 'item_id': f'HumanEval/{i}'} for i in range(2)]
    results = asyncio.run(runner.run_items(None, rows, _harness_ctx()))

    assert asked == ['the item', 'the item']
    assert {r['harness_sha'] for r in results} == {harness.spec_sha(_spec())}


def test_run_one_answers_through_the_pipeline_and_returns_the_harness(monkeypatch):
    async def context(session, **kwargs):
        assert kwargs['harness_entry'] == 'coder'
        return _harness_ctx()

    async def harness_ask(hctx, prompt):
        return harness.HarnessAnswer(content='ok', output=[_message('ok')], spec=_spec(), stats={'rounds': 1})

    monkeypatch.setattr(runner, 'context', context)
    monkeypatch.setattr(runner, '_find_item', lambda benchmark, item: ({}, {}, ''))
    monkeypatch.setattr(runner, 'render_prompt', lambda adapter, item: 'the item')
    monkeypatch.setattr(runner.harness, 'ask', harness_ask)
    monkeypatch.setattr(runner, 'grade', lambda adapter, item, content: ('pass', ''))
    result = asyncio.run(runner.run_one(None, benchmark='humaneval', item='HumanEval/0', harness_entry='coder'))

    assert result['outcome'] == 'pass'
    assert result['harness'] == _spec() and result['output'] == [_message('ok')]


def test_the_tests_router_reports_a_refusal_as_not_recorded(monkeypatch):
    from local_llm.routers.benchmarks import tests as tests_router

    async def refuse(session, **kwargs):
        raise harness.HarnessRefused("'coder' is served by https://openrouter.ai/api/v1")

    monkeypatch.setattr(tests_router.runner, 'prepare_suite', refuse)
    queue: asyncio.Queue = asyncio.Queue()
    form = tests_router.TestsRunForm(suite='smoke', harness_model='coder')
    asyncio.run(tests_router._run_suite(form, queue, request=object(), user=object()))

    message = queue.get_nowait()
    assert message['type'] == 'error' and message['message'].startswith('not recorded: ')


# ---------------------------------------------------------------------------
# the sandbox engine (T30): preparing, the spec, the tools, the item's sandbox
# ---------------------------------------------------------------------------
SANDBOX_TOOLS = ('bash', 'view', 'write_file', 'str_replace')


def _sandbox_hctx(manager=None, **over):
    manager = manager if manager is not None else FakeSandbox()
    return {
        **HCTX,
        'engine': 'sandbox',
        'tools': SANDBOX_TOOLS,
        'sandbox': manager,
        **over,
    }


def test_a_ready_sandbox_is_accepted_with_its_tools_manager_and_digest(app_with):
    state, prepare = app_with
    manager = FakeSandbox()
    state.update(engine='sandbox', sandbox=manager)
    hctx = prepare()

    assert (hctx['engine'], hctx['tools']) == ('sandbox', SANDBOX_TOOLS)
    assert hctx['sandbox'] is manager and 'sandbox_image' not in hctx


@pytest.mark.parametrize(
    ('sandbox', 'message'),
    [
        (_NO_SANDBOX, 'this server has no sandbox running'),
        (None, 'this server has no sandbox running'),
        (FakeSandbox(reason='the runtime is not installed'), 'the sandbox is not ready: the runtime is not installed'),
        (FakeSandbox(digest=''), 'the sandbox.s data image has no known digest'),
        (FakeSandbox(web=''), 'the sandbox.s web image has no known digest'),
    ],
)
def test_a_sandbox_that_cannot_run_the_harness_is_refused(app_with, sandbox, message):
    state, prepare = app_with
    state.update(engine='sandbox', sandbox=sandbox)

    with pytest.raises(harness.HarnessRefused, match=message):
        prepare()


@pytest.mark.parametrize(
    'change',
    [
        {'engine': 'pyodide'},
        {'engine': 'jupyter'},
        {'engine': None},
        {'enabled': False},
        {'engine': 'sandbox', 'enabled': False},
    ],
)
def test_the_code_interpreter_must_be_on_the_sandbox_engine(app_with, change):
    state, prepare = app_with
    state.update(**change)

    with pytest.raises(harness.HarnessRefused, match='on the sandbox engine'):
        prepare()


@pytest.mark.parametrize('engine', ['jupyter', 'pyodide'])
def test_a_removed_engine_is_refused_without_asking_the_sandbox(app_with, engine):
    state, prepare = app_with
    manager = FakeSandbox()
    state.update(engine=engine, sandbox=manager)

    with pytest.raises(harness.HarnessRefused, match='on the sandbox engine'):
        prepare()
    assert manager.ready_calls == 0


# Computed from the harness before the sandbox engine (`git show HEAD:` of harness.py, T30's parent) for HCTX and BODY.
# It pins Jupyter-era shas: a change that moves it renames every earlier Jupyter run's harness.
JUPYTER_ERA_SHA = '8b71b99938eb'
JUPYTER_HCTX = {**HCTX, 'engine': 'jupyter', 'tools': None, 'sandbox': None}


def test_a_jupyter_spec_keeps_the_sha_it_had_before_the_sandbox_engine():
    assert harness.spec_sha(harness.spec_from_request(JUPYTER_HCTX, BODY)) == JUPYTER_ERA_SHA


def test_a_jupyter_spec_has_no_sandbox_key_even_with_a_manager_in_the_context():
    spec = harness.spec_from_request({**HCTX, 'engine': 'jupyter', 'sandbox': FakeSandbox()}, BODY)

    assert 'sandbox_image' not in spec and spec['code_interpreter_engine'] == 'jupyter'


# Computed from the harness at the commit before T40 removed Jupyter (a worktree of it, with this body, this context and
# the image digest 'sha256:data-1'). It pins sandbox-era shas: a change that moves it renames every earlier sandbox
# run's harness.
SANDBOX_ERA_SHA = '3362f0c49d70'
SANDBOX_ERA_BODY = {
    **BODY,
    'tools': [{'type': 'function', 'function': {'name': 'bash'}}, {'type': 'function', 'function': {'name': 'view'}}],
}


def test_a_sandbox_spec_keeps_the_sha_it_had_before_the_jupyter_engine_was_removed():
    spec = harness.spec_from_request(_sandbox_hctx(), SANDBOX_ERA_BODY)

    assert harness.spec_sha(spec) == SANDBOX_ERA_SHA


def test_a_sandbox_spec_names_the_engine_and_the_image_digest():
    spec = harness.spec_from_request(_sandbox_hctx(), BODY)

    assert (spec['code_interpreter_engine'], spec['sandbox_image']) == ('sandbox', 'sha256:data-1')


def test_a_sandbox_spec_sha_differs_from_the_jupyter_one_for_the_same_body():
    sandbox = harness.spec_sha(harness.spec_from_request(_sandbox_hctx(), BODY))

    assert sandbox != JUPYTER_ERA_SHA


def test_the_digest_is_read_again_for_every_spec():
    manager = FakeSandbox()
    hctx = _sandbox_hctx(manager)
    first = harness.spec_from_request(hctx, BODY)
    manager.digest = 'sha256:data-2'
    second = harness.spec_from_request(hctx, BODY)

    assert second['sandbox_image'] == 'sha256:data-2'
    assert harness.spec_sha(first) != harness.spec_sha(second)


def _sandbox_offered(pipeline_steps, names):
    _, offered = pipeline_steps
    offered.clear()
    offered.update({name: {'spec': {'name': name}} for name in names})


def test_the_tools_a_chat_offers_beside_the_code_tools_are_kept(pipeline_steps):
    calls, _ = pipeline_steps
    _sandbox_offered(pipeline_steps, (*SANDBOX_TOOLS, 'execute_code', 'search_notes'))
    hctx = {**_hctx(), 'engine': 'sandbox', 'tools': SANDBOX_TOOLS}
    asyncio.run(harness._run_pipeline(hctx, 'item', []))

    everything = [*SANDBOX_TOOLS, 'execute_code', 'search_notes']
    assert ('generate', everything, 0) in calls
    assert ('context', sorted(everything)) in calls


def test_the_required_tools_default_to_the_engines_when_the_context_names_none(pipeline_steps):
    calls, _ = pipeline_steps
    _sandbox_offered(pipeline_steps, (*SANDBOX_TOOLS, 'search_notes'))
    hctx = {**_hctx(), 'engine': 'sandbox', 'tools': None}
    asyncio.run(harness._run_pipeline(hctx, 'item', []))

    assert ('generate', [*SANDBOX_TOOLS, 'search_notes'], 0) in calls
    _sandbox_offered(pipeline_steps, ('search_notes',))
    with pytest.raises(harness.HarnessRefused, match='bash, view, write_file, str_replace'):
        asyncio.run(harness._run_pipeline(hctx, 'item', []))


@pytest.mark.parametrize('missing', SANDBOX_TOOLS)
def test_a_model_missing_a_sandbox_tool_is_refused_naming_them(pipeline_steps, missing):
    _sandbox_offered(pipeline_steps, [t for t in SANDBOX_TOOLS if t != missing])
    hctx = {**_hctx(), 'engine': 'sandbox', 'tools': SANDBOX_TOOLS}

    with pytest.raises(harness.HarnessRefused, match='bash, view, write_file, str_replace'):
        asyncio.run(harness._run_pipeline(hctx, 'item', []))


def test_the_pipeline_uses_the_chat_id_it_is_given(pipeline_steps, monkeypatch):
    seen = []
    from local_llm.utils import middleware

    original = middleware.process_chat_payload

    async def payload(request, form_data, user, metadata, model):
        seen.append(metadata['chat_id'])
        return await original(request, form_data, user, metadata, model)

    monkeypatch.setattr(middleware, 'process_chat_payload', payload)
    asyncio.run(harness._run_pipeline({**_hctx(), 'chat_id': 'temporary:benchmark-fixed'}, 'item', []))

    assert seen == ['temporary:benchmark-fixed']


def _released_pipeline(monkeypatch, *, outcome='pass', seen=None):
    """_run_pipeline fake that records the chat id it was given and ends the way `outcome` says."""

    async def run(hctx, prompt, errs):
        if seen is not None:
            seen.append(hctx['chat_id'])
        upstream_trace.note_request(LOCAL, json.dumps(BODY))
        if outcome == 'error':
            errs.append('upstream 500')
            return None
        if outcome == 'raise':
            raise ValueError('bad chunk')
        if outcome == 'refuse':
            raise harness.HarnessRefused('went elsewhere')
        if outcome == 'timeout':
            await asyncio.sleep(1)
        return {'output': [_message('answer')]}

    async def server_alive(port):
        return True

    monkeypatch.setattr(harness, '_run_pipeline', run)
    monkeypatch.setattr(harness, '_server_alive', server_alive)


@pytest.mark.parametrize('outcome', ['pass', 'error', 'raise', 'timeout'])
def test_the_items_sandbox_is_released_once_whatever_the_item_did(monkeypatch, outcome):
    seen: list[str] = []
    _released_pipeline(monkeypatch, outcome=outcome, seen=seen)
    manager = FakeSandbox()
    asyncio.run(harness.ask(_sandbox_hctx(manager, timeout=0.05), 'item'))

    assert seen and seen[0].startswith('temporary:benchmark-')
    assert manager.released == seen


def test_a_refused_item_still_releases_its_sandbox_and_the_refusal_propagates(monkeypatch):
    seen: list[str] = []
    _released_pipeline(monkeypatch, outcome='refuse', seen=seen)
    manager = FakeSandbox()

    with pytest.raises(harness.HarnessRefused, match='went elsewhere'):
        asyncio.run(harness.ask(_sandbox_hctx(manager), 'item'))
    assert manager.released == seen


def test_each_item_gets_its_own_chat_id(monkeypatch):
    seen: list[str] = []
    _released_pipeline(monkeypatch, seen=seen)
    manager = FakeSandbox()

    async def go():
        await harness.ask(_sandbox_hctx(manager), 'one')
        await harness.ask(_sandbox_hctx(manager), 'two')

    asyncio.run(go())
    assert len(set(seen)) == 2 and manager.released == seen


def test_a_release_that_fails_is_logged_and_the_answer_stands(monkeypatch, caplog):
    from local_llm.sandbox import SandboxError

    async def fail():
        raise SandboxError('the backend is gone')

    _released_pipeline(monkeypatch)
    manager = FakeSandbox(release=fail)
    with caplog.at_level('WARNING', logger=harness.log.name):
        ans = asyncio.run(harness.ask(_sandbox_hctx(manager), 'item'))

    assert (ans.content, ans.error) == ('answer', '')
    assert 'release of harness item temporary:benchmark-' in caplog.text and 'failed or timed out' in caplog.text


def test_a_release_that_takes_too_long_is_logged_and_the_answer_stands(monkeypatch, caplog):
    async def hang():
        await asyncio.sleep(5)

    _released_pipeline(monkeypatch)
    monkeypatch.setattr(harness, 'RELEASE_TIMEOUT_S', 0.05)
    manager = FakeSandbox(release=hang)
    with caplog.at_level('WARNING', logger=harness.log.name):
        ans = asyncio.run(harness.ask(_sandbox_hctx(manager), 'item'))

    assert (ans.content, ans.error) == ('answer', '')
    assert 'failed or timed out; the idle reaper removes what it left' in caplog.text


def test_a_sandbox_context_without_a_manager_is_refused_as_having_no_digest(monkeypatch):
    _released_pipeline(monkeypatch)

    with pytest.raises(harness.HarnessRefused, match='no known digest'):
        asyncio.run(harness.ask({**_sandbox_hctx(), 'sandbox': None}, 'item'))


def test_a_jupyter_item_never_releases_a_sandbox(monkeypatch):
    _released_pipeline(monkeypatch)
    manager = FakeSandbox()
    asyncio.run(harness.ask({**JUPYTER_HCTX, 'sandbox': manager}, 'item'))

    assert manager.released == []


def test_a_sandbox_spec_is_refused_when_the_digest_is_unknown_on_the_first_item():
    with pytest.raises(harness.HarnessRefused, match='no known digest, so the spec cannot name it; the run stops'):
        harness.spec_from_request(_sandbox_hctx(FakeSandbox(digest='')), BODY)


def test_a_sandbox_spec_is_refused_when_the_digest_turns_unknown_on_a_later_item():
    manager = FakeSandbox()
    hctx = _sandbox_hctx(manager)
    harness.spec_from_request(hctx, BODY)
    manager.digest = ''

    with pytest.raises(harness.HarnessRefused, match='no known digest'):
        harness.spec_from_request(hctx, BODY)


def test_a_sandbox_spec_is_refused_when_there_is_no_manager():
    with pytest.raises(harness.HarnessRefused, match='no known digest'):
        harness.spec_from_request({**_sandbox_hctx(), 'sandbox': None}, BODY)


def test_an_item_whose_calls_ran_in_two_sandboxes_is_refused_after_its_release(monkeypatch):
    async def run(hctx, prompt, errs):
        upstream_trace.note_request(LOCAL, json.dumps(BODY))
        upstream_trace.note_sandbox('k1')
        upstream_trace.note_sandbox('k1')
        upstream_trace.note_sandbox('k2')
        return {'output': [_message('answer')]}

    monkeypatch.setattr(harness, '_run_pipeline', run)
    manager = FakeSandbox()

    with pytest.raises(harness.HarnessRefused, match='sandbox was replaced while it ran'):
        asyncio.run(harness.ask(_sandbox_hctx(manager), 'item'))
    assert len(manager.released) == 1


def test_an_item_whose_calls_all_ran_in_one_sandbox_is_not_refused(monkeypatch):
    async def run(hctx, prompt, errs):
        upstream_trace.note_request(LOCAL, json.dumps(BODY))
        upstream_trace.note_sandbox('k1')
        upstream_trace.note_sandbox('k1')
        return {'output': [_message('answer')]}

    monkeypatch.setattr(harness, '_run_pipeline', run)

    assert asyncio.run(harness.ask(_sandbox_hctx(), 'item')).content == 'answer'


def test_note_sandbox_outside_a_trace_records_nothing():
    upstream_trace.note_sandbox('k1')
    with upstream_trace.tracing() as trace:
        pass

    assert trace.sandbox_keys == []


def test_note_sandbox_records_distinct_keys_in_first_use_order():
    with upstream_trace.tracing() as trace:
        for key in ('b', 'a', 'b', 'a', 'c'):
            upstream_trace.note_sandbox(key)

    assert trace.sandbox_keys == ['b', 'a', 'c']
