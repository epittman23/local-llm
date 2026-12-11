"""A whole file that would not fit a model's context window is sent by retrieval instead.

Only for a model entry with `contextLength`; files are taken in attach order
against the window less a reserve and the messages, with tokens counted by a
stand-in counter here (one token a character).

Run from apps/server:

    python -m pytest tests/test_upload_fallback.py
"""

import asyncio
from types import SimpleNamespace

import pytest

from local_llm.utils import middleware

USER = SimpleNamespace(id='u1', role='user', settings=None)


def chars(text):
    return len(text)


def _model(context_length=None, max_tokens=None):
    meta = {} if context_length is None else {'contextLength': context_length}
    params = {} if max_tokens is None else {'max_tokens': max_tokens}
    return {'id': 'm', 'info': {'meta': meta, 'params': params}}


def _file(file_id, text, **extra):
    """A whole file whose text travels with the item, as the chat file modal sends it."""
    return {
        'type': 'file',
        'id': file_id,
        'name': f'{file_id}.txt',
        'context': 'full',
        'file': {'data': {'content': text}},
        **extra,
    }


def _run(files, model, messages=None, **body):
    body = {'messages': messages or [], **body}
    return asyncio.run(middleware.fall_back_oversized_files(files, model, body, USER, chars))


@pytest.mark.parametrize('value', [None, 0, -5, '4096', True, 4.5])
def test_no_usable_context_length_means_no_fallback(value):
    model = {'info': {'meta': {'contextLength': value}}}
    big = _file('a', 'x' * 10_000)
    assert middleware.model_context_length(model) is None
    assert _run([big], model) == ([big], [])


def test_one_file_fits_and_the_next_falls_back():
    # 1000 tokens, a quarter reserved: 750 left. 'a' (1.15 x 400 = 460) fits; 'b' (460) no longer does.
    a, b = _file('a', 'x' * 400), _file('b', 'y' * 400)
    out, fell_back = _run([a, b], _model(1000))
    assert out[0] == a
    assert 'context' not in out[1]
    assert out[1]['id'] == 'b'
    assert fell_back == ['b.txt']


def test_a_file_that_fits_after_a_big_one_stays_whole():
    big, small = _file('big', 'x' * 900), _file('small', 'y' * 100)
    out, fell_back = _run([big, small], _model(1000))
    assert fell_back == ['big.txt']
    assert out[1]['context'] == 'full'


def test_the_messages_count_against_the_window():
    a = _file('a', 'x' * 400)
    assert _run([a], _model(1000))[1] == []
    messages = [{'role': 'user', 'content': [{'type': 'text', 'text': 'q' * 300}]}]
    assert _run([a], _model(1000), messages)[1] == ['a.txt']


def test_the_models_max_tokens_is_the_reserve():
    a = _file('a', 'x' * 800)
    # A quarter of 1000 leaves 750: it falls back. A reserve of 50 leaves 950: it fits.
    assert _run([a], _model(1000))[1] == ['a.txt']
    assert _run([a], _model(1000, max_tokens=50))[1] == []


def test_the_chats_own_max_tokens_comes_before_the_models():
    a = _file('a', 'x' * 800)
    assert _run([a], _model(1000, max_tokens=500), max_tokens=50)[1] == []
    assert _run([a], _model(1000), max_completion_tokens=50)[1] == []
    # The slider's -1 (no limit) and -2 (fill the context) take the quarter.
    assert _run([a], _model(1000, max_tokens=50), max_tokens=-1)[1] == []
    assert _run([a], _model(1000), max_tokens=-2)[1] == ['a.txt']


@pytest.mark.parametrize('status', ['failed', 'pending'])
def test_a_file_without_a_finished_index_stays_whole(status):
    # It has no collection to search, so falling back would send nothing.
    big = _file('big', 'x' * 5000)
    big['file']['data']['status'] = status
    assert _run([big], _model(1000)) == ([big], [])


def test_a_stored_file_whose_index_failed_stays_whole(monkeypatch):
    async def get_file_by_id(file_id):
        return SimpleNamespace(user_id='u1', data={'content': 'x' * 2000, 'status': 'failed'})

    monkeypatch.setattr(middleware.Files, 'get_file_by_id', get_file_by_id)
    item = {'type': 'file', 'id': 'f', 'name': 'paper.pdf', 'context': 'full'}
    assert _run([item], _model(1000)) == ([item], [])


def test_a_file_that_cannot_be_read_from_the_database_stays_whole(monkeypatch):
    async def broken(file_id):
        raise RuntimeError('database gone')

    monkeypatch.setattr(middleware.Files, 'get_file_by_id', broken)
    item = {'type': 'file', 'id': 'f', 'name': 'paper.pdf', 'context': 'full'}
    assert _run([item], _model(1000)) == ([item], [])


def test_only_whole_uploaded_files_with_an_id_are_counted():
    no_id = {'type': 'file', 'context': 'full', 'file': {'data': {'content': 'x' * 5000}}}
    focused = {'type': 'file', 'id': 'f', 'file': {'data': {'content': 'x' * 5000}}}
    collection = {'type': 'collection', 'id': 'kb', 'context': 'full'}
    files = [no_id, focused, collection]
    assert _run(files, _model(1000)) == (files, [])


def test_a_stored_file_is_counted_from_its_text(monkeypatch):
    stored = SimpleNamespace(user_id='u1', data={'content': 'x' * 2000})

    async def get_file_by_id(file_id):
        return stored

    monkeypatch.setattr(middleware.Files, 'get_file_by_id', get_file_by_id)
    item = {'type': 'file', 'id': 'f', 'name': 'paper.pdf', 'context': 'full'}
    assert _run([item], _model(1000))[1] == ['paper.pdf']
    assert _run([item], _model(4000))[1] == []


def test_a_file_the_user_cannot_read_is_left_for_the_sources_step(monkeypatch):
    async def get_file_by_id(file_id):
        return SimpleNamespace(user_id='someone else', data={'content': 'x' * 2000})

    async def no_access(*args, **kwargs):
        return False

    monkeypatch.setattr(middleware.Files, 'get_file_by_id', get_file_by_id)
    monkeypatch.setattr('local_llm.retrieval.utils.has_access_to_file', no_access)
    item = {'type': 'file', 'id': 'f', 'name': 'theirs.pdf', 'context': 'full'}
    assert _run([item], _model(1000)) == ([item], [])


def test_the_character_estimate_stands_in_without_tiktoken_and_is_not_kept(monkeypatch):
    import tiktoken

    def unavailable(name):
        raise OSError('offline')

    monkeypatch.setattr(tiktoken, 'get_encoding', unavailable)
    monkeypatch.setattr(middleware, '_TOKEN_COUNTERS', {})
    count = asyncio.run(middleware._token_counter('cl100k_base'))
    assert count('x' * 30) == 10
    assert middleware._TOKEN_COUNTERS == {}


def test_a_loaded_encoding_counts_tokens_and_is_kept(monkeypatch):
    import tiktoken

    loads = []
    encoding = SimpleNamespace(encode=lambda text, disallowed_special: text.split())

    def get_encoding(name):
        loads.append(name)
        return encoding

    monkeypatch.setattr(tiktoken, 'get_encoding', get_encoding)
    monkeypatch.setattr(middleware, '_TOKEN_COUNTERS', {})
    count = asyncio.run(middleware._token_counter('o200k_base'))
    assert count('three short words') == 3
    assert asyncio.run(middleware._token_counter('o200k_base')) is count
    assert loads == ['o200k_base']


def _handle(monkeypatch, files, model, settings=None):
    seen, events = {}, []

    async def config_get_many(*keys):
        seen.setdefault('keys', []).extend(keys)
        return dict(settings or {})

    async def queries(*args, **kwargs):
        seen['queries'] = True
        return {'choices': [{'message': {'content': '{"queries": ["q"]}'}}]}

    async def get_sources(**kwargs):
        seen['items'] = kwargs['items']
        seen['full_context'] = kwargs['full_context']
        return []

    monkeypatch.setattr(middleware.Config, 'get_many', config_get_many)
    monkeypatch.setattr(middleware, 'generate_queries', queries)
    monkeypatch.setattr(middleware, 'get_sources_from_items', get_sources)

    async def token_counter(name):
        seen['encoding'] = name
        return chars

    monkeypatch.setattr(middleware, '_token_counter', token_counter)
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(RERANKING_FUNCTION=None)))

    async def emit(event):
        events.append(event['data'])

    body = {'model': 'm', 'messages': [{'role': 'user', 'content': 'q'}], 'metadata': {'files': files}}
    extra = {'__event_emitter__': emit, '__model__': model}
    asyncio.run(middleware.chat_completion_files_handler(request, body, extra, USER))
    return seen, events


def test_a_file_that_fell_back_is_searched_and_named_in_a_status(monkeypatch):
    seen, events = _handle(monkeypatch, [_file('big', 'x' * 5000)], _model(1000))
    assert events[0]['action'] == 'file_sent_by_retrieval'
    assert events[0]['description'] == 'big.txt is too large to send whole; using retrieval'
    # Query generation runs, since not every file is whole any more.
    assert seen.get('queries') is True
    assert not seen['full_context']
    assert 'context' not in seen['items'][0]


def test_files_that_fit_go_whole_without_a_status(monkeypatch):
    seen, events = _handle(monkeypatch, [_file('small', 'x' * 100)], _model(1000))
    assert 'file_sent_by_retrieval' not in [e.get('action') for e in events]
    assert 'queries' not in seen
    assert seen['full_context'] is True


def test_the_configured_encoding_is_used(monkeypatch):
    seen, _ = _handle(monkeypatch, [_file('small', 'x')], _model(1000), {'rag.tiktoken_encoding_name': 'o200k_base'})
    assert seen['encoding'] == 'o200k_base'


@pytest.mark.parametrize('setting', ['rag.bypass_embedding_and_retrieval', 'rag.full_context'])
def test_nothing_falls_back_while_the_admin_sends_every_file_whole(monkeypatch, setting):
    seen, events = _handle(monkeypatch, [_file('big', 'x' * 5000)], _model(1000), {setting: True})
    assert 'file_sent_by_retrieval' not in [e.get('action') for e in events]
    assert seen['items'][0]['context'] == 'full'


def test_a_reserve_as_large_as_the_window_searches_every_whole_file():
    a = _file('a', 'x')
    assert _run([a], _model(1000, max_tokens=1000))[1] == ['a.txt']


def test_a_long_text_is_counted_off_the_event_loop():
    big = _file('big', 'x' * 250_000)
    assert _run([big], _model(1_000_000))[1] == []
    assert _run([big], _model(100_000))[1] == ['big.txt']
