import hashlib
import logging
import time
from dataclasses import dataclass

from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import (
    JSON,
    BigInteger,
    Boolean,
    Column,
    ForeignKey,
    LargeBinary,
    String,
    Text,
    delete,
    func,
    or_,
    select,
    update,
)
from sqlalchemy.ext.asyncio import AsyncSession

from local_llm.internal.db import Base, get_async_db_context
from local_llm.models.access_grants import AccessGrantModel, AccessGrants
from local_llm.models.groups import Groups
from local_llm.models.users import User, UserModel, UserResponse, Users
from local_llm.utils.benchmark_account import reader_id
from local_llm.utils.sql_like import LIKE_ESCAPE, like_contains

log = logging.getLogger(__name__)

####################
# Skills DB Schema
####################


class Skill(Base):
    __tablename__ = 'skill'

    id = Column(String, primary_key=True, unique=True)
    user_id = Column(String)
    name = Column(Text, unique=True)
    description = Column(Text, nullable=True)
    content = Column(Text)
    meta = Column(JSON)
    is_active = Column(Boolean, default=True)

    updated_at = Column(BigInteger)
    created_at = Column(BigInteger)


class SkillFile(Base):
    """A file of a skill other than `SKILL.md` (which is `skill.content`), under a relative path."""

    __tablename__ = 'skill_file'

    skill_id = Column(String, ForeignKey('skill.id', ondelete='CASCADE'), primary_key=True)
    path = Column(Text, primary_key=True)
    size = Column(BigInteger, nullable=False)
    sha256 = Column(String, nullable=False)
    data = Column(LargeBinary, nullable=False)
    updated_at = Column(BigInteger, nullable=False)


class SkillMeta(BaseModel):
    tags: list[str] | None = []
    # From SKILL.md's frontmatter (`disable-model-invocation`, `user-invocable`), set whenever content is written.
    # Skills saved before Phase 2 carry no flags until saved again (no backfill), so they read as these defaults.
    disable_model_invocation: bool = False
    user_invocable: bool = True


class SkillModel(BaseModel):
    id: str
    user_id: str
    name: str
    description: str | None = None
    content: str
    meta: SkillMeta
    is_active: bool = True
    access_grants: list[AccessGrantModel] = Field(default_factory=list)

    updated_at: int  # timestamp in epoch
    created_at: int  # timestamp in epoch

    model_config = ConfigDict(from_attributes=True)


####################
# Forms
####################


class SkillUserModel(SkillModel):
    user: UserResponse | None = None


class SkillResponse(BaseModel):
    id: str
    user_id: str
    name: str
    description: str | None = None
    meta: SkillMeta
    is_active: bool = True
    access_grants: list[AccessGrantModel] = Field(default_factory=list)
    updated_at: int  # timestamp in epoch
    created_at: int  # timestamp in epoch


class SkillUserResponse(SkillResponse):
    user: UserResponse | None = None

    model_config = ConfigDict(extra='allow')


class SkillAccessResponse(SkillUserResponse):
    write_access: bool | None = False
    file_count: int = 0


class SkillExportModel(SkillModel):
    file_count: int = 0


class SkillFileModel(BaseModel):
    """A skill file as listed: everything but its bytes."""

    path: str
    size: int
    sha256: str
    updated_at: int


class SkillForm(BaseModel):
    id: str
    name: str
    description: str | None = None
    content: str
    meta: SkillMeta = SkillMeta()
    is_active: bool = True
    access_grants: list[dict] | None = None


class SkillListResponse(BaseModel):
    items: list[SkillUserResponse] = []
    total: int = 0


class SkillAccessListResponse(BaseModel):
    items: list[SkillAccessResponse] = []
    total: int = 0


class SkillsTable:
    async def _get_access_grants(self, skill_id: str, db: AsyncSession | None = None) -> list[AccessGrantModel]:
        return await AccessGrants.get_grants_by_resource('skill', skill_id, db=db)

    async def _to_skill_model(
        self,
        skill: Skill,
        access_grants: list[AccessGrantModel] | None = None,
        db: AsyncSession | None = None,
    ) -> SkillModel:
        skill_model = SkillModel.model_validate(skill)
        skill_model.access_grants = (
            access_grants if access_grants is not None else await self._get_access_grants(skill_model.id, db=db)
        )
        return skill_model

    async def insert_new_skill(
        self,
        user_id: str,
        form_data: SkillForm,
        db: AsyncSession | None = None,
    ) -> SkillModel | None:
        async with get_async_db_context(db) as db:
            try:
                result = Skill(
                    **{
                        **form_data.model_dump(exclude={'access_grants'}),
                        'user_id': user_id,
                        'updated_at': int(time.time()),
                        'created_at': int(time.time()),
                    }
                )
                db.add(result)
                await db.commit()
                await AccessGrants.set_access_grants('skill', result.id, form_data.access_grants, db=db)
                if result:
                    return await self._to_skill_model(result, db=db)
                else:
                    return None
            except Exception as e:
                log.exception(f'Error creating a new skill: {e}')
                return None

    async def get_skill_by_id(self, id: str, db: AsyncSession | None = None) -> SkillModel | None:
        try:
            async with get_async_db_context(db) as db:
                skill = await db.get(Skill, id)
                return await self._to_skill_model(skill, db=db) if skill else None
        except Exception:
            return None

    async def get_skill_by_name(self, name: str, db: AsyncSession | None = None) -> SkillModel | None:
        try:
            async with get_async_db_context(db) as db:
                result = await db.execute(select(Skill).filter_by(name=name))
                skill = result.scalars().first()
                return await self._to_skill_model(skill, db=db) if skill else None
        except Exception:
            return None

    async def get_skills(
        self,
        user_id: str | None = None,
        ids: list[str] | None = None,
        db: AsyncSession | None = None,
    ) -> list[SkillUserModel]:
        async with get_async_db_context(db) as db:
            stmt = select(Skill).order_by(Skill.updated_at.desc())

            if ids is not None:
                stmt = stmt.filter(Skill.id.in_(ids))

            if user_id is not None:
                # A benchmark item is offered the skills of the admin who started the run.
                user_id = reader_id(user_id)
                user_group_ids = {group.id for group in await Groups.get_groups_by_member_id(user_id, db=db)}
                stmt = AccessGrants.has_permission_filter(
                    db=db,
                    query=stmt,
                    DocumentModel=Skill,
                    filter={'user_id': user_id, 'group_ids': user_group_ids},
                    resource_type='skill',
                    permission='read',
                )

            result = await db.execute(stmt)
            all_skills = result.scalars().all()

            user_ids = list(set(skill.user_id for skill in all_skills))
            skill_ids = [skill.id for skill in all_skills]

            users = await Users.get_users_by_user_ids(user_ids, db=db) if user_ids else []
            users_dict = {user.id: user for user in users}
            grants_map = await AccessGrants.get_grants_by_resources('skill', skill_ids, db=db)

            skills = []
            for skill in all_skills:
                user = users_dict.get(skill.user_id)
                skills.append(
                    SkillUserModel.model_validate(
                        {
                            **(
                                await self._to_skill_model(
                                    skill,
                                    access_grants=grants_map.get(skill.id, []),
                                    db=db,
                                )
                            ).model_dump(),
                            'user': user.model_dump() if user else None,
                        }
                    )
                )
            return skills

    async def search_skills(
        self,
        user_id: str,
        filter: dict | None = None,
        skip: int = 0,
        limit: int = 30,
        db: AsyncSession | None = None,
    ) -> SkillListResponse:
        filter = filter or {}
        try:
            async with get_async_db_context(db) as db:
                # Join with User table for user filtering
                stmt = select(Skill, User).outerjoin(User, User.id == Skill.user_id)

                if filter:
                    query_key = filter.get('query')
                    if query_key:
                        stmt = stmt.filter(
                            or_(
                                Skill.name.ilike(like_contains(query_key), escape=LIKE_ESCAPE),
                                Skill.description.ilike(like_contains(query_key), escape=LIKE_ESCAPE),
                                Skill.id.ilike(like_contains(query_key), escape=LIKE_ESCAPE),
                                User.name.ilike(like_contains(query_key), escape=LIKE_ESCAPE),
                                User.email.ilike(like_contains(query_key), escape=LIKE_ESCAPE),
                            )
                        )

                    view_option = filter.get('view_option')
                    if view_option == 'created':
                        stmt = stmt.filter(Skill.user_id == user_id)
                    elif view_option == 'shared':
                        stmt = stmt.filter(Skill.user_id != user_id)

                    # Apply access grant filtering
                    stmt = AccessGrants.has_permission_filter(
                        db=db,
                        query=stmt,
                        DocumentModel=Skill,
                        filter=filter,
                        resource_type='skill',
                        permission='read',
                    )

                order_by = filter.get('order_by')
                direction = filter.get('direction')

                if order_by == 'name':
                    if direction == 'asc':
                        stmt = stmt.order_by(Skill.name.asc())
                    else:
                        stmt = stmt.order_by(Skill.name.desc())
                elif order_by == 'created_at':
                    if direction == 'asc':
                        stmt = stmt.order_by(Skill.created_at.asc())
                    else:
                        stmt = stmt.order_by(Skill.created_at.desc())
                elif order_by == 'updated_at':
                    if direction == 'asc':
                        stmt = stmt.order_by(Skill.updated_at.asc())
                    else:
                        stmt = stmt.order_by(Skill.updated_at.desc())
                else:
                    stmt = stmt.order_by(Skill.updated_at.desc())

                # Count BEFORE pagination
                count_result = await db.execute(select(func.count()).select_from(stmt.subquery()))
                total = count_result.scalar()

                if skip:
                    stmt = stmt.offset(skip)
                if limit:
                    stmt = stmt.limit(limit)

                result = await db.execute(stmt)
                items = result.all()

                skill_ids = [skill.id for skill, _ in items]
                grants_map = await AccessGrants.get_grants_by_resources('skill', skill_ids, db=db)

                skills = []
                for skill, user in items:
                    skills.append(
                        SkillUserResponse(
                            **(
                                await self._to_skill_model(
                                    skill,
                                    access_grants=grants_map.get(skill.id, []),
                                    db=db,
                                )
                            ).model_dump(),
                            user=(UserResponse(**UserModel.model_validate(user).model_dump()) if user else None),
                        )
                    )

                return SkillListResponse(items=skills, total=total)
        except Exception as e:
            log.exception(f'Error searching skills: {e}')
            return SkillListResponse(items=[], total=0)

    async def update_skill_by_id(self, id: str, updated: dict, db: AsyncSession | None = None) -> SkillModel | None:
        try:
            async with get_async_db_context(db) as db:
                access_grants = updated.pop('access_grants', None)
                await db.execute(update(Skill).filter_by(id=id).values(**updated, updated_at=int(time.time())))
                await db.commit()
                if access_grants is not None:
                    await AccessGrants.set_access_grants('skill', id, access_grants, db=db)

                # populate_existing: the Core update above bypasses any identity-map copy
                skill = await db.get(Skill, id, populate_existing=True)
                return await self._to_skill_model(skill, db=db)
        except Exception:
            return None

    async def toggle_skill_by_id(self, id: str, db: AsyncSession | None = None) -> SkillModel | None:
        async with get_async_db_context(db) as db:
            try:
                result = await db.execute(select(Skill).filter_by(id=id))
                skill = result.scalars().first()
                if not skill:
                    return None

                skill.is_active = not skill.is_active
                skill.updated_at = int(time.time())
                await db.commit()

                return await self._to_skill_model(skill, db=db)
            except Exception:
                return None

    async def delete_skill_by_id(self, id: str, db: AsyncSession | None = None) -> bool:
        try:
            async with get_async_db_context(db) as db:
                await AccessGrants.revoke_all_access('skill', id, db=db)
                # The foreign key cascades on Postgres; SQLite enforces foreign keys only when asked to.
                await db.execute(delete(SkillFile).filter_by(skill_id=id))
                await db.execute(delete(Skill).filter_by(id=id))
                await db.commit()

                return True
        except Exception:
            return False


Skills = SkillsTable()


def _file_row(skill_id: str, path: str, data: bytes, now: int) -> SkillFile:
    return SkillFile(
        skill_id=skill_id,
        path=path,
        size=len(data),
        sha256=hashlib.sha256(data).hexdigest(),
        data=data,
        updated_at=now,
    )


@dataclass
class UploadWrite:
    """One skill of a confirmed upload: created, or (`replace`) put in place of the stored one."""

    id: str
    name: str
    description: str
    content: str
    meta: dict
    files: list[tuple[str, bytes]]
    replace: bool = False


class SkillSaveError(Exception):
    """Saving an upload failed at `skill_id`; the transaction was rolled back, so nothing was stored."""

    def __init__(self, skill_id: str, cause: Exception):
        super().__init__(f'{skill_id}: {cause.__class__.__name__}')
        self.skill_id = skill_id
        self.cause = cause


_LISTED = (SkillFile.path, SkillFile.size, SkillFile.sha256, SkillFile.updated_at)


class SkillFilesTable:
    """A skill's files. Listing and counting select the columns they need, never `data`."""

    async def list_files(self, skill_id: str, db: AsyncSession | None = None) -> list[SkillFileModel]:
        async with get_async_db_context(db) as db:
            result = await db.execute(select(*_LISTED).filter_by(skill_id=skill_id).order_by(SkillFile.path))
            return [
                SkillFileModel(path=path, size=size, sha256=sha256, updated_at=updated_at)
                for path, size, sha256, updated_at in result.all()
            ]

    async def list_files_by_skill_ids(
        self, skill_ids: list[str], db: AsyncSession | None = None
    ) -> dict[str, list[SkillFileModel]]:
        """Each skill's files as list_files lists them, in one query; a skill without files is left out."""
        if not skill_ids:
            return {}
        async with get_async_db_context(db) as db:
            result = await db.execute(
                select(SkillFile.skill_id, *_LISTED)
                .where(SkillFile.skill_id.in_(skill_ids))
                .order_by(SkillFile.skill_id, SkillFile.path)
            )
            listed: dict[str, list[SkillFileModel]] = {}
            for skill_id, path, size, sha256, updated_at in result.all():
                listed.setdefault(skill_id, []).append(
                    SkillFileModel(path=path, size=size, sha256=sha256, updated_at=updated_at)
                )
            return listed

    async def count_by_skill_ids(self, skill_ids: list[str], db: AsyncSession | None = None) -> dict[str, int]:
        if not skill_ids:
            return {}
        async with get_async_db_context(db) as db:
            result = await db.execute(
                select(SkillFile.skill_id, func.count())
                .where(SkillFile.skill_id.in_(skill_ids))
                .group_by(SkillFile.skill_id)
            )
            return {skill_id: count for skill_id, count in result.all()}

    async def get_file_data(self, skill_id: str, path: str, db: AsyncSession | None = None) -> bytes | None:
        async with get_async_db_context(db) as db:
            result = await db.execute(select(SkillFile.data).filter_by(skill_id=skill_id, path=path))
            return result.scalar_one_or_none()

    async def get_files_with_data(self, skill_id: str, db: AsyncSession | None = None) -> list[tuple[str, bytes]]:
        async with get_async_db_context(db) as db:
            result = await db.execute(
                select(SkillFile.path, SkillFile.data).filter_by(skill_id=skill_id).order_by(SkillFile.path)
            )
            return [(path, data) for path, data in result.all()]

    async def put_files(
        self, skill_id: str, files: list[tuple[str, bytes]], db: AsyncSession | None = None
    ) -> list[SkillFileModel]:
        """Add `files`, replacing any at the same paths, and mark the skill updated; one transaction."""
        now = int(time.time())
        async with get_async_db_context(db) as db:
            paths = [path for path, _ in files]
            await db.execute(delete(SkillFile).where(SkillFile.skill_id == skill_id, SkillFile.path.in_(paths)))
            db.add_all(_file_row(skill_id, path, data, now) for path, data in files)
            await db.execute(update(Skill).filter_by(id=skill_id).values(updated_at=now))
            await db.commit()
            return await self.list_files(skill_id, db=db)

    async def delete_file(self, skill_id: str, path: str, db: AsyncSession | None = None) -> bool:
        now = int(time.time())
        async with get_async_db_context(db) as db:
            result = await db.execute(delete(SkillFile).filter_by(skill_id=skill_id, path=path))
            if not getattr(result, 'rowcount', 0):
                return False
            await db.execute(update(Skill).filter_by(id=skill_id).values(updated_at=now))
            await db.commit()
            return True

    async def save_upload(self, user_id: str, writes: list[UploadWrite], db: AsyncSession | None = None) -> None:
        """Create and replace an upload's skills in one transaction, so a failure part way stores nothing.

        A new skill is private (no grants: an upload is never shared). A replaced
        one swaps its SKILL.md and whole file set; its id, owner, grants and
        is_active stay. A failure is raised as `SkillSaveError` naming the skill.
        """
        now = int(time.time())
        async with get_async_db_context(db) as db:
            for write in writes:
                try:
                    if write.replace:
                        await db.execute(
                            update(Skill)
                            .filter_by(id=write.id)
                            .values(
                                name=write.name,
                                description=write.description,
                                content=write.content,
                                meta=write.meta,
                                updated_at=now,
                            )
                        )
                        await db.execute(delete(SkillFile).filter_by(skill_id=write.id))
                    else:
                        db.add(
                            Skill(
                                id=write.id,
                                user_id=user_id,
                                name=write.name,
                                description=write.description,
                                content=write.content,
                                meta=write.meta,
                                is_active=True,
                                updated_at=now,
                                created_at=now,
                            )
                        )
                        # The skill row first: the files' foreign key needs it.
                        await db.flush()
                    db.add_all(_file_row(write.id, path, data, now) for path, data in write.files)
                    # Flushed per skill, so a failure is pinned on the skill that caused it.
                    await db.flush()
                except Exception as exc:
                    await db.rollback()
                    raise SkillSaveError(write.id, exc) from exc
            await db.commit()


SkillFiles = SkillFilesTable()
