"""HTTP-layer tests for routers/benchmarks/serve.py's /start rewiring.

Phase 2b: /start used to shell out to `lllm-serve <profile>` through
proc.Command; it now resolves the profile from the database and constructs
benchmarks.serving.launcher.ServeProcess directly. These check the new
404/400 mappings (no such profile, a profile that fails to resolve, a
ServeProcess that fails to start) and that overrides reach resolve()
correctly -- with BenchmarkProfiles and ServeProcess itself monkeypatched,
so nothing here touches a real database, llama-server, or the GPU.

Run from apps/server:

    python -m pytest tests/test_serve_router.py
"""

from __future__ import annotations

import asyncio
import socket
import time
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from local_llm.benchmarks.serving import recorded_run
from local_llm.benchmarks.serving.launcher import LauncherError
from local_llm.models.benchmarks.profiles import (
    BenchmarkProfileEntry,
    BenchmarkProfileModel,
    BenchmarkProfiles,
    BenchmarkProfileVersionModel,
)
from local_llm.routers.benchmarks import serve as serve_router
from local_llm.utils.auth import get_admin_user

ADMIN = SimpleNamespace(id='admin-1', email='admin@example.com')


def _entry(name='qwen25c') -> BenchmarkProfileEntry:
    now = int(time.time())
    return BenchmarkProfileEntry(
        profile=BenchmarkProfileModel(profile_id=1, name=name, display_name=name, is_default=True, created_at=now),
        version=BenchmarkProfileVersionModel(
            version_id=1,
            profile_id=1,
            version=1,
            created_at=now,
            arch='dense',
            alias='qwen2.5-coder-7b',
            model_path='/models/x.gguf',
            ctx=16384,
            threads=6,
            ngl=99,
            spec=[],
            samplers=[],
            extra=[],
        ),
    )


class _StubServeProcess:
    """Stands in for launcher.ServeProcess: no binary, no GPU, no subprocess."""

    instances: list[_StubServeProcess] = []
    fail_with: Exception | None = None
    #: The port the real one resolves in __post_init__; None (the router then
    #: skips its port check) unless a test sets one.
    port: int | None = None

    def __init__(self, config, **kwargs):
        self.config = config
        self.kwargs = kwargs
        self.warning = None
        self.server_proc = None
        self._running = False
        self.stopped = False
        self._exited = asyncio.Event()
        _StubServeProcess.instances.append(self)

    async def start(self):
        if _StubServeProcess.fail_with is not None:
            raise _StubServeProcess.fail_with
        self.server_proc = object()
        self._running = True

    @property
    def running(self):
        return self._running

    async def lines(self):
        # Like the real one: stdout stays open until the server exits, so the
        # drain task only finishes (and cleans up) after stop().
        await self._exited.wait()
        return
        yield  # pragma: no cover - makes this an async generator

    async def stop(self):
        self._running = False
        self.stopped = True
        self._exited.set()


@pytest.fixture(autouse=True)
def _reset_job_state(monkeypatch):
    monkeypatch.setattr(serve_router, '_job', None)
    monkeypatch.setattr(serve_router, 'ServeProcess', _StubServeProcess)
    _StubServeProcess.instances = []
    _StubServeProcess.fail_with = None

    async def fake_active_run(db=None):
        return None

    monkeypatch.setattr(recorded_run, 'active_run', fake_active_run)


@pytest.fixture
def client():
    app = FastAPI()
    app.include_router(serve_router.router)
    app.dependency_overrides[get_admin_user] = lambda: ADMIN
    return TestClient(app)


def test_start_404_when_profile_missing(client, monkeypatch):
    async def fake_get_by_name(name, db=None):
        return None

    monkeypatch.setattr(BenchmarkProfiles, 'get_by_name', fake_get_by_name)
    resp = client.post('/start', json={'profile': 'no-such-profile'})
    assert resp.status_code == 404
    assert _StubServeProcess.instances == []


def test_start_uses_the_default_profile_when_none_named(client, monkeypatch):
    calls = []

    async def fake_get_default(db=None):
        calls.append('default')
        return _entry()

    monkeypatch.setattr(BenchmarkProfiles, 'get_default', fake_get_default)
    resp = client.post('/start', json={})
    assert resp.status_code == 200
    assert calls == ['default']


def test_start_400_on_profile_error(client, monkeypatch):
    async def fake_get_by_name(name, db=None):
        return _entry(name=name)

    monkeypatch.setattr(BenchmarkProfiles, 'get_by_name', fake_get_by_name)
    # --parallel does not belong in a LLAMA_SPEC override.
    resp = client.post('/start', json={'profile': 'qwen25c', 'spec': '--parallel 2'})
    assert resp.status_code == 400
    assert _StubServeProcess.instances == []


@pytest.mark.parametrize('spec', ['--host 0.0.0.0', '--spec-type draft-mtp --port 9999', '--log_file /tmp/x'])
def test_start_422_on_a_non_speculative_spec_and_constructs_no_server(client, monkeypatch, spec):
    """A link's spec reaches Start as text; a flag other than a speculative one must never reach llama-server."""

    async def fake_get_by_name(name, db=None):
        return _entry(name=name)

    monkeypatch.setattr(BenchmarkProfiles, 'get_by_name', fake_get_by_name)
    resp = client.post('/start', json={'profile': 'qwen25c', 'spec': spec})
    assert resp.status_code == 422
    assert spec.split()[-2] in resp.json()['detail']
    assert _StubServeProcess.instances == []


def test_start_400_when_serveprocess_fails_to_start(client, monkeypatch):
    async def fake_get_by_name(name, db=None):
        return _entry(name=name)

    monkeypatch.setattr(BenchmarkProfiles, 'get_by_name', fake_get_by_name)
    _StubServeProcess.fail_with = LauncherError('llama-server not found at /nonexistent')

    resp = client.post('/start', json={'profile': 'qwen25c'})
    assert resp.status_code == 400
    assert 'llama-server not found' in resp.json()['detail']
    assert serve_router._job is None


def test_start_409_when_already_running(client, monkeypatch):
    async def fake_get_by_name(name, db=None):
        return _entry(name=name)

    monkeypatch.setattr(BenchmarkProfiles, 'get_by_name', fake_get_by_name)
    first = client.post('/start', json={'profile': 'qwen25c'})
    assert first.status_code == 200
    second = client.post('/start', json={'profile': 'qwen25c'})
    assert second.status_code == 409


def test_start_409_when_a_run_is_already_active(client, monkeypatch):
    async def fake_get_by_name(name, db=None):
        return _entry(name=name)

    async def fake_active_run(db=None):
        return object()

    monkeypatch.setattr(BenchmarkProfiles, 'get_by_name', fake_get_by_name)
    monkeypatch.setattr(recorded_run, 'active_run', fake_active_run)
    resp = client.post('/start', json={'profile': 'qwen25c'})
    assert resp.status_code == 409


def test_start_409_when_something_already_answers_on_the_port(client, monkeypatch):
    """An orphaned or hand-started server holds the port: refuse rather than start beside it (#156)."""

    async def fake_get_by_name(name, db=None):
        return _entry(name=name)

    monkeypatch.setattr(BenchmarkProfiles, 'get_by_name', fake_get_by_name)
    with socket.socket() as listener:
        listener.bind(('127.0.0.1', 0))
        listener.listen()
        monkeypatch.setattr(_StubServeProcess, 'port', listener.getsockname()[1])
        resp = client.post('/start', json={'profile': 'qwen25c'})

    assert resp.status_code == 409
    assert 'already serving on port' in resp.json()['detail']
    assert serve_router._job is None
    assert all(not proc.running for proc in _StubServeProcess.instances)


def test_start_proceeds_when_the_port_is_free(client, monkeypatch):
    async def fake_get_by_name(name, db=None):
        return _entry(name=name)

    monkeypatch.setattr(BenchmarkProfiles, 'get_by_name', fake_get_by_name)
    with socket.socket() as probe:
        probe.bind(('127.0.0.1', 0))
        free_port = probe.getsockname()[1]
    monkeypatch.setattr(_StubServeProcess, 'port', free_port)

    resp = client.post('/start', json={'profile': 'qwen25c'})

    assert resp.status_code == 200


def test_start_passes_overrides_through_to_resolve(client, monkeypatch):
    async def fake_get_by_name(name, db=None):
        return _entry(name=name)

    monkeypatch.setattr(BenchmarkProfiles, 'get_by_name', fake_get_by_name)
    resp = client.post('/start', json={'profile': 'qwen25c', 'ngl': 42, 'ctx': 8192})
    assert resp.status_code == 200
    (proc,) = _StubServeProcess.instances
    assert proc.config.ngl == 42
    assert proc.config.ctx == 8192


def test_stop_404_when_nothing_running(client):
    resp = client.post('/stop')
    assert resp.status_code == 404


def test_stop_200_and_stops_the_job(client, monkeypatch):
    async def fake_get_by_name(name, db=None):
        return _entry(name=name)

    monkeypatch.setattr(BenchmarkProfiles, 'get_by_name', fake_get_by_name)
    client.post('/start', json={'profile': 'qwen25c'})
    (proc,) = _StubServeProcess.instances
    resp = client.post('/stop')
    assert resp.status_code == 200
    assert proc.stopped is True


# ---------------------------------------------------------------------------
# docs/history/bug-review-2026-09-27.md: M4 (version id), M5 (single-flight), M6
# (spec 'on'), M3 (cleanup after the server exits on its own)
# ---------------------------------------------------------------------------


def test_start_records_the_profile_version(client, monkeypatch):
    async def fake_get_by_name(name, db=None):
        return _entry(name=name)

    monkeypatch.setattr(BenchmarkProfiles, 'get_by_name', fake_get_by_name)
    assert client.post('/start', json={'profile': 'qwen25c'}).status_code == 200
    (proc,) = _StubServeProcess.instances
    assert proc.kwargs['profile_version_id'] == _entry().version.version_id


def test_start_spec_on_keeps_the_profiles_own_flags(client, monkeypatch):
    async def fake_get_by_name(name, db=None):
        return _entry(name=name)

    monkeypatch.setattr(BenchmarkProfiles, 'get_by_name', fake_get_by_name)
    assert client.post('/start', json={'profile': 'qwen25c', 'spec': 'on'}).status_code == 200
    (proc,) = _StubServeProcess.instances
    assert 'on' not in proc.config.spec


def test_concurrent_starts_launch_only_one_server(monkeypatch):
    async def slow_get_by_name(name, db=None):
        await asyncio.sleep(0.05)  # the await the single-flight check used to race across
        return _entry(name=name)

    monkeypatch.setattr(BenchmarkProfiles, 'get_by_name', slow_get_by_name)

    async def run():
        form = serve_router.ServeStartForm(profile='qwen25c')
        return await asyncio.gather(
            serve_router.start_serve(form, user=ADMIN),
            serve_router.start_serve(form, user=ADMIN),
            return_exceptions=True,
        )

    results = asyncio.run(run())
    assert len(_StubServeProcess.instances) == 1
    assert sum(isinstance(r, Exception) for r in results) == 1


def test_drain_stops_a_server_that_exits_on_its_own():
    proc = _StubServeProcess(config=None)
    proc._running = True

    async def run():
        drain = asyncio.create_task(serve_router._drain_log(proc))
        await asyncio.sleep(0)
        proc._exited.set()  # stdout closes: the server died without /stop
        await drain

    asyncio.run(run())
    assert proc.stopped is True


# ---------------------------------------------------------------------------
# #1051 (B-D5): range checks on the overrides, and the read-only launch preview
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    'override',
    [{'ngl': -5}, {'ctx': 0}, {'ctx': 1.5}, {'threads': 0}, {'parallel': 0}],
)
def test_start_422_on_an_out_of_range_override(client, monkeypatch, override):
    async def fake_get_by_name(name, db=None):
        return _entry(name=name)

    monkeypatch.setattr(BenchmarkProfiles, 'get_by_name', fake_get_by_name)
    resp = client.post('/start', json={'profile': 'qwen25c', **override})
    assert resp.status_code == 422
    assert _StubServeProcess.instances == []


def test_start_accepts_zero_gpu_layers(client, monkeypatch):
    """-ngl 0 is a real configuration (everything on the CPU), not an error."""

    async def fake_get_by_name(name, db=None):
        return _entry(name=name)

    monkeypatch.setattr(BenchmarkProfiles, 'get_by_name', fake_get_by_name)
    assert client.post('/start', json={'profile': 'qwen25c', 'ngl': 0}).status_code == 200
    (proc,) = _StubServeProcess.instances
    assert proc.config.ngl == 0


@pytest.fixture
def real_launcher(monkeypatch):
    """The preview builds a real ServeProcess (construction only reads the environment)."""
    from local_llm.benchmarks.serving import launcher

    monkeypatch.setattr(serve_router, 'ServeProcess', launcher.ServeProcess)
    monkeypatch.setenv('LLAMA_BIN', '/nonexistent-llama-bin')
    monkeypatch.delenv('LLAMA_HOST', raising=False)
    monkeypatch.delenv('LLAMA_PORT', raising=False)
    monkeypatch.setenv('LLAMA_MODELS', '/models')

    async def fake_get_by_name(name, db=None):
        return _entry(name=name)

    monkeypatch.setattr(BenchmarkProfiles, 'get_by_name', fake_get_by_name)


def test_preview_shows_the_command_and_config_id_and_starts_nothing(client, real_launcher, monkeypatch):
    # A spawn is recorded instead of run, and the test fails on it below.
    spawned = []
    monkeypatch.setattr(asyncio, 'create_subprocess_exec', lambda *args, **kwargs: spawned.append(args))
    resp = client.get('/preview', params={'profile': 'qwen25c', 'ngl': 20, 'ctx': 8192})
    assert resp.status_code == 200
    body = resp.json()
    argv = body['argv']
    assert argv[0] == 'llama-server'
    assert argv[argv.index('-ngl') + 1] == '20'
    assert argv[argv.index('-c') + 1] == '8192'
    assert argv[argv.index('--host') + 1] == '127.0.0.1'
    assert argv[argv.index('--port') + 1] == '8090'
    assert body['profile'] == 'qwen25c'
    assert body['version'] == 1
    assert len(body['config_id']) == 8
    assert body['config_lines'][0].startswith('arch: dense | ngl: 20 | ctx: 8192 (total)')
    assert 'partial offload (ngl=20)' in body['warning']
    assert spawned == []
    assert serve_router._job is None


def test_preview_config_id_is_the_one_start_would_record(client, real_launcher, monkeypatch):
    """One source of truth: the id the preview shows is the one the recorder is given for the same form."""
    from local_llm.benchmarks.serving.fingerprint import config_id

    # Hermetic: no power caps, whatever the machine running the tests applied.
    monkeypatch.setenv('LLLM_GPU_CAP_FILE', '/nonexistent/lllm-gpu-cap')
    monkeypatch.setenv('LLLM_CPU_SYSFS', '/nonexistent/cpu')
    form = {'profile': 'qwen25c', 'ngl': 18, 'threads': 8, 'parallel': 2, 'reasoning': 'high', 'spec': 'off'}
    preview = client.get('/preview', params=form).json()

    monkeypatch.setattr(serve_router, 'ServeProcess', _StubServeProcess)
    assert client.post('/start', json=form).status_code == 200
    (proc,) = _StubServeProcess.instances
    assert preview['config_id'] == config_id(proc.config)


def test_preview_fingerprints_the_hosts_gpu_cap(client, real_launcher, monkeypatch, tmp_path):
    """A host that applied the power caps gets their lines and a different id from the uncapped one."""
    from local_llm.benchmarks.serving.fingerprint import config_id

    cap = tmp_path / 'gpu-cap'
    cap.write_text('max_sm_mhz=1575\n')
    monkeypatch.setenv('LLLM_GPU_CAP_FILE', str(cap))
    (tmp_path / 'cpu' / 'intel_pstate').mkdir(parents=True)
    (tmp_path / 'cpu' / 'intel_pstate' / 'no_turbo').write_text('1\n')
    monkeypatch.setenv('LLLM_CPU_SYSFS', str(tmp_path / 'cpu'))
    form = {'profile': 'qwen25c', 'ngl': 18}
    preview = client.get('/preview', params=form).json()
    assert preview['config_lines'][-2:] == ['gpu clock cap: 1575 MHz', 'cpu turbo: off']

    monkeypatch.setattr(serve_router, 'ServeProcess', _StubServeProcess)
    assert client.post('/start', json=form).status_code == 200
    (proc,) = _StubServeProcess.instances
    assert preview['config_id'] != config_id(proc.config)
    assert preview['config_id'] == config_id(proc.config, preview['config_lines'])


def test_preview_spec_on_keeps_the_profiles_own_flags(client, real_launcher):
    on = client.get('/preview', params={'profile': 'qwen25c', 'spec': 'on'}).json()
    default = client.get('/preview', params={'profile': 'qwen25c'}).json()
    assert on['config_id'] == default['config_id']
    assert on['argv'] == default['argv']


def test_preview_takes_a_tune_winners_free_text_spec(client, real_launcher):
    """Serve's link from a Tune result carries the winner's flags as text; the preview launches exactly those."""
    flags = '--spec-type draft-mtp --spec-draft-n-max 3'
    winner = client.get('/preview', params={'profile': 'qwen25c', 'spec': flags}).json()
    default = client.get('/preview', params={'profile': 'qwen25c'}).json()
    argv = winner['argv']
    assert argv[argv.index('--spec-type') + 1] == 'draft-mtp'
    assert argv[argv.index('--spec-draft-n-max') + 1] == '3'
    assert winner['config_id'] != default['config_id']


def test_preview_refuses_what_start_refuses(client, real_launcher):
    assert client.get('/preview', params={'profile': 'qwen25c', 'ngl': -5}).status_code == 422
    assert client.get('/preview', params={'profile': 'qwen25c', 'ctx': '1.5'}).status_code == 422
    assert client.get('/preview', params={'profile': 'qwen25c', 'spec': '--parallel 2'}).status_code == 400
    assert client.get('/preview', params={'profile': 'qwen25c', 'bogus': '1'}).status_code == 422


def test_preview_refuses_a_non_speculative_spec_with_a_plain_reason(client, real_launcher):
    resp = client.get('/preview', params={'profile': 'qwen25c', 'spec': '--host 0.0.0.0'})
    assert resp.status_code == 422
    assert resp.json()['detail'].startswith("'--host' is not a speculative-decoding option")


def test_preview_404_when_profile_missing(client, real_launcher, monkeypatch):
    async def fake_get_by_name(name, db=None):
        return None

    monkeypatch.setattr(BenchmarkProfiles, 'get_by_name', fake_get_by_name)
    assert client.get('/preview', params={'profile': 'nope'}).status_code == 404


def test_preview_uses_the_default_profile_when_none_named(client, real_launcher, monkeypatch):
    async def fake_get_default(db=None):
        return _entry(name='qwen25c')

    monkeypatch.setattr(BenchmarkProfiles, 'get_default', fake_get_default)
    resp = client.get('/preview')
    assert resp.status_code == 200
    assert resp.json()['profile'] == 'qwen25c'
