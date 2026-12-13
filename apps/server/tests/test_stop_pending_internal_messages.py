"""Stop on a chat's reply must not start a new one from the sub-agent results queued while it ran."""

import asyncio
from types import SimpleNamespace

import pytest

from local_llm import main


def _process(monkeypatch, payload):
    """Run `main._process_chat` with `payload` standing in for its first step; returns the calls to the cleanup."""
    calls = []

    async def record(name):
        calls.append(name)

    async def disconnect(metadata):
        await record('disconnect')

    async def end_task(request, user, metadata):
        await record('end')

    async def pending(request, form_data, user, metadata):
        await record('pending')

    async def cancel_event(metadata):
        await record('cancel_event')

    monkeypatch.setattr(main, 'process_chat_payload', payload)
    monkeypatch.setattr(main, '_disconnect_mcp_clients', disconnect)
    monkeypatch.setattr(main, '_end_chat_task', end_task)
    monkeypatch.setattr(main, '_run_pending_internal_messages', pending)
    monkeypatch.setattr(main, '_emit_tasks_cancel', cancel_event)
    return calls


def _run(coro):
    return asyncio.run(coro)


def test_a_stopped_reply_does_not_start_one_from_queued_sub_agent_results(monkeypatch):
    async def payload(request, form_data, user, metadata, model):
        raise asyncio.CancelledError

    calls = _process(monkeypatch, payload)

    with pytest.raises(asyncio.CancelledError):
        _run(main._process_chat(SimpleNamespace(), {}, SimpleNamespace(id='u1'), {}, {'id': 'm1'}))

    assert calls == ['cancel_event', 'disconnect', 'end']


def test_a_reply_that_ends_on_its_own_still_starts_one_from_queued_results(monkeypatch):
    async def payload(request, form_data, user, metadata, model):
        return form_data, metadata, []

    calls = _process(monkeypatch, payload)

    async def no_approved_calls(request, form_data, user, model, metadata):
        return False

    async def handler(request, form_data, user):
        return {'ok': True}

    async def context(request, form_data, user, model, metadata, tasks, events):
        return {}

    async def respond(response, ctx):
        return {'status': True}

    monkeypatch.setattr(main, 'drain_approved_tool_calls', no_approved_calls)
    monkeypatch.setattr(main, 'chat_completion_handler', handler)
    monkeypatch.setattr(main, 'build_chat_response_context', context)
    monkeypatch.setattr(main, 'process_chat_response', respond)

    assert _run(main._process_chat(SimpleNamespace(), {}, SimpleNamespace(id='u1'), {}, {'id': 'm1'})) == {
        'status': True
    }

    assert calls == ['disconnect', 'end', 'pending']
