"""The Tests page's dataset actions: fetch, selfcheck and one item (#141).

Against the real router and grader, a temporary datasets directory, and a
test-only adapter directory whose two fetched benchmarks use a fake fetcher in
place of the network. Selfcheck grades the fake items' reference solutions for
real. The shipped benchmarks are vendored, which the last tests check through
the same routes.

Run from apps/server:

    python -m pytest tests/test_tests_router_actions.py
"""

from __future__ import annotations

import asyncio
import json
import threading
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from local_llm.benchmarks.evaluation import adapters, datasets, grading, harness, runner
from local_llm.benchmarks.evaluation.datasets import DatasetError
from local_llm.benchmarks.evaluation.suites import build_suite, load_suite
from local_llm.routers.benchmarks import tests as tests_router
from local_llm.routers.benchmarks import tune as tune_router
from local_llm.utils.auth import get_admin_user

ADMIN = SimpleNamespace(id='admin-1', email='admin@example.com', role='admin')

# Shaped like DS-1000's rows, whose tests are separate from the reference:
# item 2's reference fails its own test, so a correct answer to it still passes.
SAMPLE_ROWS = [
    {
        'metadata': {'problem_id': 1},
        'prompt': 'Add a and b.',
        'reference_code': 'result = a + b',
        'code_context': (
            'def test_execution(solution):\n'
            '    env = {"a": 1, "b": 2}\n'
            '    exec(solution, env)\n'
            '    assert env["result"] == 3\n'
        ),
    },
    {
        'metadata': {'problem_id': 2},
        'prompt': 'Negate a.',
        'reference_code': 'result = a',  # a reference that fails its own test
        'code_context': (
            'def test_execution(solution):\n'
            '    env = {"a": 1}\n'
            '    exec(solution, env)\n'
            '    assert env["result"] == -1\n'
        ),
    },
]

# Two fetched benchmarks, `sample` and `other`, which only these tests know.
TEST_ADAPTER = """
id = "{id}"
name = "{id}"
prompt_template = "{{prompt}}"

[fetch]
kind = "test"

[item]
id_field = "metadata.problem_id"
prompt_field = "prompt"

[check]
harness = "ds1000"
timeout = 20
isolated = false
"""


def fake_fetcher(rows=SAMPLE_ROWS, revision='rev1'):
    def fetch(spec):
        raw = json.dumps(rows).encode()
        return rows, revision, 'https://example.test/sample.json', raw

    return fetch


@pytest.fixture
def data_dir(tmp_path, monkeypatch):
    base = tmp_path / 'datasets'
    base.mkdir()
    adapter_dir = tmp_path / 'adapters'
    adapter_dir.mkdir()
    for name in ('sample', 'other'):
        (adapter_dir / f'{name}.toml').write_text(TEST_ADAPTER.format(id=name))
    monkeypatch.setattr(adapters, 'ADAPTERS_DIR', adapter_dir)
    monkeypatch.setenv('BENCHMARKS_DATA_DIR', str(base))
    monkeypatch.setitem(datasets.FETCHERS, 'test', fake_fetcher())
    # A fixed environment, so calibration_stale does not start the grader.
    monkeypatch.setattr(grading, 'env_fingerprint', lambda: {'python': 'test'})
    monkeypatch.setattr(tests_router, '_task', None)
    monkeypatch.setattr(tests_router, '_log', None)
    monkeypatch.setattr(tests_router, '_cancel', False)
    return base


def _client(admin=True) -> TestClient:
    app = FastAPI()
    app.include_router(tests_router.router, prefix='/tests')
    if admin:
        app.dependency_overrides[get_admin_user] = lambda: ADMIN
    return TestClient(app)


def _replay(client: TestClient) -> list[dict]:
    """Every event /tests/stream sends, the job header and timestamps included."""
    with client.stream('GET', '/tests/stream') as res:
        assert res.status_code == 200
        return [json.loads(line[6:]) for line in res.iter_lines() if line.startswith('data: ')]


def _events(client: TestClient) -> list[dict]:
    """The job's own events: the header checked and dropped, and the end time too."""
    return _strip(_replay(client))


def _strip(events: list[dict]) -> list[dict]:
    head, *rest = events
    assert head['type'] == 'job' and isinstance(head['started_at'], int)
    end = rest[-1]
    assert end['type'] in ('done', 'error') and end.pop('ended_at') >= head['started_at']
    return rest


# --- admin only -----------------------------------------------------------------------------


@pytest.mark.parametrize(
    'method, path, body',
    [
        ('get', '/tests/datasets', None),
        ('post', '/tests/fetch', {}),
        ('post', '/tests/selfcheck', {}),
        ('post', '/tests/item', {'benchmark': 'sample', 'item_id': '1'}),
    ],
)
def test_the_actions_are_admin_only(data_dir, method, path, body):
    with _client(admin=False) as client:
        res = client.request(method.upper(), path, json=body)
    assert res.status_code in (401, 403)
    assert list(data_dir.iterdir()) == []


# --- fetch ----------------------------------------------------------------------------------


def test_fetch_downloads_and_reports_each_dataset(data_dir):
    with _client() as client:
        assert client.post('/tests/fetch', json={'benchmarks': ['sample']}).json() == {'started': True}
        events = _events(client)
        status = {row['benchmark']: row for row in client.get('/tests/datasets').json()}
    assert [e['type'] for e in events] == ['progress', 'dataset', 'done']
    assert events[1] == {
        'type': 'dataset',
        'benchmark': 'sample',
        'n_items': 2,
        'revision': 'rev1',
        'fetched': True,
        'vendored': False,
    }
    assert status['sample']['fetched'] and status['sample']['n_items'] == 2
    assert status['sample']['calibration_stale'] == 'not calibrated yet'
    assert not status['other']['fetched']


def test_fetch_keeps_a_dataset_unless_forced(data_dir, monkeypatch):
    with _client() as client:
        client.post('/tests/fetch', json={'benchmarks': ['sample']})
        _events(client)
        monkeypatch.setitem(datasets.FETCHERS, 'test', fake_fetcher(revision='rev2'))
        client.post('/tests/fetch', json={'benchmarks': ['sample']})
        kept = _events(client)[1]
        client.post('/tests/fetch', json={'benchmarks': ['sample'], 'force': True})
        forced = _events(client)[1]
    assert (kept['revision'], kept['fetched']) == ('rev1', False)
    assert (forced['revision'], forced['fetched']) == ('rev2', True)


def test_a_failed_fetch_is_an_error_event_and_the_server_carries_on(data_dir, monkeypatch):
    def broken(spec):
        raise DatasetError('sample returned no rows')

    monkeypatch.setitem(datasets.FETCHERS, 'test', broken)
    with _client() as client:
        client.post('/tests/fetch', json={'benchmarks': ['sample']})
        events = _events(client)
        assert client.get('/tests/datasets').status_code == 200
    assert events[-1] == {'type': 'error', 'message': 'sample returned no rows'}


def test_a_refetch_that_fails_partway_leaves_the_old_dataset_whole(data_dir, monkeypatch):
    adapter = datasets_adapter('sample')
    datasets.fetch_one(adapter)
    (data_dir / 'sample' / 'CALIBRATION.json').write_text('{}')
    before = {p.name: p.read_bytes() for p in (data_dir / 'sample').iterdir()}

    monkeypatch.setitem(datasets.FETCHERS, 'test', fake_fetcher(rows=SAMPLE_ROWS[:1], revision='rev2'))

    def fail(*_a):
        raise OSError('disk full')

    # After the new items are written, before the manifest is.
    monkeypatch.setattr(datasets.time, 'strftime', fail)
    with pytest.raises(OSError):
        datasets.fetch_one(adapter, force=True)
    assert {p.name: p.read_bytes() for p in (data_dir / 'sample').iterdir()} == before


def datasets_adapter(name: str) -> dict:
    return adapters.load_adapters()[name]


# --- names are adapter ids, nothing else ------------------------------------------------------


@pytest.mark.parametrize('names', [['../x'], ['nope'], ['sample', '../../etc'], []])
def test_unknown_benchmark_names_are_refused_before_anything_runs(data_dir, names):
    with _client() as client:
        assert client.post('/tests/fetch', json={'benchmarks': names}).status_code == 404
        assert client.post('/tests/selfcheck', json={'benchmarks': names}).status_code == 404
        if names:
            item = {'benchmark': names[-1], 'item_id': '1'}
            assert client.post('/tests/item', json=item).status_code == 404
    assert list(data_dir.iterdir()) == []
    assert tests_router._task is None


@pytest.mark.parametrize('limit', [0, 59, 14401, 'soon'])
def test_a_time_limit_outside_1_minute_to_4_hours_is_refused_before_anything_runs(data_dir, limit):
    with _client() as client:
        assert client.post('/tests/run', json={'suite': 'smoke', 'time_limit_s': limit}).status_code == 422
        item = {'benchmark': 'sample', 'item_id': '1', 'time_limit_s': limit}
        assert client.post('/tests/item', json=item).status_code == 422
    assert tests_router._task is None


# --- selfcheck ------------------------------------------------------------------------------


def test_selfcheck_grades_the_references_and_writes_the_calibration(data_dir):
    with _client() as client:
        client.post('/tests/fetch', json={'benchmarks': ['sample']})
        _events(client)
        client.post('/tests/selfcheck', json={'benchmarks': ['sample']})
        events = _events(client)
        status = {row['benchmark']: row for row in client.get('/tests/datasets').json()}
    refs = [e for e in events if e['type'] == 'reference']
    assert [(e['item_id'], e['outcome']) for e in refs] == [('1', 'pass'), ('2', 'fail_assert')]
    assert refs[-1]['i'] == refs[-1]['total'] == 2 and refs[-1]['passed'] == 1
    assert events[-2] == {'type': 'calibrated', 'benchmark': 'sample', 'n_checked': 2, 'n_ungradeable': 1}
    assert events[-1] == {'type': 'done', 'cancelled': False}
    assert status['sample']['n_ungradeable'] == 1 and status['sample']['calibration_stale'] == ''
    assert list(grading.ungradeable('sample')) == ['2']


def test_selfcheck_counts_every_benchmark_against_one_total_sent_first(data_dir):
    with _client() as client:
        client.post('/tests/fetch', json={'benchmarks': ['sample', 'other']})
        _events(client)
        client.post('/tests/selfcheck', json={'benchmarks': ['sample', 'other']})
        events = _events(client)
    # Both datasets' items, before any is graded; each reference still counts within its own benchmark.
    assert events[0] == {'type': 'start', 'total': 4, 'skipped': 0}
    refs = [(e['benchmark'], e['i'], e['total']) for e in events if e['type'] == 'reference']
    assert refs == [('sample', 1, 2), ('sample', 2, 2), ('other', 1, 2), ('other', 2, 2)]


def test_the_status_counts_the_references_a_selfcheck_graded(data_dir):
    with _client() as client:
        client.post('/tests/fetch', json={'benchmarks': ['sample']})
        _events(client)
        client.post('/tests/selfcheck', json={'benchmarks': ['sample']})
        _events(client)
        progress = client.get('/tests/status').json()['progress']
    assert (progress['done'], progress['total']) == (2, 2)
    assert progress['outcomes'] == {'pass': 1, 'fail_assert': 1}


def test_a_cancelled_selfcheck_writes_no_calibration(data_dir, monkeypatch):
    real_grade = grading.grade
    grading_started, cancelled = threading.Event(), threading.Event()

    def held_grade(*a):
        # Hold the grade until the cancel is in, so the cancel lands mid-grading.
        grading_started.set()
        cancelled.wait(5)
        return real_grade(*a)

    monkeypatch.setattr(grading, 'grade', held_grade)
    with _client() as client:
        client.post('/tests/fetch', json={'benchmarks': ['sample']})
        _events(client)
        client.post('/tests/selfcheck', json={'benchmarks': ['sample']})
        assert grading_started.wait(5)
        assert client.post('/tests/cancel').status_code == 200
        cancelled.set()
        events = _events(client)
    assert events[-1] == {'type': 'done', 'cancelled': True}
    assert not (data_dir / 'sample' / 'CALIBRATION.json').exists()


def test_selfcheck_of_a_dataset_not_fetched_is_an_error(data_dir):
    with _client() as client:
        client.post('/tests/selfcheck', json={'benchmarks': ['sample']})
        events = _events(client)
    assert events[-1]['type'] == 'error'
    assert 'not downloaded yet' in events[-1]['message'] and 'Run page' in events[-1]['message']


# --- the stream replays the job, so a page can leave and come back ---------------------------


def test_the_stream_is_a_404_before_any_job(data_dir):
    with _client() as client:
        assert client.get('/tests/stream').status_code == 404


def test_a_finished_job_replays_whole_to_every_reader_and_each_stream_ends(data_dir):
    with _client() as client:
        client.post('/tests/fetch', json={'benchmarks': ['sample']})
        first = _replay(client)
        # Read again after the job is over: the old single-reader queue blocked here forever.
        again = _replay(client)
    assert first == again
    assert first[0]['job'] == 'fetch'
    assert [e['type'] for e in first] == ['job', 'progress', 'dataset', 'done']


def test_each_job_names_its_kind_and_replaces_the_last_log(data_dir):
    with _client() as client:
        client.post('/tests/fetch', json={'benchmarks': ['sample']})
        _replay(client)
        client.post('/tests/selfcheck', json={'benchmarks': ['sample']})
        events = _replay(client)
    assert events[0]['job'] == 'selfcheck'
    assert not any(e['type'] == 'dataset' for e in events)


def test_readers_attached_mid_job_each_get_every_event_in_order():
    async def scenario():
        log = tests_router._JobLog('run')
        await log.put({'type': 'start', 'total': 2})

        async def read() -> list[dict]:
            return [e async for e in log.follow()]

        early = asyncio.create_task(read())
        await asyncio.sleep(0)
        log.put_nowait({'type': 'item', 'item_id': '1'})
        late = asyncio.create_task(read())
        await asyncio.sleep(0)
        await log.put({'type': 'item', 'item_id': '2'})
        await log.put({'type': 'done', 'cancelled': False})
        # Nothing after the terminal event reaches a reader.
        await log.put({'type': 'progress', 'message': 'stray'})
        return await asyncio.wait_for(early, 1), await asyncio.wait_for(late, 1)

    early, late = asyncio.run(scenario())
    assert early == late
    assert [e['type'] for e in early] == ['job', 'start', 'item', 'item', 'done']
    assert early[-1]['ended_at'] >= early[0]['started_at']


def test_a_job_stopped_with_the_backend_ends_its_log_so_no_reader_waits_forever(monkeypatch):
    monkeypatch.setattr(tests_router, '_task', None)
    monkeypatch.setattr(tests_router, '_log', None)
    monkeypatch.setattr(tests_router, '_cancel', False)

    async def scenario():
        async def stuck(log) -> None:
            await log.put({'type': 'progress', 'benchmark': 'sample', 'message': 'fetching'})
            await asyncio.Event().wait()

        tests_router._start('fetch', stuck)
        reader = asyncio.create_task(_collect(tests_router._log))
        await asyncio.sleep(0)
        await tests_router.shutdown()
        return await asyncio.wait_for(reader, 1)

    events = asyncio.run(scenario())
    assert [e['type'] for e in events] == ['job', 'progress', 'error']
    assert events[-1]['message'] == 'the backend stopped this job'


async def _collect(log) -> list[dict]:
    return [e async for e in log.follow()]


# --- status: what the job is doing, without following it -------------------------------------


def test_the_status_is_idle_before_any_job_and_names_a_finished_one(data_dir):
    idle = {'active': False, 'job': None, 'suite_run_id': None, 'started_at': None, 'progress': None}
    with _client() as client:
        assert client.get('/tests/status').json() == idle
        client.post('/tests/fetch', json={'benchmarks': ['sample']})
        _replay(client)
        after = client.get('/tests/status').json()
    assert after['active'] is False
    assert after['job'] == 'fetch'
    assert after['suite_run_id'] is None
    assert isinstance(after['started_at'], int)


def test_the_status_names_a_running_run_and_its_suite_run_once_it_has_one(monkeypatch):
    monkeypatch.setattr(tests_router, '_task', None)
    monkeypatch.setattr(tests_router, '_log', None)
    monkeypatch.setattr(tests_router, '_cancel', False)

    async def scenario():
        started = asyncio.Event()
        go_on = asyncio.Event()

        async def run(log) -> None:
            await started.wait()
            await log.put(
                {'type': 'start', 'suite_run_id': 'S1', 'total': 3, 'skipped': 0, 'tier': 'smoke', 'model': 'm'}
            )
            for outcome in ('pass', 'fail_assert'):
                await log.put({'type': 'item', 'outcome': outcome})
            await go_on.wait()

        tests_router._start('run', run)
        await asyncio.sleep(0)
        before = await tests_router.tests_status(user=ADMIN)
        started.set()
        await asyncio.sleep(0.01)
        during = await tests_router.tests_status(user=ADMIN)
        await tests_router.shutdown()
        return before, during

    before, during = asyncio.run(scenario())
    assert (before['active'], before['job'], before['suite_run_id']) == (True, 'run', None)
    assert (during['active'], during['suite_run_id']) == (True, 'S1')
    assert before['progress'] is None
    assert during['progress'] == {
        'done': 2,
        'total': 3,
        'outcomes': {'pass': 1, 'fail_assert': 1},
        'tier': 'smoke',
        'model': 'm',
        'model_entry': None,
    }


# --- one item -------------------------------------------------------------------------------


def test_one_item_streams_its_result(data_dir, monkeypatch):
    async def run_one(session, **kwargs):
        return {'benchmark': kwargs['benchmark'], 'item_id': kwargs['item'], 'outcome': 'pass', 'content': 'x'}

    monkeypatch.setattr(runner, 'run_one', run_one)
    with _client() as client:
        assert client.post('/tests/item', json={'benchmark': 'sample', 'item_id': '1'}).status_code == 200
        events = _events(client)
    assert events[0] == {'type': 'result', 'benchmark': 'sample', 'item_id': '1', 'outcome': 'pass', 'content': 'x'}
    assert events[-1] == {'type': 'done', 'cancelled': False}


def test_stopping_one_item_ends_it_at_once_and_says_it_was_stopped(data_dir, monkeypatch):
    cleaned_up = []

    async def run_one(session, **kwargs):
        try:
            await asyncio.sleep(60)
        finally:
            # A chat's cleanup, which a second Stop must not interrupt.
            await asyncio.sleep(0.2)
            cleaned_up.append(kwargs['item'])

    monkeypatch.setattr(runner, 'run_one', run_one)
    with _client() as client:
        client.post('/tests/item', json={'benchmark': 'sample', 'item_id': '1'})
        assert client.post('/tests/cancel').status_code == 200
        client.post('/tests/cancel')
        events = _events(client)
        assert events[-1] == {'type': 'done', 'cancelled': True}
        assert not any(e['type'] in ('result', 'error') for e in events)
        # The next job ends by its own word, not by this one's.
        client.post('/tests/fetch', json={'benchmarks': ['sample']})
        assert _events(client)[-1] == {'type': 'done', 'cancelled': False}


def test_one_item_of_a_missing_id_is_an_error(data_dir):
    with _client() as client:
        client.post('/tests/fetch', json={'benchmarks': ['sample']})
        _events(client)
        client.post('/tests/item', json={'benchmark': 'sample', 'item_id': '999'})
        events = _events(client)
    assert events[-1] == {'type': 'error', 'message': "sample has no item '999'"}


def test_run_one_grades_without_recording_and_says_why_a_suite_would_skip_it(data_dir, monkeypatch):
    datasets.fetch_one(datasets_adapter('sample'))
    grading.write_calibration('sample', grading.calibrate('sample', datasets_adapter('sample'), SAMPLE_ROWS))

    async def context(session, **kwargs):
        return {'model': 'm', 'profile': {}, 'port': 0, 'stream': False, 'system': None}

    async def ask(*_a, **_k):
        ans = runner.Answer()
        ans.content = '```python\nresult = -a\n```'
        return ans

    async def add_result(*_a):
        raise AssertionError('a one-item run must not be recorded')

    monkeypatch.setattr(runner, 'context', context)
    monkeypatch.setattr(runner, 'ask', ask)
    monkeypatch.setattr(runner.BenchmarkResults, 'add_result', add_result)
    import asyncio

    result = asyncio.run(runner.run_one(None, benchmark='sample', item='2'))
    assert result['outcome'] == 'pass'
    assert result['excluded'].startswith('fail_assert')  # its own reference fails here
    assert asyncio.run(runner.run_one(None, benchmark='sample', item='1'))['excluded'] == ''


# --- one job at a time, and never during a sweep -----------------------------------------------


def test_a_second_job_or_a_running_sweep_is_refused(data_dir, monkeypatch):
    monkeypatch.setattr(tests_router, 'active', lambda: True)
    with _client() as client:
        assert client.post('/tests/fetch', json={}).status_code == 409
    monkeypatch.setattr(tests_router, 'active', lambda: False)
    monkeypatch.setattr(tune_router, 'running', lambda: True)
    with _client() as client:
        assert client.post('/tests/selfcheck', json={}).status_code == 409
        assert client.post('/tests/run', json={'suite': 'smoke'}).status_code == 409


# --- what a run is asked to do, and says while it goes on ------------------------------------


def _run(monkeypatch, client, form: dict, records=()) -> tuple[dict, list[dict]]:
    """Start a run whose items are `records`; what prepare_suite was given, and every event, the header included."""
    given: dict = {}

    async def prepare_suite(session, **kwargs):
        given.update(kwargs)
        rows = [{'benchmark': r['benchmark'], 'item_id': r['item_id'], 'record': r} for r in records]
        return {'suite_run_id': 'S1', 'tier': 'smoke', 'model': 'm'}, rows, []

    async def run_item(session, row, ctx):
        return row['record']

    monkeypatch.setattr(runner, 'prepare_suite', prepare_suite)
    monkeypatch.setattr(runner, 'run_item', run_item)
    response = client.post('/tests/run', json=form)
    assert response.status_code == 200, response.text
    with client.stream('GET', '/tests/stream') as stream:
        lines = [line[6:] for line in stream.iter_lines() if line.startswith('data: {')]
    return given, [json.loads(line) for line in lines]


def test_a_run_keeps_to_the_benchmarks_named_and_says_what_it_was_asked(data_dir, monkeypatch):
    form = {'suite': 'smoke', 'benchmarks': ['other', 'sample'], 'harness_model': 'coder', 'time_limit_s': 120}
    with _client() as client:
        given, events = _run(monkeypatch, client, form)
    assert given['benchmarks'] == ['other', 'sample']
    header = events[0]
    assert header.pop('started_at')
    assert header == {
        'type': 'job',
        'job': 'run',
        'model_entry': 'coder',
        'target': 'local',
        'system': None,
        'time_limit_s': 120,
        'tier': 'smoke',
        'benchmarks': ['other', 'sample'],
    }


@pytest.mark.parametrize(
    ('form', 'expected'),
    [({}, None), ({'benchmark': 'sample'}, ['sample'])],
)
def test_a_run_of_the_whole_tier_or_of_one_benchmark_named_the_older_way(data_dir, monkeypatch, form, expected):
    with _client() as client:
        given, events = _run(monkeypatch, client, {'suite': 'smoke', **form})
    assert given['benchmarks'] == expected
    assert events[0]['benchmarks'] == expected


@pytest.mark.parametrize(
    ('form', 'status'),
    [
        ({'benchmarks': []}, 422),
        ({'benchmarks': ['sample'], 'benchmark': 'other'}, 422),
        ({'benchmarks': ['sample', '../x']}, 404),
    ],
)
def test_a_choice_of_benchmarks_that_is_not_one_is_refused_before_anything_runs(data_dir, form, status):
    with _client() as client:
        assert client.post('/tests/run', json={'suite': 'smoke', **form}).status_code == status
        assert client.get('/tests/stream').status_code == 404


def test_a_run_names_the_item_being_asked_and_what_each_answer_took(data_dir, monkeypatch):
    records = [
        {'benchmark': 'sample', 'item_id': '1', 'outcome': 'pass', 'wall_ms': 900, 'harness_stats': {'tool_calls': 2}},
        {'benchmark': 'other', 'item_id': '2', 'outcome': 'timeout', 'wall_ms': 60000},
    ]
    with _client() as client:
        _, events = _run(monkeypatch, client, {'suite': 'smoke'}, records)
    told = [e for e in events if e['type'] in ('asking', 'item')]
    assert [(e['type'], e['item_id']) for e in told] == [('asking', '1'), ('item', '1'), ('asking', '2'), ('item', '2')]
    assert all(e['at'] for e in told)
    assert [(e['wall_ms'], e['tool_calls']) for e in told if e['type'] == 'item'] == [(900, 2), (60000, None)]


def test_one_item_says_which_it_is_before_it_is_answered(data_dir, monkeypatch):
    async def run_one(session, **kwargs):
        raise harness.HarnessRefused('the sandbox is not ready')

    monkeypatch.setattr(runner, 'run_one', run_one)
    form = {'benchmark': 'sample', 'item_id': '1', 'harness_model': 'coder', 'target': 'cloud'}
    with _client() as client:
        assert client.post('/tests/item', json=form).status_code == 200
        with client.stream('GET', '/tests/stream') as stream:
            events = [json.loads(line[6:]) for line in stream.iter_lines() if line.startswith('data: {')]
    header = events[0]
    assert (header['benchmark'], header['item_id'], header['model_entry'], header['target']) == (
        'sample',
        '1',
        'coder',
        'cloud',
    )
    assert events[-1]['message'] == 'not recorded: the sandbox is not ready'


def test_a_tier_keeps_to_several_benchmarks_and_refuses_one_it_does_not_have():
    known, smoke = adapters.load_adapters(), load_suite('smoke')
    selected, _ = build_suite(smoke, known, only=['math500', 'mmlu-stats'])
    assert {row['benchmark'] for row in selected} == {'math500', 'mmlu-stats'}
    for only, said in ((['math500', 'nothing'], 'nothing'), ([], 'named')):
        with pytest.raises(SystemExit, match=f'has no benchmark {said}'):
            build_suite(smoke, known, only=only)
