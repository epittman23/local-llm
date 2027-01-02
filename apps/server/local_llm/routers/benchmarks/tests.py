"""routers/benchmarks/tests.py - run a benchmark suite against the serving model, live.

`prepare_suite()`/`run_items()` in benchmarks.runner already do the real
work (interleaving, resume, grading, recording) and were already designed
to be driven by a web UI's on_record/should_stop callbacks -- this router
is the job log/SSE plumbing around them, replacing the original
dashboard's in-process background-thread version with a background task.
Each job's events are kept until the next job starts, so a page that
leaves and comes back (or a second tab) replays the job from its start.
"""

from __future__ import annotations

import asyncio
import json
import time
from collections import Counter
from typing import Literal

import aiohttp
from fastapi import APIRouter, Depends, HTTPException, Request, status
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, ConfigDict, Field, model_validator

from local_llm.benchmarks.evaluation import grading, harness, livecodebench_data, runner
from local_llm.benchmarks.evaluation.adapters import ADAPTERS_DIR, load_adapters
from local_llm.benchmarks.evaluation.datasets import (
    INCREMENTS_KIND,
    DatasetError,
    dataset_identity,
    fetch_one,
    read_items,
    short_revision,
)
from local_llm.benchmarks.evaluation.suites import SUITES_DIR, filter_items
from local_llm.constants import ERROR_MESSAGES
from local_llm.utils.auth import get_admin_user

router = APIRouter()

TERMINAL = ('done', 'error')

#: The bounds of a run's time limit per item (`time_limit_s`): 1 minute to 4
#: hours, the Tests form's 1 to 240 minutes.
TIME_LIMIT_MIN_S = 60
TIME_LIMIT_MAX_S = 4 * 60 * 60


class _JobLog:
    """One Tests job's events, in order, for every /stream reader to replay.

    The first event names the job (`run`, `fetch`, `selfcheck` or `item`)
    and when it started, and the terminal `done` or `error` carries when it
    ended, so a reader that attaches late still knows what it is following
    and how long it took. Replaying from the start, rather than handing each
    event to one reader, is what lets the page leave and come back to a job
    (or open it in a second tab) without losing what was already shown. The
    log lives until the next job starts or the backend restarts.

    Everything runs on the event loop: worker threads reach `put_nowait`
    through `loop.call_soon_threadsafe`.
    """

    def __init__(self, kind: str, *, on_served: bool = False, asked: dict | None = None) -> None:
        self.kind = kind
        # `asked` is what the job was started with, in its header: a page opened before
        # the suite is prepared, or on a job that was refused, can then still name it.
        #: Whether its items are answered by the model Serve is serving.
        self.on_served = on_served
        self.events: list[dict] = [{'type': 'job', 'job': kind, 'started_at': _now_ms(), **(asked or {})}]
        self._changed = asyncio.Event()

    def put_nowait(self, event: dict) -> None:
        if event['type'] in TERMINAL:
            event = {**event, 'ended_at': _now_ms()}
        self.events.append(event)
        # Wake every waiting reader, and give later ones a fresh event to wait on.
        changed, self._changed = self._changed, asyncio.Event()
        changed.set()

    async def put(self, event: dict) -> None:
        self.put_nowait(event)

    async def follow(self):
        """Every event from the first, then each new one, until the job's `done` or `error`."""
        i = 0
        while True:
            while i < len(self.events):
                event = self.events[i]
                i += 1
                yield event
                if event['type'] in TERMINAL:
                    return
            await self._changed.wait()


def _now_ms() -> int:
    return int(time.time() * 1000)


_task: asyncio.Task | None = None
_log: _JobLog | None = None
_cancel = False


class FetchForm(BaseModel):
    benchmarks: list[str] | None = None  # None: every benchmark
    force: bool = False
    # LiveCodeBench's release increments to fetch (test.jsonl ... test6.jsonl).
    # None or empty fetches none of them: together they are 4.5 GB.
    increments: list[str] | None = None

    model_config = ConfigDict(extra='forbid')


class SelfcheckForm(BaseModel):
    benchmarks: list[str] | None = None

    model_config = ConfigDict(extra='forbid')


#: Where the items go: the llama-server being measured, or a cloud model entry's own connection, which sends them to
#: that provider and is paid for. Stated by the caller, never inferred from the entry.
Target = Literal['local', 'cloud']


class _Targeted(BaseModel):
    """What both forms say about what answers, and where the items go."""

    # The system prompt file of a bare run; an entry brings its own.
    system: str | None = None
    # How long one item may take, in seconds; past it the item is recorded as
    # `timeout` and the run goes on. None is LLAMA_TEST_TIMEOUT, else 15 min.
    time_limit_s: int | None = Field(None, ge=TIME_LIMIT_MIN_S, le=TIME_LIMIT_MAX_S)

    # A Workspace model entry to answer through the app's chat pipeline
    # (benchmarks/evaluation/harness.py); None sends the item straight to
    # llama-server.
    harness_model: str | None = None
    target: Target = 'local'

    @model_validator(mode='after')
    def _a_cloud_run_names_its_entry(self):
        if self.target == 'cloud' and not self.harness_model:
            raise ValueError('a cloud run needs harness_model, the model entry to answer through')
        return self


class ItemForm(_Targeted):
    benchmark: str
    item_id: str
    profile: str | None = None

    model_config = ConfigDict(extra='forbid')


class TestsRunForm(_Targeted):
    suite: str
    profile: str | None = None
    # Some of the tier's benchmarks; None is all of them. `benchmark` is the older way to name one.
    benchmarks: list[str] | None = Field(None, min_length=1)
    benchmark: str | None = None
    slice: str | None = None
    resume: bool = False
    # The release-date window a windowed benchmark (LiveCodeBench) draws its
    # problems from, as YYYY-MM-DD. Without window_min it is left out of a
    # tier; window_max None means no upper bound.
    window_min: str | None = None
    window_max: str | None = None

    model_config = ConfigDict(extra='forbid')

    @model_validator(mode='after')
    def _names_its_benchmarks_once(self):
        if self.benchmark and self.benchmarks is not None:
            raise ValueError('give benchmarks or benchmark, not both')
        return self

    def chosen(self) -> list[str] | None:
        return [self.benchmark] if self.benchmark else self.benchmarks


def _windows() -> dict[str, dict]:
    """Each windowed benchmark's increments, which are fetched, and the dates those cover."""
    out = {}
    for name, adapter in sorted(load_adapters().items()):
        if not adapter.get('window'):
            continue
        have = livecodebench_data.present(adapter)
        incs = [
            {
                'name': inc['name'],
                'bytes': inc['bytes'],
                'items': inc['items'],
                'first': inc['first'],
                'last': inc['last'],
                'fetched': inc['name'] in have,
            }
            for inc in livecodebench_data.increments(adapter)
        ]
        fetched = [inc for inc in incs if inc['fetched']]
        out[name] = {
            'increments': incs,
            'date_range': [min(i['first'] for i in fetched), max(i['last'] for i in fetched)] if fetched else None,
        }
    return out


@router.get('/options')
async def get_options(user=Depends(get_admin_user)):
    return {
        'tiers': sorted(p.stem for p in SUITES_DIR.glob('*.toml')),
        'benchmarks': sorted(p.stem for p in ADAPTERS_DIR.glob('*.toml')),
        'systems': runner.system_names(),
        'windows': await asyncio.to_thread(_windows),
    }


async def _run_suite(form: TestsRunForm, log: _JobLog, request: Request | None = None, user=None) -> None:
    global _cancel
    passed = attempted = 0
    try:
        try:
            window = livecodebench_data.parse_window(form.window_min, form.window_max)
        except ValueError as exc:
            raise runner.SuiteLoadError(f'bad release-date window: {exc}') from exc
        async with aiohttp.ClientSession() as session:
            ctx, todo, skipped = await runner.prepare_suite(
                session,
                suite_name=form.suite,
                profile_name=form.profile,
                benchmarks=form.chosen(),
                item_slice=form.slice,
                system_name=form.system,
                resume=form.resume,
                harness_entry=form.harness_model,
                target=form.target,
                source_request=request,
                user=user,
                window=window,
                time_limit_s=form.time_limit_s,
            )
            total = len(todo)
            await log.put(
                {
                    'type': 'start',
                    'suite_run_id': ctx['suite_run_id'],
                    'total': total,
                    'skipped': len(skipped),
                    'tier': ctx['tier'],
                    'model': ctx['model'],
                    'model_entry': form.harness_model,
                    'window': livecodebench_data.window_text(window) if window else None,
                    'notes': ctx.get('notes') or [],
                }
            )

            async def on_ask(row: dict) -> None:
                await log.put(
                    {'type': 'asking', 'benchmark': row['benchmark'], 'item_id': row['item_id'], 'at': _now_ms()}
                )

            async def on_record(record: dict) -> None:
                nonlocal passed, attempted
                if record['outcome'] != 'skipped':
                    attempted += 1
                    if record['outcome'] == 'pass':
                        passed += 1
                await log.put(
                    {
                        'type': 'item',
                        'benchmark': record['benchmark'],
                        'item_id': record['item_id'],
                        'outcome': record['outcome'],
                        'reason': record.get('reason', ''),
                        'at': _now_ms(),
                        'wall_ms': record.get('wall_ms'),
                        # Null for a bare item, which has no tools to call.
                        'tool_calls': (record.get('harness_stats') or {}).get('tool_calls'),
                        'i': attempted,
                        'total': total,
                        'passed': passed,
                        'attempted': attempted,
                    }
                )

            def should_stop() -> bool:
                return _cancel

            await runner.run_items(session, todo, ctx, on_ask=on_ask, on_record=on_record, should_stop=should_stop)
        await log.put({'type': 'done', 'passed': passed, 'attempted': attempted, 'cancelled': _cancel})
    except runner.SuiteLoadError as exc:
        await log.put({'type': 'error', 'message': str(exc)})
    except runner.ServerGone as exc:
        await log.put({'type': 'error', 'message': f'server gone: {exc}'})
    except harness.HarnessRefused as exc:
        await log.put({'type': 'error', 'message': f'not recorded: {exc}'})
    except Exception as exc:  # noqa: BLE001 - reported to the client, not swallowed silently
        await log.put({'type': 'error', 'message': str(exc)})


_STOPPED_WITH_THE_BACKEND = 'the backend stopped this job'
#: What a cancelled job's log ends with: why it was stopped (shutdown() sets it).
_stop_reason = _STOPPED_WITH_THE_BACKEND


def _refuse_during_a_switch() -> None:
    """409 while a model is being started or stopped from the Server page or the chat's picker, as Pre-screen does."""
    from local_llm.routers.benchmarks import embedder
    from local_llm.routers.benchmarks import serve as serve_router

    if embedder.busy():
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=ERROR_MESSAGES.DEFAULT('the embedding model is being started or stopped'),
        )
    if serve_router._start_lock.locked():
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=ERROR_MESSAGES.DEFAULT('a model is being started or stopped on the Server page'),
        )


def active() -> bool:
    """Whether a Tests job (a run, fetch, selfcheck or one item) is running."""
    return _task is not None and not _task.done()


def on_served_model() -> str | None:
    """The job the served model is answering now (`run` or `item`), or None.

    A fetch and a self-check ask no model, and a cloud job asks OpenRouter's,
    so the served model can stop without ending any of them.
    """
    return _log.kind if _log is not None and _log.on_served and active() else None


def running_run() -> str | None:
    """The suite run being graded now, or None."""
    if _log is None or not active():
        return None
    return next((e.get('suite_run_id') for e in _log.events if e['type'] == 'start'), None)


def _asked(form: _Targeted, **more) -> dict:
    """What a job asks and of whom, for its header."""
    return {
        'model_entry': form.harness_model,
        'target': form.target,
        'system': form.system,
        'time_limit_s': form.time_limit_s,
        **more,
    }


def _start(kind: str, job, *, on_served: bool = False, asked: dict | None = None) -> dict:
    """Run `job(log)` as the one Tests job, streamed by /stream.

    One at a time, and never alongside a tune sweep, a pre-screen or a retrieval job: a fetch
    would change the datasets under a run, and any of them would compete
    with a sweep for the server, the GPU and the CPU it is measuring.
    """
    global _task, _log, _cancel, _stop_reason
    from local_llm.routers.benchmarks import prescreen as prescreen_router
    from local_llm.routers.benchmarks import retrieval as retrieval_router
    from local_llm.routers.benchmarks import tune as tune_router

    if active():
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT, detail=ERROR_MESSAGES.DEFAULT('another test job is already running')
        )
    if tune_router.running():
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT, detail=ERROR_MESSAGES.DEFAULT('a tune sweep is running')
        )
    if prescreen_router.running():
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT, detail=ERROR_MESSAGES.DEFAULT('a pre-screen is running')
        )
    if retrieval_router.running():
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT, detail=ERROR_MESSAGES.DEFAULT('a retrieval job is running')
        )
    _refuse_during_a_switch()
    log = _log = _JobLog(kind, on_served=on_served, asked=asked)
    _cancel = False
    _stop_reason = _STOPPED_WITH_THE_BACKEND

    async def run() -> None:
        try:
            await job(log)
        except asyncio.CancelledError:
            # End the log, so no reader waits on it forever. No reason: the user stopped it.
            if _stop_reason is None:
                log.put_nowait({'type': 'done', 'cancelled': True})
            else:
                log.put_nowait({'type': 'error', 'message': _stop_reason})
            raise

    _task = asyncio.create_task(run())
    return {'started': True}


def _benchmarks(names: list[str] | None) -> list[str]:
    """The named benchmarks, all of them for None; 404 for a name no adapter defines.

    Each name becomes a path under the datasets directory, so only adapter ids
    are accepted, never anything a client makes up.
    """
    known = sorted(load_adapters())
    if names is None:
        return known
    unknown = [n for n in names if n not in known]
    if unknown or not names:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=ERROR_MESSAGES.DEFAULT(f'no benchmark {", ".join(map(repr, unknown)) or "given"}'),
        )
    return list(dict.fromkeys(names))


@router.post('/run')
async def start_run(request: Request, form_data: TestsRunForm, user=Depends(get_admin_user)):
    chosen = form_data.chosen()
    if chosen is not None:
        chosen = _benchmarks(chosen)
    return _start(
        'run',
        lambda log: _run_suite(form_data, log, request, user),
        on_served=form_data.target == 'local',
        asked=_asked(form_data, tier=form_data.suite, benchmarks=chosen),
    )


def _short_revision(manifest: dict) -> str:
    return short_revision(manifest.get('revision') or manifest.get('content_sha256', ''))


def _dataset_status() -> list[dict]:
    out = []
    for name, adapter in sorted(load_adapters().items()):
        try:
            manifest = dataset_identity(name)
        except DatasetError as exc:
            # One bad vendored file is that row's problem, not the panel's.
            out.append(
                {
                    'benchmark': name,
                    'name': adapter.get('name', name),
                    'fetched': False,
                    'vendored': True,
                    'n_items': None,
                    'revision': None,
                    'fetched_at': None,
                    'calibrated_at': None,
                    'n_checked': None,
                    'n_ungradeable': None,
                    'calibration_stale': str(exc),
                }
            )
            continue
        calibration = grading.read_calibration(name)
        row = {
            'benchmark': name,
            'name': adapter.get('name', name),
            'fetched': manifest is not None,
            # In the repository: there is nothing to fetch, and Fetch only verifies it.
            'vendored': bool(manifest and manifest.get('vendored')),
            'n_items': manifest.get('n_items') if manifest else None,
            'revision': _short_revision(manifest) if manifest else None,
            'fetched_at': manifest.get('fetched_at') if manifest else None,
            'calibrated_at': calibration.get('checked_at') if calibration else None,
            'n_checked': calibration.get('n_checked') if calibration else None,
            'n_ungradeable': calibration.get('n_ungradeable') if calibration else None,
            'calibration_stale': grading.calibration_stale(name) if manifest else '',
        }
        out.append(row)
    return out


@router.get('/datasets')
async def get_datasets(user=Depends(get_admin_user)):
    """Each benchmark's dataset: fetched or not, its revision, and its calibration."""
    # calibration_stale starts the grading interpreter to fingerprint it.
    return await asyncio.to_thread(_dataset_status)


@router.post('/fetch')
async def start_fetch(form_data: FetchForm, user=Depends(get_admin_user)):
    names = _benchmarks(form_data.benchmarks)
    adapters = load_adapters()

    async def job(log: _JobLog) -> None:
        loop = asyncio.get_running_loop()
        try:
            for name in names:
                if _cancel:
                    break
                adapter = adapters[name]
                if (adapter.get('fetch') or {}).get('kind') == INCREMENTS_KIND:
                    if not form_data.increments:
                        await log.put(
                            {'type': 'progress', 'benchmark': name, 'message': 'no increments chosen, so none fetched'}
                        )
                        continue
                    before = dataset_identity(name)
                    manifest = await asyncio.to_thread(
                        livecodebench_data.fetch,
                        adapter,
                        form_data.increments,
                        force=form_data.force,
                        progress=_progress(loop, log, name),
                        should_stop=lambda: _cancel,
                    )
                else:
                    await log.put({'type': 'progress', 'benchmark': name, 'message': 'fetching'})
                    before = dataset_identity(name)
                    manifest = await asyncio.to_thread(fetch_one, adapter, form_data.force)
                await log.put(
                    {
                        'type': 'dataset',
                        'benchmark': name,
                        'n_items': manifest.get('n_items'),
                        'revision': _short_revision(manifest),
                        'fetched': manifest is not before and manifest != before,
                        'vendored': bool(manifest.get('vendored')),
                    }
                )
            await log.put({'type': 'done', 'cancelled': _cancel})
        except livecodebench_data.Cancelled:
            await log.put({'type': 'done', 'cancelled': True})
        except Exception as exc:  # noqa: BLE001 - reported to the client
            await log.put({'type': 'error', 'message': str(exc)})

    return _start('fetch', job)


def _progress(loop: asyncio.AbstractEventLoop, log: _JobLog, name: str):
    """A progress callback for a fetch running in a worker thread."""

    def report(message: str) -> None:
        loop.call_soon_threadsafe(log.put_nowait, {'type': 'progress', 'benchmark': name, 'message': message})

    return report


class _Cancelled(Exception):
    pass


@router.post('/selfcheck')
async def start_selfcheck(form_data: SelfcheckForm, user=Depends(get_admin_user)):
    names = _benchmarks(form_data.benchmarks)
    adapters = load_adapters()

    async def job(log: _JobLog) -> None:
        loop = asyncio.get_running_loop()
        try:
            # Every dataset's items first, so the page counts the whole selfcheck
            # against one total, not each benchmark's in turn. One not downloaded
            # (DatasetError) is left out here and fails below, where it always did;
            # any other read error ends the job here, before anything is written.
            planned: dict[str, list[dict]] = {}
            for name in names:
                if _cancel:
                    break
                if grading.calibratable(adapters[name]):
                    try:
                        planned[name], _ = filter_items(adapters[name], await asyncio.to_thread(read_items, name))
                    except DatasetError:
                        pass
            await log.put({'type': 'start', 'total': sum(map(len, planned.values())), 'skipped': 0})
            for name in names:
                if _cancel:
                    break
                adapter = adapters[name]
                if not grading.calibratable(adapter):
                    message = grading.NOT_CALIBRATABLE
                    await log.put({'type': 'progress', 'benchmark': name, 'message': message})
                    continue
                if name in planned:
                    items = planned[name]
                else:
                    items, _ = filter_items(adapter, await asyncio.to_thread(read_items, name))
                total = len(items)
                await log.put({'type': 'progress', 'benchmark': name, 'message': 'checking', 'total': total})
                counts = {'i': 0, 'passed': 0}

                def on_item(iid: str, outcome: str, reason: str, name=name, total=total, counts=counts) -> None:
                    # In the grading thread: stop on cancel, before anything is written.
                    if _cancel:
                        raise _Cancelled()
                    counts['i'] += 1
                    counts['passed'] += outcome == grading.PASS
                    event = {
                        'type': 'reference',
                        'benchmark': name,
                        'item_id': iid,
                        'outcome': outcome,
                        'reason': reason,
                        'i': counts['i'],
                        'total': total,
                        'passed': counts['passed'],
                    }
                    loop.call_soon_threadsafe(log.put_nowait, event)

                record = await asyncio.to_thread(grading.calibrate, name, adapter, items, on_item)
                await asyncio.to_thread(grading.write_calibration, name, record)
                await log.put(
                    {
                        'type': 'calibrated',
                        'benchmark': name,
                        'n_checked': record['n_checked'],
                        'n_ungradeable': record['n_ungradeable'],
                    }
                )
            await log.put({'type': 'done', 'cancelled': _cancel})
        except _Cancelled:
            await log.put({'type': 'done', 'cancelled': True})
        except Exception as exc:  # noqa: BLE001 - reported to the client
            await log.put({'type': 'error', 'message': str(exc)})

    return _start('selfcheck', job)


@router.post('/item')
async def start_item(request: Request, form_data: ItemForm, user=Depends(get_admin_user)):
    """Ask and grade one item against what is being served; nothing is recorded."""
    (name,) = _benchmarks([form_data.benchmark])

    async def job(log: _JobLog) -> None:
        try:
            async with aiohttp.ClientSession() as session:
                result = await runner.run_one(
                    session,
                    benchmark=name,
                    item=form_data.item_id,
                    profile_name=form_data.profile,
                    system_name=form_data.system,
                    harness_entry=form_data.harness_model,
                    target=form_data.target,
                    source_request=request,
                    user=user,
                    time_limit_s=form_data.time_limit_s,
                )
            await log.put({'type': 'result', **result})
            await log.put({'type': 'done', 'cancelled': False})
        except runner.ServerGone as exc:
            await log.put({'type': 'error', 'message': f'server gone: {exc}'})
        except harness.HarnessRefused as exc:
            await log.put({'type': 'error', 'message': f'not recorded: {exc}'})
        except Exception as exc:  # noqa: BLE001 - reported to the client
            await log.put({'type': 'error', 'message': str(exc)})

    return _start(
        'item',
        job,
        on_served=form_data.target == 'local',
        asked=_asked(form_data, benchmark=name, item_id=form_data.item_id),
    )


async def shutdown(reason: str = 'the backend stopped this job') -> None:
    """Cancel a running Tests job and wait for it; its log ends with `reason`.

    The cooperative flag first, so a run stops between items, then the task
    itself. A grade already in its worker thread finishes on its own timeout
    and kills its subprocess's group on the way out
    (benchmarks.evaluation.grading). The caller bounds the wait.
    """
    global _cancel, _stop_reason
    if not active():
        return
    _cancel = True
    _stop_reason = reason
    _task.cancel()
    await asyncio.wait({_task})


@router.post('/cancel')
async def cancel_run(user=Depends(get_admin_user)):
    """Stop the running job: between items, or at once for one item, which has no between."""
    global _cancel, _stop_reason
    if _task is None or _task.done():
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=ERROR_MESSAGES.NOT_FOUND)
    # Once: a second cancel would interrupt the first one's cleanup.
    if not _cancel and _log is not None and _log.events[0]['job'] == 'item':
        _stop_reason = None
        _task.cancel()
    _cancel = True
    return {'cancelling': True}


@router.get('/stream')
async def stream_run(user=Depends(get_admin_user)):
    """The current or last Tests job, replayed from its start and then followed live; 404 before any job."""
    log = _log
    if log is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=ERROR_MESSAGES.NOT_FOUND)

    async def event_stream():
        async for message in log.follow():
            yield f'data: {json.dumps(message)}\n\n'

    return StreamingResponse(event_stream(), media_type='text/event-stream')


@router.get('/status')
async def tests_status(user=Depends(get_admin_user)):
    """The current or last Tests job, read from its log without following it.

    `{active, job, suite_run_id, started_at, progress}`: the section's status chip names
    a running job from it, and Answers refreshes the run being graded. Unlike
    /stream it holds nothing open, so it is cheap to poll. `suite_run_id` is
    null until a run has prepared its suite, and always for the other jobs.
    `progress` counts what the job has graded so far, a resumed run's earlier
    items left out of both `done` and `total`; null until the total is known.
    """
    log = _log
    if log is None:
        return {'active': False, 'job': None, 'suite_run_id': None, 'started_at': None, 'progress': None}
    first = log.events[0]
    start = next((e for e in log.events if e['type'] == 'start'), None)
    return {
        'active': active(),
        'job': first['job'],
        'suite_run_id': (start or {}).get('suite_run_id'),
        'started_at': first['started_at'],
        'progress': _graded_so_far(log.events, start) if start else None,
    }


def _graded_so_far(events: list[dict], start: dict) -> dict:
    # A self-check grades reference answers, which it logs as `reference`.
    outcomes = Counter(e['outcome'] for e in events if e['type'] in ('item', 'reference') and e.get('outcome'))
    return {
        'done': outcomes.total(),
        'total': start.get('total') or 0,
        'outcomes': dict(outcomes),
        'tier': start.get('tier'),
        'model': start.get('model'),
        'model_entry': start.get('model_entry'),
    }
