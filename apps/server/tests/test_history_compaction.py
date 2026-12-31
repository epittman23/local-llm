"""Compaction of a chat's earlier messages: how a summary is asked for, when it is due, where it cuts."""

import asyncio
from types import SimpleNamespace

import pytest

from local_llm.utils import context_compaction as cc
from local_llm.utils.misc import STEPS_SUMMARY_TYPE

MODELS = {'m': {'id': 'm'}}


def user(text, **extra):
    return {'id': f'u{text[:8]}', 'role': 'user', 'content': text, **extra}


def reply(text='ok', **extra):
    return {'id': f'a{text[:8]}', 'role': 'assistant', 'content': text, **extra}


def steps(n, size):
    """A reply's output: `n` rounds of a tool call whose result is `size` characters, then its answer."""
    out = []
    for i in range(n):
        out += [
            {
                'type': 'function_call',
                'call_id': f'c{i}',
                'name': 'bash',
                'arguments': '{"command": "make plot"}',
                'status': 'completed',
            },
            {
                'type': 'function_call_output',
                'call_id': f'c{i}',
                'output': [{'type': 'input_text', 'text': f'result-{i} ' + 'r' * size}],
                'status': 'completed',
            },
        ]
    return [*out, {'type': 'message', 'content': [{'type': 'output_text', 'text': 'done'}]}]


# --- asking for a summary ----------------------------------------------------------


@pytest.fixture
def ask(monkeypatch):
    """Runs _summary_completion against scripted answers; returns (the summary, the params of each request)."""

    def run(answers, *, params=None, controls=None, window=None):
        sent = []

        async def get_many(*keys):
            return {'task.model.params': params or {}}

        async def request_(request, user, model, model_id, prompt, params):
            sent.append(params)
            answer = answers[len(sent) - 1]
            if isinstance(answer, Exception):
                raise answer
            return answer

        async def served(request, model):
            return controls

        async def window_(request, model):
            return window

        monkeypatch.setattr(cc.Config, 'get_many', get_many)
        monkeypatch.setattr(cc, '_summary_request', request_)
        monkeypatch.setattr(cc, 'served_reasoning', served)
        monkeypatch.setattr(cc, 'context_window', window_)
        return asyncio.run(cc._summary_completion(None, None, 'm', MODELS, 'p')), sent

    return run


def answer(content='', finish='stop', reasoning=None):
    return {'choices': [{'message': {'content': content, 'reasoning_content': reasoning}, 'finish_reason': finish}]}


def test_a_summary_is_asked_for_without_thinking(ask):
    text, sent = ask([answer('notes')])

    assert text == 'notes'
    assert sent == [{'max_tokens': cc.SUMMARY_MAX_TOKENS, 'reasoning_effort': 'none'}]


@pytest.mark.parametrize(
    'first',
    [
        answer(finish='length', reasoning='thinking'),
        answer(reasoning='thinking'),
        {'error': {'message': 'reasoning cannot be disabled'}},
        RuntimeError('400: unsupported reasoning_effort'),
    ],
)
def test_no_answer_or_a_refusal_is_asked_again_with_room_to_think(ask, first):
    text, sent = ask([first, answer('notes')])

    assert text == 'notes'
    assert sent[1] == {'max_tokens': cc.THINKING_SUMMARY_MAX_TOKENS}


def test_thinking_is_never_the_summary(ask):
    text, sent = ask([answer(reasoning='hmm'), answer(finish='length', reasoning='hmm')])

    assert text == ''
    assert len(sent) == 2


def test_the_last_refusal_is_raised(ask):
    with pytest.raises(RuntimeError, match='second'):
        ask([RuntimeError('first'), RuntimeError('second')])


@pytest.mark.parametrize(
    ('levels', 'off', 'effort'),
    [((), True, 'none'), (('low', 'high'), False, 'low'), ((), False, None)],
)
def test_a_served_model_is_asked_for_the_least_thinking_it_has(ask, levels, off, effort):
    _, sent = ask([answer('notes')], controls=cc.ReasoningControls(levels, off))

    assert sent[0].get('reasoning_effort') == effort


def test_the_admins_task_params_apply_to_both_requests(ask):
    _, sent = ask([answer(), answer('notes')], params={'max_tokens': 900, 'top_p': None})
    assert sent == [{'max_tokens': 900, 'reasoning_effort': 'none'}, {'max_tokens': 900}]

    _, sent = ask([answer('notes')], params={'reasoning_effort': 'high'})
    assert sent == [{'reasoning_effort': 'high'}]


def test_a_small_window_bounds_the_answer(ask):
    _, sent = ask([answer(), answer('notes')], window=8000)

    assert [p['max_tokens'] for p in sent] == [2000, 2000]


# --- the size of a chat ------------------------------------------------------------


def test_the_summed_usage_of_a_reply_with_steps_is_not_its_size():
    chat = [user('a'), reply(output=steps(10, 400), usage={'prompt_tokens': 300_000}), user('b')]

    assert 1000 < cc._history_tokens(chat, '', None) < 3000


def test_a_plain_replys_usage_is_the_size():
    chat = [user('a'), reply(usage={'prompt_tokens': 5000, 'completion_tokens': 100}), user('b' * 400)]

    assert 5200 <= cc._history_tokens(chat, '', None) < 5300


def test_a_reading_from_before_a_compaction_is_not_the_size_after_it():
    chat = [user('a'), reply(usage={'prompt_tokens': 120_000}), user('b')]

    assert cc._history_tokens(chat, '', 'the summary') < 200
    assert cc._history_tokens(chat, '', None) >= 120_000


def test_a_plain_reply_counts_once_and_without_its_thinking():
    thinking = {'type': 'reasoning', 'content': [{'type': 'output_text', 'text': 't' * 40_000}]}
    text = {'type': 'message', 'content': [{'type': 'output_text', 'text': 'x' * 4000}]}

    assert 1000 <= cc._history_tokens([reply('x' * 4000, output=[thinking, text])], '', None) < 1010


def test_steps_already_summarized_do_not_count():
    summarized = [*steps(3, 40_000)[:-1], {'type': STEPS_SUMMARY_TYPE, 'text': 'S'}, *steps(1, 100)]

    assert cc._history_tokens([user('a'), reply(output=summarized), user('b')], '', None) < 500


# --- where it cuts -----------------------------------------------------------------


@pytest.mark.parametrize(
    ('roles', 'boundary'),
    [('uau', 2), ('ua', 0), ('uauau', 2), ('uauauauauau', 6), ('uuu', 1)],
)
def test_the_cut_is_at_a_user_message_and_a_short_chat_has_one(roles, boundary):
    chat = [{'role': 'user' if r == 'u' else 'assistant'} for r in roles]

    assert cc._find_compaction_boundary(chat, 40) == boundary


# --- what the summary is written from ----------------------------------------------


def test_a_replys_steps_are_in_what_is_summarized():
    view = cc._summary_view([user('q'), reply('done', output=steps(2, 10))], 10_000)

    assert view[0] == {'role': 'user', 'content': 'q'}
    assert 'make plot' in view[1]['content'] and 'result-1' in view[1]['content']


def test_a_long_message_gets_the_room_the_short_ones_leave():
    view = cc._summary_view([user('short'), user('x' * 50_000), user('brief')], 10_000)

    assert view[0]['content'] == 'short' and view[2]['content'] == 'brief'
    assert 9_000 < len(view[1]['content']) < 10_200


# --- a request ---------------------------------------------------------------------


@pytest.fixture
def compact(monkeypatch):
    """Runs compact_messages_for_request on a saved chat; returns its result and what was stored and shown."""

    def run(messages, *, summary='S', threshold=1000):
        seen = SimpleNamespace(stored=[], events=[], calls=0)

        async def config():
            return {
                'enable': True,
                'token_threshold': threshold,
                'token_cap': threshold,
                'retention_percentage': 30,
                'prompt_template': '',
            }

        async def window(request, model):
            return None

        async def completion(*args):
            seen.calls += 1
            return summary

        async def upsert(chat_id, message_id, data, touch=True):
            seen.stored.append((message_id, data))

        async def emitter(metadata):
            async def emit(event):
                seen.events.append((event['type'], event['data']['done'], event['data'].get('error', False)))

            return emit

        monkeypatch.setattr(cc, '_load_config', config)
        monkeypatch.setattr(cc, 'context_window', window)
        monkeypatch.setattr(cc, '_summary_completion', completion)
        monkeypatch.setattr(cc.Chats, 'upsert_message_to_chat_by_id_and_message_id', upsert)
        monkeypatch.setattr('local_llm.socket.main.get_event_emitter', emitter)
        metadata = {'chat_id': 'c1', 'message_id': 'a9'}
        return asyncio.run(cc.compact_messages_for_request(None, None, messages, metadata, 'm', MODELS)), seen

    return run


def test_one_huge_reply_and_the_next_question_compact(compact):
    chat = [user('first'), reply(output=steps(4, 2000)), user('second')]

    (messages, summary, now), seen = compact(chat)

    assert messages == [chat[2]]
    assert (summary, now) == ('S', True)
    assert seen.stored == [('usecond', {'contextSummary': 'S'})]
    assert seen.events == [('status', False, False), ('status', True, False)]


def test_many_rounds_in_a_small_context_do_not_compact(compact):
    chat = [user('first'), reply(output=steps(6, 100), usage={'prompt_tokens': 9000}), user('second')]

    (messages, summary, now), seen = compact(chat)

    assert messages == chat
    assert (summary, now, seen.calls) == (None, False, 0)


def test_nothing_is_summarized_when_the_size_is_in_the_part_kept(compact):
    chat = [user('first'), reply('hi'), user('x' * 20_000)]

    (messages, _, now), seen = compact(chat)

    assert messages == chat
    assert (now, seen.calls) == (False, 0)


def test_a_failed_summary_keeps_the_messages_and_the_last_summary_and_says_so(compact):
    chat = [
        user('old'),
        user('first', contextSummary='BEFORE'),
        reply(output=steps(4, 2000)),
        user('second'),
    ]

    (messages, summary, now), seen = compact(chat, summary='')

    assert messages == chat[1:]
    assert (summary, now, seen.stored) == ('BEFORE', False, [])
    assert seen.events == [('status', False, False), ('status', True, True)]
