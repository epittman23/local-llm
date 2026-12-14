import io
import logging
import mimetypes
import re
import zipfile
from typing import Any
from urllib.parse import quote

from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, UploadFile, status
from fastapi.responses import Response
from pydantic import BaseModel
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from local_llm.config import BYPASS_ADMIN_ACCESS_CONTROL
from local_llm.constants import ERROR_MESSAGES
from local_llm.events import EVENTS, publish_event
from local_llm.internal.db import get_async_session
from local_llm.models.access_grants import AccessGrants
from local_llm.models.config import Config
from local_llm.models.groups import Groups
from local_llm.models.skills import (
    SkillAccessListResponse,
    SkillAccessResponse,
    SkillExportModel,
    SkillFileModel,
    SkillFiles,
    SkillForm,
    SkillMeta,
    SkillModel,
    SkillResponse,
    Skills,
    SkillSaveError,
    SkillUserResponse,
    UploadWrite,
)
from local_llm.sandbox.outputs import SERVED_POLICY
from local_llm.utils import skill_files
from local_llm.utils.access_control import filter_allowed_access_grants, has_permission
from local_llm.utils.auth import get_verified_user
from local_llm.utils.skill_files import Frontmatter, SkillFileError

log = logging.getLogger(__name__)

PAGE_ITEM_COUNT = 30

router = APIRouter()


def _frontmatter(content: str) -> Frontmatter:
    """SKILL.md's frontmatter, or a 400 naming the line of malformed YAML."""
    try:
        return skill_files.parse_frontmatter(content)
    except SkillFileError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from None


async def _check_content_size(content: str, skill_id: str | None, db: AsyncSession) -> None:
    """SKILL.md counts toward the limits: at most a file's worth, and within the skill's total with its files."""
    size = len(content.encode('utf-8'))
    stored = [f.size for f in await SkillFiles.list_files(skill_id, db=db)] if skill_id else []
    try:
        if size > skill_files.MAX_FILE_BYTES:
            most = f'{skill_files.MAX_FILE_BYTES / (1024 * 1024):g} MiB'
            raise SkillFileError(f'{skill_files.SKILL_MD}: larger than {most}, the most a file may be')
        skill_files.check_limits([size, *stored], skill_files.SKILL_MD)
    except SkillFileError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from None


def _with_flags(meta: dict, fm: Frontmatter) -> dict:
    """`meta` with the frontmatter's two flags; its other keys (tags) kept."""
    return {**meta, 'disable_model_invocation': fm.disable_model_invocation, 'user_invocable': fm.user_invocable}


async def _can(user, skill: SkillModel, permission: str, db: AsyncSession) -> bool:
    return (
        user.role == 'admin'
        or skill.user_id == user.id
        or await AccessGrants.has_access(
            user_id=user.id,
            resource_type='skill',
            resource_id=skill.id,
            permission=permission,
            db=db,
        )
    )


async def _skill_for(id: str, user, permission: str, db: AsyncSession) -> SkillModel:
    """The skill, if `user` may read (or write) it: a 404 if there is none, a 401 if they may not."""
    skill = await Skills.get_skill_by_id(id, db=db)
    if not skill:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=ERROR_MESSAGES.NOT_FOUND)
    if not await _can(user, skill, permission, db):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail=ERROR_MESSAGES.ACCESS_PROHIBITED if permission == 'read' else ERROR_MESSAGES.UNAUTHORIZED,
        )
    return skill


async def _may_create(user, db: AsyncSession) -> bool:
    if user.role == 'admin':
        return True
    permissions = await Config.get('user.permissions')
    return await has_permission(user.id, 'workspace.skills', permissions, db=db) or await has_permission(
        user.id, 'workspace.skills_import', permissions, db=db
    )


############################
# GetSkills
############################


@router.get('/', response_model=list[SkillUserResponse])
async def get_skills(
    request: Request,
    query: str | None = None,
    user=Depends(get_verified_user),
    db: AsyncSession = Depends(get_async_session),
):
    if user.role == 'admin' and BYPASS_ADMIN_ACCESS_CONTROL:
        skills = await Skills.get_skills(db=db)
    else:
        skills = await Skills.get_skills(db=db, user_id=user.id)

    if query:
        q = query.casefold()
        skills = [skill for skill in skills if q in (skill.name or '').casefold()]

    return skills


############################
# GetSkillList
############################


@router.get('/list', response_model=SkillAccessListResponse)
async def get_skill_list(
    query: str | None = None,
    view_option: str | None = None,
    order_by: str | None = None,
    direction: str | None = None,
    page: int | None = 1,
    user=Depends(get_verified_user),
    db: AsyncSession = Depends(get_async_session),
):
    limit = PAGE_ITEM_COUNT

    page = max(1, page)
    skip = (page - 1) * limit

    filter = {}
    if query:
        filter['query'] = query
    if view_option:
        filter['view_option'] = view_option
    if order_by:
        filter['order_by'] = order_by
    if direction:
        filter['direction'] = direction

    is_bypass_admin = user.role == 'admin' and BYPASS_ADMIN_ACCESS_CONTROL
    user_group_ids = {group.id for group in await Groups.get_groups_by_member_id(user.id, db=db)}

    if not is_bypass_admin:
        filter['group_ids'] = user_group_ids
        filter['user_id'] = user.id

    result = await Skills.search_skills(user.id, filter=filter, skip=skip, limit=limit, db=db)

    writable_skill_ids = await AccessGrants.get_accessible_resource_ids(
        user_id=user.id,
        resource_type='skill',
        resource_ids=[skill.id for skill in result.items],
        permission='write',
        user_group_ids=user_group_ids,
        db=db,
    )

    file_counts = await SkillFiles.count_by_skill_ids([skill.id for skill in result.items], db=db)

    return SkillAccessListResponse(
        items=[
            SkillAccessResponse(
                **skill.model_dump(),
                file_count=file_counts.get(skill.id, 0),
                write_access=(is_bypass_admin or user.id == skill.user_id or skill.id in writable_skill_ids),
            )
            for skill in result.items
        ],
        total=result.total,
    )


############################
# ExportSkills
############################


@router.get('/export', response_model=list[SkillExportModel])
async def export_skills(
    request: Request,
    user=Depends(get_verified_user),
    db: AsyncSession = Depends(get_async_session),
):
    if user.role != 'admin' and not await has_permission(
        user.id,
        'workspace.skills_export',
        await Config.get('user.permissions'),
        db=db,
    ):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail=ERROR_MESSAGES.UNAUTHORIZED,
        )

    if user.role == 'admin' and BYPASS_ADMIN_ACCESS_CONTROL:
        skills = await Skills.get_skills(db=db)
    else:
        skills = await Skills.get_skills(db=db, user_id=user.id)
    counts = await SkillFiles.count_by_skill_ids([skill.id for skill in skills], db=db)
    return [SkillExportModel(**skill.model_dump(), file_count=counts.get(skill.id, 0)) for skill in skills]


############################
# CreateNewSkill
############################


@router.post('/create', response_model=SkillResponse | None)
async def create_new_skill(
    request: Request,
    form_data: SkillForm,
    user=Depends(get_verified_user),
    db: AsyncSession = Depends(get_async_session),
):
    if not await _may_create(user, db):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail=ERROR_MESSAGES.UNAUTHORIZED,
        )

    form_data.id = form_data.id.lower().replace(' ', '-')

    # A blank name or description is filled from SKILL.md's frontmatter, as the editor does; its flags go in meta.
    await _check_content_size(form_data.content, None, db)
    fm = _frontmatter(form_data.content)
    if not form_data.name.strip() and fm.name:
        form_data.name = skill_files.readable_name(fm.name)
    if not (form_data.description or '').strip() and fm.description:
        form_data.description = fm.description
    form_data.meta = SkillMeta(**_with_flags(form_data.meta.model_dump(), fm))

    # The id goes into /id/{id}/... paths, so anything outside the slug charset is unreachable once stored.
    if not re.fullmatch(r'[a-z0-9_-]+', form_data.id):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=ERROR_MESSAGES.DEFAULT('Invalid skill ID'),
        )

    existing = await Skills.get_skill_by_id(form_data.id, db=db)
    if existing is not None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=ERROR_MESSAGES.ID_TAKEN,
        )

    # Strip public/user grants the requesting user is not permitted to assign
    # (matches the channel/notes/calendar pattern). Without this, a user with
    # workspace.skills permission could attach principal_id='*' read/write
    # grants in the create payload, bypassing the sharing.public_skills gate
    # that the dedicated /access/update endpoint already enforces.
    form_data.access_grants = await filter_allowed_access_grants(
        await Config.get('user.permissions'),
        user.id,
        user.role,
        form_data.access_grants,
        'sharing.public_skills',
    )

    try:
        skill = await Skills.insert_new_skill(user.id, form_data, db=db)
        if skill:
            await publish_event(
                request,
                EVENTS.SKILL_CREATED,
                actor=user,
                subject_id=skill.id,
                data={'name': skill.name},
            )
            return skill
        else:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=ERROR_MESSAGES.DEFAULT('Error creating skill'),
            )
    except HTTPException:
        raise
    except Exception as e:
        log.exception(f'Failed to create skill: {e}')
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=ERROR_MESSAGES.DEFAULT(e, 'Error creating skill'),
        )


############################
# GetSkillById
############################


@router.get('/id/{id}', response_model=SkillAccessResponse | None)
async def get_skill_by_id(id: str, user=Depends(get_verified_user), db: AsyncSession = Depends(get_async_session)):
    skill = await Skills.get_skill_by_id(id, db=db)

    if skill:
        if (
            user.role == 'admin'
            or skill.user_id == user.id
            or await AccessGrants.has_access(
                user_id=user.id,
                resource_type='skill',
                resource_id=skill.id,
                permission='read',
                db=db,
            )
        ):
            file_counts = await SkillFiles.count_by_skill_ids([skill.id], db=db)
            return SkillAccessResponse(
                **skill.model_dump(),
                file_count=file_counts.get(skill.id, 0),
                write_access=(
                    (user.role == 'admin' and BYPASS_ADMIN_ACCESS_CONTROL)
                    or user.id == skill.user_id
                    or await AccessGrants.has_access(
                        user_id=user.id,
                        resource_type='skill',
                        resource_id=skill.id,
                        permission='write',
                        db=db,
                    )
                ),
            )
        else:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail=ERROR_MESSAGES.ACCESS_PROHIBITED,
            )
    else:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=ERROR_MESSAGES.NOT_FOUND,
        )


############################
# UpdateSkillById
############################


@router.post('/id/{id}/update', response_model=SkillModel | None)
async def update_skill_by_id(
    request: Request,
    id: str,
    form_data: SkillForm,
    user=Depends(get_verified_user),
    db: AsyncSession = Depends(get_async_session),
):
    skill = await Skills.get_skill_by_id(id, db=db)
    if not skill:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=ERROR_MESSAGES.NOT_FOUND,
        )

    if (
        skill.user_id != user.id
        and not await AccessGrants.has_access(
            user_id=user.id,
            resource_type='skill',
            resource_id=skill.id,
            permission='write',
            db=db,
        )
        and user.role != 'admin'
    ):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail=ERROR_MESSAGES.UNAUTHORIZED,
        )

    # Only the fields the request sends are written: SkillForm's defaults (an
    # active, untagged skill) would otherwise overwrite what a client left out (#527).
    updated = form_data.model_dump(exclude={'id'}, exclude_unset=True)
    # Whenever content or meta is written, meta's flags come from the frontmatter of the content the skill will
    # hold, so a client sending only tags cannot reset them, and a blank name or description is filled from it.
    if 'content' in updated:
        await _check_content_size(updated['content'], id, db)
    if 'content' in updated or 'meta' in updated:
        fm = _frontmatter(updated.get('content', skill.content))
        updated['meta'] = _with_flags(updated.get('meta', skill.meta.model_dump()), fm)
        if 'name' in updated and not (updated['name'] or '').strip() and fm.name:
            updated['name'] = skill_files.readable_name(fm.name)
        if 'description' in updated and not (updated['description'] or '').strip() and fm.description:
            updated['description'] = fm.description
    # Strip public/user grants the requesting user is not permitted to assign
    # (matches the channel/notes/calendar pattern). The access check above only
    # restricts WHO can write to the skill; this filter restricts WHICH grants
    # they may set, so a non-admin owner cannot make their own skill publicly
    # readable/writable without sharing.public_skills permission.
    if 'access_grants' in updated:
        updated['access_grants'] = await filter_allowed_access_grants(
            await Config.get('user.permissions'),
            user.id,
            user.role,
            updated['access_grants'],
            'sharing.public_skills',
            stored_grants=skill.access_grants,
            owner_id=skill.user_id,
        )

    try:
        skill = await Skills.update_skill_by_id(id, updated, db=db)

        if skill:
            await publish_event(
                request,
                EVENTS.SKILL_UPDATED,
                actor=user,
                subject_id=skill.id,
                data={'name': skill.name},
            )
            return skill
        else:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=ERROR_MESSAGES.DEFAULT('Error updating skill'),
            )
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=ERROR_MESSAGES.DEFAULT(e, 'Error updating skill'),
        )


############################
# UpdateSkillAccessById
############################


class SkillAccessGrantsForm(BaseModel):
    access_grants: list[dict]


@router.post('/id/{id}/access/update', response_model=SkillModel | None)
async def update_skill_access_by_id(
    request: Request,
    id: str,
    form_data: SkillAccessGrantsForm,
    user=Depends(get_verified_user),
    db: AsyncSession = Depends(get_async_session),
):
    skill = await Skills.get_skill_by_id(id, db=db)
    if not skill:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=ERROR_MESSAGES.NOT_FOUND,
        )

    if (
        skill.user_id != user.id
        and not await AccessGrants.has_access(
            user_id=user.id,
            resource_type='skill',
            resource_id=skill.id,
            permission='write',
            db=db,
        )
        and user.role != 'admin'
    ):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail=ERROR_MESSAGES.UNAUTHORIZED,
        )

    form_data.access_grants = await filter_allowed_access_grants(
        await Config.get('user.permissions'),
        user.id,
        user.role,
        form_data.access_grants,
        'sharing.public_skills',
        stored_grants=skill.access_grants,
        owner_id=skill.user_id,
    )

    await AccessGrants.set_access_grants('skill', id, form_data.access_grants, db=db)

    skill = await Skills.get_skill_by_id(id, db=db)
    await publish_event(
        request,
        EVENTS.SKILL_UPDATED,
        actor=user,
        subject_id=id,
        data={'access_updated': True, 'name': skill.name if skill else None},
    )
    return skill


############################
# ToggleSkillById
############################


@router.post('/id/{id}/toggle', response_model=SkillModel | None)
async def toggle_skill_by_id(
    request: Request,
    id: str,
    user=Depends(get_verified_user),
    db: AsyncSession = Depends(get_async_session),
):
    skill = await Skills.get_skill_by_id(id, db=db)
    if skill:
        if (
            user.role == 'admin'
            or skill.user_id == user.id
            or await AccessGrants.has_access(
                user_id=user.id,
                resource_type='skill',
                resource_id=skill.id,
                permission='write',
                db=db,
            )
        ):
            skill = await Skills.toggle_skill_by_id(id, db=db)

            if skill:
                await publish_event(
                    request,
                    EVENTS.SKILL_ENABLED if skill.is_active else EVENTS.SKILL_DISABLED,
                    actor=user,
                    subject_id=skill.id,
                    data={'name': skill.name},
                )
                return skill
            else:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail=ERROR_MESSAGES.DEFAULT('Error toggling skill'),
                )
        else:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail=ERROR_MESSAGES.UNAUTHORIZED,
            )
    else:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=ERROR_MESSAGES.NOT_FOUND,
        )


############################
# DeleteSkillById
############################


@router.delete('/id/{id}/delete', response_model=bool)
async def delete_skill_by_id(
    request: Request,
    id: str,
    user=Depends(get_verified_user),
    db: AsyncSession = Depends(get_async_session),
):
    skill = await Skills.get_skill_by_id(id, db=db)
    if not skill:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=ERROR_MESSAGES.NOT_FOUND,
        )

    if (
        skill.user_id != user.id
        and not await AccessGrants.has_access(
            user_id=user.id,
            resource_type='skill',
            resource_id=skill.id,
            permission='write',
            db=db,
        )
        and user.role != 'admin'
    ):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail=ERROR_MESSAGES.UNAUTHORIZED,
        )

    result = await Skills.delete_skill_by_id(id, db=db)
    if result:
        await publish_event(
            request,
            EVENTS.SKILL_DELETED,
            actor=user,
            subject_id=id,
            data={'name': skill.name},
        )
    return result


############################
# Skill files
############################


def _media_type(path: str, data: bytes) -> str:
    """The type a skill file is served as: its own, except that nothing is served as a document or script."""
    guessed, _ = mimetypes.guess_type(path)
    if guessed and not guessed.startswith('text/') and guessed not in _AS_TEXT:
        return guessed
    try:
        data.decode('utf-8')
    except UnicodeDecodeError:
        return 'application/octet-stream'
    if guessed and guessed.startswith('text/') and guessed not in _AS_TEXT:
        return f'{guessed}; charset=utf-8'
    return 'text/plain; charset=utf-8'


# Types a browser would run or render as a page; served as plain text (or octet-stream) instead.
_AS_TEXT = frozenset(
    {
        'text/html',
        'application/xhtml+xml',
        'image/svg+xml',
        'text/javascript',
        'application/javascript',
        'text/xml',
        'application/xml',
        'text/css',
    }
)


@router.get('/id/{id}/files', response_model=list[SkillFileModel])
async def get_skill_files(id: str, user=Depends(get_verified_user), db: AsyncSession = Depends(get_async_session)):
    await _skill_for(id, user, 'read', db)
    return await SkillFiles.list_files(id, db=db)


@router.get('/id/{id}/files/{path:path}')
async def get_skill_file(
    id: str, path: str, user=Depends(get_verified_user), db: AsyncSession = Depends(get_async_session)
):
    await _skill_for(id, user, 'read', db)
    data = await SkillFiles.get_file_data(id, path, db=db)
    if data is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=ERROR_MESSAGES.NOT_FOUND)
    return Response(
        content=data,
        media_type=_media_type(path, data),
        headers={
            'Content-Disposition': f"attachment; filename*=UTF-8''{quote(path.rsplit('/', 1)[-1], safe='')}",
            'X-Content-Type-Options': 'nosniff',
            'Content-Security-Policy': SERVED_POLICY,
        },
    )


@router.post('/id/{id}/files', response_model=list[SkillFileModel])
async def add_skill_files(
    request: Request,
    id: str,
    files: list[UploadFile] = File(...),
    user=Depends(get_verified_user),
    db: AsyncSession = Depends(get_async_session),
):
    """Add files under the paths their names give, replacing any already there, within the skill's limits."""
    skill = await _skill_for(id, user, 'write', db)
    sent = [(upload.filename or '', upload) for upload in files]
    paths = [path for path, _ in sent]
    try:
        for path in paths:
            skill_files.check_path(path)
        skill_files.check_distinct(paths)
        existing = {f.path: f.size for f in await SkillFiles.list_files(id, db=db)}
        kept = {path: size for path, size in existing.items() if path not in paths}
        # A sent path may replace a stored one only byte for byte, never as its NFC twin.
        skill_files.check_distinct([*kept, *paths])
        # Nor may one be a folder of another (`a` stored, `a/b` sent, or the other way round).
        skill_files.check_no_nesting([*kept, *paths])
        content_size = len(skill.content.encode('utf-8'))
        skill_files.check_limits([content_size, *kept.values(), *(0 for _ in paths)], id)
        budget = skill_files.MAX_SKILL_BYTES - content_size - sum(kept.values())
        written: list[tuple[str, bytes]] = []
        for path, upload in sent:
            data = skill_files.read_file(upload.file, path, budget)
            budget -= len(data)
            written.append((path, data))
    except SkillFileError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from None

    try:
        listed = await SkillFiles.put_files(id, written, db=db)
    except IntegrityError:
        # Another request wrote one of these paths between our delete and insert.
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT, detail="Someone else changed this skill's files; try again"
        ) from None
    await publish_event(
        request, EVENTS.SKILL_UPDATED, actor=user, subject_id=id, data={'name': skill.name, 'files': paths}
    )
    return listed


@router.delete('/id/{id}/files/{path:path}', response_model=bool)
async def delete_skill_file(
    request: Request,
    id: str,
    path: str,
    user=Depends(get_verified_user),
    db: AsyncSession = Depends(get_async_session),
):
    skill = await _skill_for(id, user, 'write', db)
    if not await SkillFiles.delete_file(id, path, db=db):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=ERROR_MESSAGES.NOT_FOUND)
    await publish_event(
        request, EVENTS.SKILL_UPDATED, actor=user, subject_id=id, data={'name': skill.name, 'deleted_file': path}
    )
    return True


@router.get('/id/{id}/download')
async def download_skill(id: str, user=Depends(get_verified_user), db: AsyncSession = Depends(get_async_session)):
    """The skill as a zip: `<id>/SKILL.md` and `<id>/<path>` for each of its files."""
    skill = await _skill_for(id, user, 'read', db)
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, 'w', zipfile.ZIP_DEFLATED) as archive:
        archive.writestr(f'{id}/{skill_files.SKILL_MD}', skill.content)
        for path, data in await SkillFiles.get_files_with_data(id, db=db):
            archive.writestr(f'{id}/{path}', data)
    return Response(
        content=buffer.getvalue(),
        media_type='application/zip',
        headers={'Content-Disposition': f'attachment; filename="{id}.zip"', 'X-Content-Type-Options': 'nosniff'},
    )


############################
# UploadSkills
############################


@router.post('/upload')
async def upload_skills(
    request: Request,
    files: list[UploadFile] = File(...),
    confirm: bool = Form(False),
    replace: list[str] = Form([]),
    user=Depends(get_verified_user),
    db: AsyncSession = Depends(get_async_session),
) -> dict[str, Any]:
    """Skills from a `.zip`, a folder's files or one `.md`.

    Without `confirm` nothing is written: the reply lists each skill found,
    whether its id exists, and whether this user may replace it. With
    `confirm=true` new skills are created (private: an upload carries no
    grants), existing ones named in `replace` are replaced (SKILL.md and the
    whole file set at once, keeping id, grants and on/off state), and other
    clashes are skipped.
    """
    if not await _may_create(user, db):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail=ERROR_MESSAGES.UNAUTHORIZED)
    try:
        found = skill_files.read_upload([(upload.filename or '', upload.file) for upload in files])
    except SkillFileError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from None

    plans = []
    for uploaded in found:
        existing = await Skills.get_skill_by_id(uploaded.id, db=db)
        named = await Skills.get_skill_by_name(uploaded.name, db=db)
        writable = existing is not None and await _can(user, existing, 'write', db)
        reason = None
        if named is not None and named.id != uploaded.id:
            reason = f'Another skill is already named {uploaded.name}'
        elif existing is not None and not writable:
            reason = "You can't change this skill"
        plans.append((uploaded, existing, writable, reason))

    if not confirm:
        return {
            'skills': [
                {
                    'id': uploaded.id,
                    'name': uploaded.name,
                    'description': uploaded.description,
                    'files': len(uploaded.files),
                    'size': uploaded.size,
                    'exists': existing is not None,
                    'can_replace': writable and reason is None,
                    'reason': reason,
                }
                for uploaded, existing, writable, reason in plans
            ]
        }

    # Every refusal before any write, so a refused upload leaves nothing half done. A replace that can't
    # happen is refused outright, since the user asked for it; a new skill that can't be created (its name
    # is held by another id) is skipped, and the rest go ahead.
    to_replace = set(replace)
    for uploaded, existing, writable, reason in plans:
        if existing is not None and uploaded.id in to_replace and not writable:
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=f'{uploaded.id}: {reason}')
        if reason and existing is not None and uploaded.id in to_replace:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=f'{uploaded.id}: {reason}')

    writes: list[UploadWrite] = []
    skipped: list[str] = []
    for uploaded, existing, _writable, reason in plans:
        flags = {
            'disable_model_invocation': uploaded.frontmatter.disable_model_invocation,
            'user_invocable': uploaded.frontmatter.user_invocable,
        }
        if reason is None and existing is None:
            meta = SkillMeta(tags=[], **flags).model_dump()
        elif reason is None and uploaded.id in to_replace and existing is not None:
            meta = {**existing.meta.model_dump(), **flags}
        else:
            skipped.append(uploaded.id)
            continue
        writes.append(
            UploadWrite(
                id=uploaded.id,
                name=uploaded.name,
                description=uploaded.description,
                content=uploaded.content,
                meta=meta,
                files=uploaded.files,
                replace=existing is not None,
            )
        )

    # One transaction for the whole upload: a failure part way stores nothing.
    try:
        await SkillFiles.save_upload(user.id, writes, db=db)
    except SkillSaveError as exc:
        log.exception('Failed to save the uploaded skill %s', exc.skill_id)
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f'{exc.skill_id}: could not be saved ({exc.cause.__class__.__name__}); nothing was saved',
        ) from None

    created = [write.id for write in writes if not write.replace]
    replaced = [write.id for write in writes if write.replace]
    for write in writes:
        event = EVENTS.SKILL_UPDATED if write.replace else EVENTS.SKILL_CREATED
        await publish_event(request, event, actor=user, subject_id=write.id, data={'name': write.name})
    return {'created': created, 'replaced': replaced, 'skipped': skipped}
