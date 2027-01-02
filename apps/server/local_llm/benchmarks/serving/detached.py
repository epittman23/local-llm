"""benchmarks/serving/detached.py - child processes that outlive the backend, and the record that finds them again.

The Server page's llama-server keeps running when the backend restarts, so
the next backend has to be able to take it back: show it as running, stop
it, and stop it when the app closes. Two things make that possible.

`DetachedProcess` starts a child with plain `subprocess.Popen`. asyncio's own
subprocess kills a running child when its transport is closed, so whether a
server outlived its backend would depend on how the event loop happened to
end. The same class stands for a process an earlier backend started, which
is not our child: it is known by pid and start time, so a pid the system
has since given to something else is never taken for it, or signalled.

`ServedRecord` is what one backend leaves for the next, as a JSON file.
"""

from __future__ import annotations

import asyncio
import dataclasses
import json
import logging
import subprocess
from pathlib import Path
from typing import IO, Any

from local_llm.benchmarks.serving.profiles import ResolvedConfig

log = logging.getLogger(__name__)

#: How often wait() looks at a process that cannot be awaited.
POLL_SECONDS = 0.1


def start_ticks(pid: int) -> str | None:
    """A live process's start time in clock ticks since boot, or None if it is gone or a zombie."""
    try:
        stat = Path(f'/proc/{pid}/stat').read_text()
    except OSError:
        return None
    # The command name, in parentheses, may itself hold spaces and parentheses.
    fields = stat.rpartition(')')[2].split()
    return None if len(fields) < 20 or fields[0] in ('Z', 'X') else fields[19]


class DetachedProcess:
    """A process in a session of its own: one started here, or one taken back from an earlier backend.

    Has the part of `asyncio.subprocess.Process` that ServeProcess uses.
    """

    def __init__(self, pid: int, ticks: str | None, popen: subprocess.Popen | None = None):
        self.pid = pid
        self.ticks = ticks
        self._popen = popen

    @classmethod
    def spawn(cls, argv: list[str], *, stdout: IO[bytes] | None = None, cwd: Path | None = None) -> DetachedProcess:
        popen = subprocess.Popen(
            argv,
            stdin=subprocess.DEVNULL,
            stdout=stdout,
            stderr=subprocess.STDOUT if stdout is not None else None,
            cwd=cwd,
            start_new_session=True,
        )
        return cls(popen.pid, start_ticks(popen.pid), popen)

    @property
    def returncode(self) -> int | None:
        """None while it runs. A process taken back is not our child, so its real exit code is unknown: -1."""
        if self._popen is not None:
            return self._popen.poll()
        return None if self.ticks is not None and start_ticks(self.pid) == self.ticks else -1

    async def wait(self) -> int:
        while (code := self.returncode) is None:
            await asyncio.sleep(POLL_SECONDS)
        return code


@dataclasses.dataclass(frozen=True)
class ServedRecord:
    """The server and recorder one backend started, for the next one to take back."""

    server_pid: int
    server_ticks: str
    config: ResolvedConfig
    host: str
    port: int
    llama_bin: str
    log_path: str
    profile_version_id: int | None = None
    telemetry_pid: int | None = None
    telemetry_ticks: str | None = None

    def write(self, path: Path) -> None:
        """Whole or not at all: a kill mid-write must not leave half a record."""
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_name(path.name + '.tmp')
        tmp.write_text(json.dumps(dataclasses.asdict(self)))
        tmp.replace(path)

    @classmethod
    def read(cls, path: Path) -> ServedRecord | None:
        try:
            data = json.loads(path.read_text())
            config: dict[str, Any] = {k: tuple(v) if isinstance(v, list) else v for k, v in data.pop('config').items()}
            return cls(config=ResolvedConfig(**config), **data)
        except FileNotFoundError:
            return None
        except (OSError, ValueError, TypeError, KeyError, AttributeError) as e:
            log.warning('the record of the served model at %s cannot be read: %s', path, e)
            return None
