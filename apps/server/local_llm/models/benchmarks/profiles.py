import logging
import time
from typing import cast

from pydantic import BaseModel, ConfigDict
from sqlalchemy import (
    JSON,
    BigInteger,
    Boolean,
    CheckConstraint,
    Column,
    ForeignKey,
    Index,
    Integer,
    Text,
    UniqueConstraint,
    func,
    select,
    text,
    update,
)
from sqlalchemy.engine import CursorResult
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from local_llm.benchmarks.serving.profiles import (
    KIND_CHAT,
    ProfileConflict,
    ProfileError,
    ServingProfile,
    check_kind,
    validate_definition,
)
from local_llm.internal.db import Base, get_async_db_context

log = logging.getLogger(__name__)


def _unique_violation(error: IntegrityError) -> bool:
    """Whether a unique constraint failed (a lost race), not a CHECK, NOT NULL or foreign key."""
    orig = error.orig
    sqlstate = getattr(orig, 'sqlstate', None) or getattr(orig, 'pgcode', None)
    return sqlstate == '23505' or 'UNIQUE constraint failed' in str(orig)


####################
# Benchmark Serving Profile DB Schema
#
# The serving profiles used to live in local-llm's scripts/shell/main.sh
# (`_lllm_profile`), and this app shelled out to read them. They are rows
# now, in two tables:
#
#   benchmark_profile          a stable identity: the immutable `name` the
#                              tuning search spaces are keyed by, plus how the
#                              profile is presented (display name, default,
#                              archived).
#   benchmark_profile_version  an append-only history of what the profile
#                              serves. Editing a profile inserts a version;
#                              nothing here is ever updated or deleted.
#
# Why versioned rather than updated in place: benchmark_config.config_text
# already records the six fingerprinted lines of every configuration that
# was actually served, but a profile carries more than those lines -- the
# weights path, the Hugging Face repo and download pattern, the rationale
# notes -- and none of that is fingerprinted. Updating in place would lose it
# on every edit. benchmark_run.profile_version_id records which version a run
# served, so the complete definition behind any measurement stays
# recoverable.
#
# A profile version and a config_id are orthogonal on purpose. Editing only
# the weights path or the notes produces a new version with the *same*
# config_id, correctly: nothing about the served configuration changed.
####################


class BenchmarkProfile(Base):
    __tablename__ = 'benchmark_profile'
    profile_id = Column(Integer, primary_key=True, autoincrement=True)
    name = Column(Text, nullable=False, unique=True)
    display_name = Column(Text, nullable=False)
    is_default = Column(Boolean, nullable=False, default=False)
    # 'chat' or 'embedding'. Part of the identity, so no edit turns one into the other.
    kind = Column(Text, nullable=False, server_default=KIND_CHAT)
    created_at = Column(BigInteger, nullable=False)
    archived_at = Column(BigInteger, nullable=True)

    __table_args__ = (
        # At most one default, enforced by the database rather than by every
        # caller remembering to clear the old one first.
        Index(
            'ux_benchmark_profile_default',
            'is_default',
            unique=True,
            postgresql_where=text('is_default'),
            sqlite_where=text('is_default'),
        ),
    )


class BenchmarkProfileVersion(Base):
    __tablename__ = 'benchmark_profile_version'
    version_id = Column(Integer, primary_key=True, autoincrement=True)
    profile_id = Column(Integer, ForeignKey('benchmark_profile.profile_id'), nullable=False)
    version = Column(Integer, nullable=False)
    created_at = Column(BigInteger, nullable=False)
    created_by = Column(Text, nullable=True)
    note = Column(Text, nullable=True)

    arch = Column(Text, nullable=False)
    alias = Column(Text, nullable=False)
    # May contain the literal `{LLAMA_MODELS}`, resolved against the serving
    # host's LLAMA_MODELS at launch, so a row does not bake in one machine's
    # home directory. The path is not fingerprinted either way.
    model_path = Column(Text, nullable=False)
    hf_repo = Column(Text, nullable=False, server_default='')
    hf_pattern = Column(Text, nullable=False, server_default='')
    ctx = Column(Integer, nullable=False)
    threads = Column(Integer, nullable=False)
    ngl = Column(Integer, nullable=False)
    moe = Column(Integer, nullable=True)
    override_tensors = Column(Text, nullable=True)
    parallel = Column(Integer, nullable=False, server_default='1')
    cache_k = Column(Text, nullable=False, server_default='q8_0')
    cache_v = Column(Text, nullable=False, server_default='q8_0')
    batch = Column(Integer, nullable=False, server_default='512')
    ubatch = Column(Integer, nullable=False, server_default='512')
    spec = Column(JSON, nullable=False)
    samplers = Column(JSON, nullable=False)
    # llama-server arguments beyond the modelled fields. The thinking budget
    # is NOT one of them: it is `reasoning_effort_default`, and the launcher
    # builds --chat-template-kwargs from the *resolved* effort. A literal
    # reasoning_effort here would fingerprint as the override but launch as
    # the literal -- exactly the served-flags/recorded-flags disagreement the
    # fingerprint exists to rule out.
    extra = Column(JSON, nullable=False)
    reasoning_effort_default = Column(Text, nullable=True)
    # Set on an embedding profile's versions only.
    pooling = Column(Text, nullable=True)
    notes = Column(Text, nullable=False, server_default='')

    __table_args__ = (
        UniqueConstraint('profile_id', 'version', name='uq_benchmark_profile_version'),
        CheckConstraint("arch IN ('dense','moe')", name='ck_benchmark_profile_version_arch'),
        # The shell's --n-cpu-moe guard rail, at the schema level: a dense
        # model has no experts, so a dense definition carrying one is invalid.
        CheckConstraint("arch <> 'dense' OR moe IS NULL", name='ck_benchmark_profile_version_dense_moe'),
    )


class BenchmarkProfileModel(BaseModel):
    profile_id: int
    name: str
    display_name: str
    is_default: bool
    kind: str = KIND_CHAT
    created_at: int
    archived_at: int | None = None

    model_config = ConfigDict(from_attributes=True)


class BenchmarkProfileVersionModel(BaseModel):
    version_id: int
    profile_id: int
    version: int
    created_at: int
    created_by: str | None = None
    note: str | None = None
    arch: str
    alias: str
    model_path: str
    hf_repo: str = ''
    hf_pattern: str = ''
    ctx: int
    threads: int
    ngl: int
    moe: int | None = None
    override_tensors: str | None = None
    parallel: int = 1
    cache_k: str = 'q8_0'
    cache_v: str = 'q8_0'
    batch: int = 512
    ubatch: int = 512
    spec: list[str]
    samplers: list[str]
    extra: list[str]
    reasoning_effort_default: str | None = None
    pooling: str | None = None
    notes: str = ''

    model_config = ConfigDict(from_attributes=True)


class BenchmarkProfileEntry(BaseModel):
    """A profile's identity together with its current (latest) version."""

    profile: BenchmarkProfileModel
    version: BenchmarkProfileVersionModel

    def to_serving_profile(self) -> ServingProfile:
        return to_serving_profile(self.profile.name, self.version)


def to_serving_profile(name: str, version: BenchmarkProfileVersionModel) -> ServingProfile:
    return ServingProfile.from_definition(name, version.model_dump())


class BenchmarkProfileTable:
    """Lookups find chat profiles unless `kind` says otherwise (None is any), so no caller serves an embedder as one."""

    @staticmethod
    async def _latest_versions(db: AsyncSession, profile_ids: list[int]) -> dict[int, BenchmarkProfileVersion]:
        """Each profile's highest version. A Python group-by over one query,
        per this schema's convention of keeping derived views out of the
        database (see BenchmarkRunTable.get_latest_run_per_config)."""
        if not profile_ids:
            return {}
        result = await db.execute(
            select(BenchmarkProfileVersion)
            .filter(BenchmarkProfileVersion.profile_id.in_(profile_ids))
            .order_by(BenchmarkProfileVersion.profile_id, BenchmarkProfileVersion.version.desc())
        )
        latest: dict[int, BenchmarkProfileVersion] = {}
        for row in result.scalars().all():
            latest.setdefault(row.profile_id, row)
        return latest

    @classmethod
    async def _entries(cls, db: AsyncSession, profiles: list[BenchmarkProfile]) -> list[BenchmarkProfileEntry]:
        latest = await cls._latest_versions(db, [p.profile_id for p in profiles])
        entries = []
        for profile in profiles:
            version = latest.get(profile.profile_id)
            if version is None:  # a profile is always created with version 1
                log.warning('benchmark profile %r has no versions; skipping', profile.name)
                continue
            entries.append(
                BenchmarkProfileEntry(
                    profile=BenchmarkProfileModel.model_validate(profile),
                    version=BenchmarkProfileVersionModel.model_validate(version),
                )
            )
        return entries

    async def list_profiles(
        self, *, include_archived: bool = False, kind: str | None = KIND_CHAT, db: AsyncSession | None = None
    ) -> list[BenchmarkProfileEntry]:
        async with get_async_db_context(db) as db:
            query = select(BenchmarkProfile).order_by(BenchmarkProfile.profile_id)
            if not include_archived:
                query = query.filter(BenchmarkProfile.archived_at.is_(None))
            if kind is not None:
                query = query.filter(BenchmarkProfile.kind == kind)
            result = await db.execute(query)
            return await self._entries(db, list(result.scalars().all()))

    async def get_by_name(
        self, name: str, *, kind: str | None = KIND_CHAT, db: AsyncSession | None = None
    ) -> BenchmarkProfileEntry | None:
        async with get_async_db_context(db) as db:
            query = select(BenchmarkProfile).filter_by(name=name)
            if kind is not None:
                query = query.filter_by(kind=kind)
            result = await db.execute(query)
            profile = result.scalars().first()
            entries = await self._entries(db, [profile]) if profile else []
            return entries[0] if entries else None

    async def get_default(self, db: AsyncSession | None = None) -> BenchmarkProfileEntry | None:
        async with get_async_db_context(db) as db:
            result = await db.execute(
                select(BenchmarkProfile).filter(
                    BenchmarkProfile.is_default.is_(True), BenchmarkProfile.archived_at.is_(None)
                )
            )
            profile = result.scalars().first()
            entries = await self._entries(db, [profile]) if profile else []
            return entries[0] if entries else None

    async def get_version(self, version_id: int, db: AsyncSession | None = None) -> BenchmarkProfileVersionModel | None:
        async with get_async_db_context(db) as db:
            result = await db.execute(select(BenchmarkProfileVersion).filter_by(version_id=version_id))
            row = result.scalars().first()
            return BenchmarkProfileVersionModel.model_validate(row) if row else None

    async def list_versions(
        self, profile_id: int, db: AsyncSession | None = None
    ) -> list[BenchmarkProfileVersionModel]:
        async with get_async_db_context(db) as db:
            result = await db.execute(
                select(BenchmarkProfileVersion)
                .filter_by(profile_id=profile_id)
                .order_by(BenchmarkProfileVersion.version.desc())
            )
            return [BenchmarkProfileVersionModel.model_validate(row) for row in result.scalars().all()]

    async def create(
        self,
        *,
        name: str,
        display_name: str,
        definition: dict,
        kind: str = KIND_CHAT,
        created_by: str | None = None,
        note: str | None = None,
        db: AsyncSession | None = None,
    ) -> BenchmarkProfileEntry:
        definition = validate_definition(definition)
        check_kind(kind, definition)
        now = int(time.time())
        async with get_async_db_context(db) as db:
            profile = BenchmarkProfile(
                name=name, display_name=display_name, is_default=False, kind=kind, created_at=now
            )
            try:
                db.add(profile)
                await db.flush()
                db.add(
                    BenchmarkProfileVersion(
                        profile_id=profile.profile_id,
                        version=1,
                        created_at=now,
                        created_by=created_by,
                        note=note,
                        **definition,
                    )
                )
                await db.commit()
            except IntegrityError as e:
                # Another create of the same name got in after the router's
                # check: a conflict to report, not a 500 (#153).
                await db.rollback()
                if not _unique_violation(e):
                    raise
                raise ProfileConflict(f"a profile named '{name}' already exists") from e
            return (await self._entries(db, [profile]))[0]

    async def add_version(
        self,
        profile_id: int,
        *,
        definition: dict,
        created_by: str | None = None,
        note: str | None = None,
        db: AsyncSession | None = None,
    ) -> BenchmarkProfileVersionModel:
        """Record a new definition. The only way a profile's settings change.

        Two concurrent edits both computing the same next version number are
        stopped by uq_benchmark_profile_version rather than by a lock: one
        commits, the other raises ProfileConflict (a 409) instead of silently
        overwriting (#153).
        """
        definition = validate_definition(definition)
        async with get_async_db_context(db) as db:
            result = await db.execute(
                select(func.max(BenchmarkProfileVersion.version)).filter_by(profile_id=profile_id)
            )
            current = result.scalar()
            if current is None:
                raise ProfileError(f'no benchmark profile with id {profile_id}')
            kind = await db.execute(select(BenchmarkProfile.kind).filter_by(profile_id=profile_id))
            check_kind(kind.scalar_one(), definition)
            row = BenchmarkProfileVersion(
                profile_id=profile_id,
                version=current + 1,
                created_at=int(time.time()),
                created_by=created_by,
                note=note,
                **definition,
            )
            db.add(row)
            try:
                await db.commit()
            except IntegrityError as e:
                await db.rollback()
                if not _unique_violation(e):
                    raise
                raise ProfileConflict('another edit of this profile was saved first; reload it and try again') from e
            await db.refresh(row)
            return BenchmarkProfileVersionModel.model_validate(row)

    async def set_display_name(self, profile_id: int, display_name: str, db: AsyncSession | None = None) -> None:
        async with get_async_db_context(db) as db:
            await db.execute(
                update(BenchmarkProfile).filter_by(profile_id=profile_id).values(display_name=display_name)
            )
            await db.commit()

    async def _refusal(self, db: AsyncSession, profile_id: int, message: str) -> ProfileError:
        """Why a guarded write matched nothing: the profile is gone, or the guard held."""
        await db.rollback()
        result = await db.execute(select(BenchmarkProfile).filter_by(profile_id=profile_id))
        profile = result.scalars().first()
        if profile is None:
            return ProfileError(f'no benchmark profile with id {profile_id}')
        if str(profile.kind) != KIND_CHAT:  # only a chat profile is served by default
            return ProfileError('an embedding profile cannot be the default')
        return ProfileError(message)

    async def set_default(self, profile_id: int, db: AsyncSession | None = None) -> None:
        """Make a profile the default, unless it is archived.

        Clear, then set, in one transaction, as two statements: the partial
        unique index is checked row by row, so clearing first never has two
        defaults. The set is guarded on `archived_at IS NULL` in the UPDATE
        itself, not by an earlier read, so an archive that commits in between
        makes it match nothing; the rollback then keeps the old default (#152).
        A set-default that commits in between makes the index refuse this one,
        a conflict (409) rather than a 500.
        """
        async with get_async_db_context(db) as db:
            try:
                await db.execute(
                    update(BenchmarkProfile).filter(BenchmarkProfile.is_default.is_(True)).values(is_default=False)
                )
                # An UPDATE returns a CursorResult, which carries rowcount.
                result = cast(
                    CursorResult,
                    await db.execute(
                        update(BenchmarkProfile)
                        .filter(
                            BenchmarkProfile.profile_id == profile_id,
                            BenchmarkProfile.archived_at.is_(None),
                            BenchmarkProfile.kind == KIND_CHAT,
                        )
                        .values(is_default=True)
                    ),
                )
            except IntegrityError as e:
                await db.rollback()
                if not _unique_violation(e):
                    raise
                raise ProfileConflict(
                    'another profile was made the default at the same time; reload and try again'
                ) from e
            if not result.rowcount:
                raise await self._refusal(db, profile_id, 'an archived profile cannot be the default')
            await db.commit()

    async def archive(self, profile_id: int, db: AsyncSession | None = None) -> None:
        """Hide a profile from pickers. Never a delete: runs reference its versions.

        Guarded on `is_default` in the UPDATE itself, so a set-default that
        commits in between makes it match nothing rather than leaving the
        default archived (#152).
        """
        async with get_async_db_context(db) as db:
            result = cast(
                CursorResult,
                await db.execute(
                    update(BenchmarkProfile)
                    .filter(BenchmarkProfile.profile_id == profile_id, BenchmarkProfile.is_default.is_(False))
                    .values(archived_at=int(time.time()))
                ),
            )
            if not result.rowcount:
                raise await self._refusal(
                    db, profile_id, 'the default profile cannot be archived; set another default first'
                )
            await db.commit()

    async def unarchive(self, profile_id: int, db: AsyncSession | None = None) -> None:
        async with get_async_db_context(db) as db:
            await db.execute(update(BenchmarkProfile).filter_by(profile_id=profile_id).values(archived_at=None))
            await db.commit()


BenchmarkProfiles = BenchmarkProfileTable()
