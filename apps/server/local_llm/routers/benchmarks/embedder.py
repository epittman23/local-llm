"""routers/benchmarks/embedder.py - serve an embedding model beside the chat model.

A second `llama-server`, for the `embedding` serving profiles, always on
127.0.0.1 and LLLM_EMBED_PORT. It is separate from routers/benchmarks/serve.py
on purpose: both may be up at once, and nothing that asks what Serve is
serving (Tests, the chat's model picker, a switch) should be answered with an
embedding model. It is no recorded run either, so no telemetry is kept.

Like the chat model it outlives the backend, and the next one takes it back
from its record. The Retrieval benchmark is what uses it so far; chats go on
embedding with the model chosen in Admin > Settings > Documents.
"""

from __future__ import annotations

import asyncio
import collections
import logging

import aiohttp
from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, ConfigDict

from local_llm.benchmarks.retrieval.setup import ServedEmbedder
from local_llm.benchmarks.serving.fingerprint import config_id
from local_llm.benchmarks.serving.launcher import DEFAULT_HOST, LauncherError, ServeProcess
from local_llm.benchmarks.serving.profiles import KIND_EMBEDDING, ProfileError, resolve
from local_llm.constants import ERROR_MESSAGES
from local_llm.env import DATA_DIR, LLLM_EMBED_PORT
from local_llm.models.benchmarks.profiles import BenchmarkProfiles
from local_llm.utils.auth import get_admin_user

log = logging.getLogger(__name__)

router = APIRouter()

RECORD = DATA_DIR / 'serving' / 'embedder.json'

_job: ServeProcess | None = None
_reader: asyncio.Task | None = None
#: The last lines the server printed, kept after it ends so that a failed load can be explained.
_log: collections.deque[str] = collections.deque(maxlen=200)
#: Whether the last one was asked to stop; one that is gone otherwise ended on its own.
_asked_to_stop = False
# Held across a start or a stop. Every benchmark job refuses to start meanwhile.
_lock = asyncio.Lock()


class EmbedderStartForm(BaseModel):
    profile: str

    model_config = ConfigDict(extra='forbid')


def _conflict(words: str) -> HTTPException:
    return HTTPException(status_code=status.HTTP_409_CONFLICT, detail=ERROR_MESSAGES.DEFAULT(words))


def _running() -> ServeProcess | None:
    return _job if _job is not None and _job.running else None


def busy() -> bool:
    """Whether the embedding model is being started or stopped."""
    return _lock.locked()


def served() -> ServedEmbedder | None:
    """The embedding model that is up, for a retrieval setup to use; None without one."""
    job = _running()
    if job is None:
        return None
    return ServedEmbedder(
        profile=job.config.name,
        alias=job.config.alias,
        # Without the power caps: they change how fast it answers, not what.
        config_id=config_id(job.config),
        url=f'http://{DEFAULT_HOST}:{job.port}/v1',
    )


async def _read_log(job: ServeProcess) -> None:
    async for line in job.lines():
        _log.append(line)
    await job.stop()  # it ended, by /stop or on its own: remove its log file and record


def _follow(job: ServeProcess) -> None:
    global _asked_to_stop, _job, _reader
    _job = job
    _asked_to_stop = False
    _log.clear()
    _reader = asyncio.create_task(_read_log(job))


def _refuse_during_jobs() -> None:
    from local_llm.routers.benchmarks import prescreen, retrieval, tests, tune

    if retrieval.running():
        raise _conflict('a retrieval job is running')
    if tests.active():
        raise _conflict('a test job is running')
    if tune.running():
        raise _conflict('a tune sweep is running')
    if prescreen.running():
        raise _conflict('a pre-screen is running')


@router.post('/start')
async def start_embedder(form_data: EmbedderStartForm, user=Depends(get_admin_user)):
    """Start an embedding profile. Returns once it is spawned; `ready` in /status says when it has loaded."""
    from local_llm.routers.benchmarks.serve import _port_answers

    async with _lock:
        if _running() is not None:
            raise _conflict('an embedding model is already being served')
        entry = await BenchmarkProfiles.get_by_name(form_data.profile, kind=KIND_EMBEDDING)
        if entry is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=ERROR_MESSAGES.NOT_FOUND)
        try:
            config = resolve(entry.to_serving_profile())
        except ProfileError as e:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e)) from e
        if await _port_answers(LLLM_EMBED_PORT):
            raise _conflict(f'something this backend did not start is using port {LLLM_EMBED_PORT} (LLLM_EMBED_PORT)')
        if _reader is not None and not _reader.done():
            # The last server's log is still being read, and would end up in this one's.
            await asyncio.wait({_reader}, timeout=5)
            _reader.cancel()
        _refuse_during_jobs()
        # Host and port are given: LLAMA_HOST and LLAMA_PORT are the chat model's.
        job = ServeProcess(
            config=config,
            host=DEFAULT_HOST,
            port=LLLM_EMBED_PORT,
            record_telemetry=False,
            profile_version_id=entry.version.version_id,
            record_path=RECORD,
        )
        try:
            await job.start()
        except LauncherError as e:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e)) from e
        _follow(job)
    return {'started': True}


@router.post('/stop')
async def stop_embedder(user=Depends(get_admin_user)):
    global _asked_to_stop
    from local_llm.routers.benchmarks import retrieval

    async with _lock:
        job = _running()
        if job is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=ERROR_MESSAGES.NOT_FOUND)
        if retrieval.running():
            raise _conflict('a retrieval job is running')
        _asked_to_stop = True
        await job.stop()
    return {'stopped': True}


@router.get('/status')
async def get_status(user=Depends(get_admin_user)):
    """What is up and whether it has loaded, with its last log lines, also after it ended."""
    from local_llm.routers.benchmarks.serve import _health_ok

    up = served()
    ready = False
    # One taken back may have been started on another port.
    port = (_job.port if up is not None and _job is not None else None) or LLLM_EMBED_PORT
    if up is not None:
        async with aiohttp.ClientSession() as session:
            ready = await _health_ok(session, port)
    return {
        'running': up is not None,
        'ready': ready,
        'profile': up.profile if up else None,
        'model': up.alias if up else None,
        'config_id': up.config_id if up else None,
        'port': port,
        'log': list(_log)[-50:],
        # It stopped without being asked to: a failed load, or a crash, which the log explains.
        'ended': _job is not None and up is None and not _asked_to_stop,
    }


async def startup() -> None:
    """Take back the embedding model an earlier backend left running."""
    job = ServeProcess.adopt(RECORD)
    if job is not None:
        _follow(job)
        log.info('Took back the served embedding model %s, started by an earlier backend', job.config.name)


async def shutdown() -> None:
    """Stop it when the backend exits for good (routers/benchmarks/__init__.py's shutdown())."""
    job = _running()
    if job is not None:
        log.info('Stopping the served embedding model')
        await job.stop()
