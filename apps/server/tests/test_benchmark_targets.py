"""Where a benchmark's items go: the llama-server being measured, or a model entry's own cloud connection (#1244).

The cloud items go through the app's real chat pipeline to a scripted HTTP
server on this machine; nothing here leaves it.
"""

from __future__ import annotations

import asyncio
import json
import threading
import time
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest
from pydantic import ValidationError
from test_benchmark_chat_mode import (  # fixtures among them
    _call,
    _last,
    _one_at_a_time,
    _say,
    _sse,
    _text,
    everything_on,
    pipeline,
)

from local_llm.benchmarks.evaluation import harness, runner
from local_llm.benchmarks.evaluation.effort import EFFORT_USED, PROVIDER_DEFAULT
from local_llm.models.benchmarks.tests import BenchmarkHarnesses, BenchmarkResults
from local_llm.routers.benchmarks.tests import ItemForm, TestsRunForm
from local_llm.utils.upstream_trace import tracing, watched_stream

__all__ = ['_one_at_a_time', 'everything_on', 'pipeline']

BASE = 'https://openrouter.ai/api/v1'


@pytest.mark.parametrize(
    ('url', 'allowed'),
    [
        (f'{BASE}/chat/completions', True),
        ('https://openrouter.ai/api/v1beta/chat/completions', False),
        ('https://openrouter.ai/api/v1/../other', False),
        ('http://openrouter.ai/api/v1/chat/completions', False),
        ('https://openrouter.ai:8443/api/v1/chat/completions', False),
        ('https://openrouter.ai.example.com/api/v1/chat/completions', False),
        ('http://127.0.0.1:8090/v1/chat/completions', False),
    ],
)
def test_a_cloud_request_stays_on_the_entrys_connection(url, allowed):
    assert harness.is_on_connection(url, BASE) is allowed


def test_the_target_must_be_what_the_entry_is_served_by():
    harness._refuse_connection('e', BASE, 8090, harness.CLOUD)
    harness._refuse_connection('e', 'http://192.168.1.20:8000/v1', 8090, harness.CLOUD)
    harness._refuse_connection('e', 'http://127.0.0.1:8090/v1', 8090, harness.LOCAL)
    with pytest.raises(harness.HarnessRefused, match='cloud target'):
        harness._refuse_connection('e', BASE, 8090, harness.LOCAL)
    with pytest.raises(harness.HarnessRefused, match='local target'):
        harness._refuse_connection('e', 'http://127.0.0.1:8090/v1', 8090, harness.CLOUD)


@pytest.mark.parametrize(
    'form', [lambda **k: ItemForm(benchmark='b', item_id='i', **k), lambda **k: TestsRunForm(suite='smoke', **k)]
)
def test_a_cloud_run_must_name_its_entry_and_local_is_the_default(form):
    assert form().target == 'local'
    assert form(target='cloud', harness_model='entry').target == 'cloud'
    with pytest.raises(ValidationError, match='harness_model'):
        form(target='cloud')
    with pytest.raises(ValidationError):
        form(target='elsewhere', harness_model='entry')


def test_a_cloud_item_is_answered_and_its_spec_names_the_connection(pipeline):
    (answer,), _, _, bodies = pipeline(lambda body: _say('42'), ['item'], target='cloud')

    assert (answer.content, answer.error, answer.gone) == ('42', '', False)
    host, _, port = answer.spec['connection'].partition(':')
    assert (answer.spec['target'], host, port.isdigit()) == ('cloud', '127.0.0.1', True)
    assert bodies[0]['model'] == 'served'


def test_a_local_spec_is_what_it_was_before_targets(pipeline):
    (answer,), *_ = pipeline(lambda body: _say('42'), ['item'])
    assert not {'target', 'connection'} & set(answer.spec)


def test_a_request_to_another_connection_is_stopped_before_it_is_sent(pipeline):
    def elsewhere(hctx):
        hctx['connection'] = BASE

    sent = []

    def script(body):
        sent.append(body)
        return _say('42')

    with pytest.raises(harness.HarnessRefused, match='not the entry'):
        pipeline(script, ['item'], target='cloud', alter=elsewhere)
    assert sent == []


@pytest.mark.parametrize('status', [402, 429, 503])
def test_a_providers_failure_is_not_the_models(pipeline, status):
    reply = (status, json.dumps({'error': {'message': 'try later', 'code': status}}).encode())
    (answer,), *_ = pipeline(lambda body: reply, ['item'], target='cloud')
    # `gone` makes the runner stop without recording the item, so a resume asks it again.
    assert answer.gone and not answer.outcome
    assert 'the entry' in answer.error


def _delegating(reply):
    """A script whose item delegates once, and whose sub-agent gets `reply`."""

    def script(body):
        if 'You are a sub-agent' in _text(body):
            return reply
        if _last(body)['role'] == 'tool':
            return _say('final: ' + _last(body)['content'])
        return _call('delegate_task', task='find', background=False)

    return script


RATE_LIMITED = (429, json.dumps({'error': {'message': 'rate limited', 'code': 429}}).encode())


def test_a_providers_failure_inside_a_sub_agent_is_not_the_models(pipeline):
    (answer,), *_ = pipeline(_delegating(RATE_LIMITED), ['item'], target='cloud')
    assert answer.gone and 'rate limited' in answer.error and not answer.content


def test_a_sub_agent_that_answers_leaves_the_item_to_be_graded(pipeline):
    (answer,), *_ = pipeline(_delegating(_say('found 42')), ['item'], target='cloud')
    assert (answer.gone, answer.error) == (False, '')
    assert answer.content.startswith('final: ')


@pytest.mark.parametrize(
    'last',
    [
        {'choices': [{'index': 0, 'delta': {}, 'finish_reason': 'content_filter'}]},
        {'error': {'code': 502, 'message': 'provider disconnected'}},
    ],
)
def test_a_failure_inside_a_streamed_answer_is_not_the_models(pipeline, last):
    begun = {'choices': [{'index': 0, 'delta': {'role': 'assistant', 'content': 'so far'}}]}
    (answer,), *_ = pipeline(lambda body: _sse(begun, last), ['item'], target='cloud')
    assert answer.gone and not answer.outcome


def test_a_cloud_prompt_over_the_window_is_the_models_own(pipeline):
    words = "This endpoint's maximum context length is 32768 tokens. However, you requested about 40000 tokens."
    refusal = (400, json.dumps({'error': {'message': words, 'code': 400}}).encode())
    (answer,), *_ = pipeline(lambda body: refusal, ['item'], target='cloud')
    assert (answer.outcome, answer.gone) == ('context_limit', False)


@pytest.mark.parametrize('target', ['cloud', 'local'])
def test_a_redirect_is_not_followed_off_the_connection(pipeline, monkeypatch, target):
    reached = []

    class Elsewhere(BaseHTTPRequestHandler):
        def do_POST(self):
            reached.append(self.path)
            self.send_response(200)
            self.end_headers()

        def log_message(self, *args):
            pass

    other = ThreadingHTTPServer(('127.0.0.1', 0), Elsewhere)
    threading.Thread(target=other.serve_forever, daemon=True).start()
    send = BaseHTTPRequestHandler.send_response

    def redirecting(self, code, message=None):
        send(self, code, message)
        if code == 307:
            self.send_header('Location', f'http://127.0.0.1:{other.server_address[1]}/v1/chat/completions')

    monkeypatch.setattr(BaseHTTPRequestHandler, 'send_response', redirecting)
    try:
        with pytest.raises(harness.HarnessRefused, match=str(other.server_address[1])):
            pipeline(lambda body: (307, b''), ['item'], target=target)
    finally:
        other.shutdown()
    assert reached == []


def test_a_cloud_answer_cut_off_is_the_models_own(pipeline):
    cut = _sse(
        {'choices': [{'index': 0, 'delta': {'role': 'assistant', 'content': 'so far'}}]},
        {'choices': [{'index': 0, 'delta': {}, 'finish_reason': 'length'}]},
    )
    (answer,), *_ = pipeline(lambda body: cut, ['item'], target='cloud')
    assert (answer.outcome, answer.gone) == ('context_limit', False)


def test_a_cloud_answer_too_slow_is_the_models_own(pipeline):
    def slow(body):
        time.sleep(3)
        return _say('late')

    (answer,), *_ = pipeline(slow, ['item'], target='cloud', timeout=1.0)
    assert (answer.outcome, answer.gone) == ('timeout', False)


def test_a_cloud_context_has_no_serving_configuration(monkeypatch):
    async def prepare(source, user, entry, port, limit, target):
        return {'base_model': 'qwen/qwen3.6-27b', 'target': target}

    async def unexpected(*args, **kwargs):
        raise AssertionError('a cloud run asked about the server on this machine')

    monkeypatch.setattr(runner.harness, 'prepare', prepare)
    monkeypatch.setattr(runner.env_profile, 'served_model', unexpected)
    monkeypatch.setattr(runner.BenchmarkRuns, 'get_active_run', unexpected)
    arguments = {'profile_name': None, 'tier': 'smoke', 'seed': 0, 'benches': [], 'target': 'cloud'}
    arguments |= {'source_request': object(), 'user': object()}

    ctx = asyncio.run(runner.context(None, harness_entry='entry', **arguments))
    assert (ctx['model'], ctx['config_id'], ctx['run_id']) == ('qwen/qwen3.6-27b', None, None)
    assert ctx['default_effort'] == PROVIDER_DEFAULT and ctx['profile'] == {}
    with pytest.raises(runner.SuiteLoadError, match='model entry'):
        asyncio.run(runner.context(None, **arguments))


def test_a_resume_never_crosses_between_local_and_cloud():
    mark = uuid.uuid4().hex[:8]
    model = f'target-test-{mark}'

    async def go():
        for n, target in enumerate(('cloud', None)):
            spec = {'model_entry': mark, **({'target': target} if target else {})}
            await BenchmarkHarnesses.record(f'{target}-{mark}', spec)
            await BenchmarkResults.add_result(
                {
                    'suite_run_id': f'{target}-run-{mark}',
                    'at': 1000 + n,
                    'model': model,
                    'benchmark': 'b',
                    'item_id': 'i',
                    'dataset_revision': 'r',
                    'tier': 'smoke',
                    'seed': 0,
                    'outcome': 'pass',
                    'params': {EFFORT_USED: 'medium'},
                    'harness_sha': f'{target}-{mark}',
                }
            )
        of = {'model': model, 'tier': 'smoke', 'harness': True}
        return (
            await BenchmarkResults.latest_suite_run(**of),
            await BenchmarkResults.latest_suite_run(**of, cloud=True),
            await BenchmarkResults.latest_suite_run(model=model, tier='smoke'),
        )

    assert asyncio.run(go()) == (f'None-run-{mark}', f'cloud-run-{mark}', None)


def test_a_resume_continues_the_run_of_its_own_entry_and_connection():
    mark = uuid.uuid4().hex[:8]
    model = f'entry-test-{mark}'

    async def go():
        for n, (entry, host) in enumerate((('coder', 'a.example'), ('coder', 'b.example'), ('writer', 'a.example'))):
            sha = f'{entry}-{host}-{mark}'
            await BenchmarkHarnesses.record(sha, {'model_entry': entry, 'target': 'cloud', 'connection': host})
            row = {'suite_run_id': f'{entry}@{host}', 'at': 1000 + n, 'model': model, 'harness_sha': sha}
            row |= {'benchmark': 'b', 'item_id': 'i', 'dataset_revision': 'r', 'tier': 'smoke', 'seed': 0}
            await BenchmarkResults.add_result({**row, 'outcome': 'pass', 'params': {}})
        of = {'model': model, 'tier': 'smoke', 'harness': True, 'cloud': True}
        return [
            await BenchmarkResults.latest_suite_run(**of, model_entry=entry, connection=host)
            for entry, host in (('coder', 'a.example'), ('coder', 'b.example'), ('editor', 'a.example'))
        ]

    assert asyncio.run(go()) == ['coder@a.example', 'coder@b.example', None]


def test_closing_an_observed_stream_releases_the_connection_at_once():
    released = []

    async def answer():
        try:
            yield b'data: {}\n'
            yield b'data: {}\n'
        finally:
            released.append(True)

    async def go():
        with tracing() as trace:
            stream = watched_stream(answer())
            await anext(stream)
            await stream.aclose()
            return list(released), trace.failures

    assert asyncio.run(go()) == ([True], [])
