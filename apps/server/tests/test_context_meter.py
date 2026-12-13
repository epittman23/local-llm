"""The context meter's numbers: a request's size by part, against the window and the compaction threshold."""

import asyncio
from types import SimpleNamespace

from local_llm.utils import context_compaction as cc
from local_llm.utils import middleware

FORM = {
    'messages': [
        {'role': 'system', 'content': 's' * 400},
        {'role': 'user', 'content': 'u' * 800},
        {'role': 'assistant', 'content': 'a' * 400},
        {'role': 'user', 'content': 'q' * 40},
        {'role': 'assistant', 'content': '', 'tool_calls': [{'id': 'c1', 'function': {'name': 'bash'}}]},
        {'role': 'tool', 'content': 'r' * 1200},
    ],
    'tools': [{'type': 'function', 'function': {'name': 'bash', 'description': 'd' * 400}}],
}


def test_the_parts_add_up_to_the_request_estimate():
    parts = cc.request_breakdown(FORM, reply_messages=2)
    assert sum(parts.values()) == cc.estimate_request_tokens(FORM)
    assert parts['system'] == 104 and parts['messages'] == 322
    assert parts['steps'] > 300 and parts['summary'] == 0 and parts['tools'] > 100


def test_a_summary_is_counted_apart_from_the_steps():
    whole = cc.request_breakdown(FORM, reply_messages=2)
    parts = cc.request_breakdown(FORM, reply_messages=2, summary='x' * 400)
    assert parts['summary'] == 100
    assert parts['steps'] + parts['summary'] == whole['steps']
    # Never more than the steps it sits among.
    assert cc.request_breakdown(FORM, reply_messages=0, summary='x' * 400)['summary'] == 0


def _snapshot(monkeypatch, window, settings, measured=None):
    async def context_window(request, model):
        return window

    async def steps_compaction_threshold(request, model, metadata, body=None):
        return settings

    monkeypatch.setattr(cc, 'context_window', context_window)
    monkeypatch.setattr(cc, 'steps_compaction_threshold', steps_compaction_threshold)
    return asyncio.run(cc.context_snapshot(None, {}, {}, FORM, reply_messages=2, measured=measured))


def test_a_known_window_and_threshold(monkeypatch):
    snap = _snapshot(monkeypatch, 65536, (52000, 40))
    assert snap['window'] == 65536 and snap['threshold'] == 52000
    assert snap['used'] == snap['estimated'] == cc.estimate_request_tokens(FORM)
    assert snap['measured'] is False


def test_no_window_and_compaction_off(monkeypatch):
    snap = _snapshot(monkeypatch, None, None)
    assert snap['window'] is None and snap['threshold'] is None
    assert snap['used'] > 0


def test_a_measured_size_replaces_the_estimate(monkeypatch):
    snap = _snapshot(monkeypatch, 65536, None, measured=1234)
    assert snap['used'] == 1234 and snap['measured'] is True
    assert snap['estimated'] == cc.estimate_request_tokens(FORM)


class _Reply:
    """Just what _emit_context and _emit_measured_context read."""

    def __init__(self, events):
        self.request = SimpleNamespace(state=SimpleNamespace())
        self.model = {}
        self.metadata = {}
        self.form_data = {'messages': FORM['messages'][:4], 'tools': FORM['tools']}
        self.context = None
        self.output = [{'type': 'open_webui:steps_summary', 'text': 'y' * 40}]

        async def emit(event):
            events.append(event)

        self.event_emitter = emit

    def full_output(self):
        return self.output

    _steps_summary_text = middleware._StreamingReply._steps_summary_text
    _subagent_inbox = middleware._StreamingReply._subagent_inbox
    _share_context_with_parent = middleware._StreamingReply._share_context_with_parent
    _emit_context = middleware._StreamingReply._emit_context
    _emit_measured_context = middleware._StreamingReply._emit_measured_context


def test_the_reply_reports_each_request_then_the_measured_size(monkeypatch):
    async def context_window(request, model):
        return 8192

    async def steps_compaction_threshold(request, model, metadata, body=None):
        return (6000, 40)

    monkeypatch.setattr(cc, 'context_window', context_window)
    monkeypatch.setattr(cc, 'steps_compaction_threshold', steps_compaction_threshold)
    events = []
    reply = _Reply(events)
    asyncio.run(reply._emit_context(FORM))
    first = events[-1]
    assert first['type'] == 'chat:context'
    assert first['data']['window'] == 8192 and first['data']['threshold'] == 6000
    # The reply's own two messages are its steps, and the summary among them is counted apart.
    assert first['data']['breakdown']['summary'] == 10
    # llama-server's prompt plus cache.
    asyncio.run(reply._emit_measured_context({'prompt_n': 900, 'cache_n': 2100, 'predicted_n': 50}))
    assert events[-1]['data']['used'] == 3000 and events[-1]['data']['measured'] is True
    assert reply.context == events[-1]['data']
    # A provider's prompt_tokens.
    asyncio.run(reply._emit_measured_context({'prompt_tokens': 4321, 'completion_tokens': 9}))
    assert events[-1]['data']['used'] == 4321
    # The same size again (llama.cpp's running usage on later chunks): nothing new is sent.
    count = len(events)
    asyncio.run(reply._emit_measured_context({'prompt_tokens': 4321, 'completion_tokens': 30}))
    assert len(events) == count
    # No usage: nothing new is sent.
    count = len(events)
    asyncio.run(reply._emit_measured_context({}))
    assert len(events) == count


def test_a_failure_never_stops_the_reply(monkeypatch):
    async def broken(request, model):
        raise RuntimeError('props down')

    monkeypatch.setattr(cc, 'context_window', broken)
    events = []
    asyncio.run(_Reply(events)._emit_context(FORM))
    assert events == []
