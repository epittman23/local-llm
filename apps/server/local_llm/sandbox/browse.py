"""Browsing a chat's /workspace from the Files tab: one folder at a time, one file's bytes, a folder as a zip.

docs/plans/chat-visibility.md, Phase 4; the routes are routers/sandbox.py's
`/chats/{id}/tree`, `/file` and `/zip`. Each call runs inside one
SandboxManager.session block, so it holds the chat's lock: nothing the model
started is running (the backend's post-exec kill after every exec), and no
other call on the chat runs, between a path's resolution and its use. The
trust rules are workspace.py's (its docstring has them):

- A path is confined on the host (workspace.confine) before any session
  opens, then resolved in the guest by lllm-path (workspace.resolve), and
  must come back as the same path: a path through a symlink, or one that is
  a symlink, is refused rather than followed.
- The daemon's stat (which sandboxed code cannot forge) decides the kind: a
  folder to list or zip, a regular file to read.
- The scripts are fixed text, run with an empty environment and absolute
  paths; the path only ever reaches them as `"$1"`. What they print is
  parsed as untrusted: a record that does not parse is dropped.

Listing. `find -P` at depth 1 (never following a symlink) prints NUL-ended
`<type>\\t<size>\\t<mtime>\\t<name>` records, sorted so the order is the same
on every run. An exec's stdout is cut to STREAM_CAP_CHARS, so the listing is
read in pages of TREE_PAGE_BYTES, each from the record after the last whole
one of the page before, until TREE_MAX_ENTRIES entries or TREE_MAX_BYTES of
records; past either, the listing is `truncated`. The app's own /workspace/.lllm is left out of the root listing
(list_tree drops it after the guest printed it), and listing it, or anything under it, is refused (check_listable).

Reading. A regular file UID 1000 may read, through the daemon (get_files),
at most BROWSE_MAX_BYTES.

Zipping. get_files reads only under /workspace, and the guest's /tmp is a
tmpfs of limits.TMP_SIZE, smaller than the zip's cap, so the zip is built
in ZIP_DIR, a scratch folder under /workspace/.lllm (as PDF previews are),
read back, and removed; the lock keeps it out of any listing meanwhile, and
the next zip empties the folder first should a removal fail. It is built by
a fixed Python script (the image's own `zipfile`): it walks without
following symlinks, adds regular files only (never a FIFO, a device or a
link's target), leaves ZIP_DIR out, and stops past the cap. Only the `data`
image has Python (/opt/conda/bin/python3, run with `-I -S` so its
sitecustomize telemetry hook does not run); a sandbox running the `web`
image cannot zip, and is not switched to `data` behind the agent's back.
"""

import asyncio
import logging
import posixpath
import re
from dataclasses import dataclass
from typing import Final, Literal

from local_llm.sandbox.exec import wrap_argv
from local_llm.sandbox.limits import HELPER_TIMEOUT_S, WORKSPACE
from local_llm.sandbox.manager import SandboxSession
from local_llm.sandbox.types import ExecResult, SandboxError
from local_llm.sandbox.workspace import GUEST_SHELL, WorkspaceError, confine, resolve

log = logging.getLogger(__name__)

#: The most entries one listing returns; more makes it `truncated`.
TREE_MAX_ENTRIES: Final = 2000
#: The most bytes of listing records one listing reads; more makes it `truncated`.
TREE_MAX_BYTES: Final = 64 * 1024
#: The most bytes one page of the listing prints: under STREAM_CAP_CHARS, so the stream cap never splices records.
TREE_PAGE_BYTES: Final = 16_384
#: Pages one listing reads at most; TREE_MAX_BYTES takes 5 at worst, since every record is far below a page.
TREE_MAX_PAGES: Final = 8
#: The largest file `/file` serves and the largest zip `/zip` builds (plan: the zip is capped at 500 MiB). Both are
#: held in the server's memory once read (get_files returns bytes), so the cap is also that bound.
BROWSE_MAX_BYTES: Final = 500 * 1024 * 1024
#: Seconds the zip script may run; it holds the chat's lock meanwhile.
ZIP_TIMEOUT_S: Final = 120
#: The scratch folder a zip is built in, read back from, and removed with.
ZIP_DIR: Final = f'{WORKSPACE}/.lllm/zip'
#: The app's own folder under /workspace (PDF previews, ZIP_DIR): not the chat's files, so never listed (list_tree).
INTERNAL: Final = f'{WORKSPACE}/.lllm'
#: Never zipped: the app's own scratch under /workspace/.lllm (PDF previews, ZIP_DIR).
SCRATCH: Final = (INTERNAL, ZIP_DIR)
#: How many file or zip reads run at once across the server: each is held whole in memory, up to BROWSE_MAX_BYTES.
BROWSE_READS: Final = 2
_reads = asyncio.Semaphore(BROWSE_READS)
#: The zip, inside ZIP_DIR.
ZIP_PATH: Final = f'{ZIP_DIR}/folder.zip'
#: The zip script's exit status when the zip passed the cap ("$2").
ZIP_OVER_CAP_EXIT: Final = 3
#: The zip script's exit status when the image has no Python to build it with.
ZIP_NO_PYTHON_EXIT: Final = 4
#: The only Python in the sandbox images (the `data` image's conda); the `web` image has none.
PYTHON: Final = '/opt/conda/bin/python3'

#: Lists the folder "$1" (resolved and checked by the caller) one level deep, never following a symlink, as NUL-ended
#: `<type letter>\t<size>\t<mtime>\t<name>` records, sorted, from record "$2" (1-based) on, at most TREE_PAGE_BYTES.
#: A folder UID 1000 cannot read and search is refused; find's complaints are dropped.
TREE_SCRIPT: Final = (
    'if [ ! -r "$1" ] || [ ! -x "$1" ]; then printf \'%s cannot be read\\n\' "$1" >&2; exit 1; fi\n'
    '/usr/bin/find -P "$1" -mindepth 1 -maxdepth 1 -printf \'%y\\t%s\\t%T@\\t%f\\0\' 2>/dev/null '
    f'| /usr/bin/sort -z | /usr/bin/tail -z -n "+$2" | /usr/bin/head -c {TREE_PAGE_BYTES}\n'
)

# The zip builder: "$1" in the bash script is argv[1], the folder; argv[2] the cap in bytes. Regular files only, opened
# without following a symlink and without blocking (a FIFO is then seen by its fstat and skipped); folders as entries;
# ZIP_DIR left out; names that are not UTF-8 kept with U+FFFD. Exits ZIP_OVER_CAP_EXIT once the zip passes the cap.
_ZIP_PY = f"""import os, stat, sys, zipfile
src, cap = sys.argv[1], int(sys.argv[2])
def arc(path):
    return os.fsencode(os.path.relpath(path, src)).decode('utf-8', 'replace')
with zipfile.ZipFile({ZIP_PATH!r}, 'x', zipfile.ZIP_DEFLATED) as z:
    for top, dirs, files in os.walk(src):
        kept = (os.path.join(top, d) for d in dirs)
        dirs[:] = sorted(os.path.basename(p) for p in kept if p not in {SCRATCH!r} and not os.path.islink(p))
        if top != src:
            z.write(top, arc(top))
        for name in sorted(files):
            path = os.path.join(top, name)
            try:
                fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
            except OSError:
                continue
            with os.fdopen(fd, 'rb') as f:
                if not stat.S_ISREG(os.fstat(fd).st_mode):
                    continue
                info = zipfile.ZipInfo.from_file(path, arc(path))
                info.compress_type = zipfile.ZIP_DEFLATED
                with z.open(info, 'w', force_zip64=True) as w:
                    while chunk := f.read(1 << 20):
                        w.write(chunk)
                        if z.fp.tell() > cap:
                            raise SystemExit({ZIP_OVER_CAP_EXIT})
if os.path.getsize({ZIP_PATH!r}) > cap:
    raise SystemExit({ZIP_OVER_CAP_EXIT})
"""

#: Builds the zip of the folder "$1" (resolved and checked by the caller) at ZIP_PATH, at most "$2" bytes: refuses a
#: /workspace/.lllm that is a symlink or not a folder, empties ZIP_DIR (a leftover zip included), then runs _ZIP_PY.
ZIP_SCRIPT: Final = (
    f'b={WORKSPACE}/.lllm\n'
    'if [ -L "$b" ] || { [ -e "$b" ] && [ ! -d "$b" ]; }; then exit 1; fi\n'
    '/usr/bin/mkdir -p -- "$b" || exit 1\n'
    f'/usr/bin/rm -rf -- {ZIP_DIR} || exit 1\n'
    f'/usr/bin/mkdir -m 700 -- {ZIP_DIR} || exit 1\n'
    f'if [ ! -x {PYTHON} ]; then exit {ZIP_NO_PYTHON_EXIT}; fi\n'
    f'exec {PYTHON} -I -S - "$1" "$2" <<\'LLLM_ZIP\'\n{_ZIP_PY}LLLM_ZIP\n'
)

#: Removes ZIP_DIR, unless /workspace/.lllm is a symlink (then the zip script made nothing there).
CLEAN_SCRIPT: Final = f'if [ -L {WORKSPACE}/.lllm ]; then exit 0; fi\n/usr/bin/rm -rf -- {ZIP_DIR}\n'

_SIZE = re.compile(r'[0-9]{1,20}', re.ASCII)
_MTIME = re.compile(r'-?[0-9]{1,15}(\.[0-9]{1,12})?', re.ASCII)
Kind = Literal['dir', 'file', 'link', 'other']
_KINDS: Final[dict[str, Kind]] = {'d': 'dir', 'f': 'file', 'l': 'link'}


class NotFound(LookupError):
    """Nothing is at the path."""


class TooLarge(Exception):
    """The file, or the zip, is over BROWSE_MAX_BYTES."""


class ZipUnavailable(SandboxError):
    """The sandbox's image has no Python to build a zip with (the `web` image)."""


@dataclass(frozen=True)
class TreeEntry:
    """One entry of a folder as the listing saw it; `name` is a single component, decoded from the guest."""

    name: str
    kind: Kind
    size: int
    mtime: float


@dataclass(frozen=True)
class Tree:
    """One folder: its path, its entries (folders first, then by name), and whether more were left out."""

    path: str
    entries: list[TreeEntry]
    truncated: bool


def browse_path(path: str) -> str:
    """The absolute, normalised path under /workspace that `path` names; '' is /workspace itself.

    The host-side check, before any session opens: workspace.confine's rules
    (no NUL or newline, at most MAX_PATH_BYTES, no `..` out of /workspace).

    Raises:
        WorkspaceError: `path` is refused.
    """
    if path == '':
        return WORKSPACE
    confine(path)
    return '/' + posixpath.normpath(posixpath.join(WORKSPACE, path)).lstrip('/')


def check_listable(path: str) -> None:
    """Refuse the app's own /workspace/.lllm folder, and anything under it, as a folder to list (like zipping it).

    Raises:
        WorkspaceError: `path` (from browse_path) is /workspace/.lllm or under it.
    """
    if path == INTERNAL or path.startswith(f'{INTERNAL}/'):
        raise WorkspaceError(f"{path} is the app's own folder; it is not listed")


def tree_argv(path: str, start: int) -> list[str]:
    """The argv that runs TREE_SCRIPT on the folder `path` from record `start`, for HELPER_TIMEOUT_S."""
    return wrap_argv([*GUEST_SHELL, '-c', TREE_SCRIPT, 'lllm-tree', path, str(start)], HELPER_TIMEOUT_S)


def zip_argv(path: str, cap: int) -> list[str]:
    """The argv that runs ZIP_SCRIPT on the folder `path` with the cap `cap`, for ZIP_TIMEOUT_S."""
    return wrap_argv([*GUEST_SHELL, '-c', ZIP_SCRIPT, 'lllm-zip', path, str(cap)], ZIP_TIMEOUT_S)


def clean_argv() -> list[str]:
    """The argv that runs CLEAN_SCRIPT, for HELPER_TIMEOUT_S."""
    return wrap_argv([*GUEST_SHELL, '-c', CLEAN_SCRIPT, 'lllm-zip-clean'], HELPER_TIMEOUT_S)


def parse_record(record: str) -> TreeEntry | None:
    """One listing record as an entry, or None when it does not parse or its name is not a single component."""
    parts = record.split('\t', 3)
    if len(parts) != 4:
        return None
    kind, size, mtime, name = parts
    if len(kind) != 1 or not kind.isascii() or not kind.isalpha():
        return None
    if not _SIZE.fullmatch(size) or not _MTIME.fullmatch(mtime):
        return None
    if not name or '/' in name or name in ('.', '..'):
        return None
    return TreeEntry(name, _KINDS.get(kind, 'other'), int(size), float(mtime))


def parse_page(stdout: str) -> tuple[list[str], bool]:
    """A page's whole records, and whether it may not be the last: it ended in a record the cap cut, or it is about
    as long as a full page (bytes are estimated from the decoded text; a non-UTF-8 byte only makes the estimate
    larger, which costs at most one more, empty, page)."""
    records = stdout.split('\0')
    cut = records.pop() != ''
    return records, cut or len(stdout.encode('utf-8')) >= TREE_PAGE_BYTES


def _sort_key(entry: TreeEntry) -> tuple[bool, str, str]:
    return entry.kind != 'dir', entry.name.casefold(), entry.name


def _check(result: ExecResult, what: str) -> None:
    """Raise unless the helper succeeded: exit 1 is a refusal (WorkspaceError), anything else a failure."""
    if result.returncode == 0:
        return
    message = result.stderr.strip() or f'exit status {result.returncode}'
    if result.returncode == 1:
        raise WorkspaceError(message)
    raise SandboxError(f'{what} failed: {message}', public=f'{what} failed in the sandbox')


async def _resolved(session: SandboxSession, path: str, *, readable: bool = False) -> str:
    """`path` (from browse_path) resolved in the guest, which must leave it as it is: a symlink on it is refused."""
    resolved = await resolve(session, path, readable=readable)
    if resolved != path:
        raise WorkspaceError(f'{path} is a link or goes through one; it is not followed')
    return resolved


async def _kind(session: SandboxSession, path: str) -> tuple[str, int]:
    """The daemon's kind (`dir`, `file`, `symlink`, `other`) and size of `path`.

    Raises:
        NotFound: Nothing is there.
    """
    info = await session.stat(path)
    if info is None:
        raise NotFound(path)
    return info.kind, info.size


async def list_tree(session: SandboxSession, path: str) -> Tree:
    """The folder `path` (from browse_path), one level deep.

    Raises:
        NotFound: Nothing is at `path`.
        WorkspaceError: `path` is refused (check_listable), is not a folder, or cannot be read.
        SandboxError: The sandbox or the listing failed.
    """
    check_listable(path)
    resolved = await _resolved(session, path)
    kind, _ = await _kind(session, resolved)
    if kind != 'dir':
        raise WorkspaceError(f'{path} is not a folder')
    entries: list[TreeEntry] = []
    used = 0
    start = 1
    truncated = False
    for _ in range(TREE_MAX_PAGES):
        result = await session.exec(tree_argv(resolved, start), HELPER_TIMEOUT_S)
        _check(result, 'the folder listing')
        if result.truncated:
            raise SandboxError('the folder listing passed the stream cap', public='the folder listing failed')
        records, more = parse_page(result.stdout)
        for record in records:
            size = len(record.encode('utf-8')) + 1
            if len(entries) >= TREE_MAX_ENTRIES or used + size > TREE_MAX_BYTES:
                truncated = True
                break
            used += size
            entry = parse_record(record)
            # The script prints it, so the pages still count it; it is the app's folder, not the chat's files.
            if entry is not None and not (resolved == WORKSPACE and entry.name == '.lllm'):
                entries.append(entry)
        if truncated or not more:
            break
        if not records:
            # A page holding no whole record cannot move on; no record is anywhere near a page long.
            raise SandboxError('a folder listing page held no whole record', public='the folder listing failed')
        start += len(records)
    else:
        truncated = True
    return Tree(resolved, sorted(entries, key=_sort_key), truncated)


async def read_file(session: SandboxSession, path: str, max_bytes: int) -> bytes:
    """The bytes of the regular file `path` (from browse_path), which UID 1000 may read, at most `max_bytes`.

    Raises:
        NotFound: Nothing is at `path`, or it was gone when read.
        WorkspaceError: `path` is refused, is not a regular file, or UID 1000 may not read it.
        TooLarge: The file is over `max_bytes`.
        SandboxError: The sandbox failed.
    """
    resolved = await _resolved(session, path, readable=True)
    kind, size = await _kind(session, resolved)
    if kind != 'file':
        raise WorkspaceError(f'{path} is not a regular file')
    if size > max_bytes:
        raise TooLarge(size)
    async with _reads:
        data = (await session.get_files([resolved], max_bytes)).get(resolved)
    if data is None:
        raise NotFound(path)
    return data


async def zip_folder(session: SandboxSession, path: str, max_bytes: int) -> bytes:
    """The folder `path` (from browse_path) as a zip of at most `max_bytes`, built in ZIP_DIR and removed after.

    Raises:
        NotFound: Nothing is at `path`.
        WorkspaceError: `path` is refused, is not a folder, or is ZIP_DIR or inside it.
        TooLarge: The zip passed `max_bytes`.
        ZipUnavailable: The sandbox runs an image without Python.
        SandboxError: The sandbox or the zip script failed.
    """
    if path == ZIP_DIR or path.startswith(ZIP_DIR + '/'):
        raise WorkspaceError(f'{path} is where the server builds zips; it cannot be zipped')
    if session.image == 'web':
        raise ZipUnavailable('the web image has no Python', public=_NO_PYTHON)
    resolved = await _resolved(session, path)
    kind, _ = await _kind(session, resolved)
    if kind != 'dir':
        raise WorkspaceError(f'{path} is not a folder')
    try:
        result = await session.exec(zip_argv(resolved, max_bytes), ZIP_TIMEOUT_S)
        if result.returncode == ZIP_OVER_CAP_EXIT:
            raise TooLarge(max_bytes)
        if result.returncode == ZIP_NO_PYTHON_EXIT:
            raise ZipUnavailable('the image has no Python', public=_NO_PYTHON)
        if result.returncode != 0 or result.timed_out:
            raise SandboxError(
                f'the zip script failed: exit status {result.returncode}, {result.stderr[-300:]!r}',
                public='the folder could not be zipped',
            )
        for folder in (posixpath.dirname(ZIP_DIR), ZIP_DIR):
            folder_info = await session.stat(folder)
            if folder_info is None or folder_info.kind != 'dir':
                raise SandboxError(f'{folder} is not a folder after the zip', public='the folder could not be zipped')
        info = await session.stat(ZIP_PATH)
        if info is None or info.kind != 'file':
            raise SandboxError('the zip script left no zip', public='the folder could not be zipped')
        if info.size > max_bytes:
            raise TooLarge(info.size)
        async with _reads:
            data = (await session.get_files([ZIP_PATH], max_bytes)).get(ZIP_PATH)
        if data is None:
            raise SandboxError('the zip could not be read back', public='the folder could not be zipped')
        return data
    finally:
        await _clean(session)


async def _clean(session: SandboxSession) -> None:
    """Remove ZIP_DIR; a failure is only logged, as the next zip empties it first."""
    try:
        result = await session.exec(clean_argv(), HELPER_TIMEOUT_S)
    except SandboxError:
        log.warning('could not remove %s after a zip', ZIP_DIR, exc_info=True)
        return
    if result.returncode != 0:
        log.warning('could not remove %s after a zip: exit status %s', ZIP_DIR, result.returncode)


_NO_PYTHON: Final = (
    "this sandbox runs the 'web' image, which cannot build a zip; download the files one by one, "
    "or zip it once the sandbox runs the 'data' image"
)
