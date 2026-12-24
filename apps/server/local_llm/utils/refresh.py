"""A backend refresh: this process being replaced by a new one, not stopped for good.

The desktop app updates a running backend by having uvicorn's reloader
replace its process. The old process gets the same SIGTERM as at a real
shutdown, and the desktop's backend stops everything at shutdown
(LLLM_STOP_JOBS_ON_SHUTDOWN), so the app says which one it is by creating the
file LLLM_REFRESH_MARKER names just before. The marker is used once and
removed at startup, so one left over cannot make a later, real shutdown
leave the served model running.
"""

import logging
import os
import uuid
from pathlib import Path

log = logging.getLogger(__name__)

#: New in every backend process, so a client can tell the new one from the
#: old one, which goes on answering until it has shut down.
BOOT_ID = uuid.uuid4().hex


def _marker() -> Path | None:
    path = os.environ.get('LLLM_REFRESH_MARKER')
    return Path(path) if path else None


def take_marker() -> bool:
    """Whether this shutdown is a refresh. Removes the marker; one that cannot be removed does not count."""
    marker = _marker()
    if marker is None:
        return False
    try:
        marker.unlink()
        return True
    except FileNotFoundError:
        return False
    except OSError as e:
        log.warning('the refresh marker %s cannot be removed, so this is a full shutdown: %s', marker, e)
        return False


def clear_marker() -> None:
    """At startup: a marker still there was never used."""
    take_marker()
