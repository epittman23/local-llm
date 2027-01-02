import asyncio
import contextlib
import logging
from collections.abc import Awaitable, Callable

from fastapi import APIRouter

from local_llm.benchmarks.serving import recorded_run
from local_llm.routers.benchmarks import (
    answers,
    compare,
    embedder,
    live,
    overview,
    prescreen,
    profiles,
    report,
    retrieval,
    serve,
    tests,
)

log = logging.getLogger(__name__)

router = APIRouter()
router.include_router(overview.router, prefix='/overview')
router.include_router(serve.router, prefix='/serve')
router.include_router(profiles.router, prefix='/profiles')
router.include_router(live.router, prefix='/live')
router.include_router(tests.router, prefix='/tests')
router.include_router(compare.router, prefix='/compare')
router.include_router(answers.router, prefix='/answers')
router.include_router(report.router, prefix='/report')
router.include_router(prescreen.router, prefix='/prescreen')
router.include_router(retrieval.router, prefix='/retrieval')
router.include_router(embedder.router, prefix='/embedder')

try:
    from local_llm.routers.benchmarks import tune

    router.include_router(tune.router, prefix='/tune')
except ImportError:
    # benchmarks.tune (the config-search engine) is ported separately and
    # may not exist yet in every checkout of this branch -- every other
    # page works without it, so its absence should not break the rest of
    # the Benchmarks feature.
    tune = None

# Per job; ServeProcess.stop() bounds itself (three 5 s graces).
_JOB_STOP_TIMEOUT = 20.0


async def _stop_job(stop: Callable[[], Awaitable[None]]) -> None:
    """Wait up to _JOB_STOP_TIMEOUT for one job to stop, then go on regardless.

    A job that ignores cancellation is left to finish on its own rather than
    hold up the rest of the shutdown and its `==>` markers.
    """
    with contextlib.suppress(TimeoutError):
        async with asyncio.timeout(_JOB_STOP_TIMEOUT):
            await stop()


def running_jobs() -> list[str]:
    """The benchmark jobs running now: 'tests', 'tune', 'prescreen' and 'retrieval'."""
    return serve._running_jobs()


def served() -> str | None:
    """The profile being served, or None."""
    return serve.served()


async def shutdown(*, keep_served: bool = False) -> None:
    """Stop every benchmark job, then the served chat and embedding models, for a backend exiting for good.

    main.py's lifespan calls this only when LLLM_STOP_JOBS_ON_SHUTDOWN is set
    (the desktop app's backend); otherwise the served model deliberately
    outlives the backend. Jobs first: a sweep stops its own candidate server, and a
    Tests run would only fail against a model already stopped. A pre-screen
    and its dashboard count as jobs. The `==>` lines are the markers the
    desktop app's progress dialog follows. `keep_served` is for a refresh
    (utils/refresh.py): the next backend takes the served models back.
    """
    sweeping = tune is not None and tune.running()
    if sweeping or tests.active() or prescreen.running() or prescreen.dashboard_running() or retrieval.running():
        log.info('==> Stopping benchmark jobs')
        await _stop_job(tests.shutdown)
        if tune is not None:
            await _stop_job(tune.shutdown)
        await _stop_job(prescreen.shutdown)
        await _stop_job(retrieval.stop_job)
        log.info('==> Stopped benchmark jobs')
    if not keep_served:
        await embedder.shutdown()
        await serve.shutdown()


async def startup() -> None:
    """At backend startup: take back the served models, close a run, pre-screen or retrieval run left open."""
    try:
        await serve.startup()
    except Exception:  # startup must go on; the model is then left as it runs
        log.exception('the served model could not be taken back')
    try:
        await embedder.startup()
    except Exception:  # as above
        log.exception('the served embedding model could not be taken back')
    try:
        await recorded_run.active_run()
    except Exception:  # startup must go on; the next Serve closes it
        log.exception('a run left open could not be closed')
    try:
        await prescreen.startup()
    except Exception:  # startup must go on; the next pre-screen start retries it
        log.exception('the pre-screen startup check failed')
    try:
        await retrieval.startup()
    except Exception:  # startup must go on; the next start of the backend retries it
        log.exception('the retrieval startup check failed')


async def stop_in_process_jobs() -> None:
    """Stop a running pre-screen or retrieval job at every backend shutdown, LLLM_STOP_JOBS_ON_SHUTDOWN or not.

    Unlike a served model, a pre-screen cannot outlive its backend: the
    orchestrator choosing the next point runs in this process. Left alone,
    its llama-bench would hold the GPU with nothing to record the result.
    The dashboard is left running, as llama-server is. A retrieval job runs in
    this process altogether, and stopping it drops its collection.
    """
    if prescreen.running():
        log.info('Stopping the running pre-screen')
        await _stop_job(prescreen.stop_sweep)
    if retrieval.running():
        log.info('Stopping the running retrieval job')
        await _stop_job(retrieval.stop_job)
