"""Where retrieved context goes: the model entry's `ragPlacement`, else RAG_SYSTEM_CONTEXT."""

from __future__ import annotations

import asyncio
from types import SimpleNamespace
from typing import Any, cast

import pytest

from local_llm.utils import middleware

SOURCES = [
    {
        'source': {'id': 'd-1', 'name': 'notes.pdf'},
        'document': ['sales rose in March'],
        'metadata': [{'source': 'd-1'}],
    }
]


def _model(placement=None):
    meta = {} if placement is None else {'ragPlacement': placement}
    return {'id': 'm', 'info': {'meta': meta}}


def _messages():
    return [
        {'role': 'system', 'content': 'You are helpful.'},
        {'role': 'user', 'content': 'what does the file say?'},
    ]


@pytest.fixture(autouse=True)
def _template(monkeypatch):
    async def get(key):
        return 'TEMPLATE'

    async def rag(template_text, context, query):
        return f'<context>{context}</context>'

    monkeypatch.setattr(middleware.Config, 'get', get)
    monkeypatch.setattr(middleware, 'rag_template', rag)


@pytest.mark.parametrize(
    ('placement', 'env', 'expected'),
    [
        ('system', False, True),
        ('user', True, False),
        (None, True, True),
        (None, False, False),
        ('elsewhere', True, True),
        ('elsewhere', False, False),
    ],
)
def test_the_model_entry_decides_and_the_environment_fills_in(monkeypatch, placement, env, expected):
    monkeypatch.setattr(middleware, 'RAG_SYSTEM_CONTEXT', env)
    assert middleware.rag_in_system_message(_model(placement)) is expected


@pytest.mark.parametrize('model', [None, {}, {'info': None}, {'info': {'meta': None}}])
def test_a_model_without_metadata_follows_the_environment(monkeypatch, model):
    monkeypatch.setattr(middleware, 'RAG_SYSTEM_CONTEXT', True)
    assert middleware.rag_in_system_message(model) is True
    monkeypatch.setattr(middleware, 'RAG_SYSTEM_CONTEXT', False)
    assert middleware.rag_in_system_message(model) is False


def _apply(model):
    return asyncio.run(
        middleware.apply_source_context_to_messages(
            cast(Any, SimpleNamespace()), _messages(), SOURCES, 'what does the file say?', model=model
        )
    )


def test_system_placement_appends_the_context_to_the_system_message(monkeypatch):
    monkeypatch.setattr(middleware, 'RAG_SYSTEM_CONTEXT', False)
    messages = _apply(_model('system'))
    system = messages[0]['content']
    assert system.startswith('You are helpful.')
    assert 'sales rose in March' in system
    assert 'sales rose in March' not in str(messages[-1]['content'])


def test_user_placement_puts_the_context_in_the_user_message(monkeypatch):
    monkeypatch.setattr(middleware, 'RAG_SYSTEM_CONTEXT', True)
    messages = _apply(_model('user'))
    assert 'sales rose in March' not in messages[0]['content']
    assert 'sales rose in March' in str(messages[-1]['content'])
    assert 'what does the file say?' in str(messages[-1]['content'])


def _rounds(model, metadata=None, models=None):
    """A tool-call round with retrieved file sources, as after a tool call."""
    rounds = object.__new__(middleware._ToolCallRounds)
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(MODELS=models or {})))
    rounds.reply = cast(
        Any,
        SimpleNamespace(
            form_data={'messages': _messages()},
            metadata={'sources': SOURCES, **(metadata or {})},
            model=model,
            request=request,
        ),
    )
    rounds.all_tool_call_sources = []
    rounds.user_message = 'what does the file say?'
    return rounds


@pytest.mark.parametrize(('placement', 'in_system'), [('system', True), ('user', False)])
def test_after_a_tool_call_the_context_goes_where_the_model_says(monkeypatch, placement, in_system):
    monkeypatch.setattr(middleware, 'RAG_SYSTEM_CONTEXT', not in_system)
    rounds = _rounds(_model(placement))
    asyncio.run(rounds._add_source_context())
    messages = rounds.reply.form_data['messages']
    assert ('sales rose in March' in messages[0]['content']) is in_system
    assert ('sales rose in March' in str(messages[-1]['content'])) is not in_system


def test_an_arena_follows_the_model_it_picked_after_a_tool_call(monkeypatch):
    monkeypatch.setattr(middleware, 'RAG_SYSTEM_CONTEXT', False)
    arena = {'id': 'arena', 'info': {'meta': {'model_ids': ['picked']}}}
    picked = {'id': 'picked', 'info': {'meta': {'ragPlacement': 'system'}}}
    rounds = _rounds(arena, metadata={'selected_model_id': 'picked'}, models={'picked': picked})
    asyncio.run(rounds._add_source_context())
    assert 'sales rose in March' in rounds.reply.form_data['messages'][0]['content']
