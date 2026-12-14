"""A skill's files: path rules, `SKILL.md` frontmatter, and reading an upload within limits.

A skill is a folder (docs/plans/skills.md, Phase 2): `SKILL.md` is the skill's
`content`, and every other file is a `skill_file` row under a relative path.
This module holds the rules every write goes through, wherever the files come
from (the editor's Add files, a picked folder, a zip):

- `check_path` refuses a path a sandbox could not hold as given. Nothing is
  renamed: an upload with one bad path is refused whole, naming the path.
- `parse_frontmatter` reads `SKILL.md`'s leading `---` block with
  `yaml.safe_load`: `name`, `description`, `disable-model-invocation` and
  `user-invocable`.
- `read_upload` turns an upload (one `.zip`, a folder's files under their
  relative paths, or one `.md`) into the skills it holds, reading entry by
  entry and counting the bytes actually read, so neither a zip's declared sizes
  nor a client's can make it read past the limits.

The limits are read from this module when a check runs, not bound at import,
so a test can lower them.
"""

from __future__ import annotations

import os
import re
import stat
import unicodedata
import zipfile
import zlib
from collections.abc import Callable, Iterable
from contextlib import AbstractContextManager, nullcontext
from dataclasses import dataclass, field
from typing import IO

import yaml

SKILL_MD = 'SKILL.md'

#: At most this many files a skill, `SKILL.md` included.
MAX_FILES = 500
#: At most this many bytes a file, `SKILL.md` included.
MAX_FILE_BYTES = 10 * 1024 * 1024
#: At most this many bytes a skill uncompressed, `SKILL.md` included.
MAX_SKILL_BYTES = 50 * 1024 * 1024
#: What a sent zip may hold beyond `MAX_SKILL_BYTES`: its own headers and directory.
ZIP_SLACK_BYTES = 1024 * 1024
MAX_COMPONENT_BYTES = 255
MAX_PATH_BYTES = 1024

_CHUNK = 64 * 1024
_DRIVE = re.compile(r'[A-Za-z]:')


class SkillFileError(ValueError):
    """A file, path or payload refused; the message names the file (and the line, for YAML)."""


class _TooLarge(Exception):
    """More bytes than the reader was allowed; the caller says which limit."""


def _mib(n: int) -> str:
    return f'{n / (1024 * 1024):g} MiB'


def shown(path: str) -> str:
    """`path` for a message: control characters escaped, so a refusal can name the path it refuses."""
    return ''.join(f'\\x{ord(c):02x}' if unicodedata.category(c) in ('Cc', 'Cs') else c for c in path)


####################
# Paths
####################


def _check_components(path: str) -> list[str]:
    """The rules every stored or uploaded path keeps; returns its components."""
    if not path:
        raise SkillFileError('A file has an empty path')
    if any(unicodedata.category(c) in ('Cc', 'Cs') for c in path):
        raise SkillFileError(f'{shown(path)}: the path holds a control character')
    if '\\' in path:
        raise SkillFileError(f'{path}: the path holds a backslash; separate folders with /')
    if path.startswith('/'):
        raise SkillFileError(f'{path}: the path is absolute; it must be relative to the skill')
    parts = path.split('/')
    if _DRIVE.match(parts[0]):
        raise SkillFileError(f'{path}: the path starts with a drive; it must be relative to the skill')
    if len(path.encode('utf-8')) > MAX_PATH_BYTES:
        raise SkillFileError(f'{path}: the path is longer than {MAX_PATH_BYTES} bytes')
    for part in parts:
        if not part:
            raise SkillFileError(f'{path}: the path has an empty folder name (a leading, trailing or double /)')
        if part in ('.', '..'):
            raise SkillFileError(f'{path}: the path has a {part} component')
        if len(part.encode('utf-8')) > MAX_COMPONENT_BYTES:
            raise SkillFileError(f'{path}: a name in the path is longer than {MAX_COMPONENT_BYTES} bytes')
    return parts


def check_path(path: str) -> None:
    """Refuse a skill file's path unless it is relative, plain and not `SKILL.md` itself."""
    _check_components(path)
    if path == SKILL_MD:
        raise SkillFileError(f"{SKILL_MD}: this is the skill's instructions, not one of its files; edit it there")


def check_distinct(paths: Iterable[str]) -> None:
    """Refuse two paths that are the same, or the same after Unicode NFC normalization."""
    seen: dict[str, str] = {}
    for path in paths:
        key = unicodedata.normalize('NFC', path)
        if key in seen:
            raise SkillFileError(f'{path}: the path appears twice (as {seen[key]} too)')
        seen[key] = path


def check_no_nesting(paths: Iterable[str]) -> None:
    """Refuse a path that is a folder of another (`a` beside `a/b`), compared after NFC: one name, file and folder."""
    keys = {unicodedata.normalize('NFC', path): path for path in paths}
    for key, path in keys.items():
        parts = key.split('/')
        for depth in range(1, len(parts)):
            other = keys.get('/'.join(parts[:depth]))
            if other is not None:
                raise SkillFileError(f'{other}: a file, but {path} needs it to be a folder')


def check_limits(sizes: Iterable[int], label: str) -> None:
    """Refuse a skill over the limits; `sizes` are every file's, `SKILL.md` included."""
    sizes = list(sizes)
    if len(sizes) > MAX_FILES:
        raise SkillFileError(f'{label}: {len(sizes)} files, more than the {MAX_FILES} a skill may hold')
    if sum(sizes) > MAX_SKILL_BYTES:
        raise SkillFileError(f'{label}: the files total more than {_mib(MAX_SKILL_BYTES)}')


def read_capped(stream: IO[bytes], limit: int) -> bytes:
    """Read `stream` to its end, raising `_TooLarge` once more than `limit` bytes have come out of it."""
    chunks: list[bytes] = []
    total = 0
    while True:
        chunk = stream.read(min(_CHUNK, limit + 1 - total))
        if not chunk:
            return b''.join(chunks)
        total += len(chunk)
        if total > limit:
            raise _TooLarge
        chunks.append(chunk)


def read_file(stream: IO[bytes], name: str, budget: int) -> bytes:
    """One file's bytes, at most `MAX_FILE_BYTES` and at most `budget`, the bytes the skill has left."""
    limit = min(MAX_FILE_BYTES, budget)
    try:
        return read_capped(stream, limit)
    except _TooLarge:
        if limit == MAX_FILE_BYTES:
            raise SkillFileError(f'{name}: larger than {_mib(MAX_FILE_BYTES)}, the most a file may be') from None
        raise SkillFileError(f"{name}: the skill's files would total more than {_mib(MAX_SKILL_BYTES)}") from None


####################
# Frontmatter
####################


@dataclass(frozen=True)
class Frontmatter:
    name: str | None = None
    description: str | None = None
    disable_model_invocation: bool = False
    user_invocable: bool = True


def _text(value: object, key: str, filename: str) -> str | None:
    if value is None:
        return None
    if isinstance(value, (str, int, float)):
        return str(value).strip() or None
    raise SkillFileError(f'{filename}: the frontmatter key {key} must be text')


def _flag(data: dict, key: str, default: bool, filename: str) -> bool:
    if key not in data or data[key] is None:
        return default
    value = data[key]
    if not isinstance(value, bool):
        raise SkillFileError(f'{filename}: the frontmatter key {key} must be true or false')
    return value


def parse_frontmatter(content: str, filename: str = SKILL_MD) -> Frontmatter:
    """The fields of `content`'s leading `---` block; defaults when it has none or leaves them out.

    The YAML starts on the file's second line, so a parse error's line is the
    mark's (0-based, within the block) plus two.
    """
    lines = content.removeprefix('﻿').splitlines()
    if not lines or lines[0].strip() != '---':
        return Frontmatter()
    end = next((i for i in range(1, len(lines)) if lines[i].strip() in ('---', '...')), None)
    if end is None:
        return Frontmatter()
    try:
        data = yaml.safe_load('\n'.join(lines[1:end]))
    except yaml.YAMLError as exc:
        mark = getattr(exc, 'problem_mark', None) or getattr(exc, 'context_mark', None)
        where = f' at line {mark.line + 2}' if mark is not None else ''
        problem = getattr(exc, 'problem', None) or str(exc).splitlines()[0]
        raise SkillFileError(f'{filename}: the frontmatter is not valid YAML{where} ({problem})') from None
    if data is None:
        return Frontmatter()
    if not isinstance(data, dict):
        raise SkillFileError(f'{filename}: the frontmatter must be key: value lines')
    return Frontmatter(
        name=_text(data.get('name'), 'name', filename),
        description=_text(data.get('description'), 'description', filename),
        disable_model_invocation=_flag(data, 'disable-model-invocation', False, filename),
        user_invocable=_flag(data, 'user-invocable', True, filename),
    )


def slugify(text: str) -> str:
    """A skill id from a name: lowercase, anything outside `[a-z0-9_-]` a dash, dashes collapsed and trimmed."""
    return re.sub(r'-{2,}', '-', re.sub(r'[^a-z0-9_-]', '-', text.lower())).strip('-')


def readable_name(text: str) -> str:
    """The frontend's `formatSkillName`: "code-review_guide" -> "Code Review Guide"."""
    return re.sub(r'\b\w', lambda m: m.group().upper(), re.sub(r'[-_]', ' ', text), flags=re.ASCII)


####################
# Uploads
####################


@dataclass
class UploadedSkill:
    id: str
    name: str
    description: str
    content: str
    frontmatter: Frontmatter
    #: (path relative to the skill, bytes), `SKILL.md` not among them.
    files: list[tuple[str, bytes]] = field(default_factory=list)
    #: Every file's bytes, `SKILL.md` included.
    size: int = 0


@dataclass
class _Entry:
    #: The path that places it in the payload (`SKILL.md` for a lone `.md`).
    path: str
    #: The size the payload claims, if it claims one (a zip's); checked, then never trusted.
    declared: int | None
    open: Callable[[], AbstractContextManager[IO[bytes]]]
    #: What a message calls it, when not `path`.
    sent_as: str | None = None

    @property
    def label(self) -> str:
        return self.sent_as or self.path


def _zip_entries(archive: zipfile.ZipFile, label: str) -> list[_Entry]:
    entries: list[_Entry] = []
    for info in archive.infolist():
        if info.is_dir():
            continue
        if stat.S_ISLNK(info.external_attr >> 16):
            raise SkillFileError(f'{label}: {shown(info.filename)} is a symbolic link, which a skill may not hold')
        if info.flag_bits & 0x1:
            raise SkillFileError(f'{label}: {shown(info.filename)} is encrypted')

        def opener(info: zipfile.ZipInfo = info) -> AbstractContextManager[IO[bytes]]:
            return archive.open(info)

        entries.append(_Entry(info.filename, info.file_size, opener))
    return entries


def _group(entries: list[_Entry], fallback: str) -> list[tuple[str, list[tuple[str, _Entry]]]]:
    """The skills in a payload: (folder name, [(path within the skill, entry)]).

    `SKILL.md` at the root makes the whole payload one skill named `fallback`;
    otherwise each top-level folder holding a `SKILL.md` is one, and any other
    file is refused.
    """
    for entry in entries:
        _check_components(entry.path)
    paths = {entry.path for entry in entries}
    if SKILL_MD in paths:
        return [(fallback, [(entry.path, entry) for entry in entries])]
    roots = {path.split('/')[0] for path in paths if path.count('/') == 1 and path.endswith('/' + SKILL_MD)}
    if not roots:
        raise SkillFileError(f'No {SKILL_MD} found: it must be at the top, or in a folder at the top')
    grouped: dict[str, list[tuple[str, _Entry]]] = {root: [] for root in sorted(roots)}
    for entry in entries:
        top, _, rest = entry.path.partition('/')
        if top not in roots or not rest:
            raise SkillFileError(f'{entry.path}: outside any skill folder (a folder holding {SKILL_MD})')
        grouped[top].append((rest, entry))
    return list(grouped.items())


def _read_skill(folder: str, members: list[tuple[str, _Entry]], left: int) -> UploadedSkill:
    skill_md = next(entry for path, entry in members if path == SKILL_MD)
    prefix = skill_md.path[: -len(SKILL_MD)]
    label = prefix.rstrip('/') or folder
    check_distinct(path for path, _ in members)
    check_no_nesting(path for path, _ in members)
    for path, _ in members:
        if path != SKILL_MD:
            check_path(path)
    for _, entry in members:
        if entry.declared is not None and entry.declared > MAX_FILE_BYTES:
            raise SkillFileError(f'{entry.label}: larger than {_mib(MAX_FILE_BYTES)}, the most a file may be')
    check_limits([entry.declared or 0 for _, entry in members], label)

    # SKILL.md first, then the rest; every read counts against what the skill, and the upload, has left.
    ordered = sorted(members, key=lambda m: m[0] != SKILL_MD)
    start = budget = min(MAX_SKILL_BYTES, left)
    content = ''
    files: list[tuple[str, bytes]] = []
    for path, entry in ordered:
        try:
            with entry.open() as stream:
                data = read_file(stream, entry.label, budget)
        except (zipfile.BadZipFile, zlib.error, EOFError, NotImplementedError, RuntimeError, OSError) as exc:
            raise SkillFileError(f'{entry.label}: could not be read ({exc})') from None
        budget -= len(data)
        if path == SKILL_MD:
            try:
                content = data.decode('utf-8-sig')
            except UnicodeDecodeError:
                raise SkillFileError(f'{entry.label}: not UTF-8 text') from None
        else:
            files.append((path, data))

    fm = parse_frontmatter(content, skill_md.label)
    source = fm.name or folder
    skill_id = slugify(source)
    if not skill_id:
        raise SkillFileError(
            f'{skill_md.label}: no skill id can be made from "{source}"; give it a name in the frontmatter'
        )
    return UploadedSkill(
        id=skill_id,
        name=readable_name(fm.name or folder),
        description=fm.description or '',
        content=content,
        frontmatter=fm,
        files=files,
        size=start - budget,
    )


def _stem(filename: str) -> str:
    base = filename.rsplit('/', 1)[-1]
    return base.rsplit('.', 1)[0] if '.' in base else base


def read_upload(files: list[tuple[str, IO[bytes]]]) -> list[UploadedSkill]:
    """The skills in an upload: one `.zip`, one `.md`, or a folder's files named by their relative paths."""
    if not files:
        raise SkillFileError('No files were sent')
    if len(files) == 1 and files[0][0].lower().endswith('.zip'):
        name, stream = files[0]
        # Refused unopened when larger than a skill could be compressed (plus slack for the zip's own
        # headers), so a zip with a huge central directory is never parsed.
        sent = stream.seek(0, os.SEEK_END)
        stream.seek(0)
        if sent > MAX_SKILL_BYTES + ZIP_SLACK_BYTES:
            raise SkillFileError(f'{name}: larger than {_mib(MAX_SKILL_BYTES + ZIP_SLACK_BYTES)} as a zip')
        try:
            archive = zipfile.ZipFile(stream)
        except (zipfile.BadZipFile, OSError, EOFError) as exc:
            raise SkillFileError(f'{name}: not a readable zip file ({exc})') from None
        with archive:
            return _collect(_zip_entries(archive, name), _stem(name))
    if len(files) == 1 and '/' not in files[0][0] and files[0][0].lower().endswith('.md'):
        name, stream = files[0]
        return _collect([_Entry(SKILL_MD, None, lambda: nullcontext(stream), sent_as=name)], _stem(name))
    # A sent file is left open (nullcontext): FastAPI closes uploads itself.
    return _collect([_Entry(name, None, lambda s=stream: nullcontext(s)) for name, stream in files], 'skill')


#: Files an operating system adds to a folder or zip it makes, which are no part of a skill:
#: macOS Finder's `__MACOSX/` resource forks and `.DS_Store`, Windows' `Thumbs.db`.
_OS_DIRS = {'__MACOSX'}
_OS_FILES = {'.DS_Store', 'Thumbs.db', 'desktop.ini'}


def _os_litter(path: str) -> bool:
    parts = path.split('/')
    return bool(_OS_DIRS.intersection(parts[:-1])) or parts[-1] in _OS_FILES


def _collect(entries: list[_Entry], fallback: str) -> list[UploadedSkill]:
    entries = [entry for entry in entries if not _os_litter(entry.path)]
    # The whole upload is held to one skill's limits, so a payload of many skills can
    # never make one request hold more than that in memory.
    check_limits([entry.declared or 0 for entry in entries], 'The upload')
    skills: list[UploadedSkill] = []
    left = MAX_SKILL_BYTES
    for folder, members in _group(entries, fallback):
        skill = _read_skill(folder, members, left)
        left -= skill.size
        skills.append(skill)
    for key, what in ((lambda s: s.id, 'id'), (lambda s: s.name, 'name')):
        seen: set[str] = set()
        for skill in skills:
            if key(skill) in seen:
                raise SkillFileError(f'Two skills in the upload have the {what} {key(skill)}')
            seen.add(key(skill))
    return skills
