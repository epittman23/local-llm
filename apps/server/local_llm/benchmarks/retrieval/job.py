"""benchmarks/retrieval/job.py - ask one question of several setups, one after another, and record each.

`prepare()` refuses everything that can be refused before the long work
starts. `run()` then takes the setups by the index they need: each index is
built once, asked by every setup that shares it, and dropped. Two models are in
memory at most, an embedder and a reranker.

A setup that fails is recorded as failed and the next one goes on, since a
batch may run for hours unwatched. (One whose models do not load has no row,
only an entry in `failures`: its number formats, part of its identity, are not
known.) Cancelling is a flag looked at between
documents and between queries, never a cancelled task: that would leave the
thread storing documents running on after its collection was dropped.
"""

from __future__ import annotations

import asyncio
import logging
import os
import platform
import time
from collections.abc import Callable
from importlib.metadata import version
from itertools import groupby

from local_llm.benchmarks.retrieval import dataset, metrics, runner
from local_llm.benchmarks.retrieval.setup import RetrievalSetup, ServedEmbedder, SetupRefused, fingerprint, sha
from local_llm.benchmarks.serving import power_cap
from local_llm.models.benchmarks.retrieval import BenchmarkRetrievalAnswerModel, BenchmarkRetrievals

log = logging.getLogger(__name__)


def _cpu() -> str | None:
    try:
        with open('/proc/cpuinfo', encoding='utf-8') as handle:
            return next(line.split(':', 1)[1].strip() for line in handle if line.startswith('model name'))
    except (OSError, StopIteration):
        return platform.processor() or None


def environment(served: str | None) -> dict:
    """What the timings depend on."""
    import torch

    from local_llm.env import DEVICE_TYPE

    return {
        'cpu': _cpu(),
        'threads': torch.get_num_threads(),
        'device': DEVICE_TYPE,
        'served_model': served,
        **{package: version(package) for package in ('torch', 'transformers', 'sentence-transformers')},
    }


def _percentile(values: list[float], share: float) -> float:
    ordered = sorted(values)
    return ordered[min(len(ordered) - 1, round(share * (len(ordered) - 1)))]


class _NoIndex(Exception):
    """The index could not be built, so no setup that shares it can be asked."""


class RetrievalJob:
    def __init__(
        self,
        *,
        name: str,
        setups: list[RetrievalSetup],
        queries: int | None,
        documents: int | None,
        seed: int,
        config,
        served: Callable[[], str | None] = lambda: None,
        embedder: ServedEmbedder | None = None,
    ) -> None:
        self.batch_id = BenchmarkRetrievals.new_id()
        self.name, self.queries, self.documents, self.seed = name, queries, documents, seed
        self.config, self.served, self.embedder = config, served, embedder
        self.asked_for = setups
        self.setups: list[RetrievalSetup] = []
        self.question: dataset.Question | None = None
        self.stop = False
        #: What the job is doing now, for the status endpoint.
        self.progress: dict = {'stage': 'starting', 'done': 0, 'total': 0, 'setup': None}
        self.finished = 0
        self.failures: list[dict] = []

    async def prepare(self) -> None:
        filled = [setup.filled(self.config, self.embedder) for setup in self.asked_for]
        for n, setup in enumerate(filled):
            # What the models' stored formats turn out to be is only known once they are loaded.
            if any(self._same(setup, other) for other in filled[:n]):
                raise SetupRefused(f'setup {n + 1} would search exactly as an earlier one does')
            if setup.hybrid and setup.reranking_model:
                await asyncio.to_thread(runner.check_on_disk, setup.reranking_model)
            if setup.served is not None:
                await runner.check_served(setup.served)
            else:
                await asyncio.to_thread(runner.check_on_disk, setup.embedding_model or '')
        data = await asyncio.to_thread(dataset.read, self.name)
        self.question = dataset.ask(self.name, data, queries=self.queries, documents=self.documents, seed=self.seed)
        # Setups that share an index become neighbours, in the order their first one was given.
        first = {}
        for setup in filled:
            first.setdefault(setup.index_key(), len(first))
        self.setups = sorted(filled, key=lambda setup: first[setup.index_key()])

    @staticmethod
    def _same(one: RetrievalSetup, other: RetrievalSetup) -> bool:
        return one.index_key() == other.index_key() and fingerprint(
            one, embedding_dtype=one.embedding_format, reranking_dtype=one.reranking_format
        ) == fingerprint(other, embedding_dtype=other.embedding_format, reranking_dtype=other.reranking_format)

    async def _on(self, event: dict) -> None:
        stage = 'indexing' if event['type'] == 'indexed' else 'asking'
        self.progress = {**self.progress, 'stage': stage, 'done': event['done'], 'total': event['total']}

    def _stage(self, stage: str, setup: RetrievalSetup) -> None:
        place = self.setups.index(setup) + 1
        self.progress = {
            'stage': stage,
            'done': 0,
            'total': 0,
            'setup': {'number': place, 'of': len(self.setups), 'label': setup.label},
        }

    async def run(self) -> None:
        for _, sharing in groupby(self.setups, key=RetrievalSetup.index_key):
            if self.stop:
                return
            await self._run_group(list(sharing))
            runner.free_memory()

    async def _run_group(self, setups: list[RetrievalSetup]) -> None:
        from local_llm.retrieval.utils import BENCHMARK_COLLECTION_PREFIX

        collection = f'{BENCHMARK_COLLECTION_PREFIX}{BenchmarkRetrievals.new_id()}'
        self._stage('loading', setups[0])
        try:
            embedder, embedding_dtype = await runner.load_embedder(setups[0])
        except Exception as exc:
            log.exception('the embedding model of a retrieval run did not load')
            for setup in setups:
                self._failed(setup, exc)
            return
        index: runner.Index | None = None
        try:
            for asked, setup in enumerate(setups, 1):
                if self.stop:
                    return
                try:
                    index = await self._run_setup(setup, embedder, embedding_dtype, collection, index)
                except _NoIndex as exc:
                    # It has recorded its own failure; the setups after it share the missing index.
                    for later in setups[asked:]:
                        self._failed(later, exc)
                    return
                runner.free_memory()
        finally:
            try:
                await runner.drop(collection)
            except Exception:  # the next startup drops it; the setups after it go on
                log.exception('the collection %s could not be dropped', collection)

    async def _run_setup(
        self, setup: RetrievalSetup, embedder, embedding_dtype: str, collection: str, index: runner.Index | None
    ) -> runner.Index | None:
        """Ask one setup and record it. Returns the index, built here when there is none yet."""
        assert self.question is not None
        question = self.question
        run_id = BenchmarkRetrievals.new_id()
        opened = False
        try:
            self._stage('loading', setup)
            reranker, reranking_dtype = await runner.load_reranker(setup)
            print_ = fingerprint(setup, embedding_dtype=embedding_dtype, reranking_dtype=reranking_dtype)
            environment_ = await asyncio.to_thread(environment, self.served())
            if setup.served is not None:
                environment_['embedding_server_build'] = await runner.served_build(setup.served)
            # Written before the first document is stored, so a run that dies leaves its collection's name.
            await BenchmarkRetrievals.open(
                run_id=run_id,
                batch_id=self.batch_id,
                pid=os.getpid(),
                label=setup.label,
                setup=print_,
                setup_sha=sha(print_),
                question=question.key(),
                question_sha=question.sha(),
                collection=collection,
                depth=setup.depth(),
                environment=environment_,
                cpu_turbo_off=power_cap.cpu_turbo_off(),
            )
            opened = True
            if index is None:
                try:
                    index = await runner.build_index(
                        question, setup, embedder, self.config, collection, self._on, lambda: self.stop
                    )
                except runner.Stopped:
                    raise
                except Exception as exc:
                    raise _NoIndex(f'the index could not be built: {_words(exc)}') from exc
            answers = await runner.ask_all(
                question, setup, embedder, reranker, self.config, collection, self._on, lambda: self.stop
            )
            times = [answer.seconds * 1000 for answer in answers]
            await BenchmarkRetrievals.finish(
                run_id,
                [
                    BenchmarkRetrievalAnswerModel(
                        run_id=run_id,
                        query_id=answer.query_id,
                        documents=answer.documents,
                        chunks=answer.chunks,
                        query_ms=answer.seconds * 1000,
                        scores=answer.scores,
                    )
                    for answer in answers
                ],
                chunks=index.chunks,
                index_seconds=index.seconds,
                scores=metrics.mean([answer.scores for answer in answers]),
                query_ms_median=_percentile(times, 0.5),
                query_ms_p95=_percentile(times, 0.95),
            )
            self.finished += 1
        except runner.Stopped:
            await BenchmarkRetrievals.close(run_id, status='cancelled', reason='cancelled')
        except Exception as exc:
            log.exception('a retrieval run failed')
            self._failed(setup, exc)
            if opened:
                await BenchmarkRetrievals.close(run_id, status='failed', reason=_words(exc))
            if isinstance(exc, _NoIndex):
                raise
        return index

    def _failed(self, setup: RetrievalSetup, exc: Exception) -> None:
        self.failures.append({'label': setup.label, 'setup': self.setups.index(setup) + 1, 'reason': _words(exc)})


def _words(exc: Exception) -> str:
    return str(exc) or exc.__class__.__name__


async def close_stale() -> int:
    """At backend startup: close the runs a backend that is gone left open, and drop every collection left behind.

    Collections are found by name, not only by open runs: between two setups
    that share one, no run is open. Those of a run whose backend still lives
    are kept.
    """
    from local_llm.benchmarks.prescreen.sweep import _still_the_backend
    from local_llm.retrieval.utils import BENCHMARK_COLLECTION_PREFIX
    from local_llm.retrieval.vector.async_client import ASYNC_VECTOR_DB_CLIENT

    def alive(row) -> bool:
        # This backend has only just started, so a row with its pid is an earlier process's.
        return bool(row.pid) and row.pid != os.getpid() and _still_the_backend(row.pid, row.started_at)

    closed = 0
    for row in await BenchmarkRetrievals.runs(limit=1000, status='running'):
        if not alive(row):
            await BenchmarkRetrievals.close(row.run_id, status='stale', reason='the backend running it is gone')
            closed += 1
    kept = {row.collection for row in await BenchmarkRetrievals.runs(limit=100) if alive(row)}
    for name in await ASYNC_VECTOR_DB_CLIENT.collections_starting(BENCHMARK_COLLECTION_PREFIX):
        if name not in kept:
            await runner.drop(name)
    return closed


def now_ms() -> int:
    return int(time.time() * 1000)
