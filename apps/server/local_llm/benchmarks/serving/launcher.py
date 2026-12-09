"""benchmarks/serving/launcher.py - build and run a llama-server invocation.

Ported from `lllm-serve` in local-llm's scripts/shell/main.sh (lines 303-415
at the time of the port) and from `lllm-vram-log` in
scripts/shell/vram-log.sh (lines 170-238): the two were always one operation
-- the server and its telemetry recorder start and stop together -- and
splitting them across two files was a shell fact (a second script, sourced
for its profile-parsing functions), not a design this port needs to keep.

`build_argv`, `dense_partial_offload_warning`, `resolve_model_path` and
`telemetry_argv` are pure functions, tested in `tests/test_launcher.py`
without spawning anything. `ServeProcess` is the part that actually spawns
`llama-server` and the telemetry recorder; it has not been exercised against
real hardware in the session that wrote it, the same posture
docs/decisions.md's 2026-09-06 entry already takes for this
project's other unattended-GPU-run code -- starting a real server has real
side effects (VRAM, a running process, a recorded benchmark_run row) that
need standing authorization to trigger, which a porting session does not
have by default.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import os
import shlex
import signal
import sys
import tempfile
import urllib.parse
from dataclasses import dataclass
from pathlib import Path
from typing import BinaryIO

from local_llm.benchmarks.serving.build_info import llama_server_build
from local_llm.benchmarks.serving.fingerprint import FIT, config_id, config_lines
from local_llm.benchmarks.serving.gpu_cap import applied_cap
from local_llm.benchmarks.serving.model_name import split_model
from local_llm.benchmarks.serving.profiles import ARCH_DENSE, ResolvedConfig
from local_llm.env import int_env

log = logging.getLogger(__name__)

#: Matches main.sh:341's `${LLAMA_LOG_VERBOSITY:-4}` -- the verbosity at
#: which llama.cpp prints the model-load detail (n_layer, the GPU/CPU layer
#: split, buffer sizes, resolve_fused_ops) the telemetry recorder parses out
#: of the server log. Neither this nor --metrics changes inference, so
#: neither is part of the fingerprint (see fingerprint.py).
DEFAULT_LOG_VERBOSITY = 4

#: Loopback: the telemetry recorder, the Tests page and the app's own
#: connection all reach llama-server on 127.0.0.1, and llama-server takes no
#: API key here, so binding every interface would hand the GPU to anyone on
#: the network. LLAMA_HOST=0.0.0.0 is the explicit opt-in.
DEFAULT_HOST = '127.0.0.1'
DEFAULT_PORT = 8090


class LauncherError(RuntimeError):
    """A configuration that cannot be launched: a missing binary or weights."""


def resolve_model_path(model_path: str, *, llama_models: str | None = None) -> str:
    """Substitute the `{LLAMA_MODELS}` template a stored definition carries.

    A profile definition keeps the template rather than a resolved absolute
    path (see migration 5a1f0c3e9b27's docstring), so this is the one place
    that turns it into a real path, against *this* serving host's
    LLAMA_MODELS -- matching main.sh:50's `${LLAMA_MODELS:=$HOME/models}`.
    """
    base = llama_models or os.environ.get('LLAMA_MODELS') or str(Path.home() / 'models')
    return model_path.replace('{LLAMA_MODELS}', base)


def flash_attn_args(flash_attn: str) -> list[str]:
    """The flash-attention flag(s) for a resolved `flash_attn` value.

    `ResolvedConfig.flash_attn` is either a normal value (`'on'`, `'off'`,
    `'auto'`, passed as `-fa <value>`) or the literal string
    `'legacy --flash-attn 1'` that `resolve()` produces when
    `Overrides.flash_attn_legacy` is set -- see profiles.py's docstring and
    fingerprint.py's `fa-legacy` golden case, which is what fixes this
    contract in place.
    """
    if flash_attn.startswith('legacy '):
        return shlex.split(flash_attn.removeprefix('legacy '))
    return ['-fa', flash_attn]


def build_argv(
    config: ResolvedConfig,
    *,
    host: str = DEFAULT_HOST,
    port: int = DEFAULT_PORT,
    log_verbosity: int = DEFAULT_LOG_VERBOSITY,
    llama_models: str | None = None,
) -> list[str]:
    """The full `llama-server` argument list for a resolved configuration.

    Mirrors main.sh:329-357's `args` array exactly, including flag order --
    order is not fingerprinted, but keeping it identical makes this diffable
    against the shell original. `--chat-template-kwargs` for the reasoning
    budget is new relative to the shell: there it was baked into a profile's
    LLAMA_P_EXTRA at definition time (main.sh:134-135); here
    `reasoning_effort` is its own resolved field (see profiles.py), so the
    launcher builds the flag instead of the profile carrying a literal that
    would fingerprint as an override but launch as a constant.
    """
    args = [
        '-m',
        resolve_model_path(config.model_path, llama_models=llama_models),
        '-ngl',
        str(config.ngl),
        '-c',
        str(config.ctx),
        '-t',
        str(config.threads),
        '--cache-type-k',
        config.cache_k,
        '--cache-type-v',
        config.cache_v,
        '-b',
        str(config.batch),
        '--ubatch-size',
        str(config.ubatch),
        '--jinja',
        '--metrics',
        '--parallel',
        str(config.parallel),
        '-lv',
        str(log_verbosity),
        '--alias',
        config.alias,
        '--host',
        host,
        '--port',
        str(port),
        # Every profile sets its offload; llama.cpp's automatic fitting must
        # not rewrite it (fingerprinted as `fit:`).
        '-fit',
        FIT,
    ]
    args += flash_attn_args(config.flash_attn)

    if config.moe is not None:
        args += ['--n-cpu-moe', str(config.moe)]
    if config.override_tensors:
        args += ['-ot', config.override_tensors]
    args += list(config.spec)
    args += list(config.samplers)
    if config.reasoning_effort is not None:
        kwargs = json.dumps({'reasoning_effort': config.reasoning_effort}, separators=(',', ':'))
        args += ['--chat-template-kwargs', kwargs]
    args += list(config.extra)
    return args


def dense_partial_offload_warning(config: ResolvedConfig) -> str | None:
    """main.sh:361-365's warning, or None when it does not apply.

    Scoped to a dense profile that is *partially* offloaded, same as the
    shell: at -ngl 99 there is no layer count being chosen, so the warning
    would have nothing to say.
    """
    if config.arch == ARCH_DENSE and config.ngl != 99:
        return (
            f'dense model {config.name!r}, partial offload (ngl={config.ngl}). Watch '
            "'n_layer' in the load log and confirm VRAM headroom before treating "
            '-ngl as tuned.'
        )
    return None


def percent_encode_password(password: str) -> str:
    """Percent-encode a Postgres password for interpolation into a DSN URL.

    Ported from the `jq -rn --arg v "$POSTGRES_PASSWORD" '$v|@uri'` fix in
    main.sh's `lllm-backend` / vram-log.sh's `lllm-vram-log` (see the
    2026-08-23 decisions-log entry this closes out in Python): an unescaped
    '/' or '+' -- both appear in this repo's own generated passwords --
    breaks psycopg's stricter conninfo parser, which silently dropped every
    telemetry sample on every run until that fix. `safe=''` so no character
    is left unescaped, matching `@uri`'s behaviour.
    """
    return urllib.parse.quote(password, safe='')


def build_database_url(
    password: str,
    *,
    host: str = 'localhost',
    port: int = 5432,
    database: str = 'local_llm',
    user: str = 'local_llm',
) -> str:
    """A Postgres DSN with the password percent-encoded.

    `ServeProcess` below does **not** call this: the backend process this
    launcher runs inside already has a correctly-encoded `DATABASE_URL` in
    its own environment (set once, by whatever starts uvicorn), and the
    telemetry recorder inherits it as a child process. Deriving a second
    DATABASE_URL here from a raw password would be a second place that
    encoding could be gotten wrong or drift from the first -- exactly the
    class of bug the 2026-08-23 entry above describes. This function exists
    for the one caller that legitimately has no DATABASE_URL yet: whatever
    ports `lllm-backend` itself in Phase 2c.
    """
    return f'postgresql://{user}:{percent_encode_password(password)}@{host}:{port}/{database}'


def telemetry_argv(
    config: ResolvedConfig,
    *,
    resolved_model_path: str,
    port: int,
    llama_build: str,
    server_log: str,
    gpu_cap: int | None,
    interval: float = 5.0,
    wait: int = 600,
    profile_version_id: int | None = None,
    server_pid: int | None = None,
) -> list[str]:
    """The `local_llm.benchmarks.serving.telemetry_recorder` argv for this run.

    `config_id`/`config_lines` come from fingerprint.py, `model`/`quant` from
    model_name.split_model on the resolved model path's basename -- the same
    two sources `_vramlog_config` and `_vramlog_split_model` were in the
    shell, so this cannot drift from what the server was actually launched
    with. `ngl` is passed through unconditionally: the recorder only uses it
    to derive the layer split when the server's own load log does not report
    one (see telemetry_recorder.py's `--ngl` help text). `gpu_cap` is the
    host's applied GPU clock cap (gpu_cap.applied_cap()), which the id covers.
    """
    lines = config_lines(config, gpu_cap=gpu_cap)
    cfg_id = config_id(config, lines)
    basename = Path(resolved_model_path).name.removesuffix('.gguf')
    model_name, quant = split_model(basename)

    argv = [
        '-m',
        'local_llm.benchmarks.serving.telemetry_recorder',
        '--config-id',
        cfg_id,
        '--alias',
        config.alias,
        '--model',
        model_name,
        '--quant',
        quant,
        '--build',
        llama_build,
        '--port',
        str(port),
        '--ngl',
        str(config.ngl),
        '--interval',
        str(interval),
        '--wait',
        str(wait),
        '--server-log',
        server_log,
    ]
    if profile_version_id is not None:
        argv += ['--profile-version-id', str(profile_version_id)]
    if server_pid is not None:
        # Not part of the fingerprint: it says which process to record, not
        # how the server computes (see the recorder's server_ready()).
        argv += ['--server-pid', str(server_pid)]
    for line in lines:
        argv += ['--config-line', line]
    return argv


#: The directory the top-level package is importable from (apps/server/),
#: derived from this module's own dotted name so it survives package moves.
#: The telemetry recorder is spawned as `python -m <package>...` with this as
#: its working directory, rather than inheriting uvicorn's, so it resolves
#: however the backend itself was started.
IMPORT_ROOT = Path(__file__).resolve().parents[len(__name__.split('.')) - 1]


def _open_server_log() -> tuple[Path, BinaryIO]:
    """A new temp file for llama-server's output, and a writer on it.

    Unbuffered: the recorder reads this file while the server runs (at first
    /metrics, and on shutdown), so every line must be on disk as soon as it
    is teed -- a buffered writer held back the tail of the load log
    (n_slots, the layer split) until close.
    """
    fd, path = tempfile.mkstemp(prefix='lllm-serve-', suffix='.log')
    os.close(fd)
    return Path(path), open(path, 'wb', buffering=0)


@dataclass
class ServeProcess:
    """Owns one llama-server invocation and its telemetry recorder.

    Mirrors `lllm-serve` + `lllm-vram-log` together: both are started here,
    both are stopped here, and the server-log tempfile that bridges them
    (llama-server's stdout/stderr, parsed by the recorder for the model-load
    detail) is deleted only once the recorder has read it -- reordering
    that, as main.sh:412's comment notes, would race the recorder against
    its own input.

    `start_new_session=True` on both children, same reasoning as
    benchmarks/tuning/proc.py's `Command`: each owns a process group so `stop()`
    can signal the whole tree, not just the direct child.

    **A caller must start draining `lines()` immediately after `start()`
    returns**, the same contract `proc.Command` already has (see
    routers/benchmarks/serve.py's `_drain_log`): llama-server's combined
    stdout/stderr is a 64 KiB pipe, `-lv 4` is verbose, and nothing else
    reads it. `lines()` is what tees each line into the server-log file for
    the recorder, so a caller that never drains it also means the recorder
    never sees any model-load detail, not just a caller that misses a log
    view.
    """

    config: ResolvedConfig
    host: str | None = None
    port: int | None = None
    llama_bin: str = ''
    log_verbosity: int = DEFAULT_LOG_VERBOSITY
    record_telemetry: bool = True
    #: The benchmark_profile_version row this config was resolved from, recorded
    #: on the run (benchmark_run.profile_version_id). None for an ad-hoc config.
    profile_version_id: int | None = None

    server_proc: asyncio.subprocess.Process | None = None
    telemetry_proc: asyncio.subprocess.Process | None = None
    server_log_path: Path | None = None
    warning: str | None = None
    #: Set if telemetry was requested but could not be started (no
    #: DATABASE_URL). Never prevents serving -- matches `lllm-vram-log`'s own
    #: posture of warning and not recording, rather than refusing to serve.
    telemetry_warning: str | None = None

    _log_file: object | None = None
    _telemetry_task: asyncio.Task | None = None

    def __post_init__(self) -> None:
        self.llama_bin = self.llama_bin or os.environ.get('LLAMA_BIN') or str(Path.home() / 'llama.cpp/build/bin')
        self.host = self.host or os.environ.get('LLAMA_HOST') or DEFAULT_HOST
        self.port = self.port or int_env('LLAMA_PORT', DEFAULT_PORT)

    async def start(self) -> None:
        binary = Path(self.llama_bin) / 'llama-server'
        if not os.access(binary, os.X_OK):
            raise LauncherError(f'llama-server not found at {self.llama_bin}')

        model_path = resolve_model_path(self.config.model_path)
        if not await asyncio.to_thread(os.path.isfile, model_path):
            raise LauncherError(f'model not found: {model_path}')

        self.warning = dense_partial_offload_warning(self.config)

        argv = build_argv(self.config, host=self.host, port=self.port, log_verbosity=self.log_verbosity)

        if self.record_telemetry:
            self.server_log_path, self._log_file = await asyncio.to_thread(_open_server_log)

        try:
            self.server_proc = await asyncio.create_subprocess_exec(
                str(binary),
                *argv,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.STDOUT,
                start_new_session=True,
            )
        except OSError as e:
            self._close_log(unlink=True)
            raise LauncherError(f'could not start llama-server: {e}') from e

        if self.record_telemetry:
            # A background task, not awaited here: `llama-server --version`
            # is itself a subprocess spawn, and blocking start() on it would
            # delay the caller from draining llama-server's own stdout pipe
            # (see this class's docstring) -- exactly the deadlock risk
            # lllm-serve avoided by starting vram-log.sh in the background
            # before running llama-server in the foreground.
            self._telemetry_task = asyncio.create_task(self._start_telemetry(model_path))

    async def _start_telemetry(self, model_path: str) -> None:
        try:
            await self._spawn_telemetry(model_path)
        except Exception as e:  # never prevents serving; but say so
            self.telemetry_warning = f'telemetry recorder failed to start: {e}'
            log.exception('telemetry recorder failed to start')

    async def _spawn_telemetry(self, model_path: str) -> None:
        if 'DATABASE_URL' not in os.environ:
            self.telemetry_warning = 'DATABASE_URL is not set; the telemetry recorder cannot connect to Postgres'
            return
        build = await llama_server_build(self.llama_bin)
        tel_argv = telemetry_argv(
            self.config,
            resolved_model_path=model_path,
            port=self.port,
            llama_build=build,
            server_log=str(self.server_log_path),
            gpu_cap=applied_cap(),
            profile_version_id=self.profile_version_id,
            server_pid=self.server_proc.pid if self.server_proc is not None else None,
        )
        self.telemetry_proc = await asyncio.create_subprocess_exec(
            sys.executable,
            *tel_argv,
            cwd=IMPORT_ROOT,
            start_new_session=True,
        )

    async def lines(self):
        """Stream stdout line by line, tee'd into the server-log file as it goes.

        One pass, safe to iterate once -- same contract as `proc.Command`.
        """
        if self.server_proc is None or self.server_proc.stdout is None:
            return
        async for raw in self.server_proc.stdout:
            if self._log_file is not None:
                with contextlib.suppress(ValueError, OSError):  # closed by stop() mid-drain
                    self._log_file.write(raw)
            yield raw.decode(errors='replace').rstrip('\n')

    def _signal(self, proc: asyncio.subprocess.Process | None, sig: int) -> bool:
        if proc is None or proc.returncode is not None:
            return False
        try:
            os.killpg(os.getpgid(proc.pid), sig)
            return True
        except (ProcessLookupError, PermissionError, OSError):
            return False

    def interrupt(self) -> bool:
        """Cancel the server, the way Ctrl-C at a shell would.

        The server only, matching `proc.Command.interrupt()`'s single-group
        semantics -- the telemetry recorder is its own process group (see
        this class's docstring) and is stopped in the right order by
        `stop()`, not by also being in the blast radius of this signal.
        """
        return self._signal(self.server_proc, signal.SIGINT)

    async def stop(self, grace: float = 5.0) -> int:
        """Stop the server, then the recorder, then clean up the log file.

        Order matters: the recorder is told to stop only after the server
        has actually exited, so it has seen the server's final /metrics
        state and can close its run as 'clean' rather than 'stale'.
        """
        rc = -1
        if self.server_proc is not None:
            self._signal(self.server_proc, signal.SIGTERM)
            try:
                rc = await asyncio.wait_for(self.server_proc.wait(), timeout=grace)
            except TimeoutError:
                self._signal(self.server_proc, signal.SIGKILL)
                rc = await self.server_proc.wait()

        # Before the recorder is told to stop: its shutdown read of the log
        # (telemetry_recorder.finish) must see everything the server printed.
        if self._log_file is not None:
            self._log_file.flush()

        if self._telemetry_task is not None:
            # Lets a telemetry start still in flight (fetching the build
            # string) finish and assign self.telemetry_proc, rather than
            # leaving that child unmanaged.
            with contextlib.suppress(Exception):
                await asyncio.wait_for(self._telemetry_task, timeout=grace)

        if self.telemetry_proc is not None:
            self._signal(self.telemetry_proc, signal.SIGTERM)
            try:
                await asyncio.wait_for(self.telemetry_proc.wait(), timeout=grace)
            except TimeoutError:
                self._signal(self.telemetry_proc, signal.SIGKILL)
                await self.telemetry_proc.wait()

        # After the recorder has read it, not before -- it is the recorder's
        # input (main.sh:411-412).
        self._close_log(unlink=True)
        return rc

    def _close_log(self, *, unlink: bool) -> None:
        """Close (and optionally delete) the server-log tee. Safe to call twice."""
        if self._log_file is not None:
            with contextlib.suppress(Exception):
                self._log_file.close()
            self._log_file = None
        if unlink and self.server_log_path is not None:
            self.server_log_path.unlink(missing_ok=True)
            self.server_log_path = None

    @property
    def running(self) -> bool:
        return self.server_proc is not None and self.server_proc.returncode is None

    async def wait(self) -> int:
        """Wait for the server to exit on its own, then tear down the recorder."""
        if self.server_proc is None:
            return -1
        rc = await self.server_proc.wait()
        await self.stop()
        return rc
