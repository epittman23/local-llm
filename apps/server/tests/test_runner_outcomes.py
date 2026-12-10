"""The outcomes a test item gets when no complete answer arrives to grade.

An answer may use the whole served context window, and a run sets a time limit
per item (docs/plans/benchmarks-rework.md, Phase 1). A fake llama-server
answers the way build 13085 did on 2026-12-10:

- an answer that fills the window streams `finish_reason: "length"`;
- a prompt larger than the window is an HTTP 400 of type
  `exceed_context_size_error`;
- /health answers 200 while a slot is busy.

Run from apps/server:

    python -m pytest tests/test_runner_outcomes.py
"""

from __future__ import annotations

import asyncio
import json

import aiohttp
import pytest
from aiohttp import web

from local_llm.benchmarks.analysis import compare, estimators, report
from local_llm.benchmarks.evaluation import grading, harness, runner
from local_llm.benchmarks.tuning import tune
from local_llm.models.benchmarks.tests import OUTCOMES
from local_llm.routers.benchmarks import answers

OVERFLOW = {
    'error': {
        'code': 400,
        'message': 'request (409 tokens) exceeds the available context size (256 tokens), try increasing it',
        'type': 'exceed_context_size_error',
        'n_prompt_tokens': 409,
        'n_ctx': 256,
    }
}


def _chunk(payload: dict) -> bytes:
    return f'data: {json.dumps(payload)}\n\n'.encode()


async def _fake_llama(mode: str, health: int = 200):
    """A llama-server stand-in on a free port; returns (runner, port)."""

    async def completions(request: web.Request):
        body = await request.json()
        assert 'max_tokens' not in body, 'a test request carries no answer budget'
        if mode == 'overflow':
            return web.json_response(OVERFLOW, status=400)
        if mode == 'server_error':
            return web.json_response({'error': {'code': 500, 'message': 'boom'}}, status=500)
        stream = body.get('stream')
        # Slow answers outlast the 0.5 s limits below; short, so cleanup does not wait long.
        if not stream:
            if mode == 'slow':
                await asyncio.sleep(1.5)
            finish = 'length' if mode == 'cutoff' else 'stop'
            return web.json_response(
                {
                    'choices': [{'message': {'content': 'def f(): pass'}, 'finish_reason': finish}],
                    'timings': {'predicted_n': 233},
                }
            )
        resp = web.StreamResponse(headers={'Content-Type': 'text/event-stream'})
        await resp.prepare(request)
        await resp.write(_chunk({'choices': [{'delta': {'reasoning_content': 'thinking '}}]}))
        await resp.write(_chunk({'choices': [{'delta': {'content': '1\n2\n'}}]}))
        if mode == 'slow':
            await asyncio.sleep(1.5)
        finish = 'length' if mode == 'cutoff' else 'stop'
        await resp.write(_chunk({'choices': [{'delta': {}, 'finish_reason': finish}], 'timings': {'predicted_n': 233}}))
        await resp.write(b'data: [DONE]\n\n')
        return resp

    async def healthz(_request):
        return web.json_response({'status': 'ok' if health < 500 else 'error'}, status=health)

    app = web.Application()
    app.router.add_post('/v1/chat/completions', completions)
    app.router.add_get('/health', healthz)
    app_runner = web.AppRunner(app)
    await app_runner.setup()
    site = web.TCPSite(app_runner, '127.0.0.1', 0)
    await site.start()
    return app_runner, app_runner.addresses[0][1]


def _ask(mode: str, *, stream: bool = True, limit: float | None = None, health: int = 200) -> runner.Answer:
    async def go():
        app_runner, port = await _fake_llama(mode, health)
        try:
            async with aiohttp.ClientSession() as session:
                return await runner.ask(session, 'item', 'm', {}, port, stream=stream, time_limit_s=limit)
        finally:
            await app_runner.cleanup()

    return asyncio.run(go())


@pytest.mark.parametrize('stream', [True, False])
def test_an_answer_that_fills_the_window_is_a_context_limit(stream):
    ans = _ask('cutoff', stream=stream)

    assert (ans.outcome, ans.reason, ans.error, ans.gone) == (
        'context_limit',
        'the answer was cut off at the context window after 233 tokens',
        '',
        False,
    )
    # What arrived is kept, for Answers to show.
    assert ans.content


@pytest.mark.parametrize('stream', [True, False])
def test_a_prompt_too_long_for_the_window_is_a_context_limit(stream):
    ans = _ask('overflow', stream=stream)

    assert (ans.outcome, ans.reason, ans.error) == (
        'context_limit',
        'the request (409 tokens) does not fit in the 256-token context window',
        '',
    )


def test_another_http_error_stays_an_error():
    ans = _ask('server_error')

    assert ans.outcome == '' and ans.error.startswith('HTTP 500')


def test_a_finished_answer_has_no_outcome_of_its_own():
    ans = _ask('stop')

    assert (ans.outcome, ans.finish_reason, ans.content) == ('', 'stop', '1\n2\n')


@pytest.mark.parametrize('stream', [True, False])
def test_an_answer_past_the_time_limit_is_a_timeout_while_the_server_answers(stream):
    ans = _ask('slow', stream=stream, limit=0.5)

    assert (ans.outcome, ans.reason, ans.gone) == (
        'timeout',
        'no complete answer within the time limit of 0.5 s',
        False,
    )
    if stream:
        # The part that streamed before the limit is kept.
        assert (ans.content, ans.reasoning) == ('1\n2\n', 'thinking ')


def test_a_time_limit_with_the_server_unhealthy_is_the_server_gone():
    ans = _ask('slow', limit=0.5, health=503)

    assert ans.gone and ans.outcome == '' and 'timed out' in ans.error


def test_a_closed_port_is_the_server_gone():
    async def go():
        app_runner, port = await _fake_llama('stop')
        await app_runner.cleanup()
        async with aiohttp.ClientSession() as session:
            return await runner.ask(session, 'item', 'm', {}, port, time_limit_s=2)

    ans = asyncio.run(go())
    assert ans.gone and ans.outcome == ''


def _run_item(ans: runner.Answer, monkeypatch) -> tuple[dict, dict | None, list]:
    stored: list = []
    graded: list = []

    async def ask(*_a, **kwargs):
        stored.append(kwargs.get('time_limit_s'))
        return ans

    async def add_result(record, answer):
        stored.append((record, answer))
        return 1

    def grade(adapter, item, content):
        graded.append(content)
        return 'pass', ''

    monkeypatch.setattr(runner, 'ask', ask)
    monkeypatch.setattr(runner, 'render_prompt', lambda adapter, item: 'prompt')
    monkeypatch.setattr(runner, 'item_cluster', lambda adapter, item: 'c')
    monkeypatch.setattr(runner, 'grade', grade)
    monkeypatch.setattr(runner.BenchmarkResults, 'add_result', add_result)
    ctx = {
        'suite_run_id': 's',
        'run_id': 'r',
        'model': 'm',
        'config_id': 'c',
        'profile': {},
        'port': 0,
        'stream': True,
        'revisions': {},
        'tier': 't',
        'seed': 0,
        'params': {'max_tokens': harness.FULL_CONTEXT, 'time_limit_s': 120.0},
        'time_limit_s': 120.0,
    }
    row = {'adapter': {}, 'item': {}, 'benchmark': 'mbpp', 'item_id': '1'}
    asyncio.run(runner.run_item(None, row, ctx))
    limit, (record, answer) = stored
    assert limit == 120.0, "the run's time limit reaches the request"
    return record, answer, graded


@pytest.mark.parametrize(
    ('outcome', 'reason'),
    [
        ('timeout', 'no complete answer within the time limit of 2 min'),
        ('context_limit', 'the answer was cut off at the context window after 233 tokens'),
    ],
)
def test_an_item_without_a_complete_answer_is_recorded_ungraded_with_what_arrived(monkeypatch, outcome, reason):
    ans = runner.Answer()
    ans.content, ans.reasoning = 'partial', 'thinking'
    ans.outcome, ans.reason = outcome, reason

    record, answer, graded = _run_item(ans, monkeypatch)

    assert (record['outcome'], record['reason']) == (outcome, reason)
    assert graded == [], 'a partial answer is not graded'
    assert answer == {'prompt': 'prompt', 'content': 'partial', 'reasoning': 'thinking'}


def test_a_complete_answer_is_still_graded(monkeypatch):
    ans = runner.Answer()
    ans.content = 'done'

    record, answer, graded = _run_item(ans, monkeypatch)

    assert (record['outcome'], graded, answer['content']) == ('pass', ['done'], 'done')


def test_the_time_limit_reason_reads_in_minutes_or_seconds():
    assert harness.out_of_time(900) == 'no complete answer within the time limit of 15 min'
    assert harness.out_of_time(90) == 'no complete answer within the time limit of 1.5 min'
    assert harness.out_of_time(30) == 'no complete answer within the time limit of 30 s'


def test_every_outcome_list_agrees_with_the_schema():
    # The lists are copied on purpose (tune.py says why); this keeps the copies in step.
    failures = set(OUTCOMES) - {'pass', 'skipped'}
    assert {'timeout', 'context_limit'} <= failures
    assert grading.FAILURES == compare.FAILURES == report.FAILURES == tune.FAILURES == failures
    assert grading.GRADED == estimators.GRADED == failures | {'pass'}
    assert set(answers._FILTER_OUTCOMES['failures']) == failures
