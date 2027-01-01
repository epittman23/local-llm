"""The retrieval benchmark's job and API: what is recorded, shared, refused, stopped and cleaned up (#1249).

The models are the letter counters of test_retrieval_benchmark_runner; the
rows go to the test process's database, the vectors to a fresh Postgres.
"""

import asyncio
import os
from types import SimpleNamespace

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from sqlalchemy import delete
from test_retrieval_benchmark_runner import QUESTION, _config, _Letters, fresh_database, store

from local_llm.benchmarks.retrieval import dataset, job, metrics, runner
from local_llm.benchmarks.retrieval.setup import RetrievalSetup, SetupRefused
from local_llm.config import run_migrations
from local_llm.internal.db import get_async_db_context
from local_llm.models.benchmarks.retrieval import BenchmarkRetrievalAnswer, BenchmarkRetrievalRun, BenchmarkRetrievals
from local_llm.routers import benchmarks
from local_llm.routers import retrieval as app_retrieval
from local_llm.routers.benchmarks import prescreen, retrieval, serve, tests, tune
from local_llm.utils.auth import get_admin_user, get_current_user

__all__ = ['fresh_database', 'store']


@pytest.fixture(autouse=True, scope='module')
def _migrated():
    run_migrations()


@pytest.fixture
def app_database():
    async def clear():
        async with get_async_db_context() as db:
            await db.execute(delete(BenchmarkRetrievalAnswer))
            await db.execute(delete(BenchmarkRetrievalRun))
            await db.commit()

    asyncio.run(clear())


@pytest.fixture
def stand_ins(monkeypatch):
    """A downloaded dataset and two loadable models, and a count of the indexes built."""
    built = []
    build = runner.build_index

    async def embedder(setup):
        return _Letters(), 'float32'

    async def reranker(setup):
        if setup.reranking_model == 'broken/model':
            raise RuntimeError('it does not load')
        return None, None

    async def counted(question, setup, model, config, collection, *rest):
        built.append(collection)
        return await build(question, setup, model, config, collection, *rest)

    data = dataset.Dataset(QUESTION.documents, QUESTION.queries, QUESTION.relevant)
    monkeypatch.setattr(dataset, 'read', lambda name: data)
    monkeypatch.setattr(runner, 'check_on_disk', lambda model: None)
    monkeypatch.setattr(runner, 'load_embedder', embedder)
    monkeypatch.setattr(runner, 'load_reranker', reranker)
    monkeypatch.setattr(runner, 'build_index', counted)
    return built


def _job(*setups, **changed):
    fields = {'name': 'scifact', 'queries': None, 'documents': None, 'seed': 0, 'config': _config(), **changed}
    return job.RetrievalJob(setups=list(setups), **fields)


async def _done(work):
    await work.prepare()
    await work.run()
    return await BenchmarkRetrievals.runs()


def test_setups_that_share_an_index_build_it_once_and_it_is_dropped_on_postgres(app_database, store, stand_ins):
    work = _job(
        RetrievalSetup(label='both'),
        RetrievalSetup(label='small chunks', chunk_size=60, chunk_overlap=0),
        RetrievalSetup(label='meaning only', hybrid=False),
    )

    async def go():
        rows = {row.label: row for row in await _done(work)}
        return rows, await BenchmarkRetrievals.answers(rows['both'].run_id)

    rows, answers = asyncio.run(go())
    assert work.failures == [] and work.finished == 3
    assert {row.status for row in rows.values()} == {'done'}
    assert len(stand_ins) == 2
    assert rows['both'].collection == rows['meaning only'].collection != rows['small chunks'].collection
    assert not any(store.has_collection(name) for name in stand_ins)
    assert len({row.question_sha for row in rows.values()}) == 1
    assert len({row.setup_sha for row in rows.values()}) == 3
    both = rows['both']
    assert both.scores['recall_at_1'] == 1 and both.scores['recall_at_10'] is None and both.depth == 3
    assert both.chunks == len(QUESTION.documents) and both.query_ms_p95 >= both.query_ms_median > 0
    assert both.pid == os.getpid() and both.environment['torch']
    assert {a.query_id: a.documents[0] for a in answers} == {f'q{i}': f'd{i}' for i in range(4)}


def test_a_setup_that_fails_is_recorded_and_the_next_goes_on_on_postgres(app_database, store, stand_ins, monkeypatch):
    ask = runner.ask_all

    async def sometimes(question, setup, *rest):
        if setup.label == 'bad':
            raise RuntimeError('out of memory')
        return await ask(question, setup, *rest)

    monkeypatch.setattr(runner, 'ask_all', sometimes)
    work = _job(
        RetrievalSetup(label='unloadable', reranking_model='broken/model'),
        RetrievalSetup(label='bad', top_k=4),
        RetrievalSetup(label='good'),
    )
    rows = {row.label: row for row in asyncio.run(_done(work))}
    assert (rows['bad'].status, rows['bad'].status_reason) == ('failed', 'out of memory')
    assert [f['label'] for f in work.failures][:2] == ['unloadable', 'bad']
    assert rows['good'].status == 'done'
    assert not any(store.has_collection(name) for name in stand_ins)


def test_an_index_that_fails_fails_every_setup_that_shares_it_on_postgres(app_database, store, stand_ins, monkeypatch):
    build = runner.build_index

    async def sometimes(question, setup, *rest):
        if setup.chunk_size == 1000:
            raise RuntimeError('disk full')
        return await build(question, setup, *rest)

    monkeypatch.setattr(runner, 'build_index', sometimes)
    work = _job(
        RetrievalSetup(label='one'),
        RetrievalSetup(label='two', top_k=4),
        RetrievalSetup(label='other', chunk_size=60, chunk_overlap=0),
    )
    rows = {row.label: row.status for row in asyncio.run(_done(work))}
    assert rows == {'one': 'failed', 'other': 'done'}
    assert [f['label'] for f in work.failures] == ['one', 'two']
    assert all('disk full' in f['reason'] for f in work.failures)


def test_a_cancelled_job_records_it_and_leaves_no_collection_on_postgres(app_database, store, stand_ins, monkeypatch):
    work = _job(RetrievalSetup(label='first'), RetrievalSetup(label='second', top_k=4))
    ask = runner.ask_all

    async def stopped_midway(*args):
        work.stop = True
        return await ask(*args)

    monkeypatch.setattr(runner, 'ask_all', stopped_midway)
    rows = asyncio.run(_done(work))
    assert [(row.label, row.status) for row in rows] == [('first', 'cancelled')]
    assert work.failures == []
    assert not any(store.has_collection(name) for name in stand_ins)


def test_startup_closes_dead_runs_and_drops_every_collection_left_behind_on_postgres(app_database, store, monkeypatch):
    from local_llm.benchmarks.prescreen import sweep

    common = {'setup': {}, 'setup_sha': 's', 'question': {}, 'question_sha': 'q', 'depth': 3, 'batch_id': 'b'}
    live = os.getpid() + 1
    monkeypatch.setattr(sweep, '_still_the_backend', lambda pid, since: pid == live)

    async def go():
        for run_id, pid in (('dead', 2**22 + 1), ('reused', os.getpid()), ('live', live), ('unrecorded', None)):
            name = f'benchmark-retrieval-{run_id}'
            item = {'id': run_id, 'text': 't', 'vector': [1.0, 0.0], 'metadata': {}}
            await asyncio.to_thread(store.insert, name, [item])
            if pid:
                await BenchmarkRetrievals.open(run_id=run_id, pid=pid, collection=name, **common)
        await asyncio.to_thread(store.insert, 'file-someones', [{**item, 'id': 'kept'}])
        closed = await job.close_stale()
        return closed, {row.run_id: row.status for row in await BenchmarkRetrievals.runs()}

    assert asyncio.run(go()) == (2, {'dead': 'stale', 'reused': 'stale', 'live': 'running'})
    assert store.collections_starting('benchmark-retrieval-') == ['benchmark-retrieval-live']
    assert store.has_collection('file-someones')


def test_a_collection_that_will_not_drop_does_not_end_the_batch_on_postgres(
    app_database, store, stand_ins, monkeypatch
):
    async def stuck(collection):
        raise RuntimeError('the database went away')

    monkeypatch.setattr(runner, 'drop', stuck)
    work = _job(RetrievalSetup(label='one'), RetrievalSetup(label='two', chunk_size=60, chunk_overlap=0))
    assert {row.status for row in asyncio.run(_done(work))} == {'done'}
    assert work.finished == 2


def test_two_setups_that_would_search_alike_are_refused(stand_ins):
    with pytest.raises(SetupRefused, match='setup 2'):
        asyncio.run(_job(RetrievalSetup(label='a'), RetrievalSetup(label='b', top_k=5)).prepare())


def test_a_paired_comparison_gives_each_scores_difference_and_interval():
    def scored(values):
        return {f'q{i}': {'recall_at_1': value, 'recall_at_10': None} for i, value in enumerate(values)}

    got = metrics.paired(scored([0, 0, 1, 1] * 10), scored([1, 0, 1, 1] * 10))
    assert got['recall_at_10'] is None
    first = got['recall_at_1']
    assert (first['mean'], first['better'], first['worse']) == (0.25, 10, 0)
    assert 0 < first['low'] < 0.25 < first['high'] < 0.5
    with pytest.raises(ValueError, match='same queries'):
        metrics.paired(scored([1]), scored([1, 0]))


@pytest.fixture
def client(monkeypatch):
    async def config():
        return _config()

    monkeypatch.setattr(app_retrieval, 'get_retrieval_config', config)
    for name, value in {'_job': None, '_task': None, '_state': None, '_starting': False}.items():
        monkeypatch.setattr(retrieval, name, value)
    app = FastAPI()
    app.include_router(retrieval.router)
    app.dependency_overrides[get_admin_user] = lambda: SimpleNamespace(id='admin', role='admin')
    with TestClient(app) as client:
        yield client


def _wait(client):
    import time

    for _ in range(200):
        if not (state := client.get('/status').json())['active']:
            return state
        time.sleep(0.05)
    raise AssertionError('the job did not end')


def test_a_run_through_the_api_on_postgres(app_database, store, stand_ins, client):
    started = client.post('/start', json={'setups': [{}, {'hybrid': False}], 'queries': None, 'documents': None})
    assert started.status_code == 200, started.text
    state = _wait(client)
    assert (state['error'], state['finished'], state['failures']) == (None, 2, [])
    rows = client.get('/runs').json()
    assert {row['batch_id'] for row in rows} == {started.json()['batch_id']}
    one, two = (row['run_id'] for row in rows)
    assert len(client.get(f'/runs/{one}').json()['answers']) == 4
    compared = client.get('/compare', params={'baseline': one, 'run_id': [two]}).json()
    assert compared['queries'] == 4 and compared['differences'][two]['recall_at_1']['mean'] == 0
    assert client.get('/runs/none').status_code == 404


def test_what_cannot_be_measured_is_refused_before_it_starts(client, monkeypatch):
    assert client.post('/start', json={'dataset': 'nope'}).status_code == 404
    monkeypatch.setattr(runner, 'check_on_disk', lambda model: None)
    monkeypatch.setattr(dataset, 'fetched', lambda *a: False)
    refused = client.post('/start', json={})
    assert refused.status_code == 400 and 'not downloaded' in refused.json()['detail']
    assert client.post('/start', json={'setups': [{'top_kk': 3}]}).status_code == 422
    assert client.post('/cancel').status_code == 404
    options = client.get('/options').json()
    assert options['datasets'][0]['id'] == 'scifact' and options['configured']['embedding_model'] == 'stand-in'


def test_options_says_that_the_configured_settings_cannot_be_measured_and_start_says_why(client, monkeypatch):
    async def external():
        return _config(RAG_EMBEDDING_ENGINE='openai')

    monkeypatch.setattr(app_retrieval, 'get_retrieval_config', external)
    options = client.get('/options').json()
    assert options['configured'] is None
    assert options['configured_refused'] == retrieval.CONFIGURED_REFUSED
    refused = client.post('/start', json={})
    assert refused.status_code == 400 and 'openai' in refused.json()['detail']


def test_a_fetch_reports_what_went_wrong(client, monkeypatch):
    def broken(name, should_stop):
        raise dataset.DatasetError('no network')

    monkeypatch.setattr(dataset, 'fetch', broken)
    assert client.post('/fetch', json={}).status_code == 200
    assert _wait(client)['error'] == 'no network'


def test_it_and_the_other_jobs_refuse_each_other(client, monkeypatch):
    for module, name in ((tests, 'active'), (tune, 'running'), (prescreen, 'running')):
        with monkeypatch.context() as patch:
            patch.setattr(module, name, lambda: True)
            assert client.post('/start', json={}).status_code == 409
            assert client.post('/fetch', json={}).status_code == 409
    monkeypatch.setattr(retrieval, 'running', lambda: True)
    assert client.post('/start', json={}).status_code == 409
    assert serve._running_jobs() == ['retrieval']
    assert asyncio.run(prescreen._gpu_busy()) == 'a retrieval job is running'
    for refuse in (lambda: tests._start('run', None), tune._refuse_alongside_other_jobs):
        with pytest.raises(HTTPException) as caught:
            refuse()
        assert caught.value.status_code == 409 and 'retrieval' in caught.value.detail


def test_serve_and_a_retrieval_job_refuse_each_other(client, monkeypatch):
    async def idle():
        return None

    monkeypatch.setattr(serve, '_job', None)
    monkeypatch.setattr(serve.recorded_run, 'active_run', idle)
    with monkeypatch.context() as patch:
        patch.setattr(retrieval, 'running', lambda: True)
        with pytest.raises(HTTPException) as caught:
            asyncio.run(serve._start_serve_locked(serve.ServeStartForm(profile='any')))
        assert caught.value.status_code == 409 and 'retrieval' in caught.value.detail
    monkeypatch.setattr(serve, '_start_lock', SimpleNamespace(locked=lambda: True))
    assert client.post('/start', json={}).status_code == 409


def test_someone_who_is_not_an_admin_is_refused_everywhere(monkeypatch):
    app = FastAPI()
    app.include_router(retrieval.router)
    app.dependency_overrides[get_current_user] = lambda: SimpleNamespace(id='u', role='user')
    with TestClient(app) as anyone:
        for route in retrieval.router.routes:
            path = route.path.replace('{run_id}', 'x')
            for method in route.methods:
                assert anyone.request(method, path, json={}).status_code == 401, (method, path)


def test_a_switch_during_the_checks_stops_the_run_before_it_starts(client, monkeypatch):
    async def go():
        checking, go_on = asyncio.Event(), asyncio.Event()

        async def prepare(self):
            checking.set()
            await go_on.wait()

        monkeypatch.setattr(job.RetrievalJob, 'prepare', prepare)
        start = asyncio.create_task(retrieval.start_run(retrieval.RetrievalStartForm(), user=None))
        await checking.wait()
        stop = asyncio.create_task(retrieval.stop_job())
        await asyncio.sleep(0)
        assert retrieval.running() and not stop.done()
        go_on.set()
        await stop
        with pytest.raises(HTTPException) as caught:
            await start
        return caught.value.status_code, retrieval.running(), retrieval._task

    assert asyncio.run(go()) == (409, False, None)


@pytest.mark.parametrize('stop', [benchmarks.stop_in_process_jobs, benchmarks.shutdown])
def test_a_backend_shutdown_waits_for_the_job_to_clean_up(client, monkeypatch, stop):
    async def go():
        ended = []

        async def work():
            while not retrieval._stop_fetch:
                await asyncio.sleep(0.01)
            ended.append(True)

        monkeypatch.setattr(retrieval, '_stop_fetch', False)
        retrieval._spawn({'job': 'fetch'}, work)
        await stop()
        return ended, retrieval.running()

    assert asyncio.run(go()) == ([True], False)
