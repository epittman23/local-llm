"""routers/benchmarks/retrieval.py - fetch a retrieval dataset, measure setups on it, read and compare the results.

One job at a time, and never beside a Tests job, a Tune sweep or a
pre-screen: the models run on the CPU those are measuring. A model already
being served is left alone and recorded with the timings; one is not started
meanwhile, and a switch of model asks before it stops the job.

Progress is polled from `/status`, not streamed: a run can last hours, and a
stream held open that long would hold up the backend's shutdown with it.
The job lives in this process, so the backend stops it on exit, and the next
one closes whatever was left open (`startup()`).
"""

from __future__ import annotations

import asyncio
import logging

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, ConfigDict, Field

from local_llm.benchmarks.evaluation.datasets import DatasetError
from local_llm.benchmarks.retrieval import dataset, metrics
from local_llm.benchmarks.retrieval.job import RetrievalJob, close_stale, now_ms
from local_llm.benchmarks.retrieval.setup import RetrievalSetup, SetupRefused
from local_llm.constants import ERROR_MESSAGES
from local_llm.models.benchmarks.retrieval import MAX_SETUPS, BenchmarkRetrievals
from local_llm.utils.auth import get_admin_user

log = logging.getLogger(__name__)

router = APIRouter()

#: Said in place of the reason, which starting a run with an empty setup gives.
CONFIGURED_REFUSED = 'The configured settings cannot be measured as they are. Starting a run with them says why.'

_job: RetrievalJob | None = None
_task: asyncio.Task | None = None
_state: dict | None = None
# Asked to stop: a fetch, or a run that is still being checked, has no RetrievalJob to hold the flag.
_stop_fetch = False
#: True while /start checks a request, which awaits files and the database.
_starting = False


class RetrievalStartForm(BaseModel):
    dataset: str = 'scifact'
    #: One empty setup is the app as it is configured.
    setups: list[RetrievalSetup] = Field(
        default_factory=lambda: [RetrievalSetup()], min_length=1, max_length=MAX_SETUPS
    )
    #: None takes them all. Every document takes hours per embedding model on a laptop.
    queries: int | None = Field(50, ge=1)
    documents: int | None = Field(500, ge=1)
    seed: int = 0

    model_config = ConfigDict(extra='forbid')


class RetrievalFetchForm(BaseModel):
    dataset: str = 'scifact'

    model_config = ConfigDict(extra='forbid')


def running() -> bool:
    """Whether a retrieval job (a run or a fetch) is running or starting."""
    return _starting or (_task is not None and not _task.done())


def running_batch() -> str | None:
    """The batch being scored now, or None; the setups it has finished are not a finished run."""
    return _job.batch_id if running() and _job is not None else None


def _conflict(words: str) -> HTTPException:
    return HTTPException(status_code=status.HTTP_409_CONFLICT, detail=ERROR_MESSAGES.DEFAULT(words))


def _refuse_alongside_other_jobs() -> None:
    from local_llm.routers.benchmarks import embedder, prescreen, serve, tests, tune

    if running():
        raise _conflict('a retrieval job is already running')
    if tests.active():
        raise _conflict('a test job is running')
    if tune.running():
        raise _conflict('a tune sweep is running')
    if prescreen.running():
        raise _conflict('a pre-screen is running')
    if serve._start_lock.locked():
        raise _conflict('a model is being started or stopped on the Server page')
    if embedder.busy():
        raise _conflict('the embedding model is being started or stopped')


def _spawn(state: dict, work) -> None:
    global _task, _state
    _state = {**state, 'started_at': now_ms(), 'ended_at': None, 'error': None}
    current = _state

    async def go() -> None:
        try:
            await work()
        except dataset.Cancelled:
            current['error'] = 'cancelled'
        except Exception as exc:  # reported through /status, not lost with the task
            log.exception('a retrieval job failed')
            current['error'] = str(exc) or exc.__class__.__name__
        finally:
            current['ended_at'] = now_ms()

    _task = asyncio.create_task(go())


def _spec_or_404(name: str) -> dict:
    try:
        return dataset.spec(name)
    except DatasetError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc


@router.get('/options')
async def get_options(user=Depends(get_admin_user)):
    """The datasets, the scores, and the setup the app is configured with (null if it cannot be measured)."""
    from local_llm.routers.retrieval import get_retrieval_config

    try:
        configured, refused = RetrievalSetup().filled(await get_retrieval_config()).model_dump(), None
    except SetupRefused:
        log.warning('the configured retrieval settings cannot be measured', exc_info=True)
        configured, refused = None, CONFIGURED_REFUSED
    described = ('name', 'license', 'homepage', 'citation', 'documents', 'queries')
    return {
        'datasets': [
            {
                'id': name,
                **{key: spec[key] for key in described},
                'bytes': sum(f['bytes'] for f in spec['files'].values()),
                'fetched': dataset.fetched(name),
            }
            for name, spec in dataset.specs().items()
        ],
        'scores': [*(f'recall_at_{k}' for k in metrics.RECALL_AT), 'ndcg_at_10', 'reciprocal_rank'],
        'configured': configured,
        'configured_refused': refused,
    }


@router.post('/fetch')
async def start_fetch(form_data: RetrievalFetchForm, user=Depends(get_admin_user)):
    global _job, _stop_fetch
    _spec_or_404(form_data.dataset)
    _refuse_alongside_other_jobs()
    _job, _stop_fetch = None, False
    _spawn(
        {'job': 'fetch', 'dataset': form_data.dataset},
        lambda: asyncio.to_thread(dataset.fetch, form_data.dataset, should_stop=lambda: _stop_fetch),
    )
    return {'started': True}


@router.post('/start')
async def start_run(form_data: RetrievalStartForm, user=Depends(get_admin_user)):
    global _job, _starting, _stop_fetch
    from local_llm.routers.benchmarks import embedder, serve
    from local_llm.routers.retrieval import get_retrieval_config

    _spec_or_404(form_data.dataset)
    _refuse_alongside_other_jobs()
    _starting, _stop_fetch = True, False
    try:
        job = RetrievalJob(
            name=form_data.dataset,
            setups=form_data.setups,
            queries=form_data.queries,
            documents=form_data.documents,
            seed=form_data.seed,
            config=await get_retrieval_config(),
            served=serve.served,
            embedder=embedder.served(),
        )
        try:
            await job.prepare()
        except (SetupRefused, DatasetError) as exc:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
        if _stop_fetch:
            raise _conflict('the run was cancelled before it started')
        _job = job
        _spawn({'job': 'run', 'dataset': form_data.dataset}, job.run)
    finally:
        _starting = False
    return {'started': True, 'batch_id': job.batch_id}


def _ask_to_stop() -> None:
    global _stop_fetch
    _stop_fetch = True
    if _job is not None:
        _job.stop = True


@router.post('/cancel')
async def cancel(user=Depends(get_admin_user)):
    if not running():
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=ERROR_MESSAGES.NOT_FOUND)
    _ask_to_stop()
    return {'cancelling': True}


@router.get('/status')
async def get_status(user=Depends(get_admin_user)):
    """The current or last job since the backend started: what it is doing, and what went wrong."""
    out = {'active': running(), **(_state or {'job': None})}
    if _job is not None and out['job'] == 'run':
        out |= {
            'batch_id': _job.batch_id,
            'progress': _job.progress if out['active'] else None,
            'finished': _job.finished,
            'setups': len(_job.setups),
            'failures': _job.failures,
            'cancelled': _job.stop,
        }
    return out


@router.get('/runs')
async def list_runs(
    limit: int = Query(50, ge=1, le=500), question_sha: str | None = None, user=Depends(get_admin_user)
):
    return await BenchmarkRetrievals.runs(limit=limit, question_sha=question_sha)


@router.get('/runs/{run_id}')
async def get_run(run_id: str, user=Depends(get_admin_user)):
    run = await BenchmarkRetrievals.get(run_id)
    if run is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=ERROR_MESSAGES.NOT_FOUND)
    return {**run.model_dump(), 'answers': await BenchmarkRetrievals.answers(run_id)}


@router.get('/compare')
async def compare_runs(baseline: str, run_id: list[str] = Query(min_length=1), user=Depends(get_admin_user)):
    """Each run's scores minus the baseline's, query by query, with a 95% interval of the mean difference."""
    runs = {}
    for wanted in (baseline, *run_id):
        run = await BenchmarkRetrievals.get(wanted)
        if run is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=ERROR_MESSAGES.NOT_FOUND)
        if run.status != 'done':
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=f'run {wanted} did not finish')
        runs[wanted] = run
    if len({run.question_sha for run in runs.values()}) > 1:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail='these runs were asked different questions, so their scores cannot be compared',
        )
    scores = {
        wanted: {answer.query_id: answer.scores for answer in await BenchmarkRetrievals.answers(wanted)}
        for wanted in runs
    }
    return {
        'baseline': baseline,
        'queries': len(scores[baseline]),
        'differences': {
            wanted: await asyncio.to_thread(metrics.paired, scores[baseline], scores[wanted]) for wanted in run_id
        },
    }


async def stop_job() -> None:
    """Ask the running job to stop and wait for it; the caller bounds the wait."""
    if not running():
        return
    _ask_to_stop()
    while _starting:
        await asyncio.sleep(0.05)
    if _task is not None and not _task.done():
        await asyncio.wait({_task})


async def startup() -> None:
    closed = await close_stale()
    if closed:
        log.warning('closed %d retrieval run(s) left open by a backend that is gone', closed)
