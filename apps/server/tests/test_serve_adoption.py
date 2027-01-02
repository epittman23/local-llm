"""A restarted backend takes back the llama-server the earlier one started.

The Serve page's server outlives its backend (benchmarks/serving/detached.py),
so the next backend must show it, follow its log and be able to stop it, and
must never take another process for it. A shell script stands in for
llama-server: no GPU, no real binary.

Run from apps/server:

    python -m pytest tests/test_serve_adoption.py
"""

from __future__ import annotations

import asyncio
import json
import os
import signal
import subprocess
import sys
from pathlib import Path

import pytest

from local_llm.benchmarks.serving import launcher
from local_llm.benchmarks.serving.detached import DetachedProcess, ServedRecord, start_ticks
from local_llm.benchmarks.serving.launcher import ServeProcess
from local_llm.benchmarks.serving.profiles import ResolvedConfig
from local_llm.routers import benchmarks
from local_llm.routers.benchmarks import serve as serve_router
from local_llm.utils import refresh

CONFIG = ResolvedConfig(
    name='ling3',
    alias='ling-3',
    arch='dense',
    model_path='/models/x.gguf',
    ctx=1024,
    threads=2,
    ngl=0,
    moe=None,
    override_tensors=None,
    parallel=1,
    cache_k='f16',
    cache_v='f16',
    batch=512,
    ubatch=512,
    flash_attn='auto',
    samplers=('--temp', '0.7'),
)


@pytest.fixture
def make_job(tmp_path, monkeypatch):
    """Builds a Serve-page job whose llama-server prints a line, then one each 50 ms until it is stopped."""
    model = tmp_path / 'weights.gguf'
    model.write_text('x')
    stub = tmp_path / 'llama-server'
    stub.write_text('#!/bin/sh\necho started\nwhile :; do echo tick; sleep 0.05; done\n')
    stub.chmod(0o755)
    monkeypatch.setattr(launcher, 'resolve_model_path', lambda *a, **k: str(model))
    monkeypatch.delenv('DATABASE_URL', raising=False)  # no recorder is spawned
    pids: list[int] = []

    async def make() -> ServeProcess:
        job = ServeProcess(config=CONFIG, port=8099, llama_bin=str(tmp_path), record_path=tmp_path / 'served.json')
        await job.start()
        assert job.server_proc is not None
        pids.append(job.server_proc.pid)
        return job

    yield make
    for pid in pids:
        if start_ticks(pid) is not None:
            os.killpg(pid, 9)


def test_a_new_backend_takes_the_server_back_and_can_stop_it(make_job, tmp_path):
    async def scenario():
        first = await make_job()
        log_path = first.server_log_path
        taken = ServeProcess.adopt(tmp_path / 'served.json')
        assert taken is not None and taken.running
        assert (taken.config, taken.port, taken.server_proc.pid) == (CONFIG, 8099, first.server_proc.pid)

        lines = []
        async for line in taken.lines():
            lines.append(line)
            if len(lines) == 1:
                await taken.stop()  # the log then ends, and so does lines()
        assert lines[0] == 'started'
        assert not taken.running and not first.running
        assert not log_path.exists()
        assert not (tmp_path / 'served.json').exists()

    asyncio.run(scenario())


def test_the_server_outlives_the_process_that_started_it(tmp_path):
    """In a real process that exits with its event loop, as a reloaded backend does."""
    model = tmp_path / 'weights.gguf'
    model.write_text('x')
    stub = tmp_path / 'llama-server'
    stub.write_text('#!/bin/sh\nwhile :; do echo tick; sleep 0.05; done\n')
    stub.chmod(0o755)
    script = f"""
import asyncio
from pathlib import Path
from local_llm.benchmarks.serving import launcher
from tests.test_serve_adoption import CONFIG
launcher.resolve_model_path = lambda *a, **k: {str(model)!r}
async def main():
    job = launcher.ServeProcess(config=CONFIG, llama_bin={str(tmp_path)!r}, record_telemetry=False,
                                record_path=Path({str(tmp_path / 'served.json')!r}))
    await job.start()
asyncio.run(main())
"""
    root = Path(__file__).parents[1]
    subprocess.run([sys.executable, '-c', script], cwd=root, check=True, timeout=60)

    async def scenario():
        taken = ServeProcess.adopt(tmp_path / 'served.json')
        assert taken is not None and taken.running
        size = taken.server_log_path.stat().st_size
        await asyncio.sleep(0.3)
        assert taken.server_log_path.stat().st_size > size  # still writing, with nobody reading a pipe
        await taken.stop()
        assert not taken.running

    asyncio.run(scenario())


def test_a_reused_pid_is_neither_taken_back_nor_signalled(tmp_path):
    record = ServedRecord(
        server_pid=os.getpid(),
        server_ticks='1',
        config=CONFIG,
        host='127.0.0.1',
        port=8099,
        llama_bin='',
        log_path=str(tmp_path / 'gone.log'),
    )
    record.write(tmp_path / 'served.json')
    assert ServeProcess.adopt(tmp_path / 'served.json') is None
    assert not (tmp_path / 'served.json').exists()


@pytest.mark.parametrize('text', ['', '[]', '{}', '{"config": {"name": "x"}}'])
def test_a_broken_record_is_ignored(tmp_path, text):
    (tmp_path / 'served.json').write_text(text)
    assert ServeProcess.adopt(tmp_path / 'served.json') is None


def test_a_record_reads_back_as_written(tmp_path):
    record = ServedRecord(1, '2', CONFIG, '127.0.0.1', 8090, '/bin', '/tmp/x.log', 7, 3, '4')
    record.write(tmp_path / 'deep' / 'served.json')
    assert ServedRecord.read(tmp_path / 'deep' / 'served.json') == record


def test_stopping_an_old_server_keeps_a_newer_ones_record(make_job, tmp_path):
    async def scenario():
        old = await make_job()
        await old.stop()
        new = await make_job()
        await old.stop()  # the old job's log reader tears it down once more
        assert json.loads((tmp_path / 'served.json').read_text())['server_pid'] == new.server_proc.pid
        await new.stop()

    asyncio.run(scenario())


def test_a_server_that_exits_on_its_own_ends_the_log_with_its_last_line(tmp_path):
    def spawn_into(path):
        with open(path, 'wb') as out:
            return DetachedProcess.spawn(['sh', '-c', 'echo one; printf two; exit 3'], stdout=out)

    async def scenario():
        log_path = tmp_path / 'x.log'
        proc = spawn_into(log_path)
        job = ServeProcess(config=CONFIG, record_path=tmp_path / 'served.json')
        job.server_proc, job.server_log_path = proc, log_path
        assert [line async for line in job.lines()] == ['one', 'two']
        assert await proc.wait() == 3

    asyncio.run(scenario())


def test_the_serve_page_shows_and_stops_a_server_taken_back(make_job, tmp_path, monkeypatch):
    monkeypatch.setattr(serve_router, '_job', None)
    monkeypatch.setattr(serve_router, '_drain_task', None)
    monkeypatch.setattr(serve_router, 'SERVED_RECORD', tmp_path / 'served.json')

    async def scenario():
        first = await make_job()
        assert benchmarks.served() is None
        await serve_router.startup()
        assert benchmarks.served() == 'ling3'
        # A refresh leaves it running; a real shutdown stops it.
        await benchmarks.shutdown(keep_served=True)
        assert first.running
        await benchmarks.shutdown()
        assert not first.running
        assert benchmarks.served() is None
        await serve_router._drain_task

    asyncio.run(scenario())


def test_a_server_taken_back_that_then_crashes_is_reported_with_its_log(make_job, tmp_path, monkeypatch):
    monkeypatch.setattr(serve_router, '_job', None)
    monkeypatch.setattr(serve_router, '_drain_task', None)
    monkeypatch.setattr(serve_router, '_asked_to_stop', None)
    monkeypatch.setattr(serve_router, 'SERVED_RECORD', tmp_path / 'served.json')

    async def scenario():
        first = await make_job()
        await serve_router.startup()
        taken = serve_router._job
        assert taken is not None
        assert serve_router._ended_on_its_own(taken) is None
        # On a busy machine it may not have printed yet, and a crash before its first line leaves no log to report.
        async with asyncio.timeout(10):
            while not first.server_log_path.stat().st_size:
                await asyncio.sleep(0.01)
        os.kill(first.server_proc.pid, signal.SIGKILL)
        await first.server_proc.wait()
        await asyncio.wait_for(serve_router._drain_task, timeout=10)
        ended = serve_router._ended_on_its_own(taken)
        assert ended is not None
        assert ended['profile'] == 'ling3'
        assert 'started' in ended['log'] or 'tick' in ended['log']

    asyncio.run(scenario())


def test_the_next_server_waits_for_the_old_ones_log_to_end(make_job, tmp_path, monkeypatch):
    """Otherwise the old reader's last lines and end marker land in the new server's log."""
    monkeypatch.setattr(serve_router, '_job', None)
    monkeypatch.setattr(serve_router, '_drain_task', None)
    monkeypatch.setattr(serve_router, 'SERVED_RECORD', tmp_path / 'served.json')

    async def scenario():
        old = await make_job()
        await serve_router.startup()
        reader = serve_router._drain_task
        await old.stop()
        await serve_router._finish_draining()
        assert reader.done()

        async def never_ends():
            await asyncio.sleep(60)

        monkeypatch.setattr(serve_router, '_DRAIN_SECONDS', 0.01)
        stuck = asyncio.create_task(never_ends())
        monkeypatch.setattr(serve_router, '_drain_task', stuck)
        await serve_router._finish_draining()
        assert stuck.cancelled()

    asyncio.run(scenario())


@pytest.fixture
def recorded_job(make_job, tmp_path, monkeypatch):
    """A job with a stand-in recorder, which writes down at its end whether the server and its log were there."""
    script = """
import os, signal, sys, time
server, log, out = int(sys.argv[1]), sys.argv[2], sys.argv[3]
from local_llm.benchmarks.serving.detached import start_ticks
def end(*_):
    with open(out, 'w') as f:
        f.write(f'server running: {start_ticks(server) is not None}, log there: {os.path.exists(log)}')
    sys.exit(0)
signal.signal(signal.SIGTERM, end)
open(out + '.ready', 'w').close()
time.sleep(60)
"""
    out = tmp_path / 'recorder.txt'

    async def build(_):
        return 'test'

    monkeypatch.setattr(launcher, 'llama_server_build', build)
    monkeypatch.setattr(
        launcher,
        'telemetry_argv',
        lambda *a, server_pid, server_log, **k: ['-c', script, str(server_pid), server_log, str(out)],
    )

    async def make() -> ServeProcess:
        monkeypatch.setenv('DATABASE_URL', 'postgresql://unused')
        job = await make_job()
        await job._telemetry_task
        for _ in range(200):
            if (tmp_path / 'recorder.txt.ready').exists():
                return job
            await asyncio.sleep(0.05)
        raise AssertionError('the stand-in recorder did not start')

    return make


def test_the_recorder_is_taken_back_and_ends_between_the_server_and_its_log(recorded_job, tmp_path):
    async def scenario():
        first = await recorded_job()
        taken = ServeProcess.adopt(tmp_path / 'served.json')
        assert taken.telemetry_proc.pid == first.telemetry_proc.pid
        assert taken.telemetry_warning is None
        log_path = taken.server_log_path
        await taken.stop()
        assert (tmp_path / 'recorder.txt').read_text() == 'server running: False, log there: True'
        assert first.telemetry_proc.returncode == 0
        assert not log_path.exists()

    asyncio.run(scenario())


def test_a_reused_recorder_pid_is_not_taken_back(recorded_job, tmp_path):
    async def scenario():
        first = await recorded_job()
        path = tmp_path / 'served.json'
        path.write_text(json.dumps({**json.loads(path.read_text()), 'telemetry_ticks': '1'}))
        taken = ServeProcess.adopt(path)
        assert taken.telemetry_proc is None and taken.telemetry_warning
        await taken.stop()
        assert first.telemetry_proc.returncode is None  # never signalled
        await first.stop()

    asyncio.run(scenario())


def test_a_recorder_still_reading_a_dead_servers_log_keeps_it(recorded_job, tmp_path):
    async def scenario():
        first = await recorded_job()
        os.killpg(first.server_proc.pid, 9)
        await first.server_proc.wait()
        assert ServeProcess.adopt(tmp_path / 'served.json') is None
        assert first.server_log_path.exists()
        await first.stop()

    asyncio.run(scenario())


def test_the_refresh_marker_counts_once_and_not_after_a_startup(tmp_path, monkeypatch):
    marker = tmp_path / 'refresh'
    monkeypatch.delenv('LLLM_REFRESH_MARKER', raising=False)
    assert refresh.take_marker() is False
    monkeypatch.setenv('LLLM_REFRESH_MARKER', str(marker))
    assert refresh.take_marker() is False
    marker.touch()
    assert refresh.take_marker() is True
    assert refresh.take_marker() is False
    marker.touch()
    refresh.clear_marker()
    assert refresh.take_marker() is False
