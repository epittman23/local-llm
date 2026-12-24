"""benchmarks/serving/recorded_run.py - an open run blocks a start only while its recorder lives."""

import asyncio
import subprocess
import sys
from types import SimpleNamespace

import pytest

from local_llm.benchmarks.serving import recorded_run
from local_llm.models.benchmarks.configs import BenchmarkRuns
from local_llm.routers import benchmarks


@pytest.fixture
def runs(monkeypatch):
    """The open runs, newest first, and what was closed."""
    state = SimpleNamespace(open=[], closed=[])

    async def list_runs(*, limit=20, active_only=False, db=None):
        assert active_only
        return list(state.open)

    async def close_run(run_id, reason='clean', db=None):
        state.closed.append((run_id, reason))
        state.open = [run for run in state.open if run.run_id != run_id]

    monkeypatch.setattr(BenchmarkRuns, 'list_runs', list_runs)
    monkeypatch.setattr(BenchmarkRuns, 'close_run', close_run)
    return state


@pytest.fixture
def process():
    """Start a process whose command line holds `words`."""
    started = []

    def start(*words):
        proc = subprocess.Popen(
            [sys.executable, '-c', 'print(flush=True); import time; time.sleep(60)', *words], stdout=subprocess.PIPE
        )
        proc.stdout.readline()  # past exec, so its command line is its own
        started.append(proc)
        return proc

    yield start
    for proc in started:
        proc.kill()
        proc.wait()
        proc.stdout.close()


def _run(run_id, pid):
    return SimpleNamespace(run_id=run_id, pid=pid)


def test_a_run_whose_recorder_lives_is_active(runs, process):
    live = _run(2, process('local_llm.benchmarks.serving.telemetry_recorder').pid)
    runs.open = [live]
    assert asyncio.run(recorded_run.active_run()) is live
    assert runs.closed == []


def test_runs_whose_recorder_is_gone_are_closed_and_block_nothing(runs, process):
    exited = process('telemetry_recorder')
    exited.kill()
    exited.wait()
    another_program = process('something_else')  # was given the recorder's old number
    runs.open = [_run(3, exited.pid), _run(2, another_program.pid), _run(1, None)]
    assert asyncio.run(recorded_run.active_run()) is None
    assert runs.closed == [(3, 'stale'), (2, 'stale'), (1, 'stale')]


def test_an_exited_recorder_nobody_has_reaped_is_gone(runs, process):
    zombie = process('telemetry_recorder')
    zombie.kill()
    # The end of its output says it has exited; it stays a zombie until wait().
    zombie.stdout.read()
    runs.open = [_run(1, zombie.pid)]

    async def until_closed():
        while await recorded_run.active_run() is not None:
            await asyncio.sleep(0.01)

    asyncio.run(asyncio.wait_for(until_closed(), 10))
    assert runs.closed == [(1, 'stale')]


def test_a_leftover_does_not_hide_a_run_that_is_recorded(runs, process):
    live = _run(1, process('telemetry_recorder').pid)
    runs.open = [_run(2, None), live]
    assert asyncio.run(recorded_run.active_run()) is live
    assert runs.closed == [(2, 'stale')]


def test_a_recorder_that_cannot_be_read_still_blocks(runs, monkeypatch):
    def refused(self):
        raise PermissionError

    monkeypatch.setattr(recorded_run.Path, 'read_bytes', refused)
    run = _run(1, 4242)
    runs.open = [run]
    assert asyncio.run(recorded_run.active_run()) is run


def test_backend_startup_closes_a_leftover(runs, monkeypatch, caplog):
    async def nothing():
        return None

    monkeypatch.setattr(benchmarks.serve, 'startup', nothing)
    monkeypatch.setattr(benchmarks.prescreen, 'startup', nothing)
    runs.open = [_run(1, None)]
    asyncio.run(benchmarks.startup())
    assert runs.closed == [(1, 'stale')]

    async def broken():
        raise RuntimeError('no database')

    monkeypatch.setattr(recorded_run, 'active_run', broken)
    asyncio.run(benchmarks.startup())  # logged, never raised
    assert 'a run left open could not be closed' in caplog.text
