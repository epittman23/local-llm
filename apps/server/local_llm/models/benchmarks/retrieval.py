import time
import uuid

from pydantic import BaseModel, ConfigDict
from sqlalchemy import (
    JSON,
    BigInteger,
    Boolean,
    CheckConstraint,
    Column,
    Float,
    ForeignKey,
    Index,
    Integer,
    Text,
    select,
    update,
)
from sqlalchemy.ext.asyncio import AsyncSession

from local_llm.internal.db import Base, get_async_db_context

####################
# Benchmark Retrieval DB Schema
#
# How well the app's document search finds the judged documents of a public
# dataset (local_llm/benchmarks/retrieval/), migration b5d20c8e7f31. Kept
# apart from benchmark_run and benchmark_result: no language model answers
# here. A served embedding model is named in `setup` by its config_id, and its
# llama.cpp build is in `environment`.
####################


#: The most setups one start may score.
MAX_SETUPS = 20


class BenchmarkRetrievalRun(Base):
    """One setup asked one question. A start with several setups writes one row each, sharing `batch_id`."""

    __tablename__ = 'benchmark_retrieval_run'

    run_id = Column(Text, primary_key=True)
    batch_id = Column(Text, nullable=False)
    started_at = Column(BigInteger, nullable=False)
    ended_at = Column(BigInteger, nullable=True)
    status = Column(Text, nullable=False)
    status_reason = Column(Text, nullable=True)
    #: The backend running it, so a run a dead one left open can be told from a live one.
    pid = Column(Integer, nullable=True)
    label = Column(Text, nullable=True)
    #: Everything that decides the result (retrieval/setup.py fingerprint()), and its sha.
    setup = Column(JSON, nullable=False)
    setup_sha = Column(Text, nullable=False)
    #: What was asked (retrieval/dataset.py Question.key()), and its sha. Scores compare only within one.
    question = Column(JSON, nullable=False)
    question_sha = Column(Text, nullable=False)
    #: The throwaway collection, recorded before anything is put in it so a dead run's can be dropped.
    collection = Column(Text, nullable=False)
    #: The most chunks a search returns; a recall beyond it is not recorded.
    depth = Column(Integer, nullable=False)
    chunks = Column(Integer, nullable=True)
    #: Seconds to embed and store the documents. Setups of a batch that share an index share the figure.
    index_seconds = Column(Float, nullable=True)
    #: Each score's mean over the queries.
    scores = Column(JSON, nullable=True)
    query_ms_median = Column(Float, nullable=True)
    query_ms_p95 = Column(Float, nullable=True)
    #: What the timings depend on: library versions, processor, threads.
    environment = Column(JSON, nullable=True)
    cpu_turbo_off = Column(Boolean, nullable=True)

    __table_args__ = (
        CheckConstraint(
            "status IN ('running', 'done', 'cancelled', 'failed', 'stale')", name='benchmark_retrieval_run_status_check'
        ),
        Index('benchmark_retrieval_run_started_idx', 'started_at'),
        Index('benchmark_retrieval_run_question_idx', 'question_sha', 'setup_sha'),
    )


class BenchmarkRetrievalAnswer(Base):
    """What one query got back."""

    __tablename__ = 'benchmark_retrieval_answer'

    run_id = Column(Text, ForeignKey('benchmark_retrieval_run.run_id', ondelete='CASCADE'), primary_key=True)
    query_id = Column(Text, primary_key=True)
    #: The documents returned, best first, each once.
    documents = Column(JSON, nullable=False)
    chunks = Column(Integer, nullable=False)
    query_ms = Column(Float, nullable=False)
    scores = Column(JSON, nullable=False)


class BenchmarkRetrievalRunModel(BaseModel):
    run_id: str
    batch_id: str
    started_at: int
    ended_at: int | None = None
    status: str
    status_reason: str | None = None
    pid: int | None = None
    label: str | None = None
    setup: dict
    setup_sha: str
    question: dict
    question_sha: str
    collection: str
    depth: int
    chunks: int | None = None
    index_seconds: float | None = None
    scores: dict | None = None
    query_ms_median: float | None = None
    query_ms_p95: float | None = None
    environment: dict | None = None
    cpu_turbo_off: bool | None = None

    model_config = ConfigDict(from_attributes=True)


class BenchmarkRetrievalAnswerModel(BaseModel):
    run_id: str
    query_id: str
    documents: list[str]
    chunks: int
    query_ms: float
    scores: dict

    model_config = ConfigDict(from_attributes=True)


class BenchmarkRetrievalTable:
    @staticmethod
    def new_id() -> str:
        return f'{int(time.time())}-{uuid.uuid4().hex[:6]}'

    async def open(self, db: AsyncSession | None = None, **fields) -> None:
        async with get_async_db_context(db) as db:
            db.add(BenchmarkRetrievalRun(started_at=int(time.time()), status='running', **fields))
            await db.commit()

    async def finish(
        self, run_id: str, answers: list[BenchmarkRetrievalAnswerModel], db: AsyncSession | None = None, **fields
    ) -> None:
        """Record a completed run and its answers together, so neither is ever there alone."""
        async with get_async_db_context(db) as db:
            db.add_all([BenchmarkRetrievalAnswer(**answer.model_dump()) for answer in answers])
            await db.execute(
                update(BenchmarkRetrievalRun)
                .where(BenchmarkRetrievalRun.run_id == run_id)
                .values(status='done', ended_at=int(time.time()), **fields)
            )
            await db.commit()

    async def close(
        self, run_id: str, *, status: str, reason: str | None = None, db: AsyncSession | None = None
    ) -> None:
        """Record how a run ended early; one that already ended keeps how it ended."""
        async with get_async_db_context(db) as db:
            await db.execute(
                update(BenchmarkRetrievalRun)
                .where(BenchmarkRetrievalRun.run_id == run_id, BenchmarkRetrievalRun.status == 'running')
                .values(status=status, status_reason=reason, ended_at=int(time.time()))
            )
            await db.commit()

    async def get(self, run_id: str, db: AsyncSession | None = None) -> BenchmarkRetrievalRunModel | None:
        async with get_async_db_context(db) as db:
            row = await db.get(BenchmarkRetrievalRun, run_id)
            return BenchmarkRetrievalRunModel.model_validate(row) if row else None

    async def runs(
        self,
        *,
        limit: int = 50,
        status: str | None = None,
        question_sha: str | None = None,
        ended: bool = False,
        db: AsyncSession | None = None,
    ) -> list[BenchmarkRetrievalRunModel]:
        """The newest runs first; with `ended`, only those that ended, the last to end first."""
        newest = BenchmarkRetrievalRun.ended_at if ended else BenchmarkRetrievalRun.started_at
        query = select(BenchmarkRetrievalRun).order_by(newest.desc(), BenchmarkRetrievalRun.run_id)
        if ended:
            query = query.where(BenchmarkRetrievalRun.ended_at.is_not(None))
        if status is not None:
            query = query.where(BenchmarkRetrievalRun.status == status)
        if question_sha is not None:
            query = query.where(BenchmarkRetrievalRun.question_sha == question_sha)
        async with get_async_db_context(db) as db:
            rows = (await db.execute(query.limit(limit))).scalars().all()
            return [BenchmarkRetrievalRunModel.model_validate(row) for row in rows]

    async def answers(self, run_id: str, db: AsyncSession | None = None) -> list[BenchmarkRetrievalAnswerModel]:
        async with get_async_db_context(db) as db:
            rows = await db.execute(
                select(BenchmarkRetrievalAnswer).filter_by(run_id=run_id).order_by(BenchmarkRetrievalAnswer.query_id)
            )
            return [BenchmarkRetrievalAnswerModel.model_validate(row) for row in rows.scalars().all()]


BenchmarkRetrievals = BenchmarkRetrievalTable()
