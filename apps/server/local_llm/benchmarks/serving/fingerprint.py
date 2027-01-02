"""benchmarks/serving/fingerprint.py - the serving-configuration fingerprint.

Ported from `_vramlog_config` in local-llm's scripts/shell/vram-log.sh (lines
122-153 at the time of the port).

**This module's output is load-bearing in a way that fails silently.** Every
row in the benchmark_* tables is keyed by `config_id`, and
`benchmarks/analysis/stats.py:parse_config_text` parses the lines below back into
the typed columns beside it. Change a separator, a default spelling, or the
order of a field, and nothing raises: the same serving configuration is simply
filed under a new id from then on, and every historical measurement stops
comparing against every new one. The Compare and Report pages go on answering,
with the wrong answer.

`docs/serving-baseline/fingerprints.json` in the repo root holds 24 captures
taken from the shell implementation before it was retired, including four
cases that are expected to *collide* with another case. The shell hashed six
lines; on 2026-10-19 three more were added (#127), so every id changed once:
`model` (the weights file's basename), `extra` (the profile's free-form
arguments) and `fit` (llama.cpp's automatic offload fitting, which the
launcher turns off). The test in apps/server/tests/test_serving_fingerprint.py
checks the first six lines and their hash against the shell's captures, and
the nine-line form against `fingerprints-v2.json`. Do not change anything here
without re-running it.

The model is its file's basename, not its path: moving the weights directory
must not change the id, while two quants served under one alias must not
share one.

Two things are deliberately excluded from the hash, and both exclusions are
load-bearing:

  The llama.cpp build string, so that a rebuild does not fragment a
  configuration's history into before and after.

  --metrics and -lv, which change what the server reports about itself but not
  what it computes. They are passed on every run (the telemetry recorder
  scrapes /metrics, and -lv 4 is what makes llama.cpp print the model-load
  detail the run's load-info row records) but they are not part of what makes
  a configuration a configuration.

The host's power caps (power_cap.py, since 2026-12-09: a GPU clock ceiling
and CPU turbo off) are host settings rather than profile ones, but they
change what a run measures, so they are fingerprinted: config_lines()
appends a line for each cap in force and nothing for one that is not, so an
uncapped configuration keeps the id it always had and the captures in
docs/serving-baseline/ still hold. `caps` is a required keyword so that no
caller can leave it out by accident and file a capped run under the
uncapped id.

An embedding model (since 2027-01-01) adds a line with its pooling. A chat
model has none, so no id from before changed.

What a test actually sent, and what the server's load log said, are likewise
observations of a *run* rather than settings, so they are recorded against the
run and not fingerprinted -- otherwise a run that served no request would be a
different configuration from one that did.
"""

from __future__ import annotations

import hashlib
import shlex
from pathlib import PurePosixPath

from local_llm.benchmarks.serving.power_cap import UNCAPPED, HostCaps
from local_llm.benchmarks.serving.profiles import ResolvedConfig

#: What an unset field renders as. A literal, not a formatting accident: the
#: parser on the other side reads it back, so it has to stay exactly this.
UNSET = 'n/a'

#: Rendered when a profile passes no sampler flags at all, i.e. the server's
#: own defaults govern.
DEFAULT_SAMPLERS = 'llama.cpp defaults'

#: Length of the truncated sha1. Every config_id ever recorded is this wide.
CONFIG_ID_LENGTH = 8

#: What the launcher passes as `-fit`. llama.cpp can rewrite the GPU offload
#: to fit the free memory; every profile sets it explicitly, so fitting is
#: turned off, and fingerprinted so a future change to it changes the id.
FIT = 'off'

#: How many of config_lines() the shell hashed, before #127 added the rest.
SHELL_LINES = 6


def _format_samplers(samplers: tuple[str, ...]) -> str:
    """`--temp 1.0 --top-p 0.95` -> `temp 1.0 | top-p 0.95`.

    Flags are consumed in pairs with the leading dashes stripped. A trailing
    flag with no value renders with an empty value rather than being dropped,
    matching the shell's `${LLAMA_P_SAMPLERS[i+1]:-}`: a malformed sampler list
    should be visible in the config text, not silently tidied away.
    """
    if not samplers:
        return DEFAULT_SAMPLERS

    parts = []
    for i in range(0, len(samplers), 2):
        flag = samplers[i].removeprefix('--')
        value = samplers[i + 1] if i + 1 < len(samplers) else ''
        parts.append(f'{flag} {value}')
    return ' | '.join(parts)


def config_lines(config: ResolvedConfig, *, caps: HostCaps) -> list[str]:
    """The human-readable configuration lines that the id is hashed over.

    The first SHELL_LINES are the shell's, unchanged; the rest were appended,
    never inserted, so the parser and older text read the same way.

    `caps` are the host's power caps (power_cap.host_caps()); only a cap in
    force adds a line, the GPU's before the CPU's.

    These are stored verbatim in benchmark_config.config_text, because that
    text is what the hash covers.
    """
    lines = [
        (
            f'arch: {config.arch} | ngl: {config.ngl} | ctx: {config.ctx} (total) | '
            f'parallel: {config.parallel} | threads: {config.threads} | '
            f'moe: {config.moe if config.moe is not None else UNSET}'
        ),
        f'override-tensors: {config.override_tensors or UNSET}',
        f'speculative: {" ".join(config.spec) if config.spec else "off"}',
        (
            f'cache: k={config.cache_k} v={config.cache_v} | fa: {config.flash_attn} | '
            f'batch: {config.batch} | ubatch: {config.ubatch}'
        ),
        f'reasoning effort: {config.reasoning_effort or UNSET}',
        f'samplers: {_format_samplers(config.samplers)}',
        f'model: {PurePosixPath(config.model_path).name}',
        # Shell-quoted, so ['--x', 'a b'] and ['--x', 'a', 'b'] differ.
        f'extra: {shlex.join(config.extra) if config.extra else UNSET}',
        f'fit: {FIT}',
    ]
    if config.pooling is not None:
        lines.append(f'embedding: pooling={config.pooling}')
    if caps.gpu_max_sm_mhz is not None:
        lines.append(f'gpu clock cap: {caps.gpu_max_sm_mhz} MHz')
    if caps.cpu_turbo_off:
        lines.append('cpu turbo: off')
    return lines


def config_id(config: ResolvedConfig, lines: list[str] | None = None) -> str:
    """The 8-character fingerprint: sha1 over the alias followed by the lines.

    Every value is newline-terminated, including the last -- the shell built
    this with `printf '%s\\n' "$alias" "${lines[@]}" | sha1sum`, which appends a
    newline after each argument. A missing trailing newline changes the digest.

    The alias is hashed but is not one of the lines: it identifies *what* is
    being served, while the lines describe how.

    Without `lines`, this is the *uncapped* id (no power cap lines).
    Anything that records or predicts a real run passes the lines it built
    with the host's caps.
    """
    lines = config_lines(config, caps=UNCAPPED) if lines is None else lines
    payload = ''.join(f'{value}\n' for value in [config.alias, *lines])
    return hashlib.sha1(payload.encode()).hexdigest()[:CONFIG_ID_LENGTH]
