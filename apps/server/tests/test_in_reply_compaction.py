"""Compaction inside a reply: the served window, the threshold, the cut and replay.

docs/plans/in-reply-compaction.md
"""

import asyncio
from types import SimpleNamespace

import pytest
from aiohttp import web

from local_llm.routers import openai as openai_router
from local_llm.utils import context_compaction as cc
from local_llm.utils.misc import STEPS_SUMMARY_TYPE, convert_output_to_messages


def call(call_id, name='lookup'):
    return {
        'type': 'function_call',
        'id': call_id,
        'call_id': call_id,
        'name': name,
        'arguments': '{}',
        'status': 'completed',
    }


def result(call_id, text='r'):
    return {
        'type': 'function_call_output',
        'id': f'out_{call_id}',
        'call_id': call_id,
        'output': [{'type': 'input_text', 'text': text}],
        'status': 'completed',
    }


def summary(text='S'):
    return {'type': STEPS_SUMMARY_TYPE, 'id': 'ss_1', 'summary': text, 'compacted_items': 4, 'status': 'completed'}


def message(text):
    return {'type': 'message', 'id': f'm_{text}', 'content': [{'type': 'output_text', 'text': text}]}


# --- the window llama-server reports -------------------------------------------------


@pytest.mark.parametrize(
    ('props', 'window'),
    [
        ({'default_generation_settings': {'n_ctx': 65536}}, 65536),
        ({'n_ctx': 4096}, 4096),
        ({'default_generation_settings': {'n_ctx': 0}}, None),
        ({'default_generation_settings': 'x', 'n_ctx': True}, None),
        ([], None),
    ],
)
def test_the_window_is_read_from_props(props, window):
    assert cc._window_from_props(props) == window


@pytest.mark.parametrize(
    ('url', 'props'),
    [
        ('http://127.0.0.1:8090/v1', 'http://127.0.0.1:8090/props'),
        ('http://127.0.0.1:8090/v1/', 'http://127.0.0.1:8090/props'),
        ('http://host:1234', 'http://host:1234/props'),
    ],
)
def test_props_lives_beside_v1(url, props):
    assert cc._props_url(url) == props


def test_a_preset_finds_its_connection_through_its_base_model():
    models = {'base': {'id': 'base', 'urlIdx': 2}}
    preset = {'id': 'preset', 'info': {'base_model_id': 'base'}}

    assert cc._connection_index(preset, models.get) == 2
    assert cc._connection_index({'id': 'loop', 'info': {'base_model_id': 'loop'}}, {'loop': {}}.get) is None


def _serve(handler):
    """A local server answering GET /props; returns (base URL, hit counter, runner)."""
    hits = []

    async def props(request):
        hits.append(request.headers.get('Authorization'))
        return await handler(request)

    async def start():
        app = web.Application()
        app.router.add_get('/props', props)
        runner = web.AppRunner(app)
        await runner.setup()
        site = web.TCPSite(runner, '127.0.0.1', 0)
        await site.start()
        port = site._server.sockets[0].getsockname()[1]
        return f'http://127.0.0.1:{port}/v1', runner

    return start, hits


def _request(models):
    return SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(MODELS=models, OPENAI_MODELS={})))


def _window_twice(monkeypatch, handler, key=''):
    start, hits = _serve(handler)
    model = {'id': 'm', 'urlIdx': 0}

    async def go():
        url, runner = await start()

        async def connection(idx):
            return url, key, {}

        monkeypatch.setattr(openai_router, 'get_openai_connection', connection)
        try:
            return (
                await cc.served_context_length(_request({'m': model}), model),
                await cc.served_context_length(_request({'m': model}), model),
            )
        finally:
            await runner.cleanup()

    monkeypatch.setattr(cc, '_served_windows', {})
    return asyncio.run(go()), hits


def test_the_served_window_is_asked_once_and_cached(monkeypatch):
    async def handler(request):
        return web.json_response({'default_generation_settings': {'n_ctx': 65536}})

    windows, hits = _window_twice(monkeypatch, handler, key='sk-test')

    assert windows == (65536, 65536)
    assert hits == ['Bearer sk-test']


def test_a_connection_without_props_is_not_asked_again_soon(monkeypatch):
    async def handler(request):
        return web.Response(status=404)

    windows, hits = _window_twice(monkeypatch, handler)

    assert windows == (None, None)
    assert len(hits) == 1
    assert hits == [None]


def test_a_cached_window_expires(monkeypatch):
    monkeypatch.setattr(cc, '_served_windows', {'http://h/props': (0.0, 4096)})
    monkeypatch.setattr(cc, 'time', SimpleNamespace(monotonic=lambda: 100.0))

    async def connection(idx):
        return 'http://h/v1', '', {}

    monkeypatch.setattr(openai_router, 'get_openai_connection', connection)

    class Failing:
        def __init__(self, *args, **kwargs):
            raise OSError('unreachable')

    monkeypatch.setattr(cc.aiohttp, 'ClientSession', Failing)
    model = {'id': 'm', 'urlIdx': 0}

    assert asyncio.run(cc.served_context_length(_request({}), model)) is None
    assert cc._served_windows['http://h/props'] == (100.0 + cc.NO_SERVED_WINDOW_TTL, None)


def test_no_connection_no_request(monkeypatch):
    async def connection(idx):
        raise AssertionError('asked for a connection')

    monkeypatch.setattr(openai_router, 'get_openai_connection', connection)

    assert asyncio.run(cc.served_context_length(_request({}), {'id': 'pipe'})) is None
    assert asyncio.run(cc.served_context_length(SimpleNamespace(), None)) is None


def test_the_entry_context_length_is_the_fallback(monkeypatch):
    async def none(request, model):
        return None

    monkeypatch.setattr(cc, 'served_context_length', none)
    entry = {'id': 'm', 'info': {'meta': {'contextLength': 32768}}}

    assert asyncio.run(cc.context_window(None, entry)) == 32768
    assert asyncio.run(cc.context_window(None, {'id': 'm'})) is None


# --- the threshold -------------------------------------------------------------------


def test_the_window_caps_the_threshold_less_the_answer_room():
    assert cc._resolve_token_threshold(100_000, 250_000, {}, window=65536, reserve=16384) == 49152
    # A threshold already below the window stays.
    assert cc._resolve_token_threshold(20_000, 250_000, {}, window=65536, reserve=16384) == 20_000
    # Without a window, as before.
    assert cc._resolve_token_threshold(100_000, 250_000, {}) == 100_000
    assert cc._resolve_token_threshold(100_000, 50_000, {'params': {'compact_token_threshold': 80_000}}) == 50_000


def test_the_answer_room_is_max_tokens_else_a_quarter():
    assert cc.answer_reserve(None, {}, 65536) == 16384
    assert cc.answer_reserve(None, {'params': {'max_tokens': 8000}}, 65536) == 8000
    assert cc.answer_reserve({'info': {'params': {'max_tokens': 2000}}}, {}, 65536) == 2000
    assert cc.answer_reserve(None, {'params': {'max_tokens': -1}}, 65536) == 16384


def test_steps_compaction_uses_the_served_window(monkeypatch):
    async def config():
        return {
            'enable': True,
            'token_threshold': 100_000,
            'token_cap': 250_000,
            'retention_percentage': 30,
            'prompt_template': '',
        }

    async def window(request, model):
        return 65536

    monkeypatch.setattr(cc, '_load_config', config)
    monkeypatch.setattr(cc, 'context_window', window)

    assert asyncio.run(cc.steps_compaction_threshold(None, {'id': 'm'}, {})) == (49152, 30)


def test_steps_compaction_off(monkeypatch):
    async def config():
        return {'enable': False}

    monkeypatch.setattr(cc, '_load_config', config)

    assert asyncio.run(cc.steps_compaction_threshold(None, {'id': 'm'}, {})) is None


# --- where the steps are cut ---------------------------------------------------------


def rounds(n, text='r' * 400):
    return [item for i in range(n) for item in (call(f'c{i}'), result(f'c{i}', text))]


def test_the_cut_keeps_the_latest_round_and_never_parts_a_call_from_its_result():
    output = rounds(4)
    summary_idx, cut = cc.find_steps_cut(output, 30)

    assert summary_idx is None
    assert output[cut - 1]['type'] == 'function_call_output'
    assert output[cut]['type'] == 'function_call'
    assert cut <= len(output) - 2


def test_parallel_calls_of_one_round_stay_together():
    output = [call('a'), call('b'), result('a'), result('b'), call('c'), result('c'), call('d'), result('d')]
    _, cut = cc.find_steps_cut(output, 10)

    assert cut in (4, 6)
    assert output[cut]['type'] == 'function_call'


def test_two_rounds_are_needed_before_anything_is_summarized():
    assert cc.find_steps_cut(rounds(2), 10) is None
    assert cc.find_steps_cut(rounds(3), 10) == (None, 4)


def test_beside_an_earlier_summary_one_round_is_enough():
    output = [*rounds(2), summary(), *rounds(2)]
    found = cc.find_steps_cut(output, 10)

    assert found == (4, 7)


def test_reasoning_and_text_between_rounds_go_with_the_round_after():
    output = [*rounds(2), message('thinking aloud'), *rounds(2)]
    _, cut = cc.find_steps_cut(output, 10)

    assert output[cut - 1]['type'] == 'function_call_output'


def test_a_reply_with_no_tool_rounds_is_not_cut():
    assert cc.find_steps_cut([message('a'), message('b')], 30) is None


def test_the_steps_text_cuts_long_results_to_the_budget():
    text = cc._steps_text([call('a', name='view'), result('a', 'x' * 10_000), message('noted')], 1000)

    assert 'Called view with {}' in text
    assert 'more characters]' in text
    assert 'Assistant wrote: noted' in text
    assert len(text) < 2000


def test_summarize_steps_fills_the_prompt(monkeypatch):
    prompts = []

    async def completion(request, user, model_id, models, prompt, default_max_tokens=None):
        prompts.append((prompt, default_max_tokens))
        return 'the summary'

    monkeypatch.setattr(cc, '_summary_completion', completion)
    text = asyncio.run(cc.summarize_steps(None, None, 'm', {}, 'the task', rounds(1), 'before', 4000))

    assert text == 'the summary'
    prompt, max_tokens = prompts[0]
    assert 'the task' in prompt and 'before' in prompt and 'Called lookup' in prompt
    assert max_tokens == cc.STEPS_SUMMARY_MAX_TOKENS


def test_an_empty_summary_is_a_failure(monkeypatch):
    async def completion(*args, **kwargs):
        return ''

    monkeypatch.setattr(cc, '_summary_completion', completion)

    with pytest.raises(ValueError):
        asyncio.run(cc.summarize_steps(None, None, 'm', {}, 't', rounds(1), None, 4000))


# --- replay ---------------------------------------------------------------------------


def test_a_summary_stands_for_every_step_before_it():
    messages = convert_output_to_messages([*rounds(2), summary('notes so far'), call('c9'), result('c9')])

    text = repr(messages)
    assert 'c0' not in text and 'c1' not in text
    assert messages[0]['role'] == 'assistant'
    assert messages[0]['content'].startswith('Summary of my earlier steps in this reply:\nnotes so far')
    assert messages[0]['tool_calls'][0]['id'] == 'c9'
    assert messages[1] == {'role': 'tool', 'tool_call_id': 'c9', 'content': 'r'}


def test_only_the_last_summary_counts():
    messages = convert_output_to_messages([summary('first'), *rounds(1), summary('second'), message('Done')])

    assert 'first' not in repr(messages)
    assert messages[0]['content'].startswith('Summary of my earlier steps in this reply:\nsecond')
