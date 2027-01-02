# Local inference with llama.cpp

Local self-hosting is now being tested alongside the OpenRouter setup, using
[llama.cpp](https://github.com/ggml-org/llama.cpp)'s `llama-server`, which
exposes the same OpenAI-compatible API the app already speaks. Pointing
the app at it is a connection-settings change only (see [Migrating to local
hardware later](../../README.md#migrating-to-local-hardware-later)).

## Building llama.cpp

The Server page runs `llama-server` from `LLAMA_BIN` (default
`~/llama.cpp/build/bin`; see `serving/launcher.py`), so llama.cpp has to be
built there with CUDA. That needs the NVIDIA driver, the CUDA toolkit
(`nvcc`) and `cmake`.

The machine runs Ubuntu 26.04 LTS since 2026-12-07 (Fedora 44 from
2026-10-09, WSL2 before that), so everything below is the Ubuntu procedure.
The Fedora builds (11875 and the 10597 kept beside it) did not survive the
reinstall.

**The driver** is Ubuntu's own (`nvidia-driver-620-open`, 620.73.04 on
2026-12-08). Its `nvidia-smi` header names the newest CUDA it runs ("CUDA
UMD Version").

**The CUDA toolkit** comes from NVIDIA's own repository, for a newer version
than Ubuntu's `nvidia-cuda-toolkit` (12.4). That repository also carries
NVIDIA's driver packages, and its keyring package gives the repository a
priority of 600, above Ubuntu's archive, so an upgrade could replace
Ubuntu's driver with NVIDIA's. A pin file stops that: NVIDIA's driver
packages at -1 (never installed), everything else from it at 100 (only what
is asked for by name). Install the toolkit by its versioned name: plain
`cuda-toolkit` would later move to a newer CUDA than the driver runs, and
the `cuda` meta-package pulls in NVIDIA's driver.

```bash
sudo tee /etc/apt/preferences.d/00-nvidia-cuda-pin >/dev/null <<'EOF'
# Keep NVIDIA's CUDA repository from replacing Ubuntu's driver packages.
# Only the versioned CUDA toolkit is meant to come from it.
Package: nvidia-* libnvidia-* xserver-xorg-video-nvidia* cuda-drivers* nvidia-driver* nvidia-dkms* nvidia-kernel* linux-objects-nvidia* linux-modules-nvidia* nvidia-open*
Pin: origin developer.download.nvidia.com
Pin-Priority: -1

Package: *
Pin: origin developer.download.nvidia.com
Pin-Priority: 100
EOF
curl -fLO https://developer.download.nvidia.com/compute/cuda/repos/ubuntu2604/x86_64/cuda-keyring_1.1-1_all.deb
sudo dpkg -i cuda-keyring_1.1-1_all.deb && sudo apt-get update
apt-get -s install --no-install-recommends cuda-toolkit-13-5 | grep -E '^Inst (nvidia|libnvidia)' || echo 'no driver packages'
sudo apt-get install --no-install-recommends cuda-toolkit-13-5
```

The dry run (`-s`) is the check that the pin holds before anything is
installed. (In a Claude Code session there is no TTY for `sudo`; run them
through `pkexec`.) It installs CUDA 13.5.1 to `/usr/local/cuda-13.5`, which
is not on `PATH`. Ubuntu 26.04's GCC 15 is within what CUDA 13.5 accepts as
a host compiler (`targets/x86_64-linux/include/crt/host_config.h`); check
that header again after a GCC or CUDA upgrade.

**llama.cpp.** The installed build is 13085 (`aa16847d7`, tag `b13085`,
commit dated 2026-12-07), since 2026-12-08. The recorded serving
measurements used build 10597 (`95b8e33e1`), the first pre-screen used 11875
(`f0fb5984b`), and the thread-count sweep is older still, on 10472. The
reinstall removed 11875, and 13085 was the newest tag when it was rebuilt;
11875 already had both new architectures (`qwen4exp` since 2026-08-27,
`bailingmoe3` since 2026-08-17), so the upgrade was not needed for them. See
the 2026-12-08 entry in [the decisions log](../decisions.md).

```bash
git clone https://github.com/ggml-org/llama.cpp ~/llama.cpp && cd ~/llama.cpp
git checkout b13085
export PATH=/usr/local/cuda-13.5/bin:$PATH
cmake -B build -DGGML_CUDA=ON -DCMAKE_CUDA_ARCHITECTURES=86
cmake --build build --config Release -j "$(nproc)"
```

`86` is the RTX 3060 Laptop's compute capability (8.6). A configure that
failed (for example "CUDA Toolkit not found") leaves `build/` behind:
remove it before configuring again. Check the result with
`build/bin/llama-server --version` (build 13085, commit `aa16847d7`, GNU
15.2.0) and `build/bin/llama-server --list-devices` (`CUDA0: NVIDIA GeForce
RTX 3060 Laptop GPU`). The runtime libraries resolve from
`/usr/local/cuda`, so the backend needs no `PATH` change to run it.

No older build is kept. Reproducing a run recorded on 10597 or 11875 means
building that commit the same way into another directory (`cmake -B
build-b10597`, say) and pointing `LLAMA_BIN` at its `bin`.

**Load checks on 2026-12-08** (Ubuntu 26.04, driver 620.73.04, CUDA 13.5.1,
build 13085), each `llama-server` started by hand with exactly the argv
`build_argv()` makes from the profile (so `--cache-type-k q8_0
--cache-type-v q8_0 -b 512 --ubatch-size 512 -t 6 --jinja --parallel 1 -fit
off -fa on`, on port 8099 instead of 8090) and asked one short question at
temperature 0:

- `qwen4` (`-ngl 99 --n-cpu-moe 40 -c 65536`): healthy, 3,883 of 6,144 MiB
  in use, a correct answer after a reasoning block;
- `ling3` (`-ngl 99 -c 131072`): healthy, 5,467 of 6,144 MiB in use, a
  correct answer after a reasoning block.

Each reply's generation speed was printed too, but one 400-token reply at
an unrecorded power profile is not a measurement, so it is not quoted here.
The first measurements on Ubuntu are the power-cap calibrations of
2026-12-09 ("Power caps" below).

The 2026-10-24 Fedora load checks, from Benchmarks > Serve, for the harness
test run of [benchmarks-through-the-app](../plans/benchmarks-through-the-app.md):
`qwen25c` healthy in 2 s, fully on the GPU at 4,987 of 6,144 MiB; `qwen38`
healthy in 12 s, at 5,571 MiB with `-ngl 20`. Load checks, not
measurements, and historical with the rest of the Fedora numbers.

## Serving

Serving lives entirely in the backend now — there is no shell layer or
`~/.bashrc` helper to source any more (`scripts/shell/main.sh` and everything
under `scripts/` were deleted in Phase 2c of the migration, 2026-09-18; see the 2026-09-18 entry in
[docs/decisions.md](../decisions.md)). Start a server, stop it, and edit or pick
a profile from the app's own **Server** page at `/server` (admin
only) once `make backend` is running — see [benchmarks.md](benchmarks.md) for
what that page does.

**Switching** (#1240, [local-models-in-picker.md](../plans/local-models-in-picker.md);
the chat's model picker offers it for a local model that is not served,
through the Serve now dialog described in features.md, and the Server page
has **Switch profile** since 2026-12-30):
`GET /benchmarks/serve/switch?profile=` says what serving another profile
would stop (`current`, the running `jobs` among `tests`, `tune` and
`prescreen`, and `blocked` when a server this backend did not start holds
the port or a run row is open with no server of ours) and starts nothing.
`POST /benchmarks/serve/switch` with `{profile, stop_jobs}`, where
`stop_jobs` names the jobs the owner confirmed, refuses (409) while any
running job is not named, so a job begun after the dialog asked is never
stopped unconfirmed. Otherwise it stops each through the helpers the
backend's shutdown uses (60 s each; a Tests job's log then ends with "another
model was served, which stopped this job"), then the current
server, refuses if a job started meanwhile, and starts the profile as Start
does with an empty form, so the launch flags and `config_id` are Start's.
Tests and Tune refuse to start while a Start or a switch is under way, as
Pre-screen already did. What a switch stopped stays stopped when it then
fails: a job that does not stop in time leaves the ones stopped before it
stopped, and a start that is refused after the old server stopped says
"the previous model was stopped, but the new one did not start" before its
reason. `GET
/benchmarks/serve/check` carries `ready`, from `llama-server`'s `/health`
(503 while the model loads), since its `model` falls back to the alias
while loading. Admin only, like every serving route.

`llama-server` listens on `127.0.0.1` only. It runs with no API key, so binding
every interface would let anyone on the network use the GPU and skew the
measurements; everything in this repo reaches it on loopback. To expose it to
the LAN anyway, export `LLAMA_HOST=0.0.0.0` before `make backend`, the
counterpart of `LLLM_BACKEND_HOST` for the backend. (Until 2026-10-19 it bound
every interface.)

A served `llama-server` runs in its own session, so it **outlives the
backend**: a `--reload` restart, or Ctrl-C on `make backend`, leaves it
holding VRAM. Since 2026-12-24 the next backend takes it back: the Server
page shows it running, with the end of its log, and Stop stops it. The
backend that started it leaves a record, `DATA_DIR/serving/served.json`, with
the pid and start time of the server and of its telemetry recorder, so a pid
since reused is never taken for either. The server writes its log to a file
itself rather than through a pipe to the backend. (Checked on
2026-12-24 with a real `ling3`, which went on writing its answer while
uvicorn's reloader replaced the backend's process.)

A server that no record names (one started by hand, or by a backend before
2026-12-24) is not taken back; stop it with `pkill -f llama-server`. Until it
is stopped, Serve refuses (409) to
start another server on the same port, since the new one could not bind
and its telemetry would describe the old one. The message names whichever
check refused first: "a recorded run is already active on another
process" while the orphan's own recorder still runs (it outlives the
backend too; a run whose recorder is gone is closed as `stale` instead, at
startup and by this check), or "something is already serving on port ..." when nothing
is recording it. A backend started with
`LLLM_STOP_JOBS_ON_SHUTDOWN=true` (and a graceful-shutdown timeout, through
`LLLM_UVICORN_FLAGS`) instead stops it on exit, after stopping any tune sweep
or Tests job. The exception is a refresh: when the file named by
`LLLM_REFRESH_MARKER` exists at that moment, everything but the served model
stops, and the marker is used up. It is removed at startup too, so an old one
never counts.
GPU telemetry while a server runs is the **Live** part of the same page.

**Stopping.** `POST /benchmarks/serve/stop` refuses (409) while a test run or a
single item is using the model, unless its `stop_jobs` names `tests`; it then ends
that run first (since 2027-01-01). `GET /benchmarks/serve/check` describes the
server as it was started, in `served` (profile version, context, command, and
`used_by`), and in `ended` one that stopped without being asked to, with the end
of its log.

Serving settings are grouped into profiles rather than scattered across env
vars, stored in Postgres (`benchmark_profile`/`benchmark_profile_version`,
versioned and append-only — editing a profile inserts a new version rather
than overwriting one) and resolved by
`apps/server/local_llm/benchmarks/serving/profiles.py`. The
Server page's profile list shows them and whether their weights are on
disk; the table below is the same information, as of 2026-12-24:

| profile | arch  | model                                    | size on disk | ctx   | threads | ngl | slots | n-cpu-moe | override-tensors                         |
| ------- | ----- | ---------------------------------------- | -----------: | ----- | ------: | --: | ----: | --------: | ---------------------------------------- |
| qwen4   | MoE   | `Qwen4-35B-A3B-UD-Q4_K_XL-00001-of-00002.gguf` (+ `00002`) | 33.75 GiB | 175000 | 6 | 99 | 1 | 40 | n/a |
| ling3   | MoE   | `Ling-3.0-tiny-Q4_K_M.gguf`              |     4.49 GiB | 131072 |      6 |  99 |     1 |       n/a | n/a                                      |

Both models' weights are on disk (since 2026-12-08).

`qwen4` (`unsloth/Qwen4-35B-A3B-GGUF`, `UD-Q4_K_XL`, 33.75 GiB in two split
files, alias `qwen4-35b-a3b`) and `ling3` (`inclusionAI/Ling-3.0-tiny-GGUF`,
`Q4_K_M`, 4.49 GiB, alias `ling-3.0-tiny`) were added on 2026-12-08 by
migration `7a9807e21ba6`, both thinking models. What has been measured is
under "Preflight sweeps". `qwen4` is the default profile.

- `qwen4` is a sparse MoE far larger than the card: 256 experts, 8 per
  token, over 40 layers plus an MTP block (`blk.40.nextn.*`). It starts at
  `--n-cpu-moe 40`, every main layer's experts in system RAM, which left
  about 2.2 GiB of VRAM free at the first version's 65536 context. The
  owner has since raised the context to 175000 (version 5), where 36 does not
  fit; its Pre-screen grid walks 40 down to 36. Attention is hybrid (full attention on every fourth layer, 2 KV heads of 256), so
  the `q8_0` KV cache is about 12 KiB/token, ~0.75 GiB at 65536 of the
  model's 1,048,576. llama-server ignores the MTP block unless asked to
  draft from it, and nothing here has tried `--spec-type draft-mtp` on it
  yet; its Tune grid (since 2026-12-09) offers draft depths 2 and 3 beside
  off, with the same `--n-cpu-moe` walk, cache types and 32768 or 65536
  context.
- `ling3`'s weights fit in VRAM outright, experts included: `-ngl 99` with no `--n-cpu-moe`. Only 6 of its
  24 layers have attention with a KV cache, and that cache is compressed
  (multi-head latent attention, `kv_lora_rank` 512), so the model's full
  131072 context loaded with 677 MiB of VRAM still free. Its Pre-screen grid
  sweeps batch sizes and threads. The profile (version 5) serves with
  `-b 512 -ub 512 -t 6` and `--spec-type ngram-mod`.
  The file has no MTP block (no `nextn` tensors or `nextn_predict_layers`
  key), so `draft-mtp` cannot run on it, and there is no draft model for it.
  N-gram speculation needs neither: by hand on 2026-12-09 (build 13085, the
  profile's flags, temperature 0) `--spec-type ngram-mod` took generation
  from 196 to 380 tokens/s on a prompt that copies 80 lines of code back
  with one rename (1,767 of 2,240 drafted tokens accepted), and from 200 to
  193 on a short probability question (none accepted). That is one prompt
  each, not a measurement. Its Tune grid (since 2026-12-09) tries
  `ngram-mod`, `ngram-simple` and off, with batch sizes, threads and cache
  types, at the full context.
  Its tool calls (GLM-style `<tool_call>` markup from the GGUF's "Bailing
  V3" template) parse into structured `tool_calls` on build 13085 (the
  profile's flags; hardware and flags are in the record below), but
  `tool_choice: "required"` does not force one: the reply runs to its
  token limit as plain text. How it behaves with attached files and tools
  in the app is in
  [../../experiments/ling3-files-and-tools/report.md](../../experiments/ling3-files-and-tools/report.md).

Neither sets samplers or a reasoning effort, so each GGUF's own chat
template and llama-server's defaults apply.

The next two paragraphs use the retired `qwen38` as their example.

`qwen38`'s `-ngl 20` was never tuned past its pre-screen;
`--n-cpu-moe` is MoE-only and the resolver refuses to pass it to a dense
model. `qwen38` also pins two tensor groups to the GPU with `-ot` regardless
of `-ngl` — the output projection and the final block (the model has 65
blocks, `blk.0` to `blk.64`), both touched on every token. The sweep below
passes the same `-ot`, so its VRAM headroom matches what the Server page will
see; override a served run's tensor pinning with the `ot` field. The server's
own startup log (streamed live on the Server page) still names the actual
`n_layer` split it chose, worth checking before treating an `-ngl` as tuned —
but only for a dense profile that is partially offloaded: at `-ngl 99` there
is no layer count being chosen.

It additionally runs speculative decoding off the model's own multi-token
prediction head (`--spec-type draft-mtp --spec-draft-n-max 2`), so
no separate draft model is needed: the weights carry
`qwen35.nextn_predict_layers = 1` and `blk.64.nextn.*` tensors, and `-ot`
already keeps that block on the GPU. A draft depth of 2 is deliberately
conservative — rejected drafts cost real compute on a model this CPU-bound.
The Benchmarks section's Tests page reports `draft_n` and `draft_n_accepted`
in its timings, which is the acceptance rate to judge it by. The Serve
page's `spec` override field turns it off for an A/B (empty replaces the
profile's flags with none) or replaces them with a different set entirely —
the same three-valued behavior `LLAMA_SPEC` had in the shell (unset keeps the
profile's flags, empty/`off` turns them off, anything else replaces them),
now a typed field instead of an environment variable. A stored profile
version's `spec` holds arguments only: speculation is off when it is empty,
and a literal `off` there is refused when the version is saved, since it would
reach `llama-server` as a bare argument (in any case: `OFF` too). Both an
override's `spec` and a stored version's hold only speculative-decoding options
(since 2026-11-20): every token that starts with `-` and is not a number must be
one of llama.cpp's speculative options (`--spec-*`, `--draft*`,
`-md`, `-ngld`, ...; the list is `SPEC_OPTIONS` in `serving/profiles.py`, read
from build 11875's `common/arg.cpp` and not yet re-read from 13085's), and the first token must be one. The launcher passes
`spec` after its own `--host` and `--port`, and the last of a repeated option
wins, so without this a Serve link's `spec=--host 0.0.0.0` would have served on
every interface. `--spec-draft-hf` is left out because it downloads a model.
An override that breaks the rule is a 422 from the Server page's preview and start, naming
the flag; a version that breaks it is refused on save, so versions stored
before the rule are unaffected and still serve as they did. Other flags belong
in a version's extra arguments.

#### Embedding profiles

Since 2027-01-01 a profile has a kind, `chat` or `embedding`, fixed when it is created.
An embedding profile turns text into vectors for document search. It has a `pooling` (`last`, `mean` or
`cls`), is never the default, and is offered by none of Tests, Tune, Pre-screen and the Server page's chat model. Two are seeded, for the same
model in two number formats:

| Profile | File | Size |
|---|---|---|
| `qwen3-embed-f16` | `Qwen3-Embedding-0.6B-f16.gguf` | 1.12 GiB |
| `qwen3-embed-q8` | `Qwen3-Embedding-0.6B-Q8_0.gguf` | 0.60 GiB |

Both run on the CPU alone (`-ngl 0 --device none`, so they take no GPU memory from the chat
model), at an 8192 context with 6 threads, batches of 512 and an f16 KV cache, with
`--embedding --pooling last` and without `--jinja`. Any embedding profile is held to that: saving one
with a `-ngl` other than 0, or with a host, port or GPU option in its extra arguments, is refused. Their fingerprint has one more line, for the pooling;
chat profiles' ids are unchanged.

`routers/benchmarks/embedder.py` serves one at a time beside the chat model, always on `127.0.0.1` and
`LLLM_EMBED_PORT` (8092). It is started and stopped from the Server page, through
`/benchmarks/embedder/start`, `/stop` and
`/status`, for admins. It records no run and no telemetry. Like the chat model it outlives the
backend, the next one takes it back (`DATA_DIR/serving/embedder.json`), and a shutdown with
`LLLM_STOP_JOBS_ON_SHUTDOWN` stops it. It does not start during a Tests, Tune, pre-screen or retrieval
job, and none of them starts while it is being started or stopped. So far only the Retrieval benchmark embeds with it
([benchmarks.md](benchmarks.md#a-served-embedding-model)); chats do not.

**How close the vectors are**, checked 2027-01-01 on the laptop's CPU, llama.cpp build 13085, with
the flags above: 13 texts, one of them 1,403 tokens long, against the model loaded by
the app in float32. The token ids were the same for all 13. Cosine similarity was 1.0 for f16; for Q8_0 it averaged
0.9991 and was lowest, 0.9965, on the long text. f16 with the launcher's usual `q8_0` KV cache fell
to 0.9984, which is why these profiles use an f16 cache.

#### Retired profiles

The owner retired four profiles on 2026-12-24, leaving `qwen4` and `ling3`.
They are archived, not deleted: the pickers no longer offer them, their
recorded runs stay, and **Manage profiles** on the Server page can restore one.
Their grids stay in `data/prescreen/` and `data/tuning/` for that.

| profile | arch | model | size | ctx | flags | weights here on 2026-12-24 |
|---|---|---|---:|---|---|---|
| `qwen38` | dense | `Qwen3.8-27B-UD-Q3_K_XL.gguf` | 12.24 GiB | 16384 | `-ngl 20 -t 12`, the `-ot` pins and MTP drafting described above | deleted that day |
| `qwen25c` | dense | `Qwen2.5-Coder-7B-Instruct-Q4_K_M.gguf` | 4.36 GiB | 16384 | `-ngl 99 -t 6` | deleted that day |
| `qwen36` | MoE | `Qwen3.6-35B-A3B-UD-Q4_K_XL.gguf` | 20.81 GiB | 65536 | `-ngl 99 --n-cpu-moe 34 -t 6` | gone |
| `qwen3c` | MoE | `Qwen3-Coder-30B-A3B-Instruct-Q4_1.gguf` | 17.87 GiB | 65536 | `-ngl 99 --n-cpu-moe 34 -t 6`, copied from `qwen36`, never measured | gone |

A new database still starts with all six and `qwen38` as the default, because
the migrations that added them are append-only. There, make `qwen4` the
default first (the default cannot be archived), then archive the four.

Every profile serves with `--parallel 1` (one server slot), overridable with
the Server page's `parallel` field. This is passed unconditionally and independently of the
speculative flags, because omitting `--parallel` is *not* the same as passing
1: `llama-server` defaults it to `-1` (auto), and auto means **4 slots with
`kv_unified = true`** (build 10597, `common/arg.cpp:1400` and
`tools/server/server.cpp:152-155`). `-c` is the total context, which
non-unified slots divide between them, so the slot count changes the attention
and KV-cache configuration whether or not it changes capacity. Until
2026-08-23 `--parallel 1` was bundled into `qwen38`'s speculative flags, so
every `LLAMA_SPEC=off` baseline silently ran 4 unified slots — measured at
15.63 t/s prompt processing against 26.38 t/s at one slot. Any comparison
recorded before that date between a speculative run and a non-speculative one
is invalid, in the direction that flatters speculation. Passing `--parallel`
inside the `spec` override is refused for the same reason; use the
`parallel` field.

Every profile is also served with `-fit off` (since 2026-10-19, #127).
llama.cpp can rewrite the GPU offload at startup to fit the free memory; today
it backs off whenever `-ngl`, `--n-cpu-moe` or `-ot` is set, which every
profile does, but that leaves a profile's offload one llama.cpp change, or one
profile without `-ngl`, away from being rewritten without the fingerprint
noticing, and it costs a memory-measurement pass at every start. The reasoning
is in [docs/plans/benchmark-upgrade.md](../plans/benchmark-upgrade.md) (D10).
`fit: off` is one of the fingerprinted lines, and a profile's own `-fit` (in
`extra` or a `spec` override) is refused, as `--parallel` is. The flag is
`-fit`/`--fit [on|off]` in llama.cpp's `common/arg.cpp` at build `95b8e33e1`
(10597), checked in its source on 2026-10-19; no build is on this machine yet,
so it has not been run here. A build older than the flag would refuse to start
with an unknown-argument error in the server log.

What the old shell functions became, now that `scripts/` is gone (Phase 2c,
2026-09-18):

| shell command | now |
| --- | --- |
| `lllm-serve [profile]` | Server page, `/server` — pick a profile, set overrides (`ngl`, `ctx`, `threads`, `parallel`, `ot`, `reasoning`, `spec`), start. Overrides are range-checked in the page and by the server (`ngl` ≥ 0; `ctx`, `threads`, `parallel` ≥ 1; anything else is a 422; a `spec` holding anything but speculative-decoding options is a 422 too). While stopped, the page shows a launch preview: the exact `llama-server` command and the `config_id` the run would be recorded under, from `GET /benchmarks/serve/preview` (the same resolution Start uses, `build_argv` and `serving/fingerprint.py`; read-only, starts nothing). Server log streams live in the page. `--metrics` and `-lv 4` are still always passed underneath, for the same reasons as before (server-wide token totals; the load-info block), and are still excluded from the config fingerprint |
| `lllm-fetch [profile]` | no UI: `serving/weights.py`'s `FetchProcess` exists but no route mounts it, so it is the `hf` CLI by hand, see [model-downloads.md](model-downloads.md) |
| `lllm-sweep-threads`, `lllm-sweep-ngl` | deleted outright; since 2026-10-28 the Pre-screen page, `/benchmarks/prescreen`, runs llama-bench over a profile's grid (see "Preflight sweeps" below, which keeps the raw invocations as a fallback) |
| `lllm-check` | the Server page shows whether a server is running directly, no separate check |
| `lllm-vram` | Server page, Live — polled GPU telemetry, free VRAM called out |
| `lllm-profiles`, `lllm-profile-json`, `lllm-profile-names` | the Server page's profile list (full CRUD: list, create, clone, edit as a new version, archive, set default) |

Profile CRUD replaces `scripts/shell/main.sh` as the single source of truth
for serving configuration with the `benchmark_profile`/
`benchmark_profile_version` tables in Postgres, resolved through
`serving/profiles.py`; a profile's `name` is immutable once created (its
`display_name` isn't), so tuning search spaces named after it never orphan.

### Preflight sweeps

The **Pre-screen page** (`/benchmarks/prescreen`, since 2026-10-28) is how
these are run now. It runs `llama-bench`, found beside `llama-server` in
`LLAMA_BIN`, over a profile's grid in
`apps/server/local_llm/benchmarks/data/prescreen/` as an Optuna study:

- one llama-bench process per point, with the profile's other flags;
- out-of-memory points recorded as such, pruning every point that needs
  more VRAM;
- the leaders re-measured, and load-checked in `llama-server` at the
  profile's own context.

Every number is stored with its model file, build, GPU, driver and flags.
How it works, and what it does not measure, is in
[benchmarks.md](benchmarks.md#the-pre-screen).

**First pre-screen, 2026-11-20: `qwen38`.** The owner ran it from Benchmarks >
Pre-screen (sweep `1795220306-7a23ae`):
- Configuration: `data/prescreen/qwen38.toml` as a grid with a budget of 40
  points, objective `tg`, `-p 512 -n 128 -r 5`, a 900 s point timeout and 3
  load checks.
- Machine: NVIDIA GeForce RTX 3060 Laptop (6,144 MiB, driver 615.71.09),
  i9-12900H, 64 GB RAM, Fedora 44 (kernel 7.2.8), llama.cpp build 11875
  (`f0fb5984b`).
- Model and fixed flags: `Qwen3.8-27B-UD-Q3_K_XL.gguf`, with `-ctk q8_0 -ctv q8_0
  -fa on -ot output\.weight=CUDA0;blk\.64\..*=CUDA0`.

It took about 3 h 10 min, and all 43 llama-bench points finished (40 searched,
3 re-measured).
- **Generation:** 1.87 to 3.09 tokens/s across the grid, and 2.6 to 3.1 for the
  leaders, which is within the noise of one another.
- **Prompt processing:** 190 to 337 tokens/s.
- **Load checks:** the profile's own settings (`-ngl 20 -t 12 -b 512 -ub 512`;
  3.09, then 2.60 when re-measured; 5,191 MiB peak) loaded at the profile's
  context with 559 MiB free. Both `-ngl 24` leaders (2.90/2.82 and 2.82; 5,845
  MiB peak) failed to create the context (`oom_at_ctx`).

So nothing the grid offers beat the profile, which was left unchanged (and
retired on 2026-12-24). These
are raw llama-bench numbers at a test-sized context, not comparable with served
runs.

**Pre-screens on Ubuntu, December 2026.** The same machine under Ubuntu 26.04,
at the settings it is used with:
- Machine: NVIDIA GeForce RTX 3060 Laptop (6,144 MiB, driver 620.73.04,
  held to a 1575 MHz SM clock), i9-12900H with turbo off, 64 GB RAM, kernel
  7.0.0-48, llama.cpp build 13085 (`aa16847d7`).
- Configuration: each profile's file in `data/prescreen/`, objective `tg`,
  `-p 512 -n 128 -r 5`, 3 load checks at the profile's own context.
  Everything the grid does not vary is the profile's. Contexts: `qwen25c`
  16384, `ling3` 131072, `qwen4` 175000.

In tokens/s; two numbers are two measurements of the same point:

| Profile | Sweep | Settings | Prompt | Generation | At the profile's context |
|---|---|---|---|---|---|
| `qwen25c` (`Qwen2.5-Coder-7B-Instruct-Q4_K_M.gguf`) | `1798142005-15a58e`, 2026-12-24, 29 points, 6.5 min | its own, `-b 512 -ub 512 -t 6` | 2,154 / 2,150 | 63.1 / 61.9 | loads, 1,163 MiB free |
| `ling3` (`Ling-3.0-tiny-Q4_K_M.gguf`) | `1796926106-913f73`, 2026-12-10, 29 points, 3 min | its own then, `-b 1024 -ub 256 -t 4` | 3,916 | 186.9 | not checked in the sweep |
| | | `-b 512 -ub 256 -t 6`, its own until 2026-12-24 | 3,926 / 3,908 | 190.8 / 190.8 | loads, 775 MiB free |
| | | `-b 512 -ub 512 -t 6` | 4,843 | 190.7 | loads, 677 MiB free |
| | | `-b 1024 -ub 1024 -t 4` | 4,845 | 190.7 | loads, 481 MiB free |
| `qwen4` (`Qwen4-35B-A3B-UD-Q4_K_XL-00001-of-00002.gguf`) | `1798142413-92fecc`, 2026-12-24, 43 points, 27.5 min | its own, `--n-cpu-moe 40 -b 512 -ub 512 -t 6` | 302 | 26.8 | not checked in the sweep |
| | | `--n-cpu-moe 39`, the rest its own | 313 | 28.7 | not checked |
| | | `--n-cpu-moe 36 -b 1024`, the rest its own | 333 / 331 | 29.5 / 29.0 | out of memory |

- **`qwen25c`:** nothing beats its own settings. Generation is 61.8 to 63.1
  across the whole grid, within the spread of one setting measured twice.
  The profile was retired the same day. Tests and builds ran on the laptop during this sweep.
- **`ling3`:** generation hardly moves (186.9 to 190.8), but a micro-batch of
  512 or more reads a prompt about 24% faster than the 256 the profile then had. Served
  by hand on 2026-12-24 with the profile's flags, `-ub 512` against `-ub 256`
  read a 2,341-token prompt at 4,214 and 4,226 against 3,567 and 3,559
  tokens/s (18% faster), and a 14,862-token one at 3,310 and 3,309 against
  2,984 and 2,983 (11%), for about 100 MiB more VRAM (5,489 against 5,387 MiB
  used). Each number is the median of 4 requests to one server start, in the
  order 256, 512, 512, 256. The owner chose 512 the same day (version 5).
- **`qwen4`:** all three leaders kept 36 layers' experts in system RAM, and
  all three ran out of memory at the 175000 context. 37 to 39 generated 25.8
  to 28.9 against 26.8 for the profile's own settings, all of them measured
  once and none load-checked. The same `--n-cpu-moe 39` gave 28.7 with
  `-b 512` and 27.0 with `-b 1024`, so the gain is no larger than the noise.

The pre-screen is a feasibility and throughput filter, not a source of
comparable measurements: it measures the model at a test-sized context,
with no server. Choosing between the configurations that survive it is
Tune's paired search, or a Tests run of each.

The raw `llama-bench` invocations still work as a fallback, with the
shell tooling's old default paths (`~/llama.cpp/build/bin`, `~/models/`);
substitute your own.

Thread sweep, any profile:

```bash
~/llama.cpp/build/bin/llama-bench -m <model path> -t 4,6,8,10 -ngl <ngl> \
  [--n-cpu-moe <moe>] -o md
```

GPU-layer sweep, dense profiles (none in use since 2026-12-24):

- **One process per value, on purpose.** llama-bench gives up on every
  remaining value after a failed load. It also retained GPU allocations
  across model reloads on WSL2 (not rechecked on native Linux).
- **Pass `-ot` through,** so the headroom matches what the Server page will
  see.
- **Change `-ot`'s separator.** llama-bench separates overrides with `;`,
  where llama-server uses `,`, and reads a `,` as the start of another value
  to sweep. `qwen38`'s `output\.weight=CUDA0,blk\.64\..*=CUDA0` is
  therefore `output\.weight=CUDA0;blk\.64\..*=CUDA0` here. Passed verbatim,
  as this guide said until 2026-10-28, it runs two tests with one pin each.

```bash
for v in 12 16 20 24; do
  ~/llama.cpp/build/bin/llama-bench -m <model path> -ngl "$v" \
    [-ot '<override-tensors, ; between them>'] -t <threads> -p 512 -n 128 -o md
  sleep 3
done
```

MoE profiles larger than the card (`qwen4`) sweep `--n-cpu-moe` instead, at `-ngl 99`:

```bash
~/llama.cpp/build/bin/llama-bench -m <model path> -ngl 99 \
  --n-cpu-moe 37,38,39,40 -o md
```

## Power caps

Since 2026-12-09 the host caps the GPU at about 100 W and keeps CPU turbo
off, for every model and every way of serving one (Serve, Tune, Pre-screen,
a hand-started `llama-server`). A systemd unit applies both caps at boot and
after every resume (`infra/power-cap/`, whose README has install, check,
change and remove; the resume path is untested so far). The app records
them with every run and fingerprints them (`serving/power_cap.py`;
telemetry.md, "What identifies a configuration"), so capped and uncapped
runs never share a `config_id`.
Every recorded number from before 2026-12-09 was taken uncapped.

**The GPU cap is a clock ceiling, not a wattage limit.** This RTX 3060 Laptop
GPU refuses `nvidia-smi -pl` ("not supported in current scope": the laptop's
`nvidia-powerd` Dynamic Boost owns the budget, which moves between 80 W and
140 W). `nvidia-smi -lgc 210,<max>` works, and a lock sets no throttle bit
(the mask reads `0x0`), so Tune's cooldown check is unaffected. The ceiling
was calibrated under the heaviest load any profile produces: prompt
processing on `ling3`, which is entirely on the GPU.

Calibration, 2026-12-09:
- **Host:** RTX 3060 Laptop (6 GB), i9-12900H, Ubuntu 26.04, driver
  620.73.04, llama.cpp build 13085 (`aa16847d7`).
- **Load:** `llama-bench -m Ling-3.0-tiny-Q4_K_M.gguf -ngl 99 -fa 1 -p 2048
  -n 0` in a loop.
- **Sampling:** 1 s samples while the GPU was over 50% busy.
- **Order:** the 2100-1500 MHz rows were one descending pass of 45 s
  steps; the 1625-1575 MHz rows a later pass of 75 s steps.

| SM clock ceiling | Peak draw | Mean draw | GPU temp max | Prompt t/s |
|---|---|---|---|---|
| none (2100) | 136.0 W | 125.8 W | 87 °C (thermal slowdown) | ~5080 |
| 1800 MHz | 130.0 W | 117.6 W | 87 °C | ~4965 |
| 1650 MHz | 107.1 W | 102.0 W | 84 °C | ~4735 |
| 1625 MHz | 98.9 W | 93.8 W | 77 °C | ~4725 |
| 1600 MHz | 97.2 W | 93.4 W | 77 °C | ~4680 |
| **1575 MHz** | 94.3 W | 91.3 W | 76 °C | ~4635 |
| 1500 MHz | 88.2 W | 84.2 W | 80 °C | ~4425 |

Draw at a fixed clock rises with temperature: 1650 MHz drew 107 W at 84 °C.
1575 MHz keeps about 5 W of margin, at about 9% below uncapped prompt
processing. A 40 s check after installing (same load, same build) peaked at
88.4 W with the SM clock never above 1575 MHz.

**CPU turbo off.** With the GPU capped and cool, `llama-server`'s main thread
still held one core at 100% and 4.9 GHz while serving `ling3`: `perf` put
81% of its time in `libcuda` and most of the rest in `[vdso]` clock reads, a
busy-wait on the GPU. That is the CUDA runtime's default on this card
(llama.cpp forces spin scheduling only on compute capability 12.1). The
package ran at 85-97 °C.

CPU measurements, 2026-12-09:
- **Host:** same hardware, driver and build as above, GPU cap on.
- **Serving:** each profile's own flags, hand-started on port 8095 with no
  telemetry: `ling3` with `-ngl 99 -c 131072 -t 6 --cache-type-k q8_0
  --cache-type-v q8_0 -b 512 --ubatch-size 512 -fa on`, `qwen4` with the
  same plus `-c 65536 --n-cpu-moe 40`, both `--parallel 1 -fit off`, models
  `Ling-3.0-tiny-Q4_K_M.gguf` and `Qwen4-35B-A3B-UD-Q4_K_XL` (split).
- **Load:** continuous 400-token completions at temperature 0, 150 s per
  setting.
- **Figures:** from each window's last 90 s. CPU power is RAPL package
  energy, and fans are both fans' rpm added together.
- **Noise:** `qwen4` served only 6-7 requests per window, so a few percent
  there is noise.

| Model | Setting | CPU package | Fans | CPU power | Generation |
|---|---|---|---|---|---|
| ling3 | turbo on | 93 °C (max 97) | 10700 rpm | 28.2 W | 181.2 t/s |
| ling3 | **turbo off** | 61 °C (max 64) | 7600 rpm | 9.4 W | 175.3 t/s |
| ling3 | 3.5 GHz ceiling | 79 °C (max 89) | 7600 rpm | 13.8 W | 179.1 t/s |
| ling3 | RAPL 35/45 W | 93 °C (max 100) | 10700 rpm | 25.5 W | 181.6 t/s |
| qwen4 | turbo on | 85 °C (max 97) | 10200 rpm | 42.5 W | 30.8 t/s |
| qwen4 | **turbo off** | 63 °C (max 66) | 7600 rpm | 19.1 W | 26.0 t/s |
| qwen4 | 3.5 GHz ceiling | 86 °C (max 96) | 8060 rpm | 36.8 W | 30.2 t/s |
| qwen4 | RAPL 35/45 W | 85 °C (max 99) | 10600 rpm | 40.8 W | 30.0 t/s |

Turbo off was the only setting that cooled both models, at 3% generation
speed on `ling3` and 16% on `qwen4`, whose CPU-resident experts need the
clock. RAPL limits did nothing: `qwen4` drew 40.8 W under a 35 W limit, and
the firmware rewrote the long-term limit by itself (103.5 W, later 115 W).

## Hardware and model

- GPU: NVIDIA GeForce RTX 3060 Laptop, 6 GB VRAM (compute capability 8.6),
  capped at a 1575 MHz SM clock (~100 W) with CPU turbo off since
  2026-12-09 ("Power caps" above).
- Host: 20 threads and 62 GiB RAM, on Ubuntu 26.04 since 2026-12-07 (native
  Fedora 44 from 2026-10-09, WSL2 before that). **Only "Power caps"
  (2026-12-09), the pre-screens of December 2026 and the micro-batch comparison
  beside them were measured on Ubuntu**:
  the older serving numbers were taken under WSL2, the first pre-screen
  (2026-11-20) under Fedora. Same hardware, but a different
  kernel, driver stack and memory path (which matters most for the
  CPU-resident MoE experts). Treat the numbers as historical until they are
  re-measured.
- Model of the older serving numbers (`qwen36`, since retired):
  `Qwen3.6-35B-A3B-UD-Q4_K_XL.gguf` : 34.66 B total parameters, ~3 B
  active per token (MoE), 20.81 GiB on disk. Its weights were far larger than
  6 GB of VRAM, so all layers were offloaded (`-ngl 99`) but the MoE expert
  tensors of 34 layers were kept in system RAM (`--n-cpu-moe 34`). The KV
  cache was quantized to `q8_0` with flash attention enabled to fit a 64K
  context.

## Verifying the server

```bash
curl -s -X POST http://localhost:8090/v1/chat/completions \
  -H "Content-Type: application/json" \
  -d '{"model":"qwen4-35b-a3b","messages":[{"role":"user","content":"Count from 1 to 30, one number per line."}],"max_tokens":600}'
```

(`ling-3.0-tiny` when `ling3` is served.) This returns a normal
`chat.completion` object; note that both are thinking models, so the chain of thought arrives in a separate
`reasoning_content` field alongside `content`. On the run used for these
notes (the retired `qwen36`, historical), 480 completion tokens (most of them reasoning) took ~92 s, i.e. ~5.2
tokens/s end to end, with a 24-token prompt taking ~1.3 s to prefill.

The Playground's Completions tab calls the backend's `POST /openai/completions`,
which forwards to the connection's OpenAI-compatible `/v1/completions`
(llama-server has one; OpenRouter's is unverified). Responses-API and Azure
connections are refused with a 400, as is a model on no OpenAI-compatible
connection; the tab lists only models on one.

Chat compaction reads the served context window from llama-server's
`GET /props` (`default_generation_settings.n_ctx`) on the model's connection,
with the connection's key, and keeps its threshold below that window less
the answer's room (docs/guides/features.md, "A long reply compacts its own
steps"; since 2026-12-11). So the threshold follows whichever profile is
served, at the context its launch gave it. A window is trusted for a
minute; a llama-server that is down or still loading is asked again after
15 s. The chat's context meter reads the same window; its measured size
is the prompt size the response reports, `prompt_tokens` when present,
else `prompt_n` plus `cache_n`. Whether llama-server's `prompt_tokens`
counts cached tokens is unchecked (docs/guides/features.md, "The context
meter"; since 2026-12-12).

The same `/props` answer holds the reasoning-effort levels of the served
model (`chat_template_caps.reasoning_effort_levels`), which the chat's
effort menu offers (docs/guides/features.md, "Reasoning effort"; since
2026-12-24). A request's `reasoning_effort` overrides the default a profile
launches with, without a reload and without a new `config_id`. `none` turns
thinking off where the template reads `enable_thinking`, or treats `none` as
a level of its own: seen on build 13085, `ling3` (`-ngl 99 -c 16384`) then answers with no reasoning, while
gpt-oss-20b, whose template only writes the level into its prompt, still
reasons, so the menu offers it no Off.

The same `/props` answer says whether the server takes images
(`modalities.vision`). The launcher passes no `--mmproj`, so a served
model reports `vision: false` unless a profile's extra arguments add a
projector. `qwen4` did on 2026-12-12 (Ubuntu 26.04, RTX 3060 Laptop,
llama.cpp build 13085, its profile's flags at `-c 131072`), and a request
holding an image was refused with "image input is not supported". Since
2026-12-12 the backend replaces such images with a note before the request
is sent (docs/guides/features.md, "A model that cannot take images gets a
note instead"). The answer is cached with the window, so after a restart
with a projector, images reach the model within a minute.

## Measurement: qwen38 with MTP speculative decoding

> **Prompt source changed 2026-08-30; these numbers still stand.** The runs
> below were measured on `prompts/humaneval0-4.txt`, hand-typed files that
> collapsed the two blank lines the canonical HumanEval stub carries between its
> import and its `def`. The test harness now renders prompts from the dataset
> itself, so each of these five prompts is two bytes longer than the string that
> was measured. Checked against the server's `/tokenize` on 2026-08-30 rather
> than assumed: all five tokenize to **the same length as before** (135, 127,
> 96, 130, 129 content tokens) and differ in exactly **one token id** each — the
> newline run absorbs the added blank lines. Same token count, same prefill
> work, so these figures remain comparable to runs made after the change.
> `humaneval0`-`humaneval4` here are `HumanEval/0`-`HumanEval/4` under the new
> naming. See the 2026-08-30 entry in [docs/decisions.md](../decisions.md).

One HumanEval item (`HumanEval/0`, run from the Benchmarks section's Tests
page) against the `qwen38` profile (then served by `lllm-serve`, since
deleted), build `95b8e33e1`
(10597), on the RTX 3060 Laptop (6 GB). Serving flags: `-ngl 20`,
`-ot "output\.weight=CUDA0,blk\.64\..*=CUDA0"`, `-c 16384`, `-t 12`,
`--cache-type-k/v q8_0`, `-fa on`, `-b 512 --ubatch-size 512`,
`--spec-type draft-mtp --spec-draft-n-max 2 --parallel 1`, reasoning effort
`medium`, temperature 0:

| metric                | value        |
| --------------------- | -----------: |
| generation            |  2.89 t/s    |
| prompt processing     | 51.41 t/s    |
| completion tokens     |          958 |
| drafted tokens        |          690 |
| drafted tokens accepted |        613 |
| VRAM in use           | 5519/6144 MiB |

Acceptance is 88.8% and drafts cover 72% of the generated tokens, which is a
healthy rate for an MTP head. The throughput gain is nonetheless modest, and
this is **not yet a clean A/B**: the only non-speculative measurement to hand
(2.50 t/s) came from a server that also differed in `-ngl` (22) and had no
`-ot`, and it produced a shorter completion. Serving `qwen38` with the Serve
page's `spec` field empty, then running the same item again from the Tests
page, is the comparison to make — and
before 2026-08-23 it would not have been valid either, because dropping the
speculative flags also dropped `--parallel 1` and left the baseline serving 4
unified slots (fixed 2026-08-23; see the slot-count paragraph above).

Note the whole request took ~5.5 minutes: 958 tokens at ~2.9 t/s, most of them
reasoning tokens emitted before any answer text. Generation here is bound by
system-RAM bandwidth for the CPU-resident layers, which is also why drafting
helps less than its acceptance rate suggests.

**Four-prompt run, 2026-08-24T02:39:18Z**, same build and same flags as above,
one server, four cold prefills (`cache_prompt: false`), 2048-token cap,
reasoning effort `medium`, temperature 0:

| prompt      | prompt tok | prefill t/s | output tok | generation t/s | drafted | accepted | acceptance | answer  |
| ----------- | ---------: | ----------: | ---------: | -------------: | ------: | -------: | ---------: | ------- |
| humaneval1  |        136 |       42.73 |       1066 |           3.00 |     754 |      688 |      91.2% | correct |
| humaneval2  |        105 |       41.26 |        499 |           2.87 |     364 |      318 |      87.4% | correct |
| humaneval3  |        139 |       55.24 |        499 |           2.98 |     348 |      324 |      93.1% | correct |
| humaneval4  |        138 |       52.96 |        613 |           2.98 |     420 |      404 |      96.2% | correct |
| **run**     |        518 |   **47.74** |       2677 |       **2.97** |    1886 |     1734 |  **91.9%** | 4/4     |

All four solutions were correct. Generation sits in a 2.87-3.00 t/s band across
prompts, so a difference smaller than that band is noise, not a result.
**Prefill is far less stable than it looks from one prompt**: 41.26 to 55.24 t/s
across cold prompts of nearly the same length (105-139 tokens), a 34% spread
under identical flags. Peak VRAM 5521/6144 MiB, 623 MiB headroom, `fused_gdn`
enabled, `GpuIdle` and `SwPowerCap` both observed. GPU utilization averaged 13%
over the samples that saw work — the CPU-resident layers, not the GPU, are what
this configuration waits on.

## Benchmark: thread-count sweep

`llama-bench` on the configuration above (`-ngl 99 -ncmoe 34`), build
`60eeeb608` (10472):

| threads | pp512 (t/s)    | tg128 (t/s) |
| ------: | -------------: | ----------: |
|       4 |  71.75 ± 11.44 | 7.38 ± 0.50 |
|       6 |  75.82 ± 9.24  | 7.90 ± 0.69 |
|       8 |  75.99 ± 13.02 | 7.41 ± 0.43 |
|      10 |  74.85 ± 12.16 | 7.94 ± 0.56 |
|      12 |  76.32 ± 12.18 | 7.40 ± 0.58 |
|      14 |  78.27 ± 17.11 | 7.08 ± 0.45 |

Thread count barely matters here: prompt processing gains ~9% from 4 to 14
threads, and generation is flat at roughly 7.1 to 7.9 t/s with the run-to-run
spread larger than the differences between settings. Generation is bound by
system-RAM bandwidth for the CPU-resident experts, not by CPU cores. The
default of 6 threads is kept since nothing above it pays for itself.

These numbers were measured with build `60eeeb608` (10472) and are historical:
the current build is newer, and the thread sweep under [Preflight
sweeps](#preflight-sweeps) passes a profile's `-ngl` and `--n-cpu-moe`, so it
benchmarks the serving configuration rather than llama-bench's defaults. Re-measure before relying on them.
