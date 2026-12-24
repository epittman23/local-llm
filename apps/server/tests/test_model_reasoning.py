"""The reasoning-effort levels a served model supports, read from llama-server's `GET /props` (#1264)."""

import asyncio
from types import SimpleNamespace

import pytest
from aiohttp import web
from fastapi import HTTPException

from local_llm.routers import models as models_router
from local_llm.routers import openai as openai_router
from local_llm.utils import context_compaction as cc

MODEL = {'id': 'm', 'urlIdx': 0}
ADMIN = SimpleNamespace(id='a', role='admin')


def _props(levels=None, template='', n_ctx=4096):
    body = {'default_generation_settings': {'n_ctx': n_ctx}, 'chat_template': template}
    if levels is not None:
        body['chat_template_caps'] = {'reasoning_effort_levels': levels, 'reasoning_effort_rejected': []}
    return body


def _ask(monkeypatch, answers, call):
    """Run `call(request)` against a llama-server that gives each (status, body) in turn; returns (result, hits)."""
    hits = []

    async def handler(request):
        status, body = answers[min(len(hits), len(answers) - 1)]
        hits.append(request.path)
        return web.json_response(body, status=status)

    async def go():
        app = web.Application()
        app.router.add_get('/props', handler)
        runner = web.AppRunner(app)
        await runner.setup()
        site = web.TCPSite(runner, '127.0.0.1', 0)
        await site.start()
        port = site._server.sockets[0].getsockname()[1]

        async def connection(idx):
            return f'http://127.0.0.1:{port}/v1', '', {}

        monkeypatch.setattr(openai_router, 'get_openai_connection', connection)
        request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(MODELS={'m': MODEL}, OPENAI_MODELS={})))
        try:
            return await call(request)
        finally:
            await runner.cleanup()

    for cache in ('_served_windows', '_served_vision', '_served_reasoning', '_props_locks'):
        monkeypatch.setattr(cc, cache, {})
    return asyncio.run(go()), hits


@pytest.fixture(autouse=True)
def _entries(monkeypatch):
    """The stored entry's params and the default model parameters, both empty unless a test fills them."""
    stored = SimpleNamespace(entry={}, defaults={})

    async def get_model_by_id(model_id, db=None):
        return SimpleNamespace(params=SimpleNamespace(model_dump=lambda: dict(stored.entry)))

    async def get(key, default=None):
        return stored.defaults if key == 'models.default_params' else default

    monkeypatch.setattr(models_router.Models, 'get_model_by_id', get_model_by_id)
    monkeypatch.setattr(models_router.Config, 'get', get)
    return stored


async def _route(request):
    return (await models_router.get_model_reasoning(request, 'm', user=ADMIN)).model_dump()


@pytest.mark.parametrize(
    ('props', 'expected'),
    [
        (
            _props(['low', 'medium', 'high'], 'x'),
            {'known': True, 'levels': ['low', 'medium', 'high'], 'off': False, 'default': None},
        ),
        # `none` among the levels is Off, not a level of its own.
        (_props(['none', 'low', 'max'], 'x'), {'known': True, 'levels': ['low', 'max'], 'off': True, 'default': None}),
        # A template that writes any level into its prompt (gpt-oss): the model knows three, and still thinks at `none`.
        (
            _props(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'], 'Reasoning: {{ reasoning_effort }}'),
            {'known': True, 'levels': ['low', 'medium', 'high'], 'off': False, 'default': None},
        ),
        # On or off only.
        (_props([], '{% if enable_thinking %}'), {'known': True, 'levels': [], 'off': True, 'default': None}),
        # No reasoning control at all.
        (_props([], 'plain'), {'known': True, 'levels': [], 'off': False, 'default': None}),
        # A build that does not report capabilities.
        (_props(None, 'enable_thinking'), {'known': False, 'levels': [], 'off': False, 'default': None}),
        (_props('low', 'plain'), {'known': True, 'levels': [], 'off': False, 'default': None}),
    ],
)
def test_the_levels_and_off_come_from_props(monkeypatch, props, expected):
    result, _ = _ask(monkeypatch, [(200, props)], _route)
    assert result == expected


def test_another_profile_served_since_is_seen_at_once(monkeypatch):
    async def twice(request):
        return [(await _route(request))['levels'], (await _route(request))['levels']]

    answers = [(200, _props(['low'])), (200, _props(['high']))]
    result, hits = _ask(monkeypatch, answers, twice)
    assert result == [['low'], ['high']]
    assert len(hits) == 2


def test_a_connection_without_props_is_unknown_and_left_alone(monkeypatch):
    async def twice(request):
        return [await _route(request), await _route(request)]

    result, hits = _ask(monkeypatch, [(404, {})], twice)
    assert result == [{'known': False, 'levels': [], 'off': False, 'default': None}] * 2
    assert len(hits) == 1


def test_a_model_without_a_connection_is_unknown():
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(MODELS={}, OPENAI_MODELS={})))
    assert asyncio.run(cc.served_reasoning(request, {'id': 'x'})) is None


def test_a_model_the_user_cannot_reach_is_not_found(monkeypatch):
    async def refuse(user, model):
        raise Exception('Model not found')

    monkeypatch.setattr(models_router, 'check_model_access', refuse)
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(MODELS={'m': MODEL})))
    member = SimpleNamespace(id='u', role='user')
    for model_id in ('m', 'missing'):
        with pytest.raises(HTTPException) as raised:
            asyncio.run(models_router.get_model_reasoning(request, model_id, user=member))
        assert raised.value.status_code == 404


def test_the_default_is_the_entrys_effort_over_the_default_parameters(monkeypatch, _entries):
    _entries.defaults = {'reasoning_effort': 'low'}
    result, _ = _ask(monkeypatch, [(200, _props(['low']))], _route)
    assert result['default'] == 'low'
    _entries.entry = {'reasoning_effort': 'medium', 'system': 'private'}
    result, _ = _ask(monkeypatch, [(200, _props(['low']))], _route)
    assert result == {'known': True, 'levels': ['low'], 'off': False, 'default': 'medium'}


def test_a_failed_read_keeps_the_window_a_chat_compacts_by(monkeypatch):
    async def ask(request):
        first = await cc.served_context_length(request, MODEL)
        controls = await cc.served_reasoning(request, MODEL)
        return first, controls, await cc.served_context_length(request, MODEL)

    result, hits = _ask(monkeypatch, [(200, _props(['low'], n_ctx=4096)), (503, {})], ask)
    assert result == (4096, None, 4096)
    assert len(hits) == 2


def test_the_models_are_loaded_first_after_a_restart(monkeypatch):
    async def load(request, user=None):
        request.app.state.MODELS = {'m': {'id': 'm'}}

    monkeypatch.setattr(models_router, 'get_all_models', load)
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(MODELS={}, OPENAI_MODELS={})))
    assert asyncio.run(_route(request))['known'] is False
