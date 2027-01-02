"""An embedding model served beside the chat model, and the retrieval benchmark embedding with it (#1250).

`llama-server` is a stand-in program (embedding_server_stand_in.py) that
really runs, listens and is stopped. The searches need TEST_DATABASE_URL.
"""

import asyncio
import json
import socket
import sys
import time
from pathlib import Path

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from test_embedding_profiles import EMBEDDER
from test_retrieval_benchmark_job import _done, _job, _migrated, app_database
from test_retrieval_benchmark_runner import QUESTION, _config, _quiet, fresh_database, store

from local_llm.benchmarks.retrieval import dataset, runner
from local_llm.benchmarks.retrieval.setup import RetrievalSetup, ServedEmbedder, SetupRefused, fingerprint, sha
from local_llm.benchmarks.serving.launcher import ServeProcess
from local_llm.models.benchmarks.profiles import (
    BenchmarkProfileEntry,
    BenchmarkProfileModel,
    BenchmarkProfiles,
    BenchmarkProfileVersionModel,
)
from local_llm.retrieval.prefixes import QWEN3_QUERY_PREFIX
from local_llm.routers import benchmarks
from local_llm.routers.benchmarks import embedder, prescreen, retrieval, serve, tests, tune
from local_llm.utils.auth import get_admin_user, get_current_user

__all__ = ['_migrated', 'app_database', 'fresh_database', 'store']

ALIAS = EMBEDDER['alias']


@pytest.fixture
def sent(tmp_path, monkeypatch):
    """A stand-in llama-server to start, on a free port. Returns what it was sent so far."""
    program = tmp_path / 'bin' / 'llama-server'
    program.parent.mkdir()
    stand_in = Path(__file__).with_name('embedding_server_stand_in.py')
    program.write_text(f'#!/bin/sh\nexec {sys.executable} {stand_in} "$@"\n')
    program.chmod(0o755)
    weights = tmp_path / 'qwen3-embedding-0.6b' / 'Qwen3-Embedding-0.6B-Q8_0.gguf'
    weights.parent.mkdir()
    weights.touch()
    with socket.socket() as free:
        free.bind(('127.0.0.1', 0))
        port = free.getsockname()[1]
    log = tmp_path / 'requests.jsonl'
    for name, value in {
        'LLAMA_BIN': program.parent,
        'LLAMA_MODELS': tmp_path,
        'STAND_IN_LOG': log,
        # The chat model's own, which must not reach this one.
        'LLAMA_HOST': '0.0.0.0',
        'LLAMA_PORT': '1',
    }.items():
        monkeypatch.setenv(name, str(value))
    monkeypatch.setattr(embedder, 'LLLM_EMBED_PORT', port)
    monkeypatch.setattr(embedder, 'RECORD', tmp_path / 'embedder.json')
    monkeypatch.setattr(embedder, '_job', None)
    monkeypatch.setattr(embedder, '_reader', None)
    monkeypatch.setattr(embedder, '_lock', asyncio.Lock())

    async def get_by_name(name, *, kind='chat', db=None):
        if (name, kind) != ('e', 'embedding'):
            return None
        return BenchmarkProfileEntry(
            profile=BenchmarkProfileModel(
                profile_id=1, name='e', display_name='E', is_default=False, kind=kind, created_at=0
            ),
            version=BenchmarkProfileVersionModel(version_id=1, profile_id=1, version=1, created_at=0, **EMBEDDER),
        )

    monkeypatch.setattr(BenchmarkProfiles, 'get_by_name', get_by_name)
    yield lambda: [json.loads(line) for line in log.read_text().splitlines()] if log.exists() else []
    left = ServeProcess.adopt(tmp_path / 'embedder.json')
    if left is not None:
        asyncio.run(left.stop())


@pytest.fixture
def client(sent):
    app = FastAPI()
    app.include_router(benchmarks.router)
    app.dependency_overrides[get_admin_user] = lambda: None
    with TestClient(app) as client:
        yield client


def _ready(client) -> dict:
    for _ in range(100):
        status = client.get('/embedder/status').json()
        if status['ready'] and status['log']:  # the log is read every 0.2 s
            return status
        time.sleep(0.1)
    raise AssertionError(f'never ready: {status}')


def test_it_is_served_on_loopback_beside_the_chat_model_and_stopped(client):
    assert client.get('/embedder/status').json()['running'] is False
    assert client.post('/embedder/start', json={'profile': 'e'}).json() == {'started': True}
    status = _ready(client)
    assert (status['profile'], status['model'], status['port']) == ('e', ALIAS, embedder.LLLM_EMBED_PORT)
    assert '--host 127.0.0.1' in status['log'][0] and '--embedding --pooling last' in status['log'][0]
    assert client.post('/embedder/start', json={'profile': 'e'}).status_code == 409
    assert serve.served() is None and benchmarks.served() is None
    assert client.post('/embedder/stop').json() == {'stopped': True}
    assert client.get('/embedder/status').json()['running'] is False
    assert client.post('/embedder/stop').status_code == 404
    assert not embedder.RECORD.exists()


def test_only_an_embedding_profile_is_served_and_never_on_a_taken_port(client):
    assert client.post('/embedder/start', json={'profile': 'ling3'}).status_code == 404
    with socket.socket() as taken:
        taken.bind(('127.0.0.1', embedder.LLLM_EMBED_PORT))
        taken.listen()
        refused = client.post('/embedder/start', json={'profile': 'e'})
    assert refused.status_code == 409 and 'LLLM_EMBED_PORT' in refused.json()['detail']


@pytest.mark.parametrize(
    ('module', 'name'), [(retrieval, 'running'), (tests, 'active'), (tune, 'running'), (prescreen, 'running')]
)
def test_it_does_not_start_during_a_job(client, monkeypatch, module, name):
    monkeypatch.setattr(module, name, lambda: True)
    assert client.post('/embedder/start', json={'profile': 'e'}).status_code == 409


def test_a_retrieval_job_holds_it_and_waits_for_it(client, monkeypatch):
    client.post('/embedder/start', json={'profile': 'e'})
    with monkeypatch.context() as during:
        during.setattr(retrieval, 'running', lambda: True)
        assert client.post('/embedder/stop').status_code == 409
    monkeypatch.setattr(embedder, 'busy', lambda: True)
    refused = client.post('/retrieval/start', json={})
    assert refused.status_code == 409 and 'embedding model' in refused.json()['detail']


def test_a_server_that_ends_by_itself_is_gone_and_its_last_words_are_kept(client):
    client.post('/embedder/start', json={'profile': 'e'})
    _ready(client)
    job = embedder._job
    assert job is not None
    job.interrupt()
    for _ in range(100):
        status = client.get('/embedder/status').json()
        if not status['running'] and not embedder.RECORD.exists():
            break
        time.sleep(0.1)
    assert status['running'] is False and 'stand-in started' in status['log'][0]
    assert status['ended'] is True  # nobody asked it to stop
    assert not embedder.RECORD.exists()


def test_one_that_was_stopped_did_not_end_on_its_own(client):
    assert client.get('/embedder/status').json()['ended'] is False
    client.post('/embedder/start', json={'profile': 'e'})
    _ready(client)
    assert client.get('/embedder/status').json()['ended'] is False
    client.post('/embedder/stop')
    status = client.get('/embedder/status').json()
    assert (status['running'], status['ended']) == (False, False)


def test_one_that_cannot_load_says_why(client, monkeypatch):
    monkeypatch.setenv('STAND_IN_FAILS_TO_LOAD', '1')
    client.post('/embedder/start', json={'profile': 'e'})
    for _ in range(100):
        status = client.get('/embedder/status').json()
        if not status['running'] and status['log']:
            break
        time.sleep(0.1)
    assert status['running'] is False and 'could not load' in status['log'][-1]


def test_no_job_starts_while_it_is_being_started(monkeypatch):
    monkeypatch.setattr(embedder, 'busy', lambda: True)
    for refuse in (tests._refuse_during_a_switch, tune._refuse_alongside_other_jobs):
        with pytest.raises(HTTPException, match='embedding model'):
            refuse()
    assert 'embedding model' in str(asyncio.run(prescreen._gpu_busy()))


def test_the_next_backend_takes_it_back_and_a_full_shutdown_stops_it(sent, monkeypatch):
    async def go():
        await embedder.start_embedder(embedder.EmbedderStartForm(profile='e'))
        before = embedder.served()
        embedder._reader.cancel()
        monkeypatch.setattr(embedder, '_job', None)
        await embedder.startup()
        after = embedder.served()
        await benchmarks.shutdown(keep_served=True)
        kept = embedder.served()
        await benchmarks.shutdown()
        return before, after, kept, embedder.served()

    before, after, kept, stopped = asyncio.run(go())
    assert before == after == kept is not None and stopped is None


def test_only_admins_reach_it(sent):
    app = FastAPI()
    app.include_router(benchmarks.router)
    app.dependency_overrides[get_current_user] = lambda: type('User', (), {'id': 'u', 'role': 'user'})()
    client = TestClient(app)
    assert client.get('/embedder/status').status_code == 401
    assert client.post('/embedder/start', json={'profile': 'e'}).status_code == 401
    assert client.post('/embedder/stop').status_code == 401


# The retrieval benchmark, embedding with it.

SERVED = ServedEmbedder(profile='e', alias=ALIAS, config_id='abcd1234', url='http://127.0.0.1:1/v1')
#: What the owner may have stored for chats: a paid service and its key.
PAID = {
    'RAG_EMBEDDING_ENGINE': 'openai',
    'RAG_OPENAI_API_BASE_URL': 'https://paid.example/v1',
    'RAG_OPENAI_API_KEY': 'sk-stored',
}


def test_a_served_setup_is_named_by_the_configuration_served():
    setup = RetrievalSetup(embedding_server='e').filled(_config(**PAID), SERVED)
    assert setup.embedding_model == ALIAS
    other = ServedEmbedder(profile='e', alias=ALIAS, config_id='ffff0000', url=SERVED.url)
    changed = RetrievalSetup(embedding_server='e').filled(_config(**PAID), other)
    assert setup.index_key() != changed.index_key()
    prints = [fingerprint(s, embedding_dtype='served', reranking_dtype=None) for s in (setup, changed)]
    assert sha(prints[0]) != sha(prints[1])
    assert prints[0]['query_prefix'] == QWEN3_QUERY_PREFIX


def test_a_setup_without_a_server_keeps_the_fingerprint_it_had():
    setup = RetrievalSetup().filled(_config())
    # Computed by the code from before a setup could name a server (03cdd4c1).
    assert sha(fingerprint(setup, embedding_dtype='float32', reranking_dtype=None)) == '4210aa4b23a38245'


@pytest.mark.parametrize(
    ('fields', 'served', 'why'),
    [
        ({}, None, 'not being served'),
        ({}, ServedEmbedder('f', ALIAS, 'x', 'u'), 'not being served'),
        ({'embedding_model': 'BAAI/bge-m3'}, SERVED, 'leave those fields out'),
        ({'embedding_format': 'float32'}, SERVED, 'leave those fields out'),
        ({'text_splitter': 'token_transformers', 'tokenizer': ''}, SERVED, 'name a tokenizer'),
    ],
)
def test_a_served_setup_that_cannot_be_measured_is_refused(fields, served, why):
    with pytest.raises(SetupRefused, match=why):
        RetrievalSetup(embedding_server='e', **fields).filled(_config(), served)


def test_a_prefix_field_the_server_would_ignore_is_refused(monkeypatch):
    monkeypatch.setattr('local_llm.config.RAG_EMBEDDING_PREFIX_FIELD_NAME', 'prefix')
    with pytest.raises(SetupRefused, match='RAG_EMBEDDING_PREFIX_FIELD_NAME'):
        RetrievalSetup(embedding_server='e').filled(_config(), SERVED)


def test_a_server_that_does_not_answer_is_refused():
    with pytest.raises(SetupRefused, match='does not answer'):
        asyncio.run(runner.check_served(SERVED))


def _measure(hybrid: bool):
    """Start the server, index and ask through it, as a job does."""

    async def go():
        await embedder.start_embedder(embedder.EmbedderStartForm(profile='e'))
        served = embedder.served()
        assert served is not None
        for _ in range(100):
            if await serve._port_answers(embedder.LLLM_EMBED_PORT):
                break
            await asyncio.sleep(0.1)
        config, name = _config(**PAID), 'benchmark-retrieval-served'
        setup = RetrievalSetup(embedding_server='e', hybrid=hybrid).filled(config, served)
        await runner.check_served(served)
        model, _ = await runner.load_embedder(setup)
        try:
            await runner.build_index(QUESTION, setup, model, config, name, _quiet, lambda: False)
            return await runner.ask_all(QUESTION, setup, model, None, config, name, _quiet, lambda: False)
        finally:
            await runner.drop(name)
            await embedder.shutdown()

    return asyncio.run(go())


@pytest.mark.parametrize('hybrid', [True, False])
def test_everything_is_embedded_by_the_server_and_only_queries_get_the_instruction_on_postgres(store, sent, hybrid):
    answers = _measure(hybrid)
    assert [answer.documents[0] for answer in answers] == ['d0', 'd1', 'd2', 'd3']
    requests = sent()
    assert {request['model'] for request in requests} == {ALIAS}
    assert not any('sk-stored' in (request['authorization'] or '') for request in requests)
    texts = [text for request in requests for text in request['input']]
    asked = {text for text in texts if text.startswith(QWEN3_QUERY_PREFIX)}
    assert asked >= {QWEN3_QUERY_PREFIX + query for query in QUESTION.queries.values()}
    assert set(texts) >= set(QUESTION.documents.values())
    assert not asked & {QWEN3_QUERY_PREFIX + text for text in QUESTION.documents.values()}


def test_a_job_records_which_server_and_build_answered_on_postgres(app_database, store, sent, monkeypatch):
    data = dataset.Dataset(QUESTION.documents, QUESTION.queries, QUESTION.relevant)
    monkeypatch.setattr(dataset, 'read', lambda name: data)

    async def go():
        await embedder.start_embedder(embedder.EmbedderStartForm(profile='e'))
        served = embedder.served()
        assert served is not None
        while not await serve._port_answers(embedder.LLLM_EMBED_PORT):
            await asyncio.sleep(0.1)
        try:
            return served, await _done(_job(RetrievalSetup(embedding_server='e'), embedder=served))
        finally:
            await embedder.shutdown()

    served, [run] = asyncio.run(go())
    assert run.status == 'done'
    assert run.setup['embedding_server'] == served.config_id
    assert run.environment['embedding_server_build'] == 'b1-stand-in'


@pytest.mark.parametrize('hybrid', [True, False])
def test_a_server_that_dies_during_the_queries_ends_the_run_on_postgres(store, sent, monkeypatch, hybrid):
    # The size check, a batch for the documents (8 a request, 4 documents a batch) and the first two queries.
    monkeypatch.setenv('STAND_IN_FAILS_AFTER', '6')
    with pytest.raises(Exception, match=r'(?i)connect|disconnect'):
        _measure(hybrid)
    assert any(text.startswith(QWEN3_QUERY_PREFIX) for request in sent() for text in request['input'])
