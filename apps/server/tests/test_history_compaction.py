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


def test_a_usage_that_may_be_from_before_a_compaction_is_not_the_size_after_it():
    chat = [user('a'), reply(usage={'prompt_tokens': 120_000}), user('b')]

    assert cc._history_tokens(chat, '', 'the summary') < 200
    assert cc._history_tokens(chat, '', None) >= 120_000


@pytest.fixture
def size(monkeypatch):
    """_request_tokens of a saved chat whose replies hold `readings`: (tokens, the summary they started from)."""

    def run(messages, readings, *, summary=None):
        parts = {'system': 100, 'tools': 900}
        stored = {
            message_id: {'context': {'used': used, 'breakdown': parts, 'summary_at': at}}
            for message_id, (used, at) in readings.items()
        }

        async def get(chat_id):
            return SimpleNamespace(chat={'history': {'messages': stored}})

        monkeypatch.setattr(cc.Chats, 'get_chat_by_id', get)
        return asyncio.run(cc._request_tokens('c1', messages, '', summary))

    return run


def test_the_meters_reading_is_the_size_even_for_a_reply_with_steps(size):
    chat = [user('a'), reply('one', output=steps(3, 100), usage={'prompt_tokens': 300_000}), user('b')]

    assert 29_000 <= size(chat, {'aone': (29_000, None)}) < 29_100


def test_after_a_compaction_only_a_reading_that_started_from_its_summary_counts(size):
    chat = [user('a'), reply('one'), user('b'), reply('two'), user('c')]
    first, one, _, two, _ = (m['id'] for m in chat)

    # Which reply the summary was written for does not matter: it may have been regenerated or deleted since.
    assert 29_000 <= size(chat, {one: (120_000, None), two: (29_000, first)}, summary='S') < 29_100
    # A reply kept whole measured the chat before the summary, or from an older one: only its fixed part is taken.
    assert 1000 <= size(chat[:3], {one: (120_000, None)}, summary='S') < 1100
    assert 1000 <= size(chat[:3], {one: (120_000, 'older')}, summary='S') < 1100


def test_a_plain_reply_counts_once_and_without_its_thinking():
    thinking = {'type': 'reasoning', 'content': [{'type': 'output_text', 'text': 't' * 40_000}]}
    text = {'type': 'message', 'content': [{'type': 'output_text', 'text': 'x' * 4000}]}

    assert 1000 <= cc._history_tokens([reply('x' * 4000, output=[thinking, text])], '', None) < 1010


def test_steps_already_summarized_do_not_count():
    summarized = [*steps(3, 40_000)[:-1], {'type': STEPS_SUMMARY_TYPE, 'text': 'S'}, *steps(1, 100)]

    assert cc._history_tokens([user('a'), reply(output=summarized), user('b')], '', None) < 500


# --- where it cuts -----------------------------------------------------------------


def _sized(*sizes):
    """A chat of user and assistant messages in turn, each of about so many tokens."""
    return [{'role': 'assistant' if n % 2 else 'user', 'content': 'x' * 4 * size} for n, size in enumerate(sizes)]


@pytest.mark.parametrize(
    ('sizes', 'boundary'),
    [
        ((50,) * 11, 6),  # keeps the retention percentage
        ((5, 5000, 5), 2),  # one huge reply and the next question
        ((5, 5, 5, 5000, 5), 4),  # the same, after a small exchange
        ((5, 900, 5, 900, 5), 2),  # the earlier cut is enough
        ((5, 5000, 5, 5000, 5), 4),  # what the earlier cut keeps is too much by itself
        ((5, 5, 9000), 0),  # the size is in the last question: nothing to gain
        ((5, 5000), 0),
    ],
)
def test_the_cut_is_the_first_worth_a_summary_that_fits(sizes, boundary):
    assert cc._find_compaction_boundary(_sized(*sizes), 40, 1000) == boundary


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
        seen = run.seen = SimpleNamespace(stored=[], events=[], calls=0)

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
            if isinstance(summary, BaseException):
                raise summary
            return summary

        async def upsert(chat_id, message_id, data, touch=True):
            seen.stored.append((message_id, data))

        async def no_chat(chat_id):
            return None

        async def emitter(metadata):
            async def emit(event):
                seen.events.append((event['type'], event['data']['done'], event['data'].get('error', False)))

            return emit

        monkeypatch.setattr(cc, '_load_config', config)
        monkeypatch.setattr(cc, 'context_window', window)
        monkeypatch.setattr(cc, '_summary_completion', completion)
        monkeypatch.setattr(cc.Chats, 'upsert_message_to_chat_by_id_and_message_id', upsert)
        monkeypatch.setattr('local_llm.socket.main.get_event_emitter', emitter)
        monkeypatch.setattr(cc.Chats, 'get_chat_by_id', no_chat)
        metadata = run.metadata = {'chat_id': 'c1', 'message_id': 'a9'}
        return asyncio.run(cc.compact_messages_for_request(None, None, messages, metadata, 'm', MODELS)), seen

    return run


def test_one_huge_reply_and_the_next_question_compact(compact):
    chat = [user('first'), reply(output=steps(4, 2000)), user('second')]

    (messages, summary, now), seen = compact(chat)

    assert messages == [chat[2]]
    assert (summary, now) == ('S', True)
    assert seen.stored == [('usecond', {'contextSummary': 'S'})]
    assert compact.metadata['context_summary_at'] == 'usecond'
    assert seen.events == [('status', False, False), ('status', True, False)]


def test_a_small_first_exchange_does_not_keep_a_huge_reply_from_compacting(compact):
    chat = [user('hi'), reply('hello'), user('first'), reply(output=steps(4, 2000)), user('second')]

    (messages, _, now), seen = compact(chat)

    assert (messages, now, seen.calls) == ([chat[4]], True, 1)


def test_stopping_the_reply_ends_its_status_line(compact):
    chat = [user('first'), reply(output=steps(4, 2000)), user('second')]

    with pytest.raises(asyncio.CancelledError):
        compact(chat, summary=asyncio.CancelledError())
    assert compact.seen.events == [('status', False, False), ('status', True, False)]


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


# --- /compact ----------------------------------------------------------------------


@pytest.fixture
def compact_now(monkeypatch):
    """Runs compact_chat_branch on a chat of `messages`; returns its result and the messages as then stored."""

    def run(messages, *, enable=True, edited=None, deleted=False, summary='S', context=None):
        ids = [f'm{i}' for i in range(len(messages))]
        stored = {
            i: {**m, 'id': i, 'parentId': ids[n - 1] if n else None, 'childrenIds': ids[n + 1 : n + 2]}
            for n, (i, m) in enumerate(zip(ids, messages, strict=True))
        }
        history = {'messages': {ids[-1]: {**stored[ids[-1]], 'context': context}}, 'currentId': ids[-1]}
        chat = SimpleNamespace(id='c1', chat={'history': history}, current_message_id=ids[-1])

        async def config():
            return {
                'enable': enable,
                'token_threshold': 1000,
                'token_cap': 1000,
                'retention_percentage': 30,
                'prompt_template': '',
            }

        async def window(request, model):
            return 8000

        async def completion(*args):
            if deleted:
                stored.clear()
            if edited:
                stored[ids[-1]] = {**stored[ids[-1]], 'content': edited}
            return summary

        async def messages_map(chat_id):
            return dict(stored)

        async def upsert(chat_id, message_id, data, touch=True):
            stored[message_id] = {**stored.get(message_id, {}), **data}  # makes a missing one, as the real one does

        monkeypatch.setattr(cc, '_load_config', config)
        monkeypatch.setattr(cc, 'context_window', window)
        monkeypatch.setattr(cc, '_summary_completion', completion)
        monkeypatch.setattr(cc.Chats, 'get_messages_map_by_chat_id', messages_map)
        monkeypatch.setattr(cc.Chats, 'upsert_message_to_chat_by_id_and_message_id', upsert)
        run.stored = stored
        return asyncio.run(cc.compact_chat_branch(None, None, chat, 'm', MODELS)), list(stored.values())

    return run


def _next_request(messages):
    """The messages the next request sends, and the summary with them."""
    kept, summary = cc._apply_latest_summary_checkpoint(messages)
    return cc._estimate_history_tokens(kept), summary


def test_compacting_keeps_the_last_question_and_answer(compact_now):
    chat = [user('a' * 8000), reply('b' * 8000), user('last'), reply('answer')]

    result, stored = compact_now(chat)

    assert (result['compacted'], result['dropped_messages'], result['kept_messages']) == (True, 2, 2)
    assert stored[2]['contextSummary'] == 'S'
    assert stored[3]['context']['summary_at'] == stored[2]['id']
    size, summary = _next_request(stored)
    assert size < 50 and summary == 'S'


def test_compacting_one_exchange_summarizes_the_answers_steps(compact_now):
    result, stored = compact_now([user('go'), reply('done', output=steps(3, 4000))])

    output = stored[1]['output']
    assert (result['compacted'], result['summarized_steps']) == (True, 6)
    assert [i['type'] for i in output[-2:]] == [STEPS_SUMMARY_TYPE, 'message']
    assert len(output) == 8
    assert 'contextSummary' not in stored[0]
    assert _next_request(stored)[0] < 50


def test_the_stored_context_reading_falls_and_keeps_what_is_not_compacted(compact_now):
    before = {
        'used': 9000,
        'measured': True,
        'window': 8000,
        'threshold': 900,
        'breakdown': {'system': 100, 'tools': 200, 'messages': 5000, 'steps': 3700},
    }
    result, stored = compact_now([user('go'), reply('done', output=steps(3, 4000))], context=before)

    reading = stored[1]['context']
    assert reading == result['context']
    assert 300 < reading['used'] < 400
    assert reading['measured'] is False
    assert (reading['window'], reading['threshold']) == (8000, 900)
    assert (reading['breakdown']['system'], reading['breakdown']['tools']) == (100, 200)


@pytest.mark.parametrize(
    'chat',
    [
        [user('hi'), reply('hello')],
        [user('go'), reply('done', output=steps(1, 100))],
        [user('go'), reply('', done=False, output=steps(3, 4000))],
        [user('go')],
    ],
)
def test_there_may_be_nothing_to_compact(compact_now, chat):
    result, stored = compact_now(chat)

    assert (result['compacted'], result['reason']) == (False, 'too_short')
    assert not any('contextSummary' in m for m in stored)


def test_compacting_twice_does_nothing_the_second_time(compact_now):
    _, stored = compact_now([user('a' * 8000), reply(), user('last'), reply('done', output=steps(3, 4000))])
    result, _ = compact_now(stored)

    assert result['reason'] == 'too_short'


def test_compaction_turned_off_says_so(compact_now):
    result, _ = compact_now([user('a'), reply(), user('b'), reply()], enable=False)

    assert result['reason'] == 'disabled'


def test_an_answer_edited_meanwhile_is_left_alone(compact_now):
    _, stored = compact_now([user('go'), reply('done', output=steps(3, 4000))], edited='my edit')

    assert stored[1]['content'] == 'my edit'
    assert len(stored[1]['output']) == 7


def test_a_failed_summary_stores_nothing(compact_now):
    with pytest.raises(ValueError, match='no summary'):
        compact_now([user('a'), reply(), user('b'), reply()], summary='')


def test_an_edited_answers_old_reading_does_not_count_after_the_summary(compact_now):
    chat = [user('a' * 8000), reply('b' * 8000), user('last'), reply('answer')]

    _, stored = compact_now(chat, edited='my edit')

    assert (stored[2]['contextSummary'], stored[3].get('context')) == ('S', None)


def test_a_question_deleted_meanwhile_is_not_made_again(compact_now):
    with pytest.raises(ValueError, match='deleted'):
        compact_now([user('a'), reply(), user('b'), reply()], deleted=True)
    assert compact_now.stored == {}
