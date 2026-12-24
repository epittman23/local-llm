"""Serving another model from the chat's picker: /serve/check's `ready` and /serve/switch (#1240).

A switch stops the benchmark jobs the caller confirmed, then the current
server, then starts the profile as /start does with an empty form. The
jobs' stop helpers, the profile store, the active-run check and
ServeProcess are fakes, so nothing here touches a database, llama-server or
the GPU; /check's readiness is read from a real local HTTP server.

Run from apps/server:

    python -m pytest tests/test_serve_switch.py
"""

from __future__ import annotations

import asyncio
import socket
from types import SimpleNamespace

import pytest
from aiohttp import web
from fastapi import FastAPI
from fastapi.testclient import TestClient

from local_llm.benchmarks.serving import env_profile
from local_llm.models.benchmarks.configs import BenchmarkRuns
from local_llm.models.benchmarks.profiles import BenchmarkProfiles
from local_llm.routers.benchmarks import prescreen, tests, tune
from local_llm.routers.benchmarks import serve as serve_router
from local_llm.utils.auth import get_admin_user
from tests.test_serve_router import ADMIN, _entry, _StubServeProcess


@pytest.fixture
def world(monkeypatch):
    """No jobs, no server of ours, a free port, no open run row; every stop recorded in order."""
    events: list[str] = []
    state = {'tests': False, 'tune': False, 'prescreen': False, 'port_answers': False, 'active_run': None}

    monkeypatch.setattr(serve_router, '_job', None)
    monkeypatch.setattr(serve_router, 'ServeProcess', _StubServeProcess)
    _StubServeProcess.instances = []
    _StubServeProcess.fail_with = None

    async def get_by_name(name, db=None):
        return _entry(name=name) if name in {'qwen25c', 'ling3'} else None

    async def get_any_active_run(db=None):
        return state['active_run']

    async def port_answers(port):
        return state['port_answers']

    async def profile(name):
        return {'name': name, 'alias': f'{name}-alias', 'port': 8090}

    async def served_model(session, port, prof):
        return prof['alias']

    monkeypatch.setattr(BenchmarkProfiles, 'get_by_name', get_by_name)
    monkeypatch.setattr(BenchmarkRuns, 'get_any_active_run', get_any_active_run)
    monkeypatch.setattr(serve_router, '_port_answers', port_answers)
    monkeypatch.setattr(env_profile, 'profile', profile)
    monkeypatch.setattr(env_profile, 'served_model', served_model)
    monkeypatch.delenv('LLAMA_PORT', raising=False)

    for name, module, flag in (
        ('tests', tests, 'active'),
        ('tune', tune, 'running'),
        ('prescreen', prescreen, 'running'),
    ):
        monkeypatch.setattr(module, flag, lambda name=name: state[name])

    def stopper(name):
        async def stop(**_):
            events.append(f'stop {name}')
            state[name] = False

        return stop

    monkeypatch.setattr(tests, 'shutdown', stopper('tests'))
    monkeypatch.setattr(tune, 'shutdown', stopper('tune'))
    monkeypatch.setattr(prescreen, 'stop_sweep', stopper('prescreen'))
    return SimpleNamespace(state=state, events=events)


@pytest.fixture
def client():
    app = FastAPI()
    app.include_router(serve_router.router)
    app.dependency_overrides[get_admin_user] = lambda: ADMIN
    return TestClient(app)


def _serve(client, profile='qwen25c'):
    assert client.post('/start', json={'profile': profile}).status_code == 200
    return serve_router._job


def test_every_new_route_is_admin_only():
    checked = [r for r in serve_router.router.routes if r.path in {'/switch', '/check'}]
    assert sorted((r.path, sorted(r.methods)) for r in checked) == [
        ('/check', ['GET']),
        ('/switch', ['GET']),
        ('/switch', ['POST']),
    ]
    for route in checked:
        assert get_admin_user in [d.call for d in route.dependant.dependencies], route.path


def test_preview_names_the_current_model_and_the_jobs_and_starts_nothing(client, world):
    _serve(client)
    world.state['tests'] = True
    world.state['tune'] = True

    resp = client.get('/switch', params={'profile': 'ling3'})

    assert resp.status_code == 200
    assert resp.json() == {
        'current': {'profile': 'qwen25c', 'model': 'qwen25c-alias'},
        'jobs': ['tests', 'tune'],
        'blocked': None,
    }
    assert len(_StubServeProcess.instances) == 1
    assert world.events == []


def test_preview_with_nothing_running_is_clear(client, world):
    assert client.get('/switch', params={'profile': 'ling3'}).json() == {'current': None, 'jobs': [], 'blocked': None}


def test_preview_is_not_blocked_by_this_backends_own_server_and_its_run_row(client, world):
    _serve(client)
    world.state['port_answers'] = True
    world.state['active_run'] = SimpleNamespace(run_id='ours')

    assert client.get('/switch', params={'profile': 'ling3'}).json()['blocked'] is None


@pytest.mark.parametrize(
    ('setting', 'words'),
    [('port_answers', 'did not start is serving on port 8090'), ('active_run', 'recorded by another process')],
)
def test_preview_is_blocked_by_a_server_that_is_not_ours(client, world, setting, words):
    world.state[setting] = True if setting == 'port_answers' else SimpleNamespace(run_id='theirs')

    assert words in client.get('/switch', params={'profile': 'ling3'}).json()['blocked']


def test_preview_and_switch_404_for_an_unknown_profile(client, world):
    assert client.get('/switch', params={'profile': 'nope'}).status_code == 404
    assert client.post('/switch', json={'profile': 'nope'}).status_code == 404


def test_switch_refuses_jobs_the_caller_has_not_confirmed(client, world):
    old = _serve(client)
    world.state['tests'] = True
    world.state['prescreen'] = True

    resp = client.post('/switch', json={'profile': 'ling3'})

    assert resp.status_code == 409
    assert 'stopping the Tests run and the pre-screen was not confirmed' in resp.json()['detail']
    assert world.events == []
    assert old.running
    assert len(_StubServeProcess.instances) == 1


def test_switch_stops_the_confirmed_jobs_then_the_server_then_starts_the_profile(client, world):
    old = _serve(client)
    stop_server = old.stop

    async def record_and_stop():
        world.events.append('stop server')
        await stop_server()

    old.stop = record_and_stop
    world.state.update(tests=True, tune=True, prescreen=True)

    resp = client.post('/switch', json={'profile': 'ling3', 'stop_jobs': ['tests', 'tune', 'prescreen']})

    assert resp.status_code == 200
    assert resp.json()['started'] is True
    assert world.events == ['stop tests', 'stop tune', 'stop prescreen', 'stop server']
    assert old.stopped
    new = _StubServeProcess.instances[-1]
    assert new is serve_router._job and new.running
    assert new.config.name == 'ling3'


def test_switch_refuses_a_running_job_the_caller_did_not_name(client, world):
    """The dialog named a Tests run; a Tune sweep begun since was never confirmed, so nothing is stopped."""
    old = _serve(client)
    world.state.update(tests=True, tune=True)

    resp = client.post('/switch', json={'profile': 'ling3', 'stop_jobs': ['tests']})

    assert resp.status_code == 409
    assert 'stopping the Tune sweep was not confirmed' in resp.json()['detail']
    assert world.events == []
    assert old.running


def test_a_failed_start_after_the_switch_stopped_the_old_server_says_so(client, world, monkeypatch):
    old = _serve(client)
    world.state['active_run'] = SimpleNamespace(run_id='still-closing')

    resp = client.post('/switch', json={'profile': 'ling3'})

    assert resp.status_code == 409
    detail = resp.json()['detail']
    assert detail.startswith('the previous model was stopped, but the new one did not start: ')
    assert 'another process' in detail
    assert old.stopped
    assert not (serve_router._job is not None and serve_router._job.running)


@pytest.mark.parametrize('start', ['tests', 'tune'])
def test_tests_and_tune_refuse_to_start_while_a_switch_holds_the_start_lock(start, monkeypatch):
    """The window between the switch's recheck and its spawn: a job starting then is refused, not raced."""
    from fastapi import HTTPException

    monkeypatch.setattr(tests, 'active', lambda: False)
    monkeypatch.setattr(tune, 'running', lambda: False)
    monkeypatch.setattr(prescreen, 'running', lambda: False)

    async def attempt():
        async with serve_router._start_lock:
            if start == 'tests':
                tests._start('item', None)
            else:
                tune._refuse_alongside_other_jobs()

    with pytest.raises(HTTPException) as e:
        asyncio.run(attempt())
    assert e.value.status_code == 409
    assert 'a model is being started from the Serve page' in e.value.detail


def test_a_tests_job_stopped_by_a_switch_says_so_in_its_log(monkeypatch):
    monkeypatch.setattr(tune, 'running', lambda: False)
    monkeypatch.setattr(prescreen, 'running', lambda: False)

    async def scenario():
        async def job(log):
            await asyncio.sleep(10)

        tests._start('item', job)
        log = tests._log
        await asyncio.sleep(0)
        await tests.shutdown(reason='a model was served from the chat, which stopped this job')
        return log

    log = asyncio.run(scenario())
    assert log.events[-1]['type'] == 'error'
    assert log.events[-1]['message'] == 'a model was served from the chat, which stopped this job'


def test_switch_with_nothing_served_just_starts(client, world):
    resp = client.post('/switch', json={'profile': 'ling3'})

    assert resp.status_code == 200
    assert serve_router._job.config.name == 'ling3'


def test_switch_refuses_a_job_started_while_it_was_stopping_the_others(client, world, monkeypatch):
    _serve(client)
    world.state['tests'] = True

    async def stop_tests_and_start_a_sweep(**_):
        world.events.append('stop tests')
        world.state['tests'] = False
        world.state['tune'] = True

    monkeypatch.setattr(tests, 'shutdown', stop_tests_and_start_a_sweep)

    resp = client.post('/switch', json={'profile': 'ling3', 'stop_jobs': ['tests']})

    assert resp.status_code == 409
    assert 'a Tune sweep started during the switch' in resp.json()['detail']
    assert len(_StubServeProcess.instances) == 1


def test_switch_refuses_when_a_job_does_not_stop_in_time(client, world, monkeypatch):
    world.state['tune'] = True
    monkeypatch.setattr(serve_router, '_SWITCH_JOB_STOP_TIMEOUT', 0.01)

    async def never_stops():
        await asyncio.sleep(10)

    monkeypatch.setattr(tune, 'shutdown', never_stops)

    resp = client.post('/switch', json={'profile': 'ling3', 'stop_jobs': ['tune']})

    assert resp.status_code == 409
    assert 'the Tune sweep did not stop in time; try again' in resp.json()['detail']
    assert _StubServeProcess.instances == []


def test_switch_keeps_starts_own_refusals(client, world):
    world.state['active_run'] = SimpleNamespace(run_id='theirs')

    resp = client.post('/switch', json={'profile': 'ling3'})

    assert resp.status_code == 409
    assert 'another process' in resp.json()['detail']


def _free_port() -> int:
    with socket.socket() as s:
        s.bind(('127.0.0.1', 0))
        return s.getsockname()[1]


def test_check_reports_ready_from_llama_servers_health(world, monkeypatch):
    port = _free_port()
    health = {'status': 503}

    async def handle_health(request):
        return web.json_response({'status': 'loading model'}, status=health['status'])

    async def scenario():
        app = web.Application()
        app.router.add_get('/health', handle_health)
        runner = web.AppRunner(app)
        await runner.setup()
        await web.TCPSite(runner, '127.0.0.1', port).start()
        try:
            loading = await serve_router.check_serve(user=ADMIN)
            health['status'] = 200
            loaded = await serve_router.check_serve(user=ADMIN)
        finally:
            await runner.cleanup()
        gone = await serve_router.check_serve(user=ADMIN)
        return loading, loaded, gone

    async def profile(name):
        return {'name': name or 'qwen25c', 'alias': 'qwen25c-alias', 'port': port}

    monkeypatch.setattr(env_profile, 'profile', profile)
    loading, loaded, gone = asyncio.run(scenario())

    assert loading['ready'] is False
    assert loaded['ready'] is True
    assert gone['ready'] is False


def test_the_old_servers_log_is_read_to_its_end_before_the_new_one_starts(client, world, monkeypatch):
    first = _serve(client)
    seen = []

    async def finish_draining():
        seen.append((serve_router._job is first, first.running))

    monkeypatch.setattr(serve_router, '_finish_draining', finish_draining)

    assert client.post('/switch', json={'profile': 'ling3', 'stop_jobs': []}).status_code == 200
    assert seen == [(True, False)]
    assert serve_router._job is not first
