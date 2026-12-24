"""Which serving run is being recorded right now, by a recorder that is still there.

An open row (`ended_at` is null) says that a recorder opened a run, not that it
is still running: one whose database went away first, or that was killed, never
closes its row. Every check that refuses to start beside a recorded run asks
here, so such a leftover is closed instead of blocking Serve for good.
"""

from __future__ import annotations

from pathlib import Path

from local_llm.models.benchmarks.configs import BenchmarkRunModel, BenchmarkRuns

# In the command line of every recorder (launcher.telemetry_argv).
_RECORDER = b'telemetry_recorder'


def _recorder_alive(pid: int | None) -> bool:
    """Whether `pid` is a telemetry recorder, and not a later process given the same number."""
    if not pid:
        return False
    try:
        # Empty for a zombie, which records nothing any more.
        return _RECORDER in Path(f'/proc/{pid}/cmdline').read_bytes()
    except (FileNotFoundError, ProcessLookupError):
        return False
    except OSError:  # there, but not ours to read: refuse rather than guess
        return True


async def active_run() -> BenchmarkRunModel | None:
    """The run being recorded, or None. Closes, as `stale`, each open run whose recorder is gone."""
    for run in await BenchmarkRuns.list_runs(limit=10_000, active_only=True):
        if _recorder_alive(run.pid):
            return run
        await BenchmarkRuns.close_run(run.run_id, reason='stale')
    return None
