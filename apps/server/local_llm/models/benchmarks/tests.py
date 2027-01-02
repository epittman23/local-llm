import logging
import time

from pydantic import BaseModel, ConfigDict
from sqlalchemy import (
    JSON,
    BigInteger,
    CheckConstraint,
    Column,
    Float,
    ForeignKey,
    Integer,
    Text,
    UniqueConstraint,
    case,
    func,
    select,
)
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from local_llm.internal.db import Base, get_async_db_context
from local_llm.models.benchmarks.tune import BenchmarkTuneCandidate

log = logging.getLogger(__name__)


####################
# Benchmark Request / Result / Answer / Exclusion / Schema-Note DB Schema
#
# Ported from scripts/llama_db.py's `request`, `result`, `answer`,
# `suite_exclusion` and `schema_note` tables -- the graded-item side of the
# suite (as opposed to configs.py's serving-config/run side).
####################


class BenchmarkRequest(Base):
    __tablename__ = 'benchmark_request'
    request_id = Column(Integer, primary_key=True, autoincrement=True)
    run_id = Column(Integer, ForeignKey('benchmark_run.run_id', ondelete='CASCADE'), nullable=True)
    at = Column(BigInteger, nullable=False)
    model = Column(Text, nullable=True)
    label = Column(Text, nullable=True)
    wall_ms = Column(Float, nullable=True)
    params = Column(JSON, nullable=True)
    cache_n = Column(Integer, nullable=True)
    prompt_n = Column(Integer, nullable=True)
    prompt_ms = Column(Float, nullable=True)
    prompt_per_token_ms = Column(Float, nullable=True)
    prompt_per_second = Column(Float, nullable=True)
    predicted_n = Column(Integer, nullable=True)
    predicted_ms = Column(Float, nullable=True)
    predicted_per_token_ms = Column(Float, nullable=True)
    predicted_per_second = Column(Float, nullable=True)
    draft_n = Column(Integer, nullable=True)
    draft_n_accepted = Column(Integer, nullable=True)
    timings = Column(JSON, nullable=True)


class BenchmarkRequestModel(BaseModel):
    request_id: int
    run_id: int | None = None
    at: int
    model: str | None = None
    label: str | None = None
    wall_ms: float | None = None
    params: dict | None = None
    cache_n: int | None = None
    prompt_n: int | None = None
    prompt_ms: float | None = None
    prompt_per_token_ms: float | None = None
    prompt_per_second: float | None = None
    predicted_n: int | None = None
    predicted_ms: float | None = None
    predicted_per_token_ms: float | None = None
    predicted_per_second: float | None = None
    draft_n: int | None = None
    draft_n_accepted: int | None = None
    timings: dict | None = None

    model_config = ConfigDict(from_attributes=True)


OUTCOMES = (
    'pass',
    'fail_assert',
    'fail_error',
    'fail_timeout',
    'fail_answer',
    'no_code',
    'no_answer',
    'timeout',
    'context_limit',
    'skipped',
)


class BenchmarkResult(Base):
    __tablename__ = 'benchmark_result'
    __table_args__ = (
        UniqueConstraint('suite_run_id', 'benchmark', 'item_id', name='uq_benchmark_result_item'),
        CheckConstraint(f'outcome IN {OUTCOMES!r}', name='ck_benchmark_result_outcome'),
    )
    result_id = Column(Integer, primary_key=True, autoincrement=True)
    suite_run_id = Column(Text, nullable=False)
    run_id = Column(Integer, ForeignKey('benchmark_run.run_id', ondelete='SET NULL'), nullable=True)
    request_id = Column(Integer, ForeignKey('benchmark_request.request_id', ondelete='SET NULL'), nullable=True)
    # Denormalised on purpose: a result keeps its configuration identity even
    # if its run row is pruned. NULL means the server was started by hand and
    # no configuration was recorded.
    config_id = Column(Text, ForeignKey('benchmark_config.config_id'), nullable=True)
    at = Column(BigInteger, nullable=False)
    model = Column(Text, nullable=False)
    profile = Column(Text, nullable=True)
    benchmark = Column(Text, nullable=False)
    item_id = Column(Text, nullable=False)
    dataset_revision = Column(Text, nullable=False)
    tier = Column(Text, nullable=False)
    seed = Column(Integer, nullable=False)
    outcome = Column(Text, nullable=False)
    reason = Column(Text, nullable=False, default='')
    reasoning_chars = Column(Integer, nullable=True)
    wall_ms = Column(Float, nullable=True)
    params = Column(JSON, nullable=True)
    timings = Column(JSON, nullable=True)
    # The system prompt and adapter a result was measured under. NULL on
    # system_name/system_sha means no system prompt was sent; NULL on
    # adapter_sha means unknown (row predates adapter fingerprinting) -- see
    # scripts/llama_db.py migrations 2 and 3 for the full reasoning, ported
    # verbatim into the historical-data backfill notes rather than re-derived.
    system_name = Column(Text, nullable=True)
    system_sha = Column(Text, nullable=True)
    adapter_sha = Column(Text, nullable=True)
    # The problem's cluster for cluster-robust standard errors (DS-1000: its
    # library and original StackOverflow question). NULL means the problem is
    # treated as independent of every other.
    cluster = Column(Text, nullable=True)
    # NULL: the item was sent straight to llama-server. A value: it was
    # answered through the app's chat pipeline, described by the
    # benchmark_harness row of that sha, and its rounds, output tokens and
    # code-execution time are in harness_stats (timings stay empty, since
    # llama.cpp reports them for the last upstream call only).
    harness_sha = Column(Text, nullable=True)
    harness_stats = Column(JSON, nullable=True)
    # The release-date window a windowed item (LiveCodeBench) was drawn
    # under: YYYY-MM-DD..YYYY-MM-DD, or YYYY-MM-DD.. with no upper bound.
    # NULL for an unwindowed benchmark.
    item_window = Column(Text, nullable=True)


class BenchmarkResultModel(BaseModel):
    result_id: int
    suite_run_id: str
    run_id: int | None = None
    request_id: int | None = None
    config_id: str | None = None
    at: int
    model: str
    profile: str | None = None
    benchmark: str
    item_id: str
    dataset_revision: str
    tier: str
    seed: int
    outcome: str
    reason: str = ''
    reasoning_chars: int | None = None
    wall_ms: float | None = None
    params: dict | None = None
    timings: dict | None = None
    system_name: str | None = None
    system_sha: str | None = None
    adapter_sha: str | None = None
    cluster: str | None = None
    harness_sha: str | None = None
    harness_stats: dict | None = None
    item_window: str | None = None

    model_config = ConfigDict(from_attributes=True)


class BenchmarkAnswer(Base):
    __tablename__ = 'benchmark_answer'
    result_id = Column(Integer, ForeignKey('benchmark_result.result_id', ondelete='CASCADE'), primary_key=True)
    prompt = Column(Text, nullable=False)
    content = Column(Text, nullable=False)
    reasoning = Column(Text, nullable=False)
    # A harness answer's structured output (the code that ran, what it
    # printed); content is the graded text. NULL for a bare answer.
    output = Column(JSON, nullable=True)


class BenchmarkAnswerModel(BaseModel):
    result_id: int
    prompt: str
    content: str
    reasoning: str
    output: list | None = None

    model_config = ConfigDict(from_attributes=True)


class BenchmarkHarness(Base):
    """What a harness_sha stands for: the model entry, prompt, tools and limits an item was answered under."""

    __tablename__ = 'benchmark_harness'
    harness_sha = Column(Text, primary_key=True)
    spec = Column(JSON, nullable=False)
    recorded_at = Column(BigInteger, nullable=False)


class BenchmarkSuiteExclusion(Base):
    __tablename__ = 'benchmark_suite_exclusion'
    benchmark = Column(Text, primary_key=True)
    item_id = Column(Text, primary_key=True)
    dataset_revision = Column(Text, primary_key=True)
    kind = Column(Text, nullable=False)
    reason = Column(Text, nullable=False)
    recorded_at = Column(BigInteger, nullable=False)


class BenchmarkSuiteExclusionModel(BaseModel):
    benchmark: str
    item_id: str
    dataset_revision: str
    kind: str
    reason: str
    recorded_at: int

    model_config = ConfigDict(from_attributes=True)


class BenchmarkSchemaNote(Base):
    __tablename__ = 'benchmark_schema_note'
    note_id = Column(Integer, primary_key=True, autoincrement=True)
    noted_on = Column(Text, nullable=False)
    note = Column(Text, nullable=False, unique=True)


class BenchmarkSchemaNoteModel(BaseModel):
    note_id: int
    noted_on: str
    note: str

    model_config = ConfigDict(from_attributes=True)


class BenchmarkRequestTable:
    async def add_request(
        self,
        run_id: int | None,
        *,
        at: int,
        model: str,
        label: str,
        wall_ms: float | None,
        params: dict,
        timings: dict,
        db: AsyncSession | None = None,
    ) -> int:
        timing_keys = [
            'cache_n',
            'prompt_n',
            'prompt_ms',
            'prompt_per_token_ms',
            'prompt_per_second',
            'predicted_n',
            'predicted_ms',
            'predicted_per_token_ms',
            'predicted_per_second',
            'draft_n',
            'draft_n_accepted',
        ]
        async with get_async_db_context(db) as db:
            row = BenchmarkRequest(
                run_id=run_id,
                at=at,
                model=model,
                label=label,
                wall_ms=wall_ms,
                params=params,
                timings=timings,
                **{k: timings.get(k) for k in timing_keys},
            )
            db.add(row)
            await db.commit()
            await db.refresh(row)
            return row.request_id

    async def get_run_request_aggregate(self, run_id: int, db: AsyncSession | None = None) -> dict | None:
        """Per-run request totals: cold/warm counts and summed cold-prefill/gen/draft figures.

        Added for benchmarks/analysis/compare.py's serving_summary(), which replaces
        the original llama_db.serving_summary()'s raw SQL aggregate over
        `request` with this query method (a plain SUM/COUNT, so it belongs
        here rather than being reassembled row-by-row in Python).

        Cold means no cache reuse (cache_n NULL or 0); warm reused some
        cached prefix. Only *cold* prompt tokens/ms are summed -- a request
        whose prompt was partly served from a slot measures the cache, not
        the serving flags, which is the same reason Group.prefill_tps()
        excludes it in compare.py.
        """
        async with get_async_db_context(db) as db:
            is_cold = func.coalesce(BenchmarkRequest.cache_n, 0) == 0
            is_warm = func.coalesce(BenchmarkRequest.cache_n, 0) > 0
            query = select(
                func.count().label('requests'),
                func.sum(func.cast(is_cold, Integer)).label('cold_reqs'),
                func.sum(func.cast(is_warm, Integer)).label('warm_reqs'),
                func.sum(case((is_cold, BenchmarkRequest.prompt_n), else_=None)).label('cold_prompt_n'),
                func.sum(case((is_cold, BenchmarkRequest.prompt_ms), else_=None)).label('cold_prompt_ms'),
                func.sum(BenchmarkRequest.predicted_n).label('predicted_n'),
                func.sum(BenchmarkRequest.predicted_ms).label('predicted_ms'),
                func.sum(BenchmarkRequest.draft_n).label('draft_n'),
                func.sum(BenchmarkRequest.draft_n_accepted).label('draft_n_accepted'),
            ).filter(BenchmarkRequest.run_id == run_id)
            result = await db.execute(query)
            row = result.first()
            if not row or not row.requests:
                return None
            return dict(row._mapping)


class BenchmarkResultTable:
    async def add_result(self, record: dict, answer: dict | None = None, db: AsyncSession | None = None) -> int:
        """One graded item, and its request and answer, in one transaction.

        Committed per item, not per suite: a `full` run is many hours and
        will be interrupted, and holding results in memory would mean the
        run whose partial results are most worth having produced none.
        """
        async with get_async_db_context(db) as db:
            request_id = None
            if record.get('timings'):
                request_id = await BenchmarkRequests.add_request(
                    record.get('run_id'),
                    at=record['at'],
                    model=record['model'],
                    label=f'{record["benchmark"]}/{record["item_id"]}',
                    wall_ms=record.get('wall_ms'),
                    params=record.get('params') or {},
                    timings=record['timings'],
                    db=db,
                )

            values = dict(
                suite_run_id=record['suite_run_id'],
                run_id=record.get('run_id'),
                request_id=request_id,
                config_id=record.get('config_id'),
                at=record['at'],
                model=record['model'],
                profile=record.get('profile', ''),
                benchmark=record['benchmark'],
                item_id=record['item_id'],
                dataset_revision=record.get('dataset_revision', ''),
                tier=record['tier'],
                seed=int(record.get('seed') or 0),
                outcome=record['outcome'],
                reason=record.get('reason', ''),
                reasoning_chars=record.get('reasoning_chars'),
                wall_ms=record.get('wall_ms'),
                params=record.get('params') or {},
                timings=record.get('timings') or {},
                # NULL, not "", for no system prompt -- "" would be a third
                # state meaning the same thing while grouping separately.
                system_name=record.get('system_name') or None,
                system_sha=record.get('system_sha') or None,
                # NULL means the adapter was not fingerprinted (a real
                # unknown), not a default.
                adapter_sha=record.get('adapter_sha') or None,
                cluster=record.get('cluster') or None,
                # NULL for a bare request, as for system_sha.
                harness_sha=record.get('harness_sha') or None,
                harness_stats=record.get('harness_stats') or None,
                item_window=record.get('item_window') or None,
            )
            stmt = pg_insert(BenchmarkResult).values(**values)
            update_cols = {
                'request_id': stmt.excluded.request_id,
                'at': stmt.excluded.at,
                'outcome': stmt.excluded.outcome,
                'reason': stmt.excluded.reason,
                'reasoning_chars': stmt.excluded.reasoning_chars,
                'wall_ms': stmt.excluded.wall_ms,
                'params': stmt.excluded.params,
                'timings': stmt.excluded.timings,
                # Re-running an item under a different --system must not
                # leave the row claiming the prompt the first attempt used.
                'system_name': stmt.excluded.system_name,
                'system_sha': stmt.excluded.system_sha,
                'adapter_sha': stmt.excluded.adapter_sha,
                'cluster': stmt.excluded.cluster,
                # Likewise for the harness: a re-run must not keep the first
                # attempt's mode.
                'harness_sha': stmt.excluded.harness_sha,
                'harness_stats': stmt.excluded.harness_stats,
                'item_window': stmt.excluded.item_window,
            }
            stmt = stmt.on_conflict_do_update(
                index_elements=['suite_run_id', 'benchmark', 'item_id'], set_=update_cols
            ).returning(BenchmarkResult.result_id)
            result = await db.execute(stmt)
            result_id = result.scalar_one()

            if answer is not None:
                answer_stmt = pg_insert(BenchmarkAnswer).values(
                    result_id=result_id,
                    prompt=answer.get('prompt', ''),
                    content=answer.get('content', ''),
                    reasoning=answer.get('reasoning', ''),
                    output=answer.get('output'),
                )
                answer_stmt = answer_stmt.on_conflict_do_update(
                    index_elements=['result_id'],
                    set_={
                        'prompt': answer_stmt.excluded.prompt,
                        'content': answer_stmt.excluded.content,
                        'reasoning': answer_stmt.excluded.reasoning,
                        'output': answer_stmt.excluded.output,
                    },
                )
                await db.execute(answer_stmt)

            await db.commit()
            return result_id

    async def list_results(
        self,
        *,
        tier: str | None = None,
        model: str | None = None,
        suite_run_id: str | None = None,
        outcome_in: list[str] | None = None,
        bare_only: bool = False,
        db: AsyncSession | None = None,
    ) -> list[BenchmarkResultModel]:
        """Results in the order they were recorded.

        bare_only leaves out results answered through the app's chat pipeline
        (harness_sha set).
        """
        async with get_async_db_context(db) as db:
            query = select(BenchmarkResult)
            if bare_only:
                query = query.filter(BenchmarkResult.harness_sha.is_(None))
            if tier:
                query = query.filter(BenchmarkResult.tier == tier)
            if model:
                query = query.filter(BenchmarkResult.model == model)
            if suite_run_id:
                query = query.filter(BenchmarkResult.suite_run_id == suite_run_id)
            if outcome_in:
                query = query.filter(BenchmarkResult.outcome.in_(outcome_in))
            query = query.order_by(BenchmarkResult.at, BenchmarkResult.result_id)
            result = await db.execute(query)
            return [BenchmarkResultModel.model_validate(row) for row in result.scalars().all()]

    async def completed(self, suite_run_id: str, db: AsyncSession | None = None) -> set[tuple[str, str]]:
        async with get_async_db_context(db) as db:
            result = await db.execute(
                select(BenchmarkResult.benchmark, BenchmarkResult.item_id).filter_by(suite_run_id=suite_run_id)
            )
            return {(row.benchmark, row.item_id) for row in result.all()}

    async def windows_of(self, suite_run_id: str, db: AsyncSession | None = None) -> dict[str, set[str]]:
        """benchmark -> the release-date windows a suite run's windowed items were drawn under."""
        async with get_async_db_context(db) as db:
            result = await db.execute(
                select(BenchmarkResult.benchmark, BenchmarkResult.item_window)
                .filter(BenchmarkResult.suite_run_id == suite_run_id, BenchmarkResult.item_window.is_not(None))
                .distinct()
            )
            out: dict[str, set[str]] = {}
            for row in result.all():
                out.setdefault(row.benchmark, set()).add(row.item_window)
            return out

    async def latest_suite_run(
        self,
        *,
        model: str | None = None,
        tier: str | None = None,
        harness: bool = False,
        cloud: bool = False,
        model_entry: str | None = None,
        connection: str | None = None,
        db: AsyncSession | None = None,
    ) -> str | None:
        """The newest suite run of this model and tier, in the same mode (harness or bare).

        The mode is part of the match because a harness run records the same
        served model and tier as a bare one: without it, a resume of one could
        continue the other and file the rest of its items under the wrong mode.
        So is whether it was a cloud run: one model id can be served both ways.
        `model_entry` and `connection` narrow it further, since two entries can
        share a model and only one of them began the run to continue.
        """
        async with get_async_db_context(db) as db:
            query = select(BenchmarkResult.suite_run_id)
            if model:
                query = query.filter(BenchmarkResult.model == model)
            if tier:
                query = query.filter(BenchmarkResult.tier == tier)
            query = query.filter(
                BenchmarkResult.harness_sha.is_not(None) if harness else BenchmarkResult.harness_sha.is_(None)
            )
            if harness:
                on_cloud = func.coalesce(BenchmarkHarness.spec['target'].as_string(), 'local') == 'cloud'
                # Outer: a result whose harness row is missing was recorded before targets, so it is local.
                query = query.outerjoin(BenchmarkHarness, BenchmarkHarness.harness_sha == BenchmarkResult.harness_sha)
                query = query.filter(on_cloud if cloud else ~on_cloud)
                for key, wanted in (('model_entry', model_entry), ('connection', connection)):
                    if wanted is not None:
                        # A run that did not record one still matches; resuming it is then refused in words.
                        query = query.filter(func.coalesce(BenchmarkHarness.spec[key].as_string(), wanted) == wanted)
            query = query.order_by(BenchmarkResult.at.desc(), BenchmarkResult.result_id.desc()).limit(1)
            result = await db.execute(query)
            row = result.scalars().first()
            return row

    async def harness_sha_of(self, suite_run_id: str, db: AsyncSession | None = None) -> str | None:
        """The harness sha a suite run was recorded under, or None for a bare run."""
        async with get_async_db_context(db) as db:
            result = await db.execute(
                select(BenchmarkResult.harness_sha)
                .filter(BenchmarkResult.suite_run_id == suite_run_id, BenchmarkResult.harness_sha.is_not(None))
                .limit(1)
            )
            return result.scalars().first()

    async def tune_runs(self, sweep_id: str, db: AsyncSession | None = None) -> set[str]:
        """The suite runs a tune sweep's candidates record their answers under."""
        async with get_async_db_context(db) as db:
            rows = await db.execute(
                select(BenchmarkTuneCandidate.suite_run_id).where(BenchmarkTuneCandidate.sweep_id == sweep_id)
            )
            return set(rows.scalars().all())

    async def suite_runs(self, limit: int = 20, *, tune: bool = True, db: AsyncSession | None = None) -> list[dict]:
        """Recent suite runs, newest first, with what each of them scored.

        `skipped` is left out of the denominator: an item nobody attempted
        is not an item anybody failed. `config_id` is the serving
        configuration the run measured, so two runs of one model and tier
        can be told apart. Without `tune`, the runs a tune sweep made are left
        out and the last to end comes first.
        """
        async with get_async_db_context(db) as db:
            passed_case = func.sum(func.cast(BenchmarkResult.outcome == 'pass', Integer))
            attempted_case = func.sum(func.cast(BenchmarkResult.outcome != 'skipped', Integer))
            query = select(
                BenchmarkResult.suite_run_id,
                func.min(BenchmarkResult.at).label('started_at'),
                func.max(BenchmarkResult.at).label('ended_at'),
                BenchmarkResult.model,
                BenchmarkResult.tier,
                # An aggregate, not a grouping column: a run's items share one
                # serving configuration, and grouping by it would split a run
                # into several rows if one ever did not.
                func.max(BenchmarkResult.config_id).label('config_id'),
                func.max(BenchmarkResult.harness_sha).label('harness_sha'),
                attempted_case.label('attempted'),
                passed_case.label('passed'),
            ).group_by(BenchmarkResult.suite_run_id, BenchmarkResult.model, BenchmarkResult.tier)
            if tune:
                query = query.order_by(func.min(BenchmarkResult.at).desc())
            else:
                query = query.where(
                    BenchmarkResult.suite_run_id.not_in(select(BenchmarkTuneCandidate.suite_run_id))
                ).order_by(func.max(BenchmarkResult.at).desc())
            result = await db.execute(query.limit(limit))
            return [dict(row._mapping) for row in result.all()]

    async def get_pass_rate_by_group(self, db: AsyncSession | None = None) -> list[dict]:
        """(model, config_id, tier, benchmark, system_sha, harness_sha, adapter_sha) -> pass rate.

        Replaces sqlite's v_pass_rate view -- a plain Python-side query
        method per this migration's decision to keep derived views out of
        the schema.
        """
        async with get_async_db_context(db) as db:
            passed = func.sum(func.cast(BenchmarkResult.outcome == 'pass', Integer))
            attempted = func.count()
            query = (
                select(
                    BenchmarkResult.model,
                    BenchmarkResult.config_id,
                    BenchmarkResult.tier,
                    BenchmarkResult.benchmark,
                    BenchmarkResult.system_sha,
                    BenchmarkResult.harness_sha,
                    BenchmarkResult.adapter_sha,
                    passed.label('passed'),
                    attempted.label('attempted'),
                )
                .filter(BenchmarkResult.outcome != 'skipped')
                .group_by(
                    BenchmarkResult.model,
                    BenchmarkResult.config_id,
                    BenchmarkResult.tier,
                    BenchmarkResult.benchmark,
                    BenchmarkResult.system_sha,
                    BenchmarkResult.harness_sha,
                    BenchmarkResult.adapter_sha,
                )
            )
            result = await db.execute(query)
            rows = []
            for row in result.all():
                d = dict(row._mapping)
                d['pass_rate'] = (d['passed'] / d['attempted']) if d['attempted'] else None
                rows.append(d)
            return rows


class BenchmarkAnswerTable:
    async def answer_for(
        self,
        benchmark: str,
        item_id: str,
        suite_run_id: str | None = None,
        db: AsyncSession | None = None,
    ) -> dict | None:
        async with get_async_db_context(db) as db:
            query = (
                select(BenchmarkResult, BenchmarkAnswer)
                .join(BenchmarkAnswer, BenchmarkAnswer.result_id == BenchmarkResult.result_id)
                .filter(BenchmarkResult.benchmark == benchmark, BenchmarkResult.item_id == item_id)
            )
            if suite_run_id:
                query = query.filter(BenchmarkResult.suite_run_id == suite_run_id)
            query = query.order_by(BenchmarkResult.at.desc(), BenchmarkResult.result_id.desc()).limit(1)
            result = await db.execute(query)
            row = result.first()
            if not row:
                return None
            result_row, answer_row = row
            record = BenchmarkResultModel.model_validate(result_row).model_dump()
            record.update(
                prompt=answer_row.prompt,
                content=answer_row.content,
                reasoning=answer_row.reasoning,
                output=answer_row.output,
            )
            return record


class BenchmarkSuiteExclusionTable:
    async def record_exclusions(self, rows: list[dict], db: AsyncSession | None = None) -> int:
        stamp = int(time.time())
        async with get_async_db_context(db) as db:
            for r in rows:
                stmt = pg_insert(BenchmarkSuiteExclusion).values(
                    benchmark=r['benchmark'],
                    item_id=str(r['item_id']),
                    dataset_revision=r.get('dataset_revision', ''),
                    kind=r.get('kind', 'excluded'),
                    reason=r.get('reason', '')[:400],
                    recorded_at=stamp,
                )
                stmt = stmt.on_conflict_do_update(
                    index_elements=['benchmark', 'item_id', 'dataset_revision'],
                    set_={
                        'kind': stmt.excluded.kind,
                        'reason': stmt.excluded.reason,
                        'recorded_at': stmt.excluded.recorded_at,
                    },
                )
                await db.execute(stmt)
            await db.commit()
            return len(rows)

    async def list_all(self, db: AsyncSession | None = None) -> list[BenchmarkSuiteExclusionModel]:
        async with get_async_db_context(db) as db:
            result = await db.execute(
                select(BenchmarkSuiteExclusion).order_by(
                    BenchmarkSuiteExclusion.benchmark, BenchmarkSuiteExclusion.item_id
                )
            )
            return [BenchmarkSuiteExclusionModel.model_validate(row) for row in result.scalars().all()]


class BenchmarkSchemaNoteTable:
    async def add_note(self, noted_on: str, note: str, db: AsyncSession | None = None) -> None:
        async with get_async_db_context(db) as db:
            stmt = pg_insert(BenchmarkSchemaNote).values(noted_on=noted_on, note=note)
            stmt = stmt.on_conflict_do_nothing(index_elements=['note'])
            await db.execute(stmt)
            await db.commit()

    async def list_notes(self, db: AsyncSession | None = None) -> list[BenchmarkSchemaNoteModel]:
        async with get_async_db_context(db) as db:
            result = await db.execute(select(BenchmarkSchemaNote).order_by(BenchmarkSchemaNote.note_id))
            return [BenchmarkSchemaNoteModel.model_validate(row) for row in result.scalars().all()]


class BenchmarkHarnessTable:
    async def record(self, harness_sha: str, spec: dict, db: AsyncSession | None = None) -> None:
        """Store what a harness_sha stands for; a sha already stored is left as it is."""
        async with get_async_db_context(db) as db:
            stmt = pg_insert(BenchmarkHarness).values(harness_sha=harness_sha, spec=spec, recorded_at=int(time.time()))
            stmt = stmt.on_conflict_do_nothing(index_elements=['harness_sha'])
            await db.execute(stmt)
            await db.commit()

    async def get(self, harness_sha: str, db: AsyncSession | None = None) -> dict | None:
        async with get_async_db_context(db) as db:
            row = await db.get(BenchmarkHarness, harness_sha)
            spec = row.spec if row else None
            return spec if isinstance(spec, dict) else None

    async def specs(self, shas: set[str], db: AsyncSession | None = None) -> dict[str, dict]:
        """harness_sha -> spec, for those of `shas` that were recorded."""
        if not shas:
            return {}
        async with get_async_db_context(db) as db:
            rows = await db.execute(select(BenchmarkHarness).filter(BenchmarkHarness.harness_sha.in_(shas)))
            return {str(row.harness_sha): dict(row.spec) for row in rows.scalars().all() if isinstance(row.spec, dict)}


BenchmarkHarnesses = BenchmarkHarnessTable()
BenchmarkRequests = BenchmarkRequestTable()
BenchmarkResults = BenchmarkResultTable()
BenchmarkAnswers = BenchmarkAnswerTable()
BenchmarkSuiteExclusions = BenchmarkSuiteExclusionTable()
BenchmarkSchemaNotes = BenchmarkSchemaNoteTable()
