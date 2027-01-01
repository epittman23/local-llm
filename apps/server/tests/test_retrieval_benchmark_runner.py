"""A retrieval benchmark runs the app's own indexing and search, strictly, and names what it ran (#1249).

The models are stand-ins that count letters. The searches run on a fresh
Postgres with pgvector (TEST_DATABASE_URL; CI provides one).
"""

import asyncio
from types import SimpleNamespace

import numpy
import pytest
from pydantic import ValidationError
from test_schema_drift import fresh_database

from local_llm.benchmarks.retrieval import runner
from local_llm.benchmarks.retrieval.dataset import Question
from local_llm.benchmarks.retrieval.setup import RetrievalSetup, SetupRefused, fingerprint, sha
from local_llm.retrieval import utils
from local_llm.retrieval.vector import async_client
from local_llm.retrieval.vector.dbs import pgvector
from local_llm.routers import retrieval

__all__ = ['fresh_database']

CONFIG = {
    **dict.fromkeys(retrieval.RETRIEVAL_CONFIG_KEYS, ''),
    'RAG_EMBEDDING_ENGINE': '',
    'RAG_EMBEDDING_MODEL': 'stand-in',
    'RAG_EMBEDDING_BATCH_SIZE': 8,
    'ENABLE_ASYNC_EMBEDDING': True,
    'RAG_EMBEDDING_CONCURRENT_REQUESTS': 0,
    'RAG_RERANKING_ENGINE': '',
    'RAG_RERANKING_MODEL': '',
    'RAG_RERANKING_BATCH_SIZE': 8,
    'TEXT_SPLITTER': '',
    'ENABLE_MARKDOWN_HEADER_TEXT_SPLITTER': True,
    'CHUNK_SIZE': 1000,
    'CHUNK_OVERLAP': 100,
    'CHUNK_MIN_SIZE_TARGET': 0,
    'ENABLE_RAG_HYBRID_SEARCH': True,
    'HYBRID_BM25_WEIGHT': 0.5,
    'ENABLE_RAG_HYBRID_SEARCH_ENRICHED_TEXTS': False,
    'TOP_K': 5,
    'TOP_K_RERANKER': 3,
    'RELEVANCE_THRESHOLD': 0.0,
}
WORDS = ('apple', 'badge', 'cedar', 'fudge', 'juice', 'knack', 'mummy', 'pizza', 'queue', 'vivid')
QUESTION = Question(
    dataset='scifact',
    revision='r',
    seed=0,
    documents={f'd{i}': ' '.join([word] * 5) for i, word in enumerate(WORDS)},
    queries={f'q{i}': word for i, word in enumerate(WORDS[:4])},
    relevant={f'q{i}': frozenset({f'd{i}'}) for i in range(4)},
)


def _config(**changed):
    return SimpleNamespace(**{**CONFIG, **changed})


class _Letters:
    """An embedder whose vector is a text's letter counts."""

    def __init__(self):
        self.prompts = []

    def encode(self, text, batch_size=1, prompt=None):
        self.prompts.append(prompt)
        many = text if isinstance(text, list) else [text]
        rows = numpy.array([[t.count(chr(97 + i)) for i in range(26)] for t in many], dtype=float)
        return rows if isinstance(text, list) else rows[0]


class _BrokenReranker:
    def predict(self, pairs, **kwargs):
        raise RuntimeError('out of memory')


async def _quiet(event):
    pass


def test_an_empty_setup_is_the_app_as_configured_and_a_change_is_another_setup():
    base = RetrievalSetup().filled(_config())
    assert (base.embedding_model, base.top_k, base.hybrid, base.depth()) == ('stand-in', 5, True, 3)
    first = fingerprint(base, embedding_dtype='float32', reranking_dtype=None)
    other = RetrievalSetup(keyword_weight=0.2).filled(_config())
    assert sha(first) != sha(fingerprint(other, embedding_dtype='float32', reranking_dtype=None))
    assert sha(first) != sha(fingerprint(base, embedding_dtype='bfloat16', reranking_dtype=None))
    # Both can be asked of the same index; another chunk size cannot.
    assert base.index_key() == other.index_key()
    assert base.index_key() != RetrievalSetup(chunk_size=300).filled(_config()).index_key()


def test_a_label_or_a_setting_the_search_does_not_use_makes_no_new_setup():
    def of(**fields):
        setup = RetrievalSetup(hybrid=False, **fields).filled(_config())
        assert setup.depth() == 5
        return sha(fingerprint(setup, embedding_dtype='float32', reranking_dtype=None))

    assert of() == of(label='mine') == of(keyword_weight=0.9) == of(reranking_model='x/y', top_k_reranker=1)


def test_the_fingerprint_holds_the_prefix_actually_sent():
    setup = RetrievalSetup(embedding_model='Qwen/Qwen3-Embedding-0.6B').filled(_config())
    assert fingerprint(setup, embedding_dtype='float32', reranking_dtype=None)['query_prefix'].startswith('Instruct:')


def test_what_a_token_splitter_counts_with_is_part_of_the_setup():
    def of(encoding, splitter):
        config = _config(TEXT_SPLITTER=splitter, TIKTOKEN_ENCODING_NAME=encoding)
        setup = RetrievalSetup().filled(config)
        setup.apply(config)
        assert config.TIKTOKEN_ENCODING_NAME == encoding
        return setup.index_key(), sha(fingerprint(setup, embedding_dtype='float32', reranking_dtype=None))

    one, other = of('cl100k_base', 'token'), of('o200k_base', 'token')
    assert one[0] != other[0] and one[1] != other[1]
    assert of('cl100k_base', '') == of('o200k_base', '')


def test_a_minimum_chunk_size_counts_only_with_the_splitter_that_uses_it():
    def key(size, markdown):
        setup = RetrievalSetup(chunk_min_size_target=size, markdown_headers=markdown)
        return setup.filled(_config()).index_key()

    assert key(0, False) == key(200, False)
    assert key(0, True) != key(200, True)


def test_a_setup_made_invalid_by_the_apps_own_settings_is_refused_with_the_reason():
    with pytest.raises(SetupRefused, match='chunk_overlap must be smaller'):
        RetrievalSetup(chunk_size=80).filled(_config())


def test_a_reranking_service_matters_only_to_a_setup_that_reranks():
    external = {'RAG_RERANKING_ENGINE': 'external', 'RAG_RERANKING_MODEL': 'served'}
    assert RetrievalSetup(hybrid=False).filled(_config(**external)).hybrid is False
    with pytest.raises(SetupRefused, match='external'):
        RetrievalSetup(hybrid=True).filled(_config(**external, ENABLE_RAG_HYBRID_SEARCH=False))


def test_a_service_engine_is_refused_unless_a_local_model_is_named():
    with pytest.raises(SetupRefused, match='openai'):
        RetrievalSetup().filled(_config(RAG_EMBEDDING_ENGINE='openai'))
    with pytest.raises(SetupRefused, match='external'):
        RetrievalSetup().filled(_config(RAG_RERANKING_ENGINE='external'))
    named = RetrievalSetup(embedding_model='a/b').filled(_config(RAG_EMBEDDING_ENGINE='openai'))
    applied = _config(RAG_EMBEDDING_ENGINE='openai')
    named.apply(applied)
    assert applied.RAG_EMBEDDING_ENGINE == ''
    with pytest.raises(ValidationError):
        RetrievalSetup(chunk_size=100, chunk_overlap=100)


def test_a_model_that_was_not_downloaded_or_is_too_long_is_refused(monkeypatch):
    setup = RetrievalSetup(embedding_model='nobody/never-downloaded').filled(_config())
    with pytest.raises(SetupRefused, match='model-downloads'):
        asyncio.run(runner.load_embedder(setup))
    long = SimpleNamespace(encode=lambda text: [0.0] * (pgvector.VECTOR_LENGTH + 1))
    monkeypatch.setattr(runner, 'check_on_disk', lambda model: None)
    monkeypatch.setattr(retrieval, 'get_ef', lambda *a: long)
    with pytest.raises(SetupRefused, match='cut off'):
        asyncio.run(runner.load_embedder(setup))


def test_a_chat_embedding_longer_than_the_column_is_logged(caplog):
    client = pgvector.PgvectorClient.__new__(pgvector.PgvectorClient)
    assert len(client.adjust_vector_length([1.0] * (pgvector.VECTOR_LENGTH + 5))) == pgvector.VECTOR_LENGTH
    assert 'cut off' in caplog.text


def test_only_an_admin_reaches_a_benchmarks_collection(monkeypatch):
    monkeypatch.setattr(utils, 'ENABLE_RETRIEVAL_UNSCOPED_COLLECTIONS', True, raising=False)
    name = f'{utils.BENCHMARK_COLLECTION_PREFIX}x'
    for role, allowed in (('user', set()), ('admin', {name})):
        user = SimpleNamespace(id='u', role=role)
        assert asyncio.run(utils.filter_accessible_collections({name}, user)) == allowed


@pytest.fixture
def store(fresh_database, monkeypatch):
    monkeypatch.setattr(pgvector, 'PGVECTOR_DB_URL', fresh_database)
    monkeypatch.setattr(pgvector, 'PGVECTOR_PGCRYPTO', False)
    monkeypatch.setattr(pgvector, 'PGVECTOR_CREATE_EXTENSION', True)
    client = pgvector.PgvectorClient()
    for module in (utils, retrieval):
        monkeypatch.setattr(module, 'VECTOR_DB_CLIENT', client)
    wrapped = async_client.AsyncVectorDBClient(client)
    monkeypatch.setattr(utils, 'ASYNC_VECTOR_DB_CLIENT', wrapped)
    monkeypatch.setattr(async_client, 'ASYNC_VECTOR_DB_CLIENT', wrapped)
    try:
        yield client
    finally:
        engine = client.session.get_bind()
        client.session.remove()
        engine.dispose()


def _run(setup, *, reranker=None, should_stop=lambda: False, before_asking=lambda: None, embedder=None):
    async def go():
        config, name = _config(), 'benchmark-retrieval-t'
        filled, model = setup.filled(config), embedder or _Letters()
        index = await runner.build_index(QUESTION, filled, model, config, name, _quiet, lambda: False)
        before_asking()
        answers = await runner.ask_all(QUESTION, filled, model, reranker, config, name, _quiet, should_stop)
        assert vars(config) == CONFIG
        return index, answers

    return asyncio.run(go())


@pytest.mark.parametrize('hybrid', [True, False])
def test_every_query_finds_its_document_first_on_postgres(store, hybrid):
    index, answers = _run(RetrievalSetup(hybrid=hybrid))
    assert index.chunks == len(WORDS)
    assert [a.query_id for a in answers] == list(QUESTION.queries)
    assert [a.documents[0] for a in answers] == ['d0', 'd1', 'd2', 'd3']
    assert all(a.scores['recall_at_1'] == 1 and a.seconds > 0 for a in answers)
    assert {a.scores['recall_at_5'] for a in answers} == ({None} if hybrid else {1.0})
    asyncio.run(runner.drop('benchmark-retrieval-t'))
    assert not store.has_collection('benchmark-retrieval-t')


@pytest.mark.parametrize('hybrid', [True, False])
def test_queries_alone_get_the_prefix_the_fingerprint_records_on_postgres(store, hybrid):
    setup = RetrievalSetup(embedding_model='Qwen/Qwen3-Embedding-0.6B', hybrid=hybrid)
    recorded = fingerprint(setup.filled(_config()), embedding_dtype='float32', reranking_dtype=None)['query_prefix']
    model, indexing = _Letters(), []
    _run(setup, embedder=model, before_asking=lambda: indexing.extend(model.prompts))
    assert set(indexing) == {None}
    asked = model.prompts[len(indexing) :]
    # Without a reranker a hybrid search embeds its candidates too, as documents: those get none.
    assert set(asked) == ({recorded, None} if hybrid else {recorded})
    assert asked.count(recorded) >= len(QUESTION.queries)


def test_a_reranker_that_fails_stops_the_run_where_a_chat_works_around_it_on_postgres(store):
    with pytest.raises(RuntimeError, match='out of memory'):
        _run(RetrievalSetup(reranking_model='x/y'), reranker=_BrokenReranker())


@pytest.mark.parametrize('hybrid', [True, False])
def test_a_vector_search_that_fails_stops_the_run_on_postgres(store, monkeypatch, hybrid):
    def broken(vector):
        raise RuntimeError('no vectors today')

    def break_it():
        monkeypatch.setattr(store, 'adjust_vector_length', broken)

    with pytest.raises(RuntimeError, match='no vectors today'):
        _run(RetrievalSetup(hybrid=hybrid), before_asking=break_it)


def test_a_read_that_fails_stops_an_enriched_search_on_postgres(store, monkeypatch):
    def break_it():
        # `get` reads through the session and answers None when that raises, as it does for a chat.
        monkeypatch.setattr(type(store.session()), 'query', lambda *a: (_ for _ in ()).throw(RuntimeError('lost')))

    with pytest.raises(RuntimeError, match='lost'):
        _run(RetrievalSetup(enriched_texts=True), before_asking=break_it)


def test_an_enriched_search_finds_its_documents_on_postgres(store):
    _, answers = _run(RetrievalSetup(enriched_texts=True))
    assert [a.documents[0] for a in answers] == ['d0', 'd1', 'd2', 'd3']


def test_a_cancelled_run_stops_between_queries_on_postgres(store):
    with pytest.raises(runner.Stopped):
        _run(RetrievalSetup(), should_stop=lambda: True)
