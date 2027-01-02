"""routers/benchmarks/profiles.py - CRUD for stored serving profiles.

Backs decision 11 in docs/history/migration-plan.md: full profile CRUD (list,
create, clone, edit, archive, set default) from the Server page. Thin over
models/benchmarks/profiles.py.BenchmarkProfileTable, which already carries
the actual rules (versioning, the default-profile guard rails); this file's
only job is turning those into HTTP.

A profile's `name` is immutable after creation (tuning search spaces are
files named after it -- see the plan's "Assumptions requiring
confirmation"). `DefinitionForm` has no `name` field at all, and every form
here is `extra='forbid'`, so a client that tries to smuggle a rename through
an edit gets a loud 422 rather than a silently ignored field.
"""

from __future__ import annotations

import re
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, ConfigDict, field_validator

from local_llm.benchmarks.serving.profiles import ProfileConflict, ProfileError
from local_llm.constants import ERROR_MESSAGES
from local_llm.models.benchmarks.profiles import BenchmarkProfileEntry, BenchmarkProfiles
from local_llm.utils.auth import get_admin_user

router = APIRouter()


class DefinitionForm(BaseModel):
    """Everything a profile *version* carries.

    Deliberately excludes `name`, `display_name` and `is_default`: those
    belong to the profile's identity (`BenchmarkProfile`), not its
    definition, and are never accepted here -- see this module's docstring.
    """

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
    spec: list[str] = []
    samplers: list[str] = []
    extra: list[str] = []
    reasoning_effort_default: str | None = None
    pooling: str | None = None
    notes: str = ''

    model_config = ConfigDict(extra='forbid')


#: A profile name is a URL path segment here and a tuning grid filename
#: (benchmarks/tuning/tune_schedule.py: data/tuning/<name>.toml), so it is kept to a
#: safe charset. 'default' is taken by GET /profiles/default.
_NAME_RE = re.compile(r'^[a-z0-9][a-z0-9_-]{0,63}$')
_RESERVED_NAMES = {'default'}


def _check_name(name: str) -> str:
    if not _NAME_RE.fullmatch(name):
        raise ValueError('name must be 1-64 characters of a-z, 0-9, - and _, starting with a letter or digit')
    if name in _RESERVED_NAMES:
        raise ValueError(f"'{name}' is reserved")
    return name


def _check_display_name(value: str) -> str:
    if not value.strip():
        raise ValueError('display_name must not be empty')
    return value.strip()


class CreateProfileForm(BaseModel):
    name: str
    display_name: str
    kind: Literal['chat', 'embedding'] = 'chat'
    definition: DefinitionForm
    note: str | None = None

    model_config = ConfigDict(extra='forbid')

    @field_validator('name')
    @classmethod
    def _valid_name(cls, v: str) -> str:
        return _check_name(v)

    @field_validator('display_name')
    @classmethod
    def _valid_display_name(cls, v: str) -> str:
        return _check_display_name(v)


class CloneProfileForm(BaseModel):
    """A new identity for an existing profile's *current* definition.

    The clone's definition is read from the source profile's latest version
    server-side, not accepted from the client -- a clone is meant to start
    identical, with `name`/`display_name` the only things that differ.
    """

    name: str
    display_name: str
    note: str | None = None

    model_config = ConfigDict(extra='forbid')

    @field_validator('name')
    @classmethod
    def _valid_name(cls, v: str) -> str:
        return _check_name(v)

    @field_validator('display_name')
    @classmethod
    def _valid_display_name(cls, v: str) -> str:
        return _check_display_name(v)


class AddVersionForm(BaseModel):
    definition: DefinitionForm
    note: str | None = None

    model_config = ConfigDict(extra='forbid')


class DisplayNameForm(BaseModel):
    display_name: str

    model_config = ConfigDict(extra='forbid')


#: Fields BenchmarkProfileVersionModel carries beyond DEFINITION_FIELDS --
#: dropped when cloning a version into a new profile's own first version.
_VERSION_IDENTITY_FIELDS = {'version_id', 'profile_id', 'version', 'created_at', 'created_by', 'note'}


async def _get_or_404(name: str) -> BenchmarkProfileEntry:
    entry = await BenchmarkProfiles.get_by_name(name, kind=None)
    if entry is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=ERROR_MESSAGES.NOT_FOUND)
    return entry


@router.get('/')
async def list_profiles(
    include_archived: bool = False, kind: Literal['chat', 'embedding'] = 'chat', user=Depends(get_admin_user)
):
    return await BenchmarkProfiles.list_profiles(include_archived=include_archived, kind=kind)


@router.get('/default')
async def get_default_profile(user=Depends(get_admin_user)):
    entry = await BenchmarkProfiles.get_default()
    if entry is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=ERROR_MESSAGES.NOT_FOUND)
    return entry


@router.get('/{name}')
async def get_profile(name: str, user=Depends(get_admin_user)):
    return await _get_or_404(name)


@router.get('/{name}/versions')
async def list_versions(name: str, user=Depends(get_admin_user)):
    entry = await _get_or_404(name)
    return await BenchmarkProfiles.list_versions(entry.profile.profile_id)


@router.post('/', status_code=status.HTTP_201_CREATED)
async def create_profile(form_data: CreateProfileForm, user=Depends(get_admin_user)):
    if await BenchmarkProfiles.get_by_name(form_data.name, kind=None) is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=ERROR_MESSAGES.DEFAULT(f"a profile named '{form_data.name}' already exists"),
        )
    try:
        return await BenchmarkProfiles.create(
            name=form_data.name,
            display_name=form_data.display_name,
            kind=form_data.kind,
            definition=form_data.definition.model_dump(),
            created_by=user.id,
            note=form_data.note,
        )
    except ProfileConflict as e:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(e)) from e
    except ProfileError as e:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e)) from e


@router.post('/{name}/clone', status_code=status.HTTP_201_CREATED)
async def clone_profile(name: str, form_data: CloneProfileForm, user=Depends(get_admin_user)):
    source = await _get_or_404(name)
    if await BenchmarkProfiles.get_by_name(form_data.name, kind=None) is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=ERROR_MESSAGES.DEFAULT(f"a profile named '{form_data.name}' already exists"),
        )
    definition = source.version.model_dump(exclude=_VERSION_IDENTITY_FIELDS)
    try:
        return await BenchmarkProfiles.create(
            name=form_data.name,
            display_name=form_data.display_name,
            kind=source.profile.kind,
            definition=definition,
            created_by=user.id,
            note=form_data.note or f"cloned from '{name}' (version {source.version.version})",
        )
    except ProfileConflict as e:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(e)) from e
    except ProfileError as e:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e)) from e


@router.post('/{name}/versions', status_code=status.HTTP_201_CREATED)
async def add_version(name: str, form_data: AddVersionForm, user=Depends(get_admin_user)):
    entry = await _get_or_404(name)
    try:
        return await BenchmarkProfiles.add_version(
            entry.profile.profile_id,
            definition=form_data.definition.model_dump(),
            created_by=user.id,
            note=form_data.note,
        )
    except ProfileConflict as e:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(e)) from e
    except ProfileError as e:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e)) from e


@router.post('/{name}/display-name')
async def set_display_name(name: str, form_data: DisplayNameForm, user=Depends(get_admin_user)):
    entry = await _get_or_404(name)
    await BenchmarkProfiles.set_display_name(entry.profile.profile_id, form_data.display_name)
    return await _get_or_404(name)


@router.post('/{name}/default')
async def set_default(name: str, user=Depends(get_admin_user)):
    entry = await _get_or_404(name)
    try:
        await BenchmarkProfiles.set_default(entry.profile.profile_id)
    except ProfileConflict as e:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(e)) from e
    except ProfileError as e:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e)) from e
    return await _get_or_404(name)


@router.post('/{name}/archive')
async def archive_profile(name: str, user=Depends(get_admin_user)):
    entry = await _get_or_404(name)
    try:
        await BenchmarkProfiles.archive(entry.profile.profile_id)
    except ProfileError as e:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e)) from e
    return await _get_or_404(name)


@router.post('/{name}/unarchive')
async def unarchive_profile(name: str, user=Depends(get_admin_user)):
    entry = await _get_or_404(name)
    await BenchmarkProfiles.unarchive(entry.profile.profile_id)
    return await _get_or_404(name)
