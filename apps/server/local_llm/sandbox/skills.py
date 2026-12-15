"""The skills a chat offers, copied read-only into `/workspace/skills/<id>/` before `bash` and `view` calls.

docs/plans/skills.md, Phase 4; it works as sandbox/uploads.py does. Which
skills: `chat_skills` takes the ids the request offers (`metadata['skill_ids']`,
in their copy order: the latest message's chips, then the ids a sub-agent
carries from its parent, then the model entry's skills, then the rest by name;
utils/middleware.py's `_apply_skills`) and keeps the enabled ones the user may
read, re-checked on every call, and for the sync also the workspace's owner
(`chat_owner`): an admin working in another user's saved chat (Q14) copies
only what that user may read too, so none of the admin's own skills lands in
their sandbox. Each is `SKILL.md` (the skill's content) and its files under
their relative paths. In order, they are kept while they fit within
uploads.MAX_TOTAL_BYTES together; a skill that does not fit is left out with a
note, and the next ones are still tried. It decides from the database's listing
(each file's size and sha256), never reading a file's bytes, so a call whose
skills have not changed reads nothing more.

The sync (`sync_skills`) runs inside the tool's session, so under the
sandbox's lock, right after the uploads sync. The backend's `put_skills` makes
`/workspace/skills`, a read-only mount of a directory kept outside the
workspace volume, hold exactly the skills given. A sync is skipped when the
skills (id, updated_at, and each file's path and sha256) are those of the last
put on the running sandbox, a record the manager keeps per sandbox key
(SandboxSession.synced_skills) and drops whenever it forgets the sandbox. A
sandbox starts with the directory empty (the backend empties it at stop, and at
every create but one that only changes a running sandbox's image, when the
manager keeps the record), so no record means an empty directory, and a
chat that offers no skills never puts. A put that fails or is cut short leaves
a record that matches nothing, so the next call puts again, even an empty
set. `view_skill` asks
`copied_skill_ids` which skills a sync would copy, so it names
`/workspace/skills/<id>/` only for those.
"""

import hashlib
import logging
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from types import SimpleNamespace
from typing import TYPE_CHECKING, Any, Final

from local_llm.sandbox import uploads
from local_llm.sandbox.backend import validate_put_skills
from local_llm.sandbox.limits import WORKSPACE

if TYPE_CHECKING:
    from local_llm.sandbox.manager import SandboxSession

log = logging.getLogger(__name__)

#: Where the skills appear in the guest (a read-only mount; SandboxBackend.put_skills).
SKILLS_PATH: Final = f'{WORKSPACE}/skills'
#: The file a skill's instructions are copied to, in its folder.
SKILL_MD: Final = 'SKILL.md'


@dataclass(frozen=True)
class SkillCopy:
    """One skill to copy.

    Attributes:
        skill_id: The skill's id, its folder's name in /workspace/skills.
        updated_at: When the skill last changed (its row's updated_at).
        content: Its SKILL.md.
        files: (path, sha256) of SKILL.md and each of its files, as listed.
        size: Its bytes as listed, SKILL.md included.
    """

    skill_id: str
    updated_at: int
    content: str
    files: tuple[tuple[str, str], ...]
    size: int


@dataclass(frozen=True)
class SyncedSkills:
    """What the last sync put into a running sandbox.

    Attributes:
        skills: (id, updated_at, files) of every skill the sync was asked for and read, put or not.
        notes: The notes the put itself added (a skill over the cap when read), repeated while nothing changes.
    """

    skills: tuple[tuple[str, int, tuple[tuple[str, str], ...]], ...]
    notes: tuple[str, ...] = ()


#: The record while a put runs: it matches no set, so a put cut short is always put again.
_PUTTING: Final = (('', -1, ()),)


def _over_cap(skill_id: str) -> str:
    return (
        f"Skill '{skill_id}' is not in {SKILLS_PATH}: the skills offered come to more than"
        f' {uploads.MAX_TOTAL_BYTES // 2**20} MB together; read its files with view_skill'
    )


def _ids(skill_ids: object) -> list[str]:
    """The ids as given, each once, only strings."""
    seen: list[str] = []
    for skill_id in skill_ids if isinstance(skill_ids, list | tuple) else []:
        if isinstance(skill_id, str) and skill_id and skill_id not in seen:
            seen.append(skill_id)
    return seen


async def _readable(ids: list[str], reader: Any) -> dict[str, Any]:
    """The enabled skills among `ids` that `reader` may read, by id (one access-filtered query)."""
    from local_llm.models.skills import Skills

    return {skill.id: skill for skill in await Skills.get_skills(user_id=reader.id, ids=ids) if skill.is_active}


async def chat_skills(
    skill_ids: object, user: Any, *, owner_lookup: Callable[[], Awaitable[Any]] | None = None
) -> tuple[list[SkillCopy], list[str]]:
    """The offered skills to copy, in the order given, and a note for each skill left out.

    A skill that is gone, disabled or that the user may not read is left out
    without a note, as it was never offered. With `owner_lookup` (chat_owner,
    for the sync), the workspace's owner is looked up when there is a skill to
    copy, and each skill must be readable by the owner too, unless that is the
    user; an owner that cannot be told (None) copies nothing, with one note.
    Each skill is listed (sizes and hashes, never bytes) and kept while the
    total stays within uploads.MAX_TOTAL_BYTES, read when called.
    """
    from local_llm.models.skills import SkillFiles

    ids = _ids(skill_ids)
    if not ids or user is None:
        return [], []
    readable = await _readable(ids, user)
    ids = [skill_id for skill_id in ids if skill_id in readable]
    if not ids:
        return [], []
    notes: list[str] = []
    if owner_lookup is not None:
        owner = await owner_lookup()
        if owner is None:
            return [], [f"The skills were not copied into {SKILLS_PATH}: this chat's owner could not be looked up"]
        if owner.id != user.id:
            theirs = await _readable(ids, owner)
            for skill_id in ids:
                if skill_id not in theirs:
                    notes.append(f"Skill '{skill_id}' is not in {SKILLS_PATH}: this chat's owner may not read it")
            ids = [skill_id for skill_id in ids if skill_id in theirs]
    listed = await SkillFiles.list_files_by_skill_ids(ids)
    copies: list[SkillCopy] = []
    total = 0
    for skill_id in ids:
        skill = readable[skill_id]
        content = skill.content or ''
        files = listed.get(skill_id, [])
        try:
            validate_put_skills([(skill_id, [(SKILL_MD, b''), *((f.path, b'') for f in files)])])
        except ValueError:
            notes.append(f"Skill '{skill_id}' is not in {SKILLS_PATH}: a name in it cannot be a file name there")
            continue
        size = len(content.encode()) + sum(f.size for f in files)
        if total + size > uploads.MAX_TOTAL_BYTES:
            notes.append(_over_cap(skill_id))
            continue
        total += size
        digest = hashlib.sha256(content.encode()).hexdigest()
        copies.append(
            SkillCopy(
                skill_id,
                skill.updated_at,
                content,
                ((SKILL_MD, digest), *((f.path, f.sha256) for f in files)),
                size,
            )
        )
    return copies, notes


async def copied_skill_ids(skill_ids: object, user_id: str) -> list[str]:
    """The ids a sync for the user `user_id` would copy into /workspace/skills (chat_skills, without the owner
    check, which only an admin in another user's chat meets; its bash note says what was left out)."""
    copies, _ = await chat_skills(skill_ids, SimpleNamespace(id=user_id))
    return [copy.skill_id for copy in copies]


async def sync_skills(
    session: 'SandboxSession', skill_ids: object, user: Any, owner_lookup: Callable[[], Awaitable[Any]]
) -> list[str]:
    """Make the sandbox's read-only `/workspace/skills` hold exactly the offered skills (chat_skills).

    Returns the notes for skills left out, for the tool result's stderr.
    Nothing is read but the listing unless a put is needed. Each skill's
    files are read whole, and a skill whose bytes now carry the put past the
    cap is left out with a note.

    Raises:
        SandboxError: The backend could not put the files.
    """
    from local_llm.models.skills import SkillFiles

    record = session.synced_skills
    if record is None and not _ids(skill_ids):
        # A sandbox starts with no skills: nothing to put, and no owner to look up.
        return []
    copies, notes = await chat_skills(skill_ids, user, owner_lookup=owner_lookup)
    wanted = tuple((c.skill_id, c.updated_at, c.files) for c in copies)
    if record is not None and record.skills == wanted:
        return [*notes, *record.notes]
    if record is None and not wanted:
        return notes
    # Marked first, so a put that fails or is cancelled leaves a record nothing matches, and the next call puts
    # again, even an empty set: the directory may hold part of this put.
    session.synced_skills = SyncedSkills(_PUTTING)
    skills: list[tuple[str, list[tuple[str, bytes]]]] = []
    put_notes: list[str] = []
    total = 0
    for copy in copies:
        files = [(SKILL_MD, copy.content.encode()), *await SkillFiles.get_files_with_data(copy.skill_id)]
        size = sum(len(content) for _, content in files)
        if total + size > uploads.MAX_TOTAL_BYTES:
            put_notes.append(_over_cap(copy.skill_id))
            continue
        total += size
        skills.append((copy.skill_id, files))
    await session.put_skills(skills)
    session.synced_skills = SyncedSkills(wanted, tuple(put_notes))
    return [*notes, *put_notes]
