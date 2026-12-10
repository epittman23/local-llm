# Plan: a global GPU power cap for local serving

> **Status: built 2026-12-09, GPU cap and CPU turbo off (Phase 2) in one
> pull request.** Written 2026-12-09 from the owner's answers of the same
> day (see "Decisions"). The host files moved from `infra/gpu-cap/` to
> `infra/power-cap/` when Phase 2 added the CPU cap; the sections below
> describe the GPU cap as first planned.

## What the owner asked for

Cap the GPU at 100 W for all local model serving, on every profile, with
lower throughput accepted as the cost (2026-12-09).

When this is done, every boot (and every resume from suspend) puts the cap
in place before anything is served, whatever starts the model: the Serve
page, a Tune sweep, a pre-screen, or a hand-started `llama-server`. Every
serving run and pre-screen records the cap it ran under, so Compare and
Report never mix capped and uncapped measurements.

## What exists today

- **The card will not take a wattage limit.** The RTX 3060 Laptop GPU is
  under the HP OMEN's platform power management (`nvidia-powerd`, Dynamic
  Boost): default limit 80 W, maximum 140 W, current limit moving between
  them. On 2026-12-09, `pkexec nvidia-smi -pl 100` returned "Changing power
  management limit is not supported in current scope", and nothing changed.
- **It does take a clock ceiling.** `nvidia-smi -lgc 210,<max>` succeeded at
  every value tried, and the throttle mask reads `0x0` under a lock (no
  `SwPowerCap` or thermal bit), so the Tune cooldown's `throttled()` check
  is unaffected.
- Nothing in the app sets or records GPU power state. Telemetry samples
  power draw and the SM clock every interval (`serving/gpu.py`), so a run's
  real draw is already on record.
- `config_id` covers nine lines (`serving/fingerprint.py`); none describes
  the host's GPU limits. Pre-screen sweeps record driver, VRAM, RAM and
  kernel (`prescreen/bench.py`'s `host_info()`), but no GPU limits.

### Calibration (2026-12-09)

Load: `llama-bench -m Ling-3.0-tiny-Q4_K_M.gguf -ngl 99 -fa 1 -p 2048 -n 0`
in a loop. That is prompt processing on the one fully GPU-resident thinking
model, the highest draw any profile produces. Hardware: RTX 3060 Laptop
(6 GB), Ubuntu 26.04, driver 620.73.04, llama.cpp build 13085
(`aa16847d7`). Busy samples only (utilisation > 50%), 1 s apart.

| SM clock ceiling | Peak draw | Mean draw | GPU temp max | pp t/s |
|---|---|---|---|---|
| none (2100) | 136.0 W | 125.8 W | 87 °C (thermal slowdown) | ~5080 |
| 1800 MHz | 130.0 W | 117.6 W | 87 °C | ~4965 |
| 1650 MHz | 107.1 W | 102.0 W | 84 °C | ~4735 |
| 1625 MHz | 98.9 W | 93.8 W | 77 °C | ~4725 |
| 1600 MHz | 97.2 W | 93.4 W | 77 °C | ~4680 |
| 1575 MHz | 94.3 W | 91.3 W | 76 °C | ~4635 |
| 1500 MHz | 88.2 W | 84.2 W | 80 °C | ~4425 |

Draw at a fixed clock rises with temperature: 1650 MHz drew 107 W at 84 °C.
1575 MHz leaves about 5 W of margin for a hotter card or room, at about 9%
below uncapped prompt processing. Generation on the MoE profiles is bound
by CPU and system RAM and draws far less, so it should lose less.

## Design

### Host side: a boot-time systemd unit

New files under `infra/power-cap/`:

- `gpu-cap.conf`, installed to `/etc/lllm/gpu-cap.conf`. It holds
  `MAX_SM_MHZ=1575`, the one number to change, with a comment saying it
  was calibrated for about 100 W and how to recalibrate.
- `lllm-gpu-cap`, installed to `/usr/local/sbin/`. A short script that
  enables persistence mode (`nvidia-smi -pm 1`, so the lock outlives the
  last client), locks the clock (`nvidia-smi -lgc 210,$MAX_SM_MHZ`), and
  only then writes `/run/lllm/gpu-cap` (`max_sm_mhz=1575`). On failure it
  removes that file and exits non-zero. `/run` is cleared at every boot, so
  the file records "applied this boot", never just "intended".
- `lllm-gpu-cap.service`. Oneshot with `RemainAfterExit=yes`, wanted by
  `multi-user.target` and by the sleep targets, ordered after them, so it
  re-applies after resume. Re-applying is idempotent.
- `README.md`: install, check, change the value, recalibrate, remove. All
  of it runs as root through `pkexec`, like the sandbox's host steps.

The cap is host configuration, not serving configuration. It applies to
everything on the GPU, so it lives with the host, not in a profile. It
never reaches the Windows install: a clock lock lives only in the running
Linux driver's state, and booting Windows resets the GPU.

### App side: record it, fingerprint it

- New `serving/power_cap.py`: `applied_cap() -> int | None` reads
  `/run/lllm/gpu-cap` (path overridable through `LLLM_GPU_CAP_FILE` for
  tests). None means no cap applied this boot.
- `fingerprint.config_lines(config, *, gpu_cap)`, a required keyword so no
  caller can forget it. When the cap is set, it appends a tenth line,
  `gpu clock cap: 1575 MHz`. When it is None, no line is added, so every
  uncapped configuration keeps its existing id and the golden fingerprints
  (`docs/serving-baseline/`) do not change.
- Callers: the launcher's `telemetry_argv` (Serve, Tune servers), the
  Serve preview, and `tune_schedule.config_id_of`. Each reads
  `applied_cap()` once. A Tune sweep reads it once at start and keeps it.
  Resuming a sweep under a different cap from the one it started with is
  refused, because its baseline would no longer be comparable. As built,
  the caps are compared only when a sweep resumes, not between visits:
  they change only at boot, at a resume or by hand.
- Pre-screen: `host_info()` gains `gpu_clock_cap_mhz`, stored in a new
  nullable column of `benchmark_prescreen_sweep`.
- One Alembic revision adds that column and a `benchmark_schema_note` row:
  from this revision, a run served under a GPU clock cap carries a tenth
  config line, so its id differs from the same configuration uncapped.
- Compare's flag summary (`compare.flags_of`) shows the cap, so a capped
  row is labelled as such.

### Not in scope

- No UI for changing the cap: it needs root, and the backend runs
  unprivileged. The Serve preview shows the config line, so the cap is
  visible before a Start.
- No live re-check of the lock. If someone runs `nvidia-smi -rgc` by hand,
  `/run/lllm/gpu-cap` goes stale until the next boot or resume. The
  telemetry's SM-clock samples show it, and the guide says so.

## Decisions

- 2026-12-09, owner: the stand-in for the wattage limit is a clock ceiling
  calibrated to about 100 W peak (over Dynamic Boost off, a hard 80 W, and
  over the laptop's platform power mode).
- 2026-12-09, owner: always on, applied at boot, since it does not reach
  the Windows partition.
- 2026-12-09, owner: record the cap with every run and fingerprint it, with
  a `benchmark_schema_note`.
- 2026-12-09, owner: stop the running ling3 overnight Tune sweep
  (`tune-20261209T201333Z`) for the calibration. It closed as
  `interrupted` and was uncapped, so its resume is refused by the rule above
  once the cap is in place.
- Decided here: 1575 MHz (margin for a hot card); persistence mode on (the
  dGPU drives the display, so it costs nothing); the cap line is omitted
  when unset so uncapped ids are unchanged.

## PR

One PR: the `infra/power-cap/` files, `power_cap.py`, the fingerprint change and
its callers, the Tune resume refusal, the pre-screen column and migration,
Compare's flag, tests, and docs. Then installing the unit on this machine
(one pkexec prompt, owner present) and checking that a served run records
the cap.

Tests: `power_cap.py` (absent, valid and malformed files); `config_lines`
with and without a cap (unchanged lines and id when None, the goldens still
pass); a Tune resume under a changed cap is refused; `host_info()` carries
the cap; the served, predicted and previewed ids agree on a capped host. The
migrations run in `test_schema_drift.py`.

Predicted PR-gate findings: none. No Makefile, gate file, golden or applied
migration changes.

## Risks

- **A clock ceiling is not a wattage limit.** A heavier kernel or a hotter
  room can draw more at the same clock. Telemetry records the real draw;
  if a run shows peaks over 100 W, lower `MAX_SM_MHZ`.
- **Suspend and resume.** The lock may not survive resume; the unit
  re-applies it. Checked by hand after the first suspend.
- **Old numbers.** Every recorded measurement was already historical
  (pre-Ubuntu). Capped runs get new ids and do not mix with them.

## Phase 2: a CPU cap (built 2026-12-09: CPU turbo off)

Asked for by the owner on 2026-12-09, after the GPU cap went live: with the
GPU at 68 W and 68 °C serving `ling3`, the CPU package sat at 91-97 °C with
both fans at 5100-5600 rpm, while overall CPU use was about 6%. Agreed that
afternoon: plan a CPU cap, measure it, and apply it only after the owner's
running tests finish.

### What was seen (2026-12-09, `ling3`, GPU cap on)

- `llama-server`'s main thread holds one core at 100%, at 4.88 GHz (full
  turbo), even though `ling3` is entirely on the GPU. The other threads are
  near idle. The likely cause is the host thread busy-waiting on CUDA rather
  than sleeping; not yet confirmed.
- The firmware sets RAPL limits of 103.5 W long-term, 115 W short-term and
  215 W peak, against Intel's 45 W rating for the i9-12900H. Turbo is on
  (`intel_pstate` active), and cores reach 4.9-5.0 GHz.
- The GPU cap is unlikely to be the cause: the spinning thread is the same
  capped or uncapped, and the CPU and GPU likely share heatpipes, so the GPU
  now adds less heat. Dynamic Boost handing the CPU more budget is possible
  but unconfirmed.

### Measured (2026-12-09)

Each setting ran 150 s under continuous generation (400-token
completions, temperature 0), with the GPU cap on. Figures are from the
last 90 s of each window. CPU power is RAPL package energy over that
window, and fans are both fans' rpm added together. Hardware is the
i9-12900H and RTX 3060 Laptop on Ubuntu 26.04, llama.cpp build 13085,
using the profiles' own flags on port 8095, started by hand with no
telemetry. `qwen4` has only 6-7 requests per window, so differences of a
few percent there are within noise.

| Model | Setting | CPU package | Fans | CPU power | Generation |
|---|---|---|---|---|---|
| ling3 | baseline | 93 °C (max 97) | 10700 rpm | 28.2 W | 181.2 t/s |
| ling3 | turbo off | 61 °C (max 64) | 7600 rpm | 9.4 W | 175.3 t/s |
| ling3 | 3.5 GHz ceiling | 79 °C (max 89) | 7600 rpm | 13.8 W | 179.1 t/s |
| ling3 | RAPL 35/45 W | 93 °C (max 100) | 10700 rpm | 25.5 W | 181.6 t/s |
| qwen4 | baseline | 85 °C (max 97) | 10200 rpm | 42.5 W | 30.8 t/s |
| qwen4 | turbo off | 63 °C (max 66) | 7600 rpm | 19.1 W | 26.0 t/s |
| qwen4 | 3.5 GHz ceiling | 86 °C (max 96) | 8060 rpm | 36.8 W | 30.2 t/s |
| qwen4 | RAPL 35/45 W | 85 °C (max 99) | 10600 rpm | 40.8 W | 30.0 t/s |

- **The spin is CUDA's.** `perf` on `ling3`'s main thread put 81% of its
  time in `libcuda` and 5-12% in `[vdso]` clock reads: a busy-wait on
  the GPU. llama.cpp forces spin scheduling only on compute capability
  12.1 GPUs; on this card (8.6) it is the CUDA runtime's default.
- **RAPL limits do nothing here.** `qwen4` drew 40.8 W under a 35 W
  long-term limit. The firmware also appears to rewrite PL1 by itself:
  it read 103.5 W at 16:57 and 115 W after the run.
- **Turbo off is the only setting that cools both** (by about 22-32 °C).
  It costs 3% on `ling3` and 16% on `qwen4`.
- **The 3.5 GHz ceiling** cools `ling3` (79 °C) at 1% cost, but not
  `qwen4` (86 °C), whose six expert threads are doing real work.

### Decision (2026-12-09, owner)

Turbo off, globally, over the 3.5 GHz ceiling, the llama.cpp no-spin
patch, and no CPU cap. Built into the same host unit, renamed
`lllm-power-cap` (`infra/power-cap/`, conf `/etc/lllm/power-cap.conf` with
`CPU_TURBO=off`). The app reads turbo straight from the CPU's own setting
(`intel_pstate/no_turbo`), so it records the real state, and a run with
turbo off carries the line `cpu turbo: off` after the GPU line. Migration
`e7eba052c49c` adds `cpu_turbo_off` to both sweep tables and a schema note.
A Tune resume under different caps is refused.

### Steps (as planned before the measurements)

1. **Confirm why the main thread spins** (`perf top -p <pid>` on a served
   model). If it is the CUDA wait, look for a llama.cpp or CUDA setting
   that makes the thread block instead of spin. That would remove the cause
   rather than capping it, and would be the preferred fix.
2. **Measure the candidates** once the owner's tests are done, each under
   `ling3` (GPU-bound) and `qwen36` (CPU and RAM-bound experts):
   - turbo off (`intel_pstate/no_turbo`);
   - a clock ceiling (`scaling_max_freq`, e.g. 3.5 GHz);
   - lower RAPL limits (`intel-rapl:0` long-term and short-term).

   Record package temperature, fan speed and tokens/s for each.
3. **Owner picks one** from the measurements.
4. **Build it like the GPU cap:**
   - the same boot unit and resume hook apply it;
   - `/run/lllm/` records what was applied;
   - a config line fingerprints it, and a new migration adds the schema
     note.

## Docs that move with it

`AGENTS.md` "Local inference" (the cap, the hardware note); `llama-cpp.md`
(a "GPU power cap" section with the calibration table and its
configuration); `telemetry.md` (the new config line); `benchmarks.md` if
Compare's flags are described there; `decisions.md` and
`roadmap-timeline.mmd` + ROADMAP.md (a dated entry); `MAP.md`
(`infra/power-cap/`); README.md "Running it" (the host step).
