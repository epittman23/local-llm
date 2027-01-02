"""routers/benchmarks/serve.py - start/stop/observe llama-server for benchmarking.

Thin HTTP wrapper over benchmarks.env_profile and
benchmarks.serving.launcher.ServeProcess. Overrides are still form fields
named after the LLAMA_* variables main.sh's override mechanism used
(`LLAMA_NGL=22 lllm-serve qwen38`), turned into typed `Overrides` via
`Overrides.from_env()` on a small env-shaped dict -- the same parsing
golden-tested against docs/serving-baseline/, rather than a second copy of
it here. Until 2026-09-14 `/start` shelled out to `lllm-serve` through
benchmarks.proc.Command; see docs/history/migration-plan.md's Phase 2.

Single-flight by design: only one server (and one recorded run) at a time,
same as the original CLI dashboard. The in-memory `_job` handle assumes this
process runs with a single worker, same requirement the fork's other
Serve-like features already have.
"""

from __future__ import annotations

import asyncio
import collections
import contextlib
import json
import logging
from typing import Annotated, Literal

import aiohttp
from fastapi import APIRouter, Depends, HTTPException, Query, status
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, ConfigDict, Field

from local_llm.benchmarks.serving import env_profile, launcher, recorded_run
from local_llm.benchmarks.serving.fingerprint import config_id, config_lines
from local_llm.benchmarks.serving.launcher import LauncherError, ServeProcess
from local_llm.benchmarks.serving.power_cap import host_caps
from local_llm.benchmarks.serving.profiles import (
    Overrides,
    ProfileError,
    ResolvedConfig,
    SpeculativeArgsError,
    resolve,
)
from local_llm.constants import ERROR_MESSAGES
from local_llm.env import DATA_DIR
from local_llm.models.benchmarks.profiles import BenchmarkProfileEntry, BenchmarkProfiles
from local_llm.utils.auth import get_admin_user

log = logging.getLogger(__name__)

router = APIRouter()

_job: ServeProcess | None = None

#: The served model's record, which a restarted backend takes it back from (startup()).
SERVED_RECORD = DATA_DIR / 'serving' / 'served.json'

# Log draining is a background task independent of any HTTP connection, not
# something `/stream` does itself -- a `Command.lines()` iterator only ever
# gets read once, so if the previous reader was the last SSE client and it
# disconnected (a browser tab navigating away aborts the fetch), nobody was
# left draining the subprocess's stdout pipe and every line since is gone.
# `_log_buffer` keeps recent history so a client reconnecting (the same tab
# coming back, or a second one) sees it immediately instead of a blank pane,
# and `_subscribers` fans new lines out to every currently-connected client.
_LOG_BUFFER_LINES = 2000
_log_buffer: collections.deque[str] = collections.deque(maxlen=_LOG_BUFFER_LINES)
_subscribers: set[asyncio.Queue] = set()
_drain_task: asyncio.Task | None = None

#: How long a new server waits for the old one's log to be read to its end.
_DRAIN_SECONDS = 5.0

#: The server someone asked to stop: any other that is no longer running ended on its own.
_asked_to_stop: ServeProcess | None = None

#: How many of its last log lines /check gives for a server that ended on its own.
_ENDED_LOG_LINES = 50

_DONE = object()  # sentinel pushed to subscriber queues when the job ends

# Held across the whole of /start, /switch and /stop: the single-flight check and the spawn are
# separated by database awaits, so without it two concurrent requests could
# both pass the check and start two servers, orphaning the first handle.
_start_lock = asyncio.Lock()


async def _drain_log(job: ServeProcess) -> None:
    try:
        async for line in job.lines():
            _log_buffer.append(line)
            for queue in _subscribers:
                queue.put_nowait(line)
    finally:
        for queue in _subscribers:
            queue.put_nowait(_DONE)
    # Reached only when stdout closed, i.e. the server exited -- by /stop, or
    # on its own (a crash). Tear down the recorder and the temp log here:
    # after a self-exit /stop answers 404 and nothing else would. Not in the
    # `finally`, so a cancelled drain (backend shutdown) doesn't stop a server.
    # ServeProcess.stop() is idempotent, so a concurrent /stop is fine.
    await job.stop()


async def _stop_server(job: ServeProcess) -> None:
    """Stop the server because someone asked, so its end is not reported as a failure."""
    global _asked_to_stop
    _asked_to_stop = job
    await job.stop()


async def _finish_draining() -> None:
    """Wait for the previous server's log reader, which notices its end a moment late.

    Still reading while the next server starts, it would add the old
    server's last lines to the new log and end the stream of everyone
    already following the new one.
    """
    if _drain_task is None or _drain_task.done():
        return
    await asyncio.wait({_drain_task}, timeout=_DRAIN_SECONDS)
    if not _drain_task.done():
        _drain_task.cancel()
        await asyncio.wait({_drain_task})


_OVERRIDE_ENV = {
    'ngl': 'LLAMA_NGL',
    'ctx': 'LLAMA_CTX',
    'threads': 'LLAMA_THREADS',
    'parallel': 'LLAMA_PARALLEL',
    'ot': 'LLAMA_OT',
    'reasoning': 'LLAMA_REASONING',
    'spec': 'LLAMA_SPEC',
}


class ServeStartForm(BaseModel):
    """A start request's profile and one-off overrides.

    The ranges are B-D5's bounds (the owner's choice, narrower than
    llama-server's, which also takes `-c 0` and `-t -1`): a negative layer
    count or an empty context is refused here with a 422, before anything is
    resolved, rather than reaching the launcher (#1051).
    """

    profile: str | None = None
    ngl: int | None = Field(default=None, ge=0)
    ctx: int | None = Field(default=None, ge=1)
    threads: int | None = Field(default=None, ge=1)
    parallel: int | None = Field(default=None, ge=1)
    ot: str | None = None
    reasoning: str | None = None
    spec: str | None = None

    model_config = ConfigDict(extra='forbid')


async def _resolve_form(form_data: ServeStartForm) -> tuple[BenchmarkProfileEntry, ResolvedConfig]:
    """The profile entry and the configuration a start request would serve.

    The one place a form becomes a ResolvedConfig: `/start` launches what
    this returns, and `/preview` shows it, so the two cannot disagree.
    """
    entry = (
        await BenchmarkProfiles.get_by_name(form_data.profile)
        if form_data.profile
        else await BenchmarkProfiles.get_default()
    )
    if entry is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=ERROR_MESSAGES.NOT_FOUND)

    # spec 'on' means "the profile's own speculative flags", i.e. no override.
    # Overrides.from_env would otherwise pass a literal `on` argument to
    # llama-server, which refuses to start (docs/history/bug-review-2026-09-27.md M6).
    spec = None if form_data.spec == 'on' else form_data.spec
    values = {**form_data.model_dump(), 'spec': spec}
    env_like = {var: str(values[field]) for field, var in _OVERRIDE_ENV.items() if values[field] is not None}
    try:
        return entry, resolve(entry.to_serving_profile(), Overrides.from_env(env_like))
    except SpeculativeArgsError as e:
        # A value the form cannot hold, refused like the ranges above (a
        # link's `spec=--host 0.0.0.0` must never reach the command line).
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(e)) from e
    except ProfileError as e:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e)) from e


@router.get('/profiles')
async def get_profiles(user=Depends(get_admin_user)):
    return {'profiles': await env_profile.profile_names()}


@router.get('/profile/{name}')
async def get_profile(name: str, user=Depends(get_admin_user)):
    return await env_profile.profile(name)


@router.get('/preview')
async def preview_serve(form_data: Annotated[ServeStartForm, Query()], user=Depends(get_admin_user)):
    """What Start would launch for these overrides, and the config_id it would record. Starts nothing.

    Read-only, and built from the same pieces Start uses: `_resolve_form`
    for the configuration, the launcher's own `build_argv` for the command
    (with the host and port a real ServeProcess resolves from the
    environment), and fingerprint.py for the id -- the same `config_id` the
    telemetry recorder files the run under (launcher.telemetry_argv).
    """
    entry, resolved = await _resolve_form(form_data)
    # The real class, never a stub: constructing it only reads the
    # environment (LLAMA_BIN, LLAMA_HOST, LLAMA_PORT); start() is what spawns.
    job = launcher.ServeProcess(config=resolved)
    lines = config_lines(resolved, caps=host_caps())
    return {
        'profile': entry.profile.name,
        'version': entry.version.version,
        'argv': _argv(job),
        'config_id': config_id(resolved, lines),
        'config_lines': lines,
        'warning': launcher.dense_partial_offload_warning(resolved),
    }


@router.post('/start')
async def start_serve(form_data: ServeStartForm, user=Depends(get_admin_user)):
    async with _start_lock:
        return await _start_serve_locked(form_data)


async def _start_serve_locked(form_data: ServeStartForm):
    global _job, _drain_task
    if _job is not None and _job.running:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT, detail=ERROR_MESSAGES.DEFAULT('a server is already running')
        )
    if await recorded_run.active_run() is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=ERROR_MESSAGES.DEFAULT('a recorded run is already active on another process'),
        )
    from local_llm.routers.benchmarks import prescreen, retrieval
    from local_llm.routers.benchmarks import tune as tune_router

    # Between two candidates a sweep holds neither the port nor an open run, so it is asked itself.
    if tune_router.running():
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT, detail=ERROR_MESSAGES.DEFAULT('a tune sweep is running')
        )
    if prescreen.running():
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT, detail=ERROR_MESSAGES.DEFAULT('a pre-screen is running')
        )
    if retrieval.running():
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT, detail=ERROR_MESSAGES.DEFAULT('a retrieval job is running')
        )

    entry, resolved = await _resolve_form(form_data)

    job = ServeProcess(config=resolved, profile_version_id=entry.version.version_id, record_path=SERVED_RECORD)
    # Something already answering on the port is not ours: a hand-started
    # server, or an orphan left by an earlier backend whose recorder is gone
    # (while that recorder still runs, the active-run check above refuses
    # first). The new llama-server could not bind, and its telemetry would be
    # filed under this configuration while measuring the other one (#156).
    if await _port_answers(job.port):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=ERROR_MESSAGES.DEFAULT(
                f'something is already serving on port {job.port} and this backend did not start it; '
                'stop it (it may be a llama-server left running by an earlier backend), then start again'
            ),
        )
    await _finish_draining()
    _job = job
    try:
        await _job.start()
    except LauncherError as e:
        _job = None
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e)) from e
    _log_buffer.clear()
    _drain_task = asyncio.create_task(_drain_log(_job))
    return {'started': True, 'warning': _job.warning}


async def _port_answers(port: int | None) -> bool:
    """Whether anything accepts a TCP connection on the loopback port."""
    if not port:
        return False
    try:
        _, writer = await asyncio.wait_for(asyncio.open_connection('127.0.0.1', port), timeout=1.0)
    except (OSError, TimeoutError):
        return False
    writer.close()
    with contextlib.suppress(OSError):
        await writer.wait_closed()
    return True


class ServeStopForm(BaseModel):
    """`stop_jobs` names the jobs on the served model whose end was confirmed (/check's `used_by`)."""

    stop_jobs: list[Literal['tests']] = []

    model_config = ConfigDict(extra='forbid')


@router.post('/stop')
async def stop_serve(form_data: ServeStopForm | None = None, user=Depends(get_admin_user)):
    """Stop the served model, and first the test job it is answering, if stopping that was confirmed.

    Without its model a test run goes on and fails every item left, so it is
    a 409 until the caller says it may end. A job that does not use the
    served model (an OpenRouter run, retrieval) goes on.
    """
    from local_llm.routers.benchmarks import tests

    async with _start_lock:
        job = _job
        if job is None or not job.running:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=ERROR_MESSAGES.NOT_FOUND)
        if tests.on_served_model() is not None:
            if form_data is None or 'tests' not in form_data.stop_jobs:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail=ERROR_MESSAGES.DEFAULT('stopping the Tests run was not confirmed'),
                )
            await _stop_jobs(['tests'], reason='the served model was stopped, which stopped this job')
        await _stop_server(job)
    return {'stopped': True}


async def startup() -> None:
    """Take back the server an earlier backend left running, so it can be seen and stopped here."""
    global _job, _drain_task
    job = ServeProcess.adopt(SERVED_RECORD)
    if job is None:
        return
    _job = job
    _log_buffer.clear()
    _drain_task = asyncio.create_task(_drain_log(job))
    log.info('Took back the served model %s, started by an earlier backend', job.config.name)
    if job.telemetry_warning:
        log.warning('%s, so its run is no longer recorded', job.telemetry_warning)


def served() -> str | None:
    """The profile being served, or None."""
    return _job.config.name if _job is not None and _job.running else None


async def shutdown() -> None:
    """Stop the served model when the backend itself is shutting down.

    Only for LLLM_STOP_JOBS_ON_SHUTDOWN (see routers/benchmarks/__init__.py).
    The `==>` lines are the markers the desktop app's progress dialog follows.
    """
    if _job is None or not _job.running:
        return
    log.info('==> Stopping the served model')
    await _stop_server(_job)
    log.info('==> Stopped the served model')


@router.get('/check')
async def check_serve(user=Depends(get_admin_user)):
    # One server for the whole answer: another can take its place during the awaits below.
    job = _job
    running = job is not None and job.running
    # The running server's own profile when there is one, else the default.
    prof = await env_profile.profile(job.config.name if job is not None and running else None)
    p = env_profile.port(prof)
    async with aiohttp.ClientSession() as session:
        model = await env_profile.served_model(session, p, prof)
        ready = await _health_ok(session, p)
    return {
        'port': p,
        'model': model,
        'profile': prof.get('name'),
        'running': running,
        'ready': ready,
        'served': await _served_facts(job) if job is not None and running else None,
        'ended': None if running else _ended_on_its_own(job),
    }


async def _served_facts(job: ServeProcess) -> dict:
    """What the running server was started with, read from it and not from its profile, which may have changed since."""
    from local_llm.routers.benchmarks import tests

    version = await BenchmarkProfiles.get_version(job.profile_version_id) if job.profile_version_id else None
    return {
        'version': version.version if version else None,
        'ctx': job.config.ctx,
        'argv': _argv(job),
        # The job it is answering, which stopping it would end (/stop's stop_jobs).
        'used_by': tests.on_served_model(),
    }


def _ended_on_its_own(job: ServeProcess | None) -> dict | None:
    """The last server and the end of its log, when it stopped without being asked to: a failed load, or a crash."""
    # Without a process it is still being started, and the log is the last server's.
    if job is None or job.server_proc is None or job.running or job is _asked_to_stop:
        return None
    return {'profile': job.config.name, 'log': list(_log_buffer)[-_ENDED_LOG_LINES:]}


def _argv(job: ServeProcess) -> list[str]:
    """The llama-server command `job` runs, or would run."""
    # The launcher's own class has already filled both; the fallbacks only satisfy the Optional types.
    host = job.host or launcher.DEFAULT_HOST
    port = job.port or launcher.DEFAULT_PORT
    return ['llama-server', *launcher.build_argv(job.config, host=host, port=port, log_verbosity=job.log_verbosity)]


async def _health_ok(session: aiohttp.ClientSession, port: int) -> bool:
    """Whether llama-server on the port has its model loaded: its /health is 503 while loading, 200 once ready."""
    try:
        async with session.get(f'http://127.0.0.1:{port}/health', timeout=aiohttp.ClientTimeout(total=5)) as resp:
            return resp.status == 200
    except (TimeoutError, aiohttp.ClientError, OSError):
        return False


# Switching the served model from the chat's picker (#1240, docs/plans/local-models-in-picker.md).

#: How long each job is given to stop during a switch before it is refused.
_SWITCH_JOB_STOP_TIMEOUT = 60.0


def _running_jobs() -> list[str]:
    """The benchmark jobs a switch would stop, by name, in a fixed order."""
    from local_llm.routers.benchmarks import prescreen, retrieval, tests
    from local_llm.routers.benchmarks import tune as tune_router

    jobs = []
    if tests.active():
        jobs.append('tests')
    if tune_router.running():
        jobs.append('tune')
    if prescreen.running():
        jobs.append('prescreen')
    if retrieval.running():
        jobs.append('retrieval')
    return jobs


async def _stop_jobs(jobs: list[str], reason: str = 'another model was served, which stopped this job') -> None:
    """Stop each named job and wait for it, as the backend's own shutdown does."""
    from local_llm.routers.benchmarks import prescreen, retrieval, tests
    from local_llm.routers.benchmarks import tune as tune_router

    stops = {
        'tests': lambda: tests.shutdown(reason=reason),
        'tune': tune_router.shutdown,
        'prescreen': prescreen.stop_sweep,
        'retrieval': retrieval.stop_job,
    }
    for job in jobs:
        try:
            await asyncio.wait_for(stops[job](), timeout=_SWITCH_JOB_STOP_TIMEOUT)
        except TimeoutError as e:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=ERROR_MESSAGES.DEFAULT(f'the {_JOB_WORDS[job]} did not stop in time; try again'),
            ) from e


_JOB_WORDS = {'tests': 'Tests run', 'tune': 'Tune sweep', 'prescreen': 'pre-screen', 'retrieval': 'retrieval job'}


async def _switch_blocked(port: int) -> str | None:
    """Why no switch can happen at all, or None.

    Only asked when neither this backend's server nor a job of its own is
    running: each of those holds the port or an open run row itself, and a
    switch stops them first.
    """
    if await _port_answers(port):
        return (
            f'something this backend did not start is serving on port {port}; '
            'stop it (it may be a llama-server left running by an earlier backend)'
        )
    if await recorded_run.active_run() is not None:
        return 'a server is being recorded by another process'
    return None


@router.get('/switch')
async def switch_preview(profile: str, user=Depends(get_admin_user)):
    """What serving `profile` instead (from the chat or Serve) would stop, and whether it can happen. Starts nothing."""
    if await BenchmarkProfiles.get_by_name(profile) is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=ERROR_MESSAGES.NOT_FOUND)
    job = _job
    running = job is not None and job.running
    jobs = _running_jobs()
    current = None
    if job is not None and running:
        prof = await env_profile.profile(job.config.name)
        async with aiohttp.ClientSession() as session:
            model = await env_profile.served_model(session, env_profile.port(prof), prof)
        current = {'profile': job.config.name, 'model': model}
    blocked = None
    if not running and not jobs:
        blocked = await _switch_blocked(env_profile.port(await env_profile.profile(profile)))
    return {'current': current, 'jobs': jobs, 'blocked': blocked}


class ServeSwitchForm(BaseModel):
    """Serve this profile in place of whatever is served.

    `stop_jobs` names the running jobs the owner confirmed stopping (the
    ones `GET /switch` listed). A job running that it does not name is never
    stopped: a job begun after the dialog asked has not been confirmed.
    """

    profile: str
    stop_jobs: list[Literal['tests', 'tune', 'prescreen', 'retrieval']] = []

    model_config = ConfigDict(extra='forbid')


@router.post('/switch')
async def switch_serve(form_data: ServeSwitchForm, user=Depends(get_admin_user)):
    """Stop the confirmed jobs and the current server, then start `profile` as Start does with an empty form.

    Returns once llama-server has been spawned; /check's `ready` says when
    it has loaded. Every refusal is a 409 whose detail says why in words.
    """
    async with _start_lock:
        if await BenchmarkProfiles.get_by_name(form_data.profile) is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=ERROR_MESSAGES.NOT_FOUND)
        jobs = _running_jobs()
        unconfirmed = [j for j in jobs if j not in form_data.stop_jobs]
        if unconfirmed:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=ERROR_MESSAGES.DEFAULT(
                    'stopping the ' + ' and the '.join(_JOB_WORDS[j] for j in unconfirmed) + ' was not confirmed'
                ),
            )
        await _stop_jobs(jobs)
        old = _job
        stopped_server = old is not None and old.running
        if old is not None and old.running:
            await _stop_server(old)
        # Tests and Tune refuse to start while this lock is held, as Pre-screen does; this
        # catches one that began before they could see it.
        started = _running_jobs()
        if started:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=ERROR_MESSAGES.DEFAULT(f'a {_JOB_WORDS[started[0]]} started during the switch'),
            )
        try:
            return await _start_serve_locked(ServeStartForm(profile=form_data.profile))
        except HTTPException as e:
            if not (stopped_server or jobs):
                raise
            # What was stopped stays stopped: say so, or the refusal reads as if nothing changed.
            was = 'the previous model was stopped' if stopped_server else 'the confirmed jobs were stopped'
            raise HTTPException(
                status_code=e.status_code, detail=f'{was}, but the new one did not start: {e.detail}'
            ) from e


@router.get('/stream')
async def stream_serve(user=Depends(get_admin_user)):
    """Replay buffered history, then tail new lines as they arrive.

    Independent of `_drain_log`'s own read of the subprocess -- this only
    ever reads from `_log_buffer`/a subscriber queue, so a client
    disconnecting (tab navigation) and reconnecting later sees the lines it
    missed (up to `_LOG_BUFFER_LINES`) instead of a blank pane, and does not
    stop the subprocess's stdout from being drained in the meantime.
    """
    if _job is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=ERROR_MESSAGES.NOT_FOUND)

    queue: asyncio.Queue = asyncio.Queue()
    _subscribers.add(queue)
    backlog = list(_log_buffer)

    async def event_stream():
        try:
            for line in backlog:
                yield f'data: {json.dumps({"line": line})}\n\n'
            if _job is not None and not _job.running and queue.empty():
                # The job already ended before this client connected, and
                # everything it ever printed is in `backlog` above.
                yield 'event: done\ndata: {}\n\n'
                return
            while True:
                item = await queue.get()
                if item is _DONE:
                    yield 'event: done\ndata: {}\n\n'
                    return
                yield f'data: {json.dumps({"line": item})}\n\n'
        finally:
            _subscribers.discard(queue)

    return StreamingResponse(event_stream(), media_type='text/event-stream')
