"""An in-memory SandboxBackend, for testing the layers above the backend without Docker or Kata.

CI's hosted runners have no `/dev/kvm`, so the manager, the tools and the
call sites are tested against this fake. It keeps the invariants the
backend contract (sandbox/backend.py) requires of the Kata backend
(sandbox/kata.py), or those tests would pass for the wrong reason: it checks
chat ids, specs, argv, timeouts, paths, names and modes with the shared
validators every backend calls; `put_files` leaves exactly the given root-owned
files, so UID 1000 cannot change them or keep a planted one; every
container has its uploads at `/workspace/uploads`, a read-only mount that
`put_uploads` fills, which nothing in the guest can change, rename or
remove, and its skills likewise at `/workspace/skills` (`put_skills`); a stopped
sandbox keeps its volume and a destroyed one loses it; a chat with no
running sandbox cannot run anything, and one that stops during a command
raises SandboxNotRunning instead of returning a result; and output goes
through the same StreamCap and result_from every backend uses.

It does not model the size of the volume (limits.WORKSPACE_SIZE): a write
never fails with ENOSPC, so a test of a full workspace needs a script.

The guest outside `/workspace` is modelled too, with the kernel's checks: a
root-owned `/etc` holding a 0o644 `/etc/passwd` that UID 1000 can read but
not change, a 0o1777 tmpfs `/tmp` emptied at every container start, and a
read-only root everywhere else (EROFS). Every path is walked as the kernel
walks it, checking the search bit on each directory on the way and following
symlinks (at most 40), so a test that something refuses `/etc/passwd`, or a
symlink to it, fails for the right reason: the file is there and readable.

`exec` runs a script the test supplies, or by default `interpret`, a tiny
bash for `cat`, `ls`, `printf`, `sleep`, `ln -s`, `chmod`, `mkdir`, `mv`,
`rm` and `rmdir` that honours the timeout without sleeping, and that runs the guest
helpers the file tools use (sandbox/workspace.py: lllm-path, the listing and
the write), the `bash` tool's listing of `/workspace/outputs`
(sandbox/outputs.py), the package telemetry's emptying of its events
file (sandbox/telemetry.py) and the Files tab's folder listing, zip and
zip cleanup (sandbox/browse.py) with their guest semantics; the PDF preview helpers are
not emulated, so they exit 127 and no previews are made. It is test support, not a shell.
Every call is recorded in `FakeBackend.calls`, so a test can assert what the
manager asked for, including the `('kill_uid_1000', ...)` entry that stands
for the kill every backend runs after every exec.
"""

import asyncio
import datetime as dt
import errno
import io
import itertools
import os
import posixpath
import re
import shlex
import time
import zipfile
from collections.abc import Awaitable, Callable, Iterator
from dataclasses import dataclass, field
from typing import NoReturn

from local_llm.sandbox import browse, outputs, runs, telemetry
from local_llm.sandbox import workspace as guest
from local_llm.sandbox.backend import (
    validate_create,
    validate_get_files,
    validate_list_workspace,
    validate_mirror_log,
    validate_put_files,
    validate_put_skills,
    validate_put_uploads,
    validate_sandbox_path,
)
from local_llm.sandbox.exec import StreamCap, require_wrapped, result_from
from local_llm.sandbox.limits import HOST_DEADLINE_SLACK_S, LIST_PATH_MAX_BYTES, SANDBOX_UID, WORKSPACE
from local_llm.sandbox.types import (
    ExecResult,
    FileEntry,
    FileStat,
    ImageKey,
    MirrorLine,
    SandboxError,
    SandboxInfo,
    SandboxNotRunning,
    SandboxSpec,
    SandboxUnavailable,
    WorkspaceListing,
    validate_chat_id,
)

#: The guest's writable tmpfs; the rest of the root outside `/workspace` is read-only.
TMP = '/tmp'
#: Where every container mounts its chat's uploads, read-only (SandboxBackend.put_uploads).
UPLOADS = f'{WORKSPACE}/uploads'
#: Where every container mounts the skills its chat offers, read-only (SandboxBackend.put_skills).
SKILLS = f'{WORKSPACE}/skills'


def _error(code: int, path: str) -> OSError:
    # OSError picks the subclass from the errno: EACCES is a PermissionError,
    # ENOENT a FileNotFoundError, and so on; strerror is what the tools print.
    return OSError(code, os.strerror(code), path)


def _under(full: str, top: str) -> bool:
    return full == top or full.startswith(top + '/')


def _components(path: str) -> list[str]:
    # The names a path walk visits: empty ones (`//`, a trailing `/`) and `.` change nothing.
    return [name for name in path.split('/') if name not in ('', '.')]


#: Symlinks one path walk follows before it fails with ELOOP (the kernel's limit).
MAX_SYMLINKS = 40


@dataclass
class FakeFile:
    """One entry of a fake sandbox's file table: a file, a symlink when `link` is set, else a directory.

    A symlink and a directory both have `content` None.
    """

    content: bytes | None
    uid: int
    mode: int
    mtime: float = field(default_factory=time.time)
    #: The target of a symlink, as given to `ln -s`; None for a file or a directory.
    link: str | None = None
    #: A FIFO (made by `mkfifo`), standing for any special file; its `content` is b''. The daemon reports it as
    #: `other`, get_files omits it, and the write helper refuses it.
    fifo: bool = False

    @property
    def is_dir(self) -> bool:
        """Whether the entry is a directory."""
        return self.content is None and self.link is None


def guest_root() -> dict[str, FakeFile]:
    """A fresh copy of the container's own files outside `/workspace`: `/`, `/etc`, `/etc/passwd` and `/tmp`."""
    return {
        '/': FakeFile(content=None, uid=0, mode=0o755),
        '/etc': FakeFile(content=None, uid=0, mode=0o755),
        '/etc/passwd': FakeFile(content=b'root:x:0:0:root:/root:/bin/bash\n', uid=0, mode=0o644),
        TMP: FakeFile(content=None, uid=0, mode=0o1777),
    }


def _allowed(entry: FakeFile, uid: int, bits: int) -> bool:
    # Owner bits for the owner, other bits for everyone else: every entry is
    # owned by root or by UID 1000, each in its own group. There is no root
    # override, since the sandbox drops every capability.
    shift = 6 if uid == entry.uid else 0
    return (entry.mode >> shift) & bits == bits


class FakeWorkspace:
    """One fake sandbox's files as a command sees them, with the guest's permission checks for a given UID.

    Relative paths are taken from `/workspace`, the commands' working
    directory. Paths under `/workspace` are the volume (`files`); every
    other path is the container's own root (`rootfs`), writable only under
    `/tmp`. Every ancestor directory needs the search bit for the UID. A
    read-only mount (`mounts`: its point, and the table of what is at and
    under it) hides whatever the volume has there: nothing at or under it
    can be written, created, removed or `chmod`ed (EROFS), whatever its
    owner and mode, and the mount point itself cannot be renamed or removed
    (EBUSY).
    """

    def __init__(
        self,
        files: dict[str, FakeFile],
        rootfs: dict[str, FakeFile] | None = None,
        mounts: dict[str, dict[str, FakeFile]] | None = None,
    ) -> None:
        """Wrap a volume's files and a container root.

        Args:
            files: The volume's entries, keyed by absolute, normalised path; shared with the backend.
            rootfs: The container's entries outside `/workspace`; a fresh guest_root() when omitted.
            mounts: Read-only mounts under `/workspace`, such as UPLOADS: each point's table, keyed by absolute
                path, the point itself included.
        """
        self.files = files
        self.rootfs = guest_root() if rootfs is None else rootfs
        self.mounts = {} if mounts is None else mounts

    @staticmethod
    def resolve(path: str) -> str:
        """The absolute, normalised form of `path`."""
        full = posixpath.normpath(posixpath.join(WORKSPACE, path))
        # normpath keeps a leading `//`, which the kernel reads as `/`.
        return '/' + full.lstrip('/')

    def _mount(self, full: str) -> dict[str, FakeFile] | None:
        """The table of the mount `full` is at or under, or None."""
        return next((table for point, table in self.mounts.items() if _under(full, point)), None)

    def _get(self, full: str) -> FakeFile | None:
        mounted = self._mount(full)
        if mounted is not None:
            return mounted.get(full)
        return (self.files if _under(full, WORKSPACE) else self.rootfs).get(full)

    def _writable(self, full: str) -> dict[str, FakeFile] | None:
        """The table `full` is written in: the volume, or the `/tmp` tmpfs; None on the read-only root or a mount."""
        if self._mount(full) is not None:
            return None
        return self.files if _under(full, WORKSPACE) else self.rootfs if _under(full, TMP) else None

    def _lookup(self, path: str, uid: int, *, follow: bool = True) -> tuple[str, FakeFile | None]:
        """Walk to `path` as the kernel does, as UID `uid`.

        Each directory walked through must be one `uid` can search. A
        symlink on the way is followed, and so is one at the end when
        `follow` is set; `..` goes up from the directory reached, not from
        the text. A trailing `/` is ignored.

        Returns:
            The absolute path reached, with every symlink followed resolved,
            and its entry, or None when the last component does not exist.

        Raises:
            FileNotFoundError, NotADirectoryError, PermissionError: For the
                first directory on the way that fails.
            OSError: ELOOP after MAX_SYMLINKS symlinks.
        """
        pending = _components(posixpath.join(WORKSPACE, path))
        current = '/'
        links = 0
        while pending:
            directory = self._get(current)
            assert directory is not None, 'the walk only ever enters an existing directory'
            if not _allowed(directory, uid, 0o1):
                raise _error(errno.EACCES, path)
            name = pending.pop(0)
            if name == '..':
                current = posixpath.dirname(current)
                continue
            full = posixpath.join(current, name)
            entry = self._get(full)
            if entry is not None and entry.link is not None and (pending or follow):
                links += 1
                if links > MAX_SYMLINKS:
                    raise _error(errno.ELOOP, path)
                pending[:0] = _components(entry.link)
                if entry.link.startswith('/'):
                    current = '/'
                continue
            if not pending:
                return full, entry
            if entry is None:
                raise _error(errno.ENOENT, path)
            if not entry.is_dir:
                raise _error(errno.ENOTDIR, path)
            current = full
        return current, self._get(current)

    def realpath(self, path: str, uid: int = SANDBOX_UID) -> str:
        """What `realpath -m PATH` prints when UID `uid` runs it in `/workspace`.

        Components that do not exist are kept as they are, and `..` goes up
        from the directory reached. A symlink is followed when `uid` can see
        it; one it cannot (in a directory it cannot search) is kept as a
        name, and so is one met again with the same rest of the path to
        resolve (a loop), as coreutils does. lllm-path refuses a result that
        still holds a symlink.
        """
        pending = _components(posixpath.join(WORKSPACE, path))
        current = '/'
        seen: set[tuple[str, tuple[str, ...]]] = set()
        while pending:
            name = pending.pop(0)
            if name == '..':
                current = posixpath.dirname(current)
                continue
            full = posixpath.join(current, name)
            try:
                _, entry = self._lookup(full, uid, follow=False)
            except OSError:
                entry = None
            if entry is not None and entry.link is not None and (full, tuple(pending)) not in seen:
                seen.add((full, tuple(pending)))
                pending[:0] = _components(entry.link)
                if entry.link.startswith('/'):
                    current = '/'
                continue
            current = full
        return current

    def read(self, path: str, uid: int = SANDBOX_UID) -> bytes:
        """Read a file as `uid`.

        Raises:
            FileNotFoundError, NotADirectoryError, IsADirectoryError, PermissionError: As the guest would.
        """
        _, entry = self._lookup(path, uid)
        if entry is None:
            raise _error(errno.ENOENT, path)
        if entry.content is None:
            raise _error(errno.EISDIR, path)
        if not _allowed(entry, uid, 0o4):
            raise _error(errno.EACCES, path)
        return entry.content

    def write(self, path: str, data: bytes, uid: int = SANDBOX_UID) -> None:
        """Create or replace a file as `uid`, as `open(O_WRONLY | O_CREAT | O_TRUNC)` would; a new file is 0o644.

        The kernel's order: an ancestor that fails, then EISDIR onto any
        directory (`/workspace` itself included), then EROFS on the
        read-only root, then the permission bits.

        Raises:
            OSError: EROFS outside `/workspace` and `/tmp`; FileNotFoundError,
                NotADirectoryError, IsADirectoryError or PermissionError as
                the guest would.
        """
        full, entry = self._lookup(path, uid)
        if entry is not None and entry.content is None:
            raise _error(errno.EISDIR, path)
        writable = self._writable(full)
        if writable is None:
            raise _error(errno.EROFS, path)
        if entry is not None:
            if not _allowed(entry, uid, 0o2):
                raise _error(errno.EACCES, path)
            entry.content = data
            entry.mtime = time.time()
            return
        parent = self._get(posixpath.dirname(full))
        assert parent is not None, '_lookup has already checked every ancestor exists and is a directory'
        if not _allowed(parent, uid, 0o3):
            raise _error(errno.EACCES, path)
        writable[full] = FakeFile(content=data, uid=uid, mode=0o644)

    def listdir(self, path: str, uid: int = SANDBOX_UID) -> list[str]:
        """The sorted names in a directory, as `uid`.

        Raises:
            FileNotFoundError, NotADirectoryError, PermissionError: As the guest would.
        """
        full, entry = self._lookup(path, uid)
        if entry is None:
            raise _error(errno.ENOENT, path)
        if entry.content is not None:
            raise _error(errno.ENOTDIR, path)
        if not _allowed(entry, uid, 0o4):
            raise _error(errno.EACCES, path)
        prefix = full.rstrip('/') + '/'
        # Each path as _get sees it: a mount's own entries, never what the volume has under its point.
        paths = {p for p in itertools.chain(self.files, self.rootfs, *self.mounts.values()) if self._get(p) is not None}
        return sorted(
            p[len(prefix) :] for p in paths if p != full and p.startswith(prefix) and '/' not in p[len(prefix) :]
        )

    def _create(self, path: str, new: FakeFile, uid: int) -> None:
        """Add `new` at `path` as `uid`, as mkdir(2) and symlink(2) do: a final symlink is never followed.

        Raises:
            OSError: EEXIST for any existing entry, then EROFS outside
                `/workspace` and `/tmp`, then EACCES without write and
                search permission on the parent; FileNotFoundError,
                NotADirectoryError or PermissionError on the way.
        """
        full, entry = self._lookup(path, uid, follow=False)
        if entry is not None:
            raise _error(errno.EEXIST, path)
        writable = self._writable(full)
        if writable is None:
            raise _error(errno.EROFS, path)
        parent = self._get(posixpath.dirname(full))
        assert parent is not None, '_lookup has already checked the parent exists and is a directory'
        if not _allowed(parent, uid, 0o3):
            raise _error(errno.EACCES, path)
        writable[full] = new

    def mkdir(self, path: str, uid: int = SANDBOX_UID, *, parents: bool = False) -> None:
        """Create a directory as `uid`, mode 0o755, as `mkdir` does; with `parents`, as `mkdir -p` does.

        With `parents`, each missing component of `path` is created in turn,
        and one that exists is passed through when it is a directory (or a
        symlink to one).

        Raises:
            OSError: As _create; with `parents`, EEXIST only for a component
                that is not a directory.
        """
        if not parents:
            self._create(path, FakeFile(content=None, uid=uid, mode=0o755), uid)
            return
        names = path.split('/')
        for end in range(1, len(names) + 1):
            prefix = '/'.join(names[:end])
            if not prefix.strip('/.'):
                continue
            _, entry = self._lookup(prefix, uid)
            if entry is None:
                self._create(prefix, FakeFile(content=None, uid=uid, mode=0o755), uid)
            elif not entry.is_dir:
                raise _error(errno.EEXIST, path)

    def mkfifo(self, path: str, uid: int = SANDBOX_UID) -> None:
        """Create a FIFO as `uid`, mode 0o644, as `mkfifo` does.

        Raises:
            OSError: As _create.
        """
        self._create(path, FakeFile(content=b'', uid=uid, mode=0o644, fifo=True), uid)

    def symlink(self, target: str, path: str, uid: int = SANDBOX_UID) -> None:
        """Create the symlink `path` pointing to `target` as `uid`, as `ln -s` does; `target` need not exist.

        Raises:
            OSError: ENOENT for an empty target, else as _create.
        """
        if not target:
            raise _error(errno.ENOENT, path)
        self._create(path, FakeFile(content=None, uid=uid, mode=0o777, link=target), uid)

    def chmod(self, path: str, mode: int, uid: int = SANDBOX_UID) -> None:
        """Set the permission bits of `path` (following symlinks) as `uid`, as chmod(2) does.

        Raises:
            OSError: ENOENT for a missing path, EROFS on the read-only root,
                EPERM unless `uid` owns it (no root override: capabilities
                are dropped); NotADirectoryError or PermissionError on the way.
        """
        full, entry = self._lookup(path, uid)
        if entry is None:
            raise _error(errno.ENOENT, path)
        if self._writable(full) is None:
            raise _error(errno.EROFS, path)
        if entry.uid != uid:
            raise _error(errno.EPERM, path)
        entry.mode = mode

    def unlink(self, path: str, uid: int = SANDBOX_UID) -> None:
        """Remove a file or symlink (never followed) as `uid`, as `rm PATH` does.

        Raises:
            OSError: ENOENT for a missing entry, EISDIR for a directory,
                EROFS on the read-only root, EACCES without write and search
                permission on the parent (no root override); FileNotFoundError,
                NotADirectoryError or PermissionError on the way.
        """
        full, entry = self._lookup(path, uid, follow=False)
        if entry is None:
            raise _error(errno.ENOENT, path)
        if entry.is_dir:
            raise _error(errno.EISDIR, path)
        writable = self._writable(full)
        if writable is None:
            raise _error(errno.EROFS, path)
        parent = self._get(posixpath.dirname(full))
        assert parent is not None, '_lookup has already checked the parent exists and is a directory'
        if not _allowed(parent, uid, 0o3):
            raise _error(errno.EACCES, path)
        del writable[full]

    def rmdir(self, path: str, uid: int = SANDBOX_UID) -> None:
        """Remove an empty directory (a final symlink never followed) as `uid`, as `rmdir PATH` does.

        Raises:
            OSError: ENOENT for a missing entry, ENOTDIR for anything but a
                directory, EBUSY for a mount point, EROFS on the read-only
                root or in a mount, ENOTEMPTY for a directory with entries,
                EACCES without write and search permission on the parent;
                FileNotFoundError, NotADirectoryError or PermissionError on
                the way.
        """
        full, entry = self._lookup(path, uid, follow=False)
        if entry is None:
            raise _error(errno.ENOENT, path)
        if not entry.is_dir:
            raise _error(errno.ENOTDIR, path)
        if full in self.mounts:
            raise _error(errno.EBUSY, path)
        writable = self._writable(full)
        if writable is None:
            raise _error(errno.EROFS, path)
        if any(p.startswith(full + '/') for p in writable):
            raise _error(errno.ENOTEMPTY, path)
        parent = self._get(posixpath.dirname(full))
        assert parent is not None, '_lookup has already checked the parent exists and is a directory'
        if not _allowed(parent, uid, 0o3):
            raise _error(errno.EACCES, path)
        del writable[full]

    def rename(self, source: str, target: str, uid: int = SANDBOX_UID) -> None:
        """Move `source` (never followed) to the new name `target` as `uid`, as rename(2) does, with what is under it.

        Write and search permission are needed on both parents, and on a
        directory that changes parent, which rename(2) must update `..` in;
        there is no root override. So UID 1000 could move a root-owned 0555
        directory aside within the 1000-owned `/workspace` (T02 item 9),
        though not move or remove anything inside it; a mount point, such as
        the uploads, cannot be moved at all. The sticky bit is not modelled:
        the only sticky directory, `/tmp`, holds only UID 1000's own entries.

        Raises:
            OSError: ENOENT for a missing source, EEXIST for an existing
                target (rename(2) would replace it; not modelled), EBUSY for
                a mount point, EXDEV between `/workspace`, a mount, `/tmp`
                and the root (the real `mv` would copy instead), EROFS on the
                read-only root or within a mount, EINVAL for a
                directory moved under itself, EACCES as above;
                FileNotFoundError, NotADirectoryError or PermissionError on
                the way.
        """
        source_full, entry = self._lookup(source, uid, follow=False)
        if entry is None:
            raise _error(errno.ENOENT, source)
        target_full, existing = self._lookup(target, uid, follow=False)
        if existing is not None:
            raise _error(errno.EEXIST, target)
        if source_full in self.mounts:
            raise _error(errno.EBUSY, source)
        table = self._writable(source_full)
        if table is not self._writable(target_full):
            raise _error(errno.EXDEV, target)
        if table is None:
            raise _error(errno.EROFS, target)
        if _under(target_full, source_full):
            raise _error(errno.EINVAL, target)
        for full in (source_full, target_full):
            parent = self._get(posixpath.dirname(full))
            assert parent is not None, '_lookup has already checked the parent exists and is a directory'
            if not _allowed(parent, uid, 0o3):
                raise _error(errno.EACCES, source if full == source_full else target)
        new_parent = posixpath.dirname(source_full) != posixpath.dirname(target_full)
        if entry.is_dir and new_parent and not _allowed(entry, uid, 0o2):
            raise _error(errno.EACCES, source)
        for full in [p for p in table if _under(p, source_full)]:
            table[target_full + full[len(source_full) :]] = table.pop(full)


@dataclass(frozen=True)
class FakeExecRequest:
    """What an exec script receives: the call's arguments and the sandbox's files."""

    chat_id: str
    argv: list[str]
    timeout_s: int
    stdin: bytes | None
    workspace: FakeWorkspace


@dataclass(frozen=True)
class FakeRun:
    """What an exec script returns: the raw outcome, before StreamCap and result_from."""

    returncode: int
    stdout: bytes = b''
    stderr: bytes = b''
    #: Simulated run time in seconds; nothing actually waits this long. At or past the
    #: host-side deadline (`timeout_s + HOST_DEADLINE_SLACK_S`), the fake sets `deadline_hit` itself.
    elapsed_s: float = 0.0
    #: The host-side deadline fired, as a backend reports it to result_from.
    deadline_hit: bool = False


#: An exec script: given the request, return the outcome or raise, and the
#: exception reaches the caller of `exec` unchanged.
ExecScript = Callable[[FakeExecRequest], Awaitable[FakeRun]]


@dataclass
class FakeSandbox:
    """One chat's fake sandbox: its volume's files, and its container (and that container's root) while running.

    Attributes:
        image: The image of the last container started.
        ephemeral: The flag of the spec that created the volume; a label, so
            a later create does not change it.
        running: Whether its container is running.
        files: The volume's entries, keyed by absolute, normalised path.
        last_used: When `create` last started a container.
        volume_created: When the volume was created, which is all a stopped
            sandbox can report (SandboxInfo.last_used).
        ip: The container's address while running.
        rootfs: The container's own files outside `/workspace`.
    """

    image: ImageKey
    ephemeral: bool
    running: bool
    files: dict[str, FakeFile]
    last_used: dt.datetime
    volume_created: dt.datetime
    ip: str | None = None
    #: The container's own files outside `/workspace`, fresh at every container start, so `/tmp` is emptied.
    rootfs: dict[str, FakeFile] = field(default_factory=guest_root)
    #: The uploads directory the backend keeps outside the volume, mounted read-only at UPLOADS in every
    #: container, keyed by guest path, UPLOADS itself included; emptied by `stop` (every start puts again), as
    #: the Kata backend does, and gone with `destroy`.
    uploads: dict[str, FakeFile] = field(default_factory=lambda: {UPLOADS: _uploads_root()})
    #: The skills directory, mounted read-only at SKILLS as the uploads are at UPLOADS, and emptied by `stop` too.
    skills: dict[str, FakeFile] = field(default_factory=lambda: {SKILLS: _uploads_root()})

    def entry(self, path: str) -> FakeFile | None:
        """What the daemon finds at `path` in the running container: a mount's entry, else the volume's."""
        if _under(path, UPLOADS):
            return self.uploads.get(path)
        return (self.skills if _under(path, SKILLS) else self.files).get(path)


def _uploads_root() -> FakeFile:
    # As virtio-fs shows the backend's directory: owned by the backend's user, 1000 on the laptop.
    return FakeFile(content=None, uid=SANDBOX_UID, mode=0o755)


def _now() -> dt.datetime:
    return dt.datetime.now(dt.UTC)


def _copy(value: object) -> object:
    # A list argument is recorded as it was at the call; anything else as given, so a call whose argument is not a
    # list is recorded too, and then refused by the validators.
    return list(value) if isinstance(value, list) else value


class FakeBackend:
    """An in-memory SandboxBackend.

    Attributes:
        sandboxes: Per-chat state, kept by `stop` and removed by `destroy`;
            a test may change it, for example to age `last_used`, or set
            `running` to False from a script to simulate a VM that died.
        calls: Every call, in order, as `(method name, arguments by name)`,
            including calls that raised, and a `('kill_uid_1000',
            {'chat_id': ...})` entry after every exec the sandbox survived
            (an exec it did not survive raises SandboxNotRunning).
        ready_reason: What `ready` returns; set it to make the backend
            unusable, so `create` raises SandboxUnavailable.
        kill_wait_s: Seconds a cancelled exec waits for its command to end
            after the kill; past it, the kill counts as failed (fail closed),
            the bound the exec contract asks of every backend.
        kill_fails: Make the post-exec kill fail to confirm that no UID 1000
            process is left, as under a fork bomb at the nproc limit: the
            backend then records `('kill_uid_1000_failed', ...)`, stops the
            sandbox and raises SandboxNotRunning, as the contract requires
            (fail closed).
        image_ids: Each image key's image id, as the Kata backend's
            attribute of that name (for the package telemetry); empty
            unless a test sets it.
        mirror_lines: The pip mirror's access log, oldest first, which
            `mirror_log` reads; a test appends to it.
        mirror_error: Raised by `mirror_log` when set, as when the mirror
            is not running.
    """

    def __init__(self, script: ExecScript | None = None) -> None:
        """Make an empty backend.

        Args:
            script: Runs every `exec`; defaults to `interpret`.
        """
        self.script: ExecScript = script or interpret
        self.sandboxes: dict[str, FakeSandbox] = {}
        self.calls: list[tuple[str, dict[str, object]]] = []
        self.ready_reason: str | None = None
        self.kill_fails = False
        self.kill_wait_s = float(HOST_DEADLINE_SLACK_S)
        # Commands whose kill timed out, kept referenced until they end.
        self._lingering: set[asyncio.Future[FakeRun]] = set()
        self._starts = itertools.count()
        self.image_ids: dict[str, str] = {}
        self.mirror_lines: list[MirrorLine] = []
        self.mirror_error: SandboxError | None = None

    def _running(self, chat_id: str) -> FakeSandbox:
        box = self.sandboxes.get(chat_id)
        if box is None or not box.running:
            raise SandboxNotRunning(f'no running sandbox for chat {chat_id}')
        return box

    def _still_running(self, chat_id: str, box: FakeSandbox) -> bool:
        return self.sandboxes.get(chat_id) is box and box.running

    def _kill(self, chat_id: str, box: FakeSandbox) -> None:
        if self.kill_fails:
            self._kill_failed(chat_id, box)
        self.calls.append(('kill_uid_1000', {'chat_id': chat_id}))

    def _kill_failed(self, chat_id: str, box: FakeSandbox) -> NoReturn:
        self.calls.append(('kill_uid_1000_failed', {'chat_id': chat_id}))
        box.running = False
        box.ip = None
        raise SandboxNotRunning(
            'the processes the command started could not be confirmed ended, so the sandbox was stopped'
        )

    async def create(self, chat_id: str, spec: SandboxSpec) -> None:
        self.calls.append(('create', {'chat_id': chat_id, 'spec': spec}))
        validate_create(chat_id, spec)
        # The plain str validate_chat_id gave the spec, equal to chat_id.
        chat_id = spec.chat_id
        if self.ready_reason is not None:
            raise SandboxUnavailable(self.ready_reason)
        box = self.sandboxes.get(chat_id)
        if box is None:
            # A new volume takes the image's /workspace: owned by UID 1000.
            workspace = {WORKSPACE: FakeFile(content=None, uid=SANDBOX_UID, mode=0o755)}
            created = _now()
            box = FakeSandbox(
                image=spec.image,
                ephemeral=spec.ephemeral,
                running=False,
                files=workspace,
                last_used=created,
                volume_created=created,
            )
            self.sandboxes[chat_id] = box
        if not (box.running and box.image == spec.image):
            box.image = spec.image
            box.running = True
            box.rootfs = guest_root()
            # A fresh address per container start, as Docker would give.
            n = next(self._starts)
            box.ip = f'172.30.{n // 250}.{n % 250 + 2}'
            # Only a container start moves it: labels cannot change after creation.
            box.last_used = _now()

    async def exec(self, chat_id: str, argv: list[str], timeout_s: int, stdin: bytes | None = None) -> ExecResult:
        self.calls.append(('exec', {'chat_id': chat_id, 'argv': _copy(argv), 'timeout_s': timeout_s, 'stdin': stdin}))
        chat_id = validate_chat_id(chat_id)
        require_wrapped(argv, timeout_s)
        box = self._running(chat_id)
        workspace = FakeWorkspace(box.files, box.rootfs, mounts={UPLOADS: box.uploads, SKILLS: box.skills})
        # The command runs on in the guest whatever happens to the caller, as T14's exec in a thread does, until it
        # ends or the kill ends it.
        command = asyncio.ensure_future(self.script(FakeExecRequest(chat_id, list(argv), timeout_s, stdin, workspace)))
        loop = asyncio.get_running_loop()
        deadline: float | None = None
        while not command.done():
            if deadline is not None and loop.time() >= deadline:
                # The kill did not end the command within its bound: a failed kill, so fail closed.
                self._lingering.add(command)
                command.add_done_callback(self._lingering.discard)
                self._kill_failed(chat_id, box)
            try:
                await asyncio.wait([command], timeout=None if deadline is None else deadline - loop.time())
            except asyncio.CancelledError:
                # The caller gave up: the contract's kill ends the command at once (the script sees CancelledError
                # and ends when it ends), and later cancellations do not cut the wait short, which is bounded by
                # `kill_wait_s`.
                if deadline is None:
                    deadline = loop.time() + self.kill_wait_s
                    command.cancel()
        cancelled = deadline is not None
        # The kill every backend runs after every exec (owner decision Q10), once the command has ended,
        # whenever the sandbox is still there to run it in; recorded only now, as T14's runs only now.
        if self._still_running(chat_id, box):
            self._kill(chat_id, box)
        if cancelled:
            if not command.cancelled():
                # Retrieved, so asyncio does not log it as never retrieved.
                command.exception()
            raise asyncio.CancelledError
        # An exception the script raised reaches the caller unchanged.
        run = command.result()
        # Whatever the return code: a sandbox that died during the command is a failure, not a result.
        if not self._still_running(chat_id, box):
            raise SandboxNotRunning(f'the sandbox for chat {chat_id} stopped during the command')
        stdout, stderr = StreamCap(), StreamCap()
        stdout.feed(run.stdout)
        stderr.feed(run.stderr)
        return result_from(
            run.returncode,
            stdout=stdout,
            stderr=stderr,
            elapsed_s=run.elapsed_s,
            timeout_s=timeout_s,
            # A run this long would have met the host-side deadline, which would have fired.
            deadline_hit=run.deadline_hit or run.elapsed_s >= timeout_s + HOST_DEADLINE_SLACK_S,
        )

    async def put_files(self, chat_id: str, dir: str, files: list[tuple[str, bytes, int]]) -> None:
        self.calls.append(('put_files', {'chat_id': chat_id, 'dir': dir, 'files': _copy(files)}))
        chat_id = validate_chat_id(chat_id)
        validate_put_files(dir, files)
        box = self._running(chat_id)
        full = f'{WORKSPACE}/{dir}'
        # Replace, never follow or merge: the old entry goes with everything under it.
        for path in [p for p in box.files if _under(p, full)]:
            del box.files[path]
        now = time.time()
        box.files[full] = FakeFile(content=None, uid=0, mode=0o555, mtime=now)
        for name, content, mode in files:
            box.files[f'{full}/{name}'] = FakeFile(content=content, uid=0, mode=mode, mtime=now)

    async def put_uploads(self, chat_id: str, files: list[tuple[str, bytes]]) -> None:
        self.calls.append(('put_uploads', {'chat_id': chat_id, 'files': _copy(files)}))
        chat_id = validate_chat_id(chat_id)
        validate_put_uploads(files)
        box = self._running(chat_id)
        # The mounted directory holds exactly `files`, 0444, in Kata's order: entries not asked for go first, then each
        # new or changed file is written; one already there with the same content is kept.
        wanted = dict(files)
        for path in [p for p in box.uploads if p != UPLOADS and p[len(UPLOADS) + 1 :] not in wanted]:
            del box.uploads[path]
        for name, content in files:
            path = f'{UPLOADS}/{name}'
            if (kept := box.uploads.get(path)) is None or kept.content != content:
                box.uploads[path] = FakeFile(content=content, uid=SANDBOX_UID, mode=0o444)

    async def put_skills(self, chat_id: str, skills: list[tuple[str, list[tuple[str, bytes]]]]) -> None:
        self.calls.append(('put_skills', {'chat_id': chat_id, 'skills': _copy(skills)}))
        chat_id = validate_chat_id(chat_id)
        validate_put_skills(skills)
        box = self._running(chat_id)
        # Each skill's folder holds exactly its files (0444, folders 0755); one that does not is replaced whole, as
        # Kata swaps in a new folder; folders not asked for go.
        table = {SKILLS: box.skills[SKILLS]}
        for name, files in skills:
            top = f'{SKILLS}/{name}'
            wanted = {f'{top}/{path}': content for path, content in files}
            kept = {p: e for p, e in box.skills.items() if _under(p, top)}
            if {p: e.content for p, e in kept.items() if e.content is not None} == wanted:
                table.update(kept)
                continue
            table[top] = _uploads_root()
            for path, content in wanted.items():
                parent = posixpath.dirname(path)
                while parent != top and parent not in table:
                    table[parent] = _uploads_root()
                    parent = posixpath.dirname(parent)
                table[path] = FakeFile(content=content, uid=SANDBOX_UID, mode=0o444)
        box.skills.clear()
        box.skills.update(table)

    async def get_files(self, chat_id: str, paths: list[str], max_bytes: int) -> dict[str, bytes]:
        self.calls.append(('get_files', {'chat_id': chat_id, 'paths': _copy(paths), 'max_bytes': max_bytes}))
        chat_id = validate_chat_id(chat_id)
        validate_get_files(paths, max_bytes)
        box = self._running(chat_id)
        found: dict[str, bytes] = {}
        for path in paths:
            # Read as the archive API reads, not as UID 1000: no permission check.
            entry = box.entry(path)
            if entry is not None and entry.content is not None and not entry.fifo and len(entry.content) <= max_bytes:
                found[path] = entry.content
        return found

    async def stat(self, chat_id: str, path: str) -> FileStat | None:
        self.calls.append(('stat', {'chat_id': chat_id, 'path': path}))
        chat_id = validate_chat_id(chat_id)
        validate_sandbox_path(path, allow_workspace=True)
        box = self._running(chat_id)
        entry = box.entry(path)
        if entry is None:
            return None
        # A directory's size is 0, a symlink's the length of its target, a FIFO's 0.
        if entry.link is not None:
            return FileStat(path, 'symlink', entry.uid, entry.mode, len(entry.link.encode()), entry.mtime)
        if entry.fifo:
            return FileStat(path, 'other', entry.uid, entry.mode, 0, entry.mtime)
        if entry.content is None:
            return FileStat(path, 'dir', entry.uid, entry.mode, 0, entry.mtime)
        return FileStat(path, 'file', entry.uid, entry.mode, len(entry.content), entry.mtime)

    async def list_workspace(self, chat_id: str, max_entries: int) -> WorkspaceListing | None:
        self.calls.append(('list_workspace', {'chat_id': chat_id, 'max_entries': max_entries}))
        chat_id = validate_chat_id(chat_id)
        validate_list_workspace(max_entries)
        box = self.sandboxes.get(chat_id)
        if box is None:
            return None
        # The volume as the Kata helper walks it, as UID 1000, running or not: the uploads mount is not on the
        # volume, symlinks and FIFOs are not files, and a file under a directory UID 1000 cannot read and search is
        # missed, which makes the listing incomplete.
        entries: list[FileEntry] = []
        files = total = 0
        complete = True
        prefix = WORKSPACE + '/'
        for path in sorted(p for p in box.files if p.startswith(prefix)):
            entry = box.files[path]
            if entry.content is None or entry.link is not None or entry.fifo:
                continue
            parents = [posixpath.dirname(path)]
            while parents[-1] != WORKSPACE:
                parents.append(posixpath.dirname(parents[-1]))
            if not all(
                (d := box.files.get(parent)) is not None and _allowed(d, SANDBOX_UID, 0o5) for parent in parents
            ):
                complete = False
                continue
            files += 1
            total += len(entry.content)
            if len(entries) < max_entries:
                shown = path[len(prefix) :].encode()
                cut = len(shown) > LIST_PATH_MAX_BYTES
                if cut:
                    shown = shown[: LIST_PATH_MAX_BYTES - 3].decode('utf-8', 'ignore').encode() + '\u2026'.encode()
                entries.append(FileEntry(shown.decode(), len(entry.content), entry.mtime, truncated=cut))
        return WorkspaceListing(tuple(entries), files, total, complete)

    async def remove_helpers(self) -> None:
        # The fake's listing runs no helper, so none is ever left.
        self.calls.append(('remove_helpers', {}))

    async def stop(self, chat_id: str) -> None:
        self.calls.append(('stop', {'chat_id': chat_id}))
        chat_id = validate_chat_id(chat_id)
        box = self.sandboxes.get(chat_id)
        if box is not None:
            box.running = False
            box.ip = None
            box.uploads = {UPLOADS: _uploads_root()}
            box.skills.clear()
            box.skills[SKILLS] = _uploads_root()

    async def destroy(self, chat_id: str) -> None:
        self.calls.append(('destroy', {'chat_id': chat_id}))
        chat_id = validate_chat_id(chat_id)
        self.sandboxes.pop(chat_id, None)

    async def list_sandboxes(self) -> list[SandboxInfo]:
        self.calls.append(('list_sandboxes', {}))
        # A stopped sandbox is only a volume: no container is left to carry the image label.
        return [
            SandboxInfo(
                chat_id=chat_id,
                running=box.running,
                image=box.image if box.running else None,
                ephemeral=box.ephemeral,
                # Once stopped, only the volume remains, and with it only its creation time.
                last_used=box.last_used if box.running else box.volume_created,
                ip=box.ip,
            )
            for chat_id, box in self.sandboxes.items()
        ]

    async def mirror_log(self, since_ns: int, max_bytes: int) -> list[MirrorLine]:
        self.calls.append(('mirror_log', {'since_ns': since_ns, 'max_bytes': max_bytes}))
        validate_mirror_log(since_ns, max_bytes)
        if self.mirror_error is not None:
            raise self.mirror_error
        found: list[MirrorLine] = []
        size = 0
        for entry in self.mirror_lines:
            if entry.at_ns <= since_ns:
                continue
            length = len(entry.line.encode()) + 1
            if found and size + length > max_bytes:
                break
            if length > max_bytes:
                # A line longer than the whole budget comes back cut, so the cursor still moves past it.
                cut = entry.line.encode()[: max_bytes - 1].decode('utf-8', 'replace')
                found.append(MirrorLine(entry.at_ns, cut))
                break
            found.append(entry)
            size += length
        return found

    async def ready(self) -> str | None:
        self.calls.append(('ready', {}))
        return self.ready_reason


# The default exec script.

_OPERATOR_CHARS = frozenset('();<>|&')
_PRINTF_TOKEN = re.compile(r'%[%s]|\\[nt\\]')
_PRINTF_ESCAPES = {'%%': '%', r'\n': '\n', r'\t': '\t', '\\\\': '\\'}


def _not_found(name: str) -> FakeRun:
    return FakeRun(127, stderr=f'bash: line 1: {name}: command not found\n'.encode())


def _cat(args: list[str], request: FakeExecRequest, limit: int) -> FakeRun:
    if not args:
        return FakeRun(0, stdout=request.stdin or b'')
    out: list[bytes] = []
    err: list[str] = []
    for path in args:
        try:
            out.append(request.workspace.read(path))
        except OSError as exc:
            err.append(f'cat: {path}: {exc.strerror}\n')
    return FakeRun(1 if err else 0, b''.join(out), ''.join(err).encode())


def _ls(args: list[str], request: FakeExecRequest, limit: int) -> FakeRun:
    out: list[str] = []
    err: list[str] = []
    for path in args or ['.']:
        try:
            # ls prints a file's own name and lists a directory; either way every ancestor must be a searchable
            # directory, so `ls f/x` with `f` a file fails with ENOTDIR.
            _, entry = request.workspace._lookup(path, SANDBOX_UID)
            out.extend([path] if entry is not None and entry.content is not None else request.workspace.listdir(path))
        except OSError as exc:
            err.append(f"ls: cannot access '{path}': {exc.strerror}\n")
    return FakeRun(2 if err else 0, ''.join(f'{name}\n' for name in out).encode(), ''.join(err).encode())


def _printf(args: list[str], request: FakeExecRequest, limit: int) -> FakeRun:
    # Only `%s`, `%%` and the escapes `\n`, `\t`, `\\`; a missing argument is empty. As in bash, the format is
    # reused until every argument is consumed, and arguments are ignored when it has no `%s`.
    fmt, *rest = args or ['']
    values: Iterator[str] = iter(rest)
    conversions = sum(match[0] == '%s' for match in _PRINTF_TOKEN.finditer(fmt))
    rounds = max(1, -(-len(rest) // conversions)) if conversions else 1
    text = ''.join(
        _PRINTF_TOKEN.sub(lambda m: _PRINTF_ESCAPES.get(m[0]) or next(values, ''), fmt) for _ in range(rounds)
    )
    return FakeRun(0, stdout=text.encode())


def _sleep(args: list[str], request: FakeExecRequest, limit: int) -> FakeRun:
    try:
        (seconds,) = (float(arg) for arg in args)
    except ValueError:
        return FakeRun(1, stderr=b'sleep: invalid time interval\n')
    # GNU sleep refuses a negative interval and NaN (`not >=` is true for both).
    if not seconds >= 0:
        return FakeRun(1, stderr=b'sleep: invalid time interval\n')
    if seconds > limit:
        # `timeout` ends it with SIGTERM, which sleep obeys: exit 124 at the limit.
        return FakeRun(124, elapsed_s=limit)
    return FakeRun(0, elapsed_s=seconds)


def _ln(args: list[str], request: FakeExecRequest, limit: int) -> FakeRun:
    # Only `ln -s TARGET LINK`, with LINK a new name (not the form that creates the link inside a directory).
    if len(args) != 3 or args[0] != '-s':
        return FakeRun(1, stderr=b'ln: only `ln -s TARGET LINK` is modelled\n')
    target, link = args[1:]
    try:
        request.workspace.symlink(target, link)
    except OSError as exc:
        return FakeRun(1, stderr=f"ln: failed to create symbolic link '{link}': {exc.strerror}\n".encode())
    return FakeRun(0)


def _chmod(args: list[str], request: FakeExecRequest, limit: int) -> FakeRun:
    # Only an octal mode.
    if len(args) < 2 or not re.fullmatch(r'[0-7]{1,4}', args[0]):
        return FakeRun(1, stderr=b'chmod: only `chmod OCTAL-MODE PATH...` is modelled\n')
    err: list[str] = []
    for path in args[1:]:
        try:
            request.workspace.chmod(path, int(args[0], 8))
        except OSError as exc:
            what = 'changing permissions of' if exc.errno in (errno.EPERM, errno.EROFS) else 'cannot access'
            err.append(f"chmod: {what} '{path}': {exc.strerror}\n")
    return FakeRun(1 if err else 0, stderr=''.join(err).encode())


def _mkdir(args: list[str], request: FakeExecRequest, limit: int) -> FakeRun:
    parents = args[:1] == ['-p']
    paths = args[1:] if parents else args
    if not paths:
        return FakeRun(1, stderr=b'mkdir: missing operand\n')
    err: list[str] = []
    for path in paths:
        try:
            request.workspace.mkdir(path, parents=parents)
        except OSError as exc:
            err.append(f"mkdir: cannot create directory '{path}': {exc.strerror}\n")
    return FakeRun(1 if err else 0, stderr=''.join(err).encode())


def _mv(args: list[str], request: FakeExecRequest, limit: int) -> FakeRun:
    # Only `mv SOURCE TARGET`: TARGET a new name, or an existing directory to move SOURCE into.
    if len(args) != 2:
        return FakeRun(1, stderr=b'mv: only `mv SOURCE TARGET` is modelled\n')
    source, target = args
    try:
        _, entry = request.workspace._lookup(target, SANDBOX_UID)
        if entry is not None and entry.is_dir:
            target = posixpath.join(target, posixpath.basename(source.rstrip('/')))
        request.workspace.rename(source, target)
    except OSError as exc:
        return FakeRun(1, stderr=f"mv: cannot move '{source}' to '{target}': {exc.strerror}\n".encode())
    return FakeRun(0)


def _rmdir(args: list[str], request: FakeExecRequest, limit: int) -> FakeRun:
    # Only `rmdir PATH...`, without options.
    if not args:
        return FakeRun(1, stderr=b'rmdir: missing operand\n')
    err: list[str] = []
    for path in args:
        try:
            request.workspace.rmdir(path)
        except OSError as exc:
            err.append(f"rmdir: failed to remove '{path}': {exc.strerror}\n")
    return FakeRun(1 if err else 0, stderr=''.join(err).encode())


def _rm(args: list[str], request: FakeExecRequest, limit: int) -> FakeRun:
    # Only `rm PATH...`, without options: files and symlinks.
    if not args:
        return FakeRun(1, stderr=b'rm: missing operand\n')
    err: list[str] = []
    for path in args:
        try:
            request.workspace.unlink(path)
        except OSError as exc:
            err.append(f"rm: cannot remove '{path}': {exc.strerror}\n")
    return FakeRun(1 if err else 0, stderr=''.join(err).encode())


_COMMANDS: dict[str, Callable[[list[str], FakeExecRequest, int], FakeRun]] = {
    'cat': _cat,
    'chmod': _chmod,
    'ln': _ln,
    'ls': _ls,
    'mkdir': _mkdir,
    'mv': _mv,
    'printf': _printf,
    'rm': _rm,
    'rmdir': _rmdir,
    'sleep': _sleep,
}


# The guest helpers of sandbox/workspace.py, emulated from what their scripts do.

# Names for the write helper's temporary files, as mktemp's random suffix; unique within the process.
_TEMPORARY_NAMES = itertools.count()


def lllm_path(workspace: FakeWorkspace, path: str) -> FakeRun:
    """The guest's `/usr/local/bin/lllm-path PATH` (infra/sandbox/common/lllm-path), as UID 1000.

    Resolves `path` as `realpath -m` does (FakeWorkspace.realpath), a
    relative path taken from `/workspace`, and prints it with a newline
    when it is `/workspace` or under it, no component is still a symlink,
    and every existing directory above the last component is searchable;
    otherwise exits 1 with the reason on stderr. tests/test_sandbox_tools.py
    runs the real script through the same cases as this.
    """

    def refuse(why: str) -> FakeRun:
        return FakeRun(1, stderr=f'lllm-path: {why}\n'.encode())

    if not path:
        return refuse('the path is empty')
    if '\n' in path:
        return refuse('the path contains a newline')
    if len(path.encode('utf-8', 'surrogatepass')) > guest.MAX_PATH_BYTES:
        return refuse(f'the path is longer than {guest.MAX_PATH_BYTES} bytes')
    resolved = workspace.realpath(path)
    if '\n' in resolved:
        return refuse('the path leads to a name with a newline')
    if len(resolved.encode('utf-8', 'surrogatepass')) > guest.MAX_PATH_BYTES:
        return refuse(f'the path leads to a name longer than {guest.MAX_PATH_BYTES} bytes')
    if not _under(resolved, WORKSPACE):
        return refuse(f'the path leads outside {WORKSPACE}')
    names = _components(resolved)
    prefix = ''
    for index, name in enumerate(names):
        prefix = f'{prefix}/{name}'
        # Every directory above `prefix` has been found searchable, so UID 1000 sees exactly this entry.
        entry = workspace._get(prefix)
        if entry is not None and entry.link is not None:
            return refuse(f'the path goes through a symlink that cannot be followed: {prefix}')
        if entry is None:
            break
        if index < len(names) - 1 and entry.is_dir and not _allowed(entry, SANDBOX_UID, 0o1):
            return refuse(f'the path goes through a directory that cannot be searched: {prefix}')
    return FakeRun(0, stdout=f'{resolved}\n'.encode())


def _list_helper(workspace: FakeWorkspace, path: str) -> FakeRun:
    # LIST_SCRIPT: lllm-path, then `find -mindepth 1 -maxdepth 2` without hidden entries but `.runs`, never
    # following a symlink, cut to LIST_CAP_BYTES by `head -c` (whose exit status, 0, is the pipeline's).
    run = lllm_path(workspace, path)
    if run.returncode:
        return run
    records: list[str] = []
    errors: list[str] = []

    def walk(directory: str, relative: str, depth: int) -> None:
        _, entry = workspace._lookup(directory, SANDBOX_UID)
        assert entry is not None, 'walk only enters a directory lllm-path or find found'
        if not _allowed(entry, SANDBOX_UID, 0o5):
            errors.append(f"/usr/bin/find: '{directory}': Permission denied\n")
            return
        for name in workspace.listdir(directory):
            if name.startswith('.') and name != '.runs':
                continue
            child = workspace._get(f'{directory}/{name}')
            assert child is not None, 'listdir only names existing entries'
            kind, size = (
                ('l', len(child.link.encode()))
                if child.link is not None
                else ('d', 0)
                if child.content is None
                else ('p', 0)
                if child.fifo
                else ('f', len(child.content))
            )
            shown = f'{relative}/{name}' if relative else name
            records.append(f'{kind}\t{size}\t{shown}\0')
            if kind == 'd' and depth < 2:
                walk(f'{directory}/{name}', shown, depth + 1)

    walk(run.stdout.decode()[:-1], '', 1)
    return FakeRun(0, ''.join(records).encode()[: guest.LIST_CAP_BYTES], ''.join(errors).encode())


def _outputs_helper(workspace: FakeWorkspace) -> FakeRun:
    # outputs.LIST_SCRIPT: `find -P /workspace/outputs -xdev -type f -readable` as NUL-ended `<mtime>\t<size>\t<path>`
    # records, its complaints dropped, `sort -z -r -n` (newest first; a tie by the whole record, also reversed), then
    # `END`, cut to LISTING_CAP_BYTES by `head -c`. Nothing is followed through a symlink, the start included; a
    # directory UID 1000 cannot read and search is skipped, and a file it cannot read is left out. Only a directory
    # is walked: a start that is anything else lists nothing (list_outputs never runs it then).
    records: list[tuple[float, str]] = []

    def walk(directory: str, relative: str) -> None:
        entry = workspace._get(directory)
        assert entry is not None, 'walk only enters a directory it found'
        if not _allowed(entry, SANDBOX_UID, 0o5):
            return
        for name in workspace.listdir(directory):
            child = workspace._get(f'{directory}/{name}')
            assert child is not None, 'listdir only names existing entries'
            shown = f'{relative}/{name}' if relative else name
            if child.is_dir:
                walk(f'{directory}/{name}', shown)
            elif child.content is not None and not child.fifo and _allowed(child, SANDBOX_UID, 0o4):
                records.append((child.mtime, f'{child.mtime:.10f}\t{len(child.content)}\t{shown}\0'))

    top = workspace._get(outputs.OUTPUTS_DIR)
    if top is not None and top.is_dir:
        walk(outputs.OUTPUTS_DIR, '')
    listing = ''.join(record for _, record in sorted(records, reverse=True)) + 'END\0'
    return FakeRun(0, listing.encode()[: outputs.LISTING_CAP_BYTES])


def _runs_helper(workspace: FakeWorkspace) -> FakeRun:
    # runs.LIST_SCRIPT: the highest `<n>` of a `<n>.py` in /workspace/.runs, or 0; 0 too when it is missing, a
    # symlink, not a directory, or one UID 1000 cannot read and search.
    top = workspace._get(runs.RUNS_DIR)
    if top is None or not top.is_dir or not _allowed(top, SANDBOX_UID, 0o5):
        return FakeRun(0, b'0\n')
    return FakeRun(0, f'{runs.highest(workspace.listdir(runs.RUNS_DIR))}\n'.encode())


def _write_helper(workspace: FakeWorkspace, path: str, mode: str, stdin: bytes | None) -> FakeRun:
    # WRITE_SCRIPT: lllm-path; refuse a directory, then anything else not a regular file; exit EXISTS_EXIT for
    # an existing file unless `overwrite`; refuse a file UID 1000 may not write; `mkdir -p` the parent; write stdin
    # to a temporary file there and rename it over the target with the target's mode; print the path.
    run = lllm_path(workspace, path)
    if run.returncode:
        return run
    resolved = run.stdout.decode()[:-1]
    try:
        _, entry = workspace._lookup(resolved, SANDBOX_UID)
    except OSError:
        # `[ -d ]` and `[ -e ]` are false for a path whose parent does not exist.
        entry = None
    if entry is not None and entry.is_dir:
        return FakeRun(1, stderr=f'{resolved} is a directory\n'.encode())
    if entry is not None and entry.fifo:
        return FakeRun(1, stderr=f'{resolved} is not a regular file\n'.encode())
    if entry is not None and mode != 'overwrite':
        return FakeRun(guest.EXISTS_EXIT)
    if entry is not None and not _allowed(entry, SANDBOX_UID, 0o2):
        return FakeRun(1, stderr=f'{resolved} is read-only\n'.encode())
    parent = posixpath.dirname(resolved)
    try:
        workspace.mkdir(parent, parents=True)
    except OSError as exc:
        return FakeRun(1, stderr=f"/usr/bin/mkdir: cannot create directory '{parent}': {exc.strerror}\n".encode())
    # mktemp, then the rename over the target, keeping its mode (0644 for a new file).
    temporary = f'{parent}/.lllm-write.{next(_TEMPORARY_NAMES):06d}'
    try:
        workspace.write(temporary, stdin or b'')
    except OSError as exc:
        return FakeRun(
            1,
            stderr=f"/usr/bin/mktemp: failed to create file via template '{parent}/.lllm-write.XXXXXX': "
            f'{exc.strerror}\n'.encode(),
        )
    table = workspace.files if _under(resolved, WORKSPACE) else workspace.rootfs
    written = table.pop(temporary)
    written.mode = 0o644 if entry is None else entry.mode
    table[resolved] = written
    return FakeRun(0, stdout=f'{resolved}\n'.encode())


def _read_helper(workspace: FakeWorkspace, path: str) -> FakeRun:
    # READ_SCRIPT: lllm-path, then refuse an existing file (not a directory) UID 1000 cannot read.
    run = lllm_path(workspace, path)
    if run.returncode:
        return run
    resolved = run.stdout.decode()[:-1]
    try:
        _, entry = workspace._lookup(resolved, SANDBOX_UID)
    except OSError:
        # `[ -e ]` is false for a path whose parent does not exist.
        entry = None
    if entry is not None and not entry.is_dir and not _allowed(entry, SANDBOX_UID, 0o4):
        return FakeRun(1, stderr=f'lllm-read: {resolved} cannot be read: permission denied\n'.encode())
    return run


def _truncate_helper(workspace: FakeWorkspace, path: str, expected: str) -> FakeRun:
    # telemetry.TRUNCATE_SCRIPT: lllm-path; refuse unless it printed exactly `expected` and that is a regular file
    # (not a symlink); then empty it, as UID 1000 (`: > "$p"`).
    run = lllm_path(workspace, path)
    if run.returncode:
        return run
    resolved = run.stdout.decode()[:-1]
    entry = workspace._get(resolved)
    if resolved != expected or entry is None or entry.content is None or entry.link is not None or entry.fifo:
        return FakeRun(1)
    try:
        workspace.write(resolved, b'')
    except OSError as exc:
        return FakeRun(1, stderr=f'bash: line 3: {resolved}: {exc.strerror}\n'.encode())
    return FakeRun(0)


def _tree_helper(workspace: FakeWorkspace, path: str, start: int) -> FakeRun:
    # browse.TREE_SCRIPT: refuse a folder UID 1000 cannot read and search; `find -P -mindepth 1 -maxdepth 1` as
    # NUL-ended `<type>\t<size>\t<mtime>\t<name>` records, never following a symlink; `sort -z` (bytes, the C
    # locale), `tail -z -n +start`, cut to TREE_PAGE_BYTES by `head -c`.
    try:
        _, entry = workspace._lookup(path, SANDBOX_UID)
    except OSError:
        entry = None
    if entry is None or not entry.is_dir or not _allowed(entry, SANDBOX_UID, 0o5):
        return FakeRun(1, stderr=f'{path} cannot be read\n'.encode())
    records = []
    for name in workspace.listdir(path):
        child = workspace._get(f'{path}/{name}')
        assert child is not None, 'listdir only names existing entries'
        kind, size = (
            ('l', len(child.link.encode()))
            if child.link is not None
            else ('d', 0)
            if child.content is None
            else ('p', 0)
            if child.fifo
            else ('f', len(child.content))
        )
        records.append(f'{kind}\t{size}\t{child.mtime:.10f}\t{name}\0'.encode())
    return FakeRun(0, b''.join(sorted(records)[start - 1 :])[: browse.TREE_PAGE_BYTES])


def _zip_helper(workspace: FakeWorkspace, path: str, cap: int) -> FakeRun:
    # browse.ZIP_SCRIPT, as UID 1000: refuse a /workspace/.lllm that is not a real directory, empty ZIP_DIR, then
    # zip the folder `path` (resolved by the caller) into ZIP_PATH: regular files UID 1000 can read, and folders, never
    # through a symlink, ZIP_DIR left out; exit ZIP_OVER_CAP_EXIT, leaving a partial zip, past `cap` bytes. It does
    # not know which image runs, so it always has Python.
    base = posixpath.dirname(browse.ZIP_DIR)
    found = workspace._get(base)
    if found is not None and not found.is_dir:
        return FakeRun(1)
    try:
        workspace.mkdir(base, parents=True)
        for stale in [p for p in workspace.files if _under(p, browse.ZIP_DIR)]:
            del workspace.files[stale]
        workspace.mkdir(browse.ZIP_DIR)
        workspace.chmod(browse.ZIP_DIR, 0o700)
    except OSError as exc:
        return FakeRun(1, stderr=f'{exc.strerror}\n'.encode())
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, 'w', zipfile.ZIP_DEFLATED) as archive:

        def walk(directory: str, relative: str) -> None:
            try:
                names = workspace.listdir(directory)
            except OSError:
                return
            for name in names:
                full = f'{directory}/{name}'
                child = workspace._get(full)
                assert child is not None, 'listdir only names existing entries'
                shown = f'{relative}/{name}' if relative else name
                if child.is_dir and full not in browse.SCRATCH:
                    archive.writestr(f'{shown}/', b'')
                    walk(full, shown)
                elif child.link is None and not child.fifo and child.content is not None:
                    if _allowed(child, SANDBOX_UID, 0o4):
                        archive.writestr(shown, child.content)

        walk(path, '')
    data = buffer.getvalue()
    over = len(data) > cap
    workspace.write(browse.ZIP_PATH, data[: cap + 1] if over else data)
    return FakeRun(browse.ZIP_OVER_CAP_EXIT if over else 0)


def _zip_clean_helper(workspace: FakeWorkspace) -> FakeRun:
    # browse.CLEAN_SCRIPT: nothing when /workspace/.lllm is a symlink, else `rm -rf` ZIP_DIR.
    found = workspace._get(posixpath.dirname(browse.ZIP_DIR))
    if found is not None and found.link is not None:
        return FakeRun(0)
    for path in [p for p in workspace.files if _under(p, browse.ZIP_DIR)]:
        del workspace.files[path]
    return FakeRun(0)


def _guest_helper(args: list[str], request: FakeExecRequest) -> FakeRun:
    # What follows GUEST_SHELL in the argv: exactly one of the helpers, by the exact script text, or bash's 127.
    match args:
        case [guest.LLLM_PATH, path]:
            return lllm_path(request.workspace, path)
        case ['-c', guest.READ_SCRIPT, 'lllm-read', path]:
            return _read_helper(request.workspace, path)
        case ['-c', guest.LIST_SCRIPT, 'lllm-list', path]:
            return _list_helper(request.workspace, path)
        case ['-c', guest.WRITE_SCRIPT, 'lllm-write', path, mode]:
            return _write_helper(request.workspace, path, mode, request.stdin)
        case ['-c', outputs.LIST_SCRIPT, 'lllm-outputs']:
            return _outputs_helper(request.workspace)
        case ['-c', runs.LIST_SCRIPT, 'lllm-runs']:
            return _runs_helper(request.workspace)
        case ['-c', telemetry.TRUNCATE_SCRIPT, 'lllm-telemetry', path, expected]:
            return _truncate_helper(request.workspace, path, expected)
        case ['-c', browse.TREE_SCRIPT, 'lllm-tree', path, start]:
            return _tree_helper(request.workspace, path, int(start))
        case ['-c', browse.ZIP_SCRIPT, 'lllm-zip', path, cap]:
            return _zip_helper(request.workspace, path, int(cap))
        case ['-c', browse.CLEAN_SCRIPT, 'lllm-zip-clean']:
            return _zip_clean_helper(request.workspace)
        case _:
            return _not_found(shlex.join(args))


async def interpret(request: FakeExecRequest) -> FakeRun:
    """The default exec script: a tiny bash for `cat`, `chmod`, `ln -s`, `ls`, `mkdir`, `mv`, `printf`, `rm`, `rmdir`
    and `sleep`.

    The argv must pass exec.require_wrapped (ValueError otherwise). After
    the prefix comes either one of the file tools' guest helpers
    (workspace.GUEST_SHELL then lllm-path, the read check, the listing or
    the write, matched by their exact script text and run as `lllm_path`,
    `_read_helper`, `_list_helper` and `_write_helper` emulate them), or `/bin/bash -lc -- <command>`, as
    exec.wrap_command builds it; the command inside is one simple command
    with an optional `> path`, run as UID 1000 in `/workspace`. `sleep`
    longer than the wrapped timeout returns 124 at the timeout, without
    waiting. Anything else (another command after the prefix, another
    command name, `;`, `&&`, pipes, unbalanced quotes) exits 127 with bash's
    "command not found". A redirect that cannot be written exits 1 with
    bash's message, as when UID 1000 writes into the read-only uploads.

    Where it differs from bash: a quoted `'>'` is still read as a redirect
    (`printf a '>' f` writes `a` to `f`), since the tokenizer does not say
    which words were quoted, `printf` knows only `%s`, `%%`, `\\n`,
    `\\t` and `\\\\` (it does reuse its format for extra arguments, as bash
    does), `chmod` only octal modes, `ln` only `ln -s TARGET LINK` with
    LINK a new name, `mv` only `mv SOURCE TARGET` with TARGET a new name or a
    directory to move into, within one filesystem, `rm` only files and
    symlinks, and `rmdir` only directories, both without options.
    """
    require_wrapped(request.argv, request.timeout_s)
    shell = list(guest.GUEST_SHELL)
    if request.argv[3 : 3 + len(shell)] == shell:
        return _guest_helper(request.argv[3 + len(shell) :], request)
    match request.argv[3:]:
        case ['/bin/bash', '-lc', '--', command]:
            pass
        case _:
            return _not_found(shlex.join(request.argv))
    limit = int(request.argv[2])
    lexer = shlex.shlex(command, posix=True, punctuation_chars=True)
    lexer.whitespace_split = True
    try:
        words = list(lexer)
    except ValueError:
        return _not_found(command)
    target = None
    if len(words) >= 3 and words[-2] == '>':
        words, target = words[:-2], words[-1]
    if not words or any(word and set(word) <= _OPERATOR_CHARS for word in words):
        return _not_found(command)
    handler = _COMMANDS.get(words[0])
    if handler is None:
        return _not_found(words[0])
    run = handler(words[1:], request, limit)
    if target is None:
        return run
    try:
        request.workspace.write(target, run.stdout)
    except OSError as exc:
        return FakeRun(1, stderr=f'bash: line 1: {target}: {exc.strerror}\n'.encode(), elapsed_s=run.elapsed_s)
    return FakeRun(run.returncode, stderr=run.stderr, elapsed_s=run.elapsed_s)
