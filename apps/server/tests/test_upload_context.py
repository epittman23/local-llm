"""How an attached file is sent: its own `context`, else the model entry's
`defaultUploadContext`, else the account's Default Upload Mode, else focused retrieval.

Run from apps/server:

    python -m pytest tests/test_upload_context.py
"""

import asyncio
from types import SimpleNamespace

import pytest

from local_llm.utils import middleware


def _model(mode=None):
    return {'id': 'm', 'info': {'meta': {} if mode is None else {'defaultUploadContext': mode}}}


def _user(mode=None):
    return SimpleNamespace(settings=SimpleNamespace(ui={} if mode is None else {'defaultUploadContext': mode}))


FILE = {'type': 'file', 'id': 'f1', 'name': 'paper.pdf'}


@pytest.mark.parametrize(
    ('model_mode', 'account_mode', 'expected'),
    [
        ('full', 'focused', 'full'),
        ('focused', 'full', 'focused'),
        (None, 'full', 'full'),
        (None, 'focused', 'focused'),
        (None, None, 'focused'),
        ('whole', 'full', 'full'),
        ('whole', 'sideways', 'focused'),
    ],
)
def test_the_model_wins_then_the_account_then_focused(model_mode, account_mode, expected):
    assert middleware.default_upload_context(_model(model_mode), _user(account_mode)) == expected


@pytest.mark.parametrize(
    'user',
    [None, SimpleNamespace(settings=None), SimpleNamespace(settings=SimpleNamespace(ui=None))],
)
def test_a_user_without_settings_gets_focused(user):
    assert middleware.default_upload_context(None, user) == 'focused'


def test_a_file_without_a_mode_takes_the_models():
    [item] = middleware.resolve_upload_contexts([dict(FILE)], _model('full'), _user('focused'))
    assert item['context'] == 'full'


def test_an_explicit_mode_on_the_item_is_kept():
    pasted = {**FILE, 'context': 'full'}
    assert middleware.resolve_upload_contexts([pasted], _model('focused'), _user('focused')) == [pasted]


def test_only_uploaded_files_take_the_default():
    others = [{'type': 'collection', 'id': 'kb'}, {'type': 'note', 'id': 'n'}, {'type': 'text', 'name': 'url'}]
    assert middleware.resolve_upload_contexts(others, _model('full'), None) == others


def test_focused_leaves_the_items_as_they_are():
    files = [dict(FILE)]
    assert middleware.resolve_upload_contexts(files, _model('focused'), _user('full')) == files
    assert 'context' not in files[0]


def _handle(monkeypatch, model, user):
    seen = {}

    async def config_get_many(*keys):
        return {}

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
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(RERANKING_FUNCTION=None)))

    async def emit(event):
        pass

    body = {'model': 'm', 'messages': [{'role': 'user', 'content': 'q'}], 'metadata': {'files': [dict(FILE)]}}
    asyncio.run(
        middleware.chat_completion_files_handler(request, body, {'__event_emitter__': emit, '__model__': model}, user)
    )
    return seen


def test_a_model_set_to_whole_files_skips_query_generation(monkeypatch):
    seen = _handle(monkeypatch, _model('full'), _user('focused'))
    assert 'queries' not in seen
    assert seen['full_context'] is True
    assert seen['items'][0]['context'] == 'full'


def test_a_model_set_to_retrieval_generates_queries_whatever_the_account_says(monkeypatch):
    seen = _handle(monkeypatch, _model('focused'), _user('full'))
    assert seen.get('queries') is True
    assert 'context' not in seen['items'][0]


def test_a_whole_file_beside_a_knowledge_base_still_goes_whole(monkeypatch):
    seen = {}

    async def config_get_many(*keys):
        return {}

    async def queries(*args, **kwargs):
        seen['queries'] = True
        return {'choices': [{'message': {'content': '{"queries": ["q"]}'}}]}

    async def get_sources(**kwargs):
        seen['items'] = kwargs['items']
        return []

    monkeypatch.setattr(middleware.Config, 'get_many', config_get_many)
    monkeypatch.setattr(middleware, 'generate_queries', queries)
    monkeypatch.setattr(middleware, 'get_sources_from_items', get_sources)
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(RERANKING_FUNCTION=None)))

    async def emit(event):
        pass

    files = [dict(FILE), {'type': 'collection', 'id': 'kb'}]
    body = {'model': 'm', 'messages': [{'role': 'user', 'content': 'q'}], 'metadata': {'files': files}}
    extra = {'__event_emitter__': emit, '__model__': _model('full')}
    asyncio.run(middleware.chat_completion_files_handler(request, body, extra, _user('focused')))
    # The knowledge base is searched, so queries are generated; the file is still sent whole.
    assert seen.get('queries') is True
    assert seen['items'][0]['context'] == 'full'
    assert 'context' not in seen['items'][1]
