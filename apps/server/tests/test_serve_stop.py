"""What POST /serve/stop ends, and what /serve/check says of the server (phase 10, docs/plans/benchmarks.md).

Run from apps/server:

    python -m pytest tests/test_serve_stop.py
"""

from __future__ import annotations

import asyncio
from types import SimpleNamespace

import pytest

from local_llm.models.benchmarks.profiles import BenchmarkProfiles
from local_llm.routers.benchmarks import serve as serve_router
from local_llm.routers.benchmarks import tests as tests_router
from tests.test_serve_router import ADMIN, _StubServeProcess
from tests.test_serve_switch import _serve, client, world

__all__ = ['client', 'world']


@pytest.fixture
def on_served(world, monkeypatch):
    """Says which Tests job the served model is answering; stopping it clears that."""
    state = {'job': None, 'reasons': []}
    stop = tests_router.shutdown

    async def shutdown(reason='the backend stopped this job'):
        await stop()
        state['reasons'].append(reason)
        state['job'] = None

    monkeypatch.setattr(tests_router, 'on_served_model', lambda: state['job'])
    monkeypatch.setattr(tests_router, 'shutdown', shutdown)
    return state


@pytest.mark.parametrize('body', [None, {}, {'stop_jobs': []}])
def test_stop_asks_before_it_ends_a_test_run(client, world, on_served, body):
    job = _serve(client)
    on_served['job'] = 'run'

    answer = client.post('/stop', json=body)

    assert answer.status_code == 409
    assert 'stopping the Tests run was not confirmed' in answer.json()['detail']
    assert job.running
    assert world.events == []


def test_a_confirmed_stop_ends_the_tests_first_and_then_the_model(client, world, on_served, monkeypatch):
    job = _serve(client)
    on_served['job'] = 'item'
    stop_server = job.stop

    async def stop():
        world.events.append('stop server')
        await stop_server()

    monkeypatch.setattr(job, 'stop', stop)
    answer = client.post('/stop', json={'stop_jobs': ['tests']})

    assert answer.status_code == 200
    assert world.events[:2] == ['stop tests', 'stop server']
    assert on_served['reasons'] == ['the served model was stopped, which stopped this job']


def test_stop_leaves_a_job_that_does_not_use_the_model_running(client, world, on_served):
    """An OpenRouter run is a Tests job too, but not one the served model answers."""
    job = _serve(client)
    world.state['tests'] = True

    assert client.post('/stop').status_code == 200
    assert not job.running
    assert world.events == []
    assert world.state['tests'] is True


def test_stop_refuses_a_job_it_does_not_know(client, world):
    _serve(client)
    assert client.post('/stop', json={'stop_jobs': ['tune']}).status_code == 422


@pytest.mark.parametrize(
    ('kind', 'on_served', 'used_by'),
    [('run', True, 'run'), ('item', True, 'item'), ('run', False, None), ('fetch', False, None)],
)
def test_only_a_local_run_or_item_uses_the_served_model(monkeypatch, kind, on_served, used_by):
    for name in ('_task', '_log', '_cancel'):
        monkeypatch.setattr(tests_router, name, getattr(tests_router, name))

    async def scenario():
        finish = asyncio.Event()

        async def job(_log):
            await finish.wait()

        tests_router._start(kind, job, on_served=on_served)
        during = tests_router.on_served_model()
        finish.set()
        await tests_router._task
        return during, tests_router.on_served_model()

    assert asyncio.run(scenario()) == (used_by, None)


@pytest.mark.parametrize(
    ('route', 'form', 'on_served'),
    [
        ('start_run', 'TestsRunForm', True),
        ('start_run', 'TestsRunForm', False),
        ('start_item', 'ItemForm', True),
        ('start_item', 'ItemForm', False),
    ],
)
def test_the_target_says_whether_a_job_uses_the_served_model(monkeypatch, route, form, on_served):
    started = {}
    monkeypatch.setattr(tests_router, '_start', lambda kind, job, **kwargs: started.update(kwargs))
    monkeypatch.setattr(tests_router, '_benchmarks', lambda names: names)
    target = {} if on_served else {'target': 'cloud', 'harness_model': 'coder'}
    item = {'benchmark': 'humanevalplus', 'item_id': '1'} if form == 'ItemForm' else {'suite': 'quick'}

    asyncio.run(getattr(tests_router, route)(None, getattr(tests_router, form)(**target, **item), user=ADMIN))

    assert set(started) == {'on_served', 'asked'}
    assert started['on_served'] is on_served
    assert started['asked']['target'] == ('local' if on_served else 'cloud')
    assert started['asked']['model_entry'] == (None if on_served else 'coder')


def test_start_is_refused_between_two_candidates_of_a_sweep(client, world):
    world.state['tune'] = True
    answer = client.post('/start', json={'profile': 'qwen25c'})
    assert answer.status_code == 409
    assert 'a tune sweep is running' in answer.json()['detail']
    assert _StubServeProcess.instances == []


def test_check_describes_the_server_as_it_was_started(client, world, on_served, monkeypatch):
    async def get_version(version_id, db=None):
        return SimpleNamespace(version=7)

    monkeypatch.setattr(BenchmarkProfiles, 'get_version', get_version)
    monkeypatch.setattr(_StubServeProcess, 'log_verbosity', 4, raising=False)
    monkeypatch.setattr(_StubServeProcess, 'host', None, raising=False)
    client.post('/start', json={'profile': 'qwen25c', 'ctx': 4096})
    serve_router._job.profile_version_id = 1
    on_served['job'] = 'run'

    served = client.get('/check').json()['served']

    assert served['version'] == 7
    assert served['ctx'] == 4096  # the override, not the profile's 16384
    assert served['argv'][0] == 'llama-server'
    assert served['argv'][served['argv'].index('-c') + 1] == '4096'
    assert served['used_by'] == 'run'


def test_check_tells_a_server_that_ended_on_its_own_from_one_that_was_stopped(client, world, monkeypatch):
    monkeypatch.setattr(_StubServeProcess, 'log_verbosity', 4, raising=False)
    monkeypatch.setattr(_StubServeProcess, 'host', None, raising=False)
    monkeypatch.setattr(_StubServeProcess, 'profile_version_id', None, raising=False)
    assert client.get('/check').json()['ended'] is None

    job = _serve(client)
    assert client.get('/check').json()['ended'] is None
    serve_router._log_buffer.append('error loading model: out of memory')
    job._running = False  # it exited without /stop
    checked = client.get('/check').json()
    assert checked['served'] is None
    assert checked['ended'] == {'profile': 'qwen25c', 'log': ['error loading model: out of memory']}

    _serve(client)
    assert client.get('/check').json()['ended'] is None
    client.post('/stop')
    assert client.get('/check').json()['ended'] is None


def test_check_does_not_call_a_server_that_is_still_starting_an_ended_one(client, world):
    """Its process is not there yet, and the log is still the last server's."""
    serve_router._log_buffer.append('error loading model: out of memory')
    serve_router._job = _StubServeProcess(SimpleNamespace(name='qwen25c'))
    try:
        assert client.get('/check').json()['ended'] is None
    finally:
        serve_router._log_buffer.clear()


def test_stop_keeps_a_test_from_starting_until_the_model_is_gone(client, world, on_served, monkeypatch):
    """A run that started between the check and the end of the model would fail every item."""
    job = _serve(client)
    held = []
    stop_server = job.stop

    async def stop():
        held.append(serve_router._start_lock.locked())
        await stop_server()

    monkeypatch.setattr(job, 'stop', stop)
    assert client.post('/stop').status_code == 200
    assert held[0] is True
    assert not serve_router._start_lock.locked()
