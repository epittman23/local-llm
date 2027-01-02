# local-llm: agent and contributor guide

This is the always-loaded guide for anyone, human or agent, changing this
repository. `CLAUDE.md` is a symlink to it. It covers why the project
exists, the rules it runs by, and where the deeper documentation lives.
How to run the app is in [README.md](README.md). The backend began as a fork
of Open WebUI v0.11.3; see [NOTICE](NOTICE) for what is
derived and under which license.

## Why

A personal AI assistant built for private, unlimited use, prioritizing:

1. **Privacy**: user data and prompts should not be exposed to third parties
   beyond what is strictly necessary during the current cloud-prototyping
   phase.
2. **No usage limits**: avoid being constrained by consumer chat-app rate
   limits.
3. **Primary use cases**: math, statistics, data analysis, and coding
   assistance.

## Current phase

The assistant runs against cloud-hosted open-weight models through
OpenRouter (https://openrouter.ai), using its OpenAI-compatible API. Local
inference is under evaluation in parallel: a llama.cpp `llama-server`,
started from the app's own Server page, serves the same
OpenAI-compatible API on port 8090. It is **not** the default backing for
chat; OpenRouter stays the day-to-day path until local throughput is
acceptable. Moving chat to local inference is a change to the connection's
base URL and API key in Admin > Settings > Connections, nothing more.

## Models in use

Each model is a separate entry under Workspace > Models in the app, so
switching between them is a model-picker choice, not a code path. The exact
entries and their system prompt are in
[README.md](README.md#model-setup).

- **Coding**: `qwen/qwen-2.5-coder-32b-instruct` (OpenRouter). Code
  generation, review, and debugging.
- **Math, statistics, and reasoning**: `qwen/qwen3.6-27b` (OpenRouter).
- **Alternative reasoning model to evaluate**: currently unset. Resuming
  that evaluation would mean adding a third model entry with a distinct
  candidate model.

Local models, all evaluation only, one serving profile each. Since
2026-12-24 there are two; `qwen38`, `qwen36`, `qwen25c` and `qwen3c` are
retired: archived in the app, with their recorded runs kept
([llama-cpp.md, "Retired profiles"](docs/guides/llama-cpp.md#retired-profiles)).
Two more are of the `embedding` kind (since 2027-01-01): `qwen3-embed-f16` and
`qwen3-embed-q8`, Qwen3-Embedding-0.6B on the CPU, used only by the Retrieval benchmark.

| Profile | File | Shape | Size | Notes |
|---|---|---|---|---|
| `qwen4` | `Qwen4-35B-A3B-UD-Q4_K_XL-00001-of-00002.gguf` (two split files) | MoE, ~3 B active | 33.75 GiB | the default profile; `-ngl 99 --n-cpu-moe 40` at a 175000 context; thinking model; on disk since 2026-12-08; pre-screened at about 27 tokens/s generation and 302 prompt, with no proven better setting |
| `ling3` | `Ling-3.0-tiny-Q4_K_M.gguf` | MoE | 4.49 GiB | fully GPU-resident with its experts (`-ngl 99`) at its full 131072 context; thinking model; on disk since 2026-12-08; its tool calls parse, but it seldom makes them in the app, and attached files answer far better in full-context mode than through retrieval, so its Workspace entry attaches whole files by default, with a 131072 context window (since 2026-12-24) ([experiments/ling3-files-and-tools/report.md](experiments/ling3-files-and-tools/report.md)); pre-screened at about 191 tokens/s generation and 4,800 prompt (`-b 512 -ub 512 -t 6`, its settings since 2026-12-24) |

## Local inference

Hardware: NVIDIA GeForce RTX 3060 Laptop, 6 GB VRAM, compute capability 8.6,
on Ubuntu 26.04 LTS since 2026-12-07 (native Fedora 44 from 2026-10-09,
WSL2 before that). Measured on Ubuntu: the power-cap
calibration of 2026-12-09, the pre-screens of `ling3`, `qwen4` and the
retired `qwen25c`, and `ling3`'s served prompt speed. Everything older (the serving numbers under WSL2, the
first pre-screen under Fedora) is historical. Since 2026-12-08 the machine has Ubuntu's
NVIDIA driver 620.73.04, the CUDA 13.5 toolkit from NVIDIA's repository
(its driver packages pinned out), and llama.cpp build 13085 (`aa16847d7`,
commit dated 2026-12-07). The Fedora builds, 11875 (`f0fb5984b`) and 10597
(`95b8e33e1`, which the recorded serving runs used), did not survive the
reinstall. On 2026-12-08 `qwen4` and `ling3` loaded at their profiles'
contexts in a hand-started `llama-server` with the launcher's flags. On
2026-12-09 both were measured by hand for the power caps (below), and the
owner served `ling3` from the Serve page and ran a Tune sweep on it.

- **Profiles** are versioned rows in Postgres (`benchmark_profile`,
  `benchmark_profile_version`), resolved by
  `apps/server/local_llm/benchmarks/serving/profiles.py`. Every
  profile serves one slot (`--parallel 1`) with llama.cpp's automatic
  offload fitting off (`-fit off`, since 2026-10-19), both passed
  unconditionally. The `config_id` fingerprint covers the weights file's
  basename and a profile's `extra` arguments too (#127).
- **Pre-screening** (since 2026-10-28) runs from Benchmarks > Pre-screen
  (`/benchmarks/prescreen`, `benchmarks/prescreen/`). It runs `llama-bench`
  over `data/prescreen/<profile>.toml` as an Optuna study, one process per
  point, and load-checks the leaders in `llama-server` at the profile's
  context. Its numbers are raw llama-bench throughput, kept in
  `benchmark_prescreen_*` and never compared with served runs. Optuna's
  studies live in the `optuna` Postgres schema, and optuna-dashboard is a
  loopback process on `127.0.0.1:8091`. Results are in
  llama-cpp.md, "Preflight sweeps".
- **Serving** starts from the Server page (`/server`, Benchmarks > Serve and
  Live until 2027-01-01).
  `serving/launcher.py`'s `ServeProcess` spawns `llama-server` and the GPU
  telemetry recorder, which writes every sample, `/metrics` scrape and
  request timing into the app's own Postgres. Out-of-range overrides are a
  422, as is a `spec` override holding anything but speculative-decoding
  options (since 2026-11-20), and the read-only `GET /benchmarks/serve/preview` shows the command
  and `config_id` a Start would use (since 2026-11-16). `POST
  /benchmarks/serve/switch` (since 2026-12-19, #1240) serves another
  profile in place of the current one, stopping confirmed Tests, Tune,
  pre-screen and retrieval jobs first, with Start's flags; `/serve/check`'s `ready` says
  when its model has loaded. `POST /benchmarks/serve/stop` refuses (409) while
  a test run uses the model, unless `stop_jobs` names it (since 2027-01-01).
- **An embedding model** (since 2027-01-01) is served beside the chat model by a
  second, CPU-only `llama-server` on `127.0.0.1:8092` (`LLLM_EMBED_PORT`),
  from the Server page too (`/benchmarks/embedder`, `routers/benchmarks/embedder.py`). It is no recorded
  run, and only the Retrieval benchmark embeds with it. It outlives the backend
  and is taken back like the chat model.
- **Power caps** (since 2026-12-09): the host holds the GPU to a 1575 MHz
  SM clock ceiling, about 100 W at peak, and keeps CPU turbo off. Both are
  applied by a root systemd unit at boot and after resume
  (`infra/power-cap/`). The card refuses a wattage limit, and without turbo
  off the CPU ran at 85-97 °C from CUDA's busy-wait. Turbo off costs about
  3% generation on `ling3` and 16% on `qwen4`. `serving/power_cap.py` reads
  both caps, and each one in force adds a line to the `config_id`
  fingerprint, so capped and uncapped runs never share an id (Compare lists
  them as configurations that differ in `gpu-cap` and `cpu-turbo`).
  Re-applying the caps after a resume is untested. Calibration is in
  llama-cpp.md, "Power caps".
- **Text completion**: the Playground's Completions tab goes through the
  backend's `POST /openai/completions` to the connection's OpenAI-compatible
  `/v1/completions`. llama-server has one; OpenRouter's is unverified, so on
  the default connection Completions may not work.
- **Measuring**: the Tests page runs scored items from HumanEval+, MBPP+
  and DS-1000 (two benchmarks, Pandas/NumPy and SciPy/scikit-learn; vendored under `benchmarks/data/datasets/`, graded as EvalPlus
  grades them), from MATH-500 (vendored, answers checked for equivalence by
  Math-Verify), from MMLU's statistics and econometrics questions (vendored,
  multiple choice, since 2027-01-01), and from LiveCodeBench (fetched by increment, drawn from a
  release-date window the run gives), against whatever is being served, either straight to
  `llama-server` or, with `harness_model` (a Workspace model entry; API only
  so far), through the app's own chat pipeline with the entry's prompt and
  the builtin tools a chat offers, the web and a few others left out, as an account that owns nothing
  (`benchmarks/evaluation/harness.py`; since 2027-01-01). With `target: cloud`
  the entry's own connection answers instead, which sends the items to that
  provider and is paid for (API only so far, never run against a real provider yet).
  An answer may use the whole served context window (no `max_tokens`, since
  2026-12-10), and the run sets a time limit per item; an answer that runs
  out of either is recorded as `context_limit` or `timeout`, both failures,
  and the run goes on. Compare ranks setups (configuration, model entry,
  reasoning effort) by pass rate and passes per minute, bare and app answers,
  and local and cloud ones, apart; Report writes the statistical comparison,
  auditing the design first. Coding, data analysis, math and statistics
  (MMLU for knowledge, DS-1000's SciPy and scikit-learn problems for code)
  are covered.
  The document search is scored on its own, on SciFact, without a chat model
  (since 2027-01-01; API only so far, `benchmarks/retrieval/`).
- **Older served throughput** (historical, WSL2, llama.cpp build 10472; a
  profile since retired): `qwen36` at
  about 7-8 tokens/s generation and 72-78 tokens/s prompt processing, bound
  by system-RAM bandwidth for the CPU-resident experts. That is roughly an
  order of magnitude slower than OpenRouter, which is why local is not the
  default. The models are thinking models, so reasoning tokens dominate the
  budget on short prompts and wall-clock latency is worse than tokens/s
  suggests.

Details: [docs/guides/llama-cpp.md](docs/guides/llama-cpp.md) (building,
profiles, serving, measurements), [docs/guides/telemetry.md](docs/guides/telemetry.md)
(what is recorded and how to read it), and
[docs/guides/benchmarks.md](docs/guides/benchmarks.md) (testing, comparing,
reporting).

## Moving to self-hosted hardware

The project is expected to run on self-hosted hardware eventually (see
[docs/proposals/](docs/proposals/proposed-inference-server.md)). The cloud
models above were chosen because they are realistically self-hostable on a
single high-VRAM consumer GPU (24 GB+) at Q4 or better. When that happens,
only the connection's base URL and API key change; **do not build features
that assume a cloud-only environment.** The desktop app follows with one
setting, its server URL.

## Repository layout

[MAP.md](MAP.md) is the structural index: what lives where. In short:
`apps/server/` is the FastAPI backend (its package is
`apps/server/local_llm/`), `apps/web/` is the Astro + React +
shadcn/ui frontend, `apps/desktop/` is the Electron desktop app, `infra/` holds the Compose file for Postgres + pgvector, Redis, SearXNG and the sandbox package mirror, and
`docs/` holds the decisions log, roadmap, guides, proposals and history,
and `experiments/` holds one folder per experiment (report, scripts, output).

## Conventions

- **This repo holds the application.** All of it is owned code. The backend
  is a permanent hard fork with no upstream sync path, so it is restructured
  and edited freely, and inherited code gets the same scrutiny as new code.
- **The Makefile stays thin.** It owns process lifecycle (Postgres, the
  backend venv, the two servers) and the check targets that mirror CI job
  for job; behaviour belongs in the apps. When a CI job changes, its `make`
  target changes in the same commit.
- **Serving configuration has one source of truth**: `serving/profiles.py`,
  backed by Postgres. Model and system-prompt configuration for the
  assistant lives in the app (Admin > Settings > Connections; Workspace >
  Models), never in a repo file.
- **The one deliberate copy** is
  `apps/server/local_llm/benchmarks/data/prompts/assistant.txt`,
  which duplicates the deployed system prompt so a local configuration can be
  measured under it. It configures nothing. When the prompt changes in the
  app, copy it there in the same change, or the benchmark measures a prompt
  nobody uses. Files under `benchmarks/data/prompts/` are identified by a
  sha of their exact bytes: never reformat them incidentally.
- **Two kinds of testing.** Changes to the app are verified by the
  frontend's Vitest and Playwright suites, the backend's pytest, a boot
  smoke that starts the real backend and uses it (`make test-boot`), and
  using it in the browser; Playwright mocks the backend, so a change across
  the frontend/backend seam also needs a real run. Local serving configurations
  are verified from the Benchmarks pages. See
  [docs/guides/testing.md](docs/guides/testing.md).
- **Comments that read `d863707:apps/openwebui/...`** name the SvelteKit
  file a frontend piece was ported from (`git show d863707:<path>`). They
  are git paths; leave them as they are.

## Commands

- `make backend`: Postgres, Redis, SearXNG and the sandbox package mirror plus the backend (`uvicorn --reload` on
  `127.0.0.1:4000`), which also serves the last build of `apps/web` at `/`.
  It owns their lifecycle: up before uvicorn, down on exit, Ctrl-C
  included; services already running before it started are left up. The backend refuses to start without Redis (`REDIS_URL`), which
  holds session revocation. `make backend LLLM_BACKEND_HOST=0.0.0.0` exposes it to the LAN;
  the chat socket accepts the page's own origin, so a LAN page needs no
  `CORS_ALLOW_ORIGIN` entry. `LLLM_UVICORN_FLAGS` (default
  `--reload --reload-dir local_llm`, so files the app writes under `data/` never
  reload it) replaces uvicorn's other flags. Each stage prints a `==> ` marker line,
  which other tools may follow, so keep them stable.
- `make frontend`: the hot-reloading dev server on `:5174`, proxying the API
  to `:4000`. Only needed while editing the UI.
- `cd apps/web && bun run build`: rebuild the UI that `make backend` serves.
- `make wheelhouse`: downloads the code sandbox's allowlisted wheels (the
  mirror serves an empty directory until it runs; docs/guides/sandbox.md
  "Mirror and wheelhouse"). `make sandbox-images` builds its images.
- `make desktop`: the desktop app from this checkout. It asks for its start
  options (until told not to), then starts the stack
  itself when nothing answers on `:4000` and stops it on close; a stack
  started from a terminal is attached to and left alone. The installed app
  is `cd apps/desktop && bun run package` (a `.deb`; `package:rpm`,
  `package:arch`, `package:win` and `package:mac` build untested others).
- `infra/.env` (gitignored) holds `OPENROUTER_API_KEY`, `POSTGRES_PASSWORD`
  and `LLLM_SECRET_KEY`. Backend settings use the `LLLM_` prefix
  (`LLLM_SECRET_KEY`, `LLLM_AUTH`, `LLLM_NAME`, ...; `WEBUI_*` until
  2026-10-10).
- `make check`: everything CI runs (`make lint`, `make secrets`, then
  `make test`, which is `test-backend` + `test-types` + `test-web` +
  `test-e2e` + `test-desktop` + `test-boot`), with the same commands, so a green `make check` predicts
  a green `CI passed`. CI runs it on every pull request, so agents run
  only `make lint` and the tests their change touches before pushing, and
  leave the rest to CI (the `workflow` skill). The pieces run on their own
  too; see [docs/guides/testing.md](docs/guides/testing.md).
- Lint and format: `make lint` (`pre-commit run --all-files`;
  `.pre-commit-config.yaml` is the only definition, and CI runs the same file).
  It lints the workflows too (actionlint, zizmor). `make secrets` runs
  gitleaks over the git history; known non-secrets go in `.gitleaksignore`.
  basedpyright (`make test-types`) and Biome's linter run against baselines
  of inherited findings that only shrink; after fixing some, record them
  with `make baselines`.
- Requirements: native Linux (Ubuntu 26.04 since 2026-12-07), Docker Engine with
  the Compose plugin and the user in the `docker` group, `make`, Bun,
  Node ≥ 22.12, and **uv**, which builds the backend venv from
  `apps/server/pyproject.toml` + `uv.lock` and supplies Python 3.12
  (the system `python3` is 3.15). Local serving also needs llama.cpp built
  with CUDA at `~/llama.cpp/build/bin` (`LLAMA_BIN`). The code sandbox
  (the code interpreter) also needs `/dev/kvm`, Kata
  Containers 4.3.1 registered with Docker as `kata-clh`, udisks2 with its
  polkit rule, and the host steps in `docs/guides/sandbox.md`. The power
  caps are a separate root step (`infra/power-cap/README.md`). Packaging the
  desktop app as a `.deb` needs nothing more (docs/guides/desktop.md lists
  what the untested `.rpm`, Arch, Windows and macOS packages need).

## Agent tooling

Project skills in `.claude/skills/` turn the rules below into procedures:
`docs-sync` (the maintenance policy), `pr-gate` (the CI tripwire),
`new-migration` (the append-only schema), `serving-change` (launch flags
and the `config_id` fingerprint), `ui-standard` (checking a UI change
against the interface standard), `reindex` (refreshing the code-graph
index below) and `workflow` (issue to merged PR, and unattended runs).
Use the one that matches the change. **Load the `workflow` skill before
starting any change, opening or closing an issue, or opening a pull
request**, including small fixes and dependency PRs, and again after a context compaction if the work is still
in progress; it holds the order of work the others slot into. The
`reviewer` subagent (`.claude/agents/`, Sonnet by default) reviews a
branch before its PR, for what CI cannot judge; documentation that
describes no code and no rule (a report, the decisions log) skips it.
Every agent PR gets the desktop app's Auto-fix, so a failed check wakes
the session that opened it (the `workflow` skill, step A.8).
`.claude/settings.json` turns off Claude Code's attribution
defaults, which the commit policy below forbids, and holds the hooks of
the **agent account**. Agents test on the owner's real stack as their own
admin user, `lllm-test-agent`, with one-hour tokens per session from a
token service, so they need not read `infra/.env` (until phase 3 nothing
stops one that tries). Only the main agent mints
tokens and starts or stops the backend (docs/guides/testing.md, "Agent
account"; docs/plans/agent-account.md). `.mcp.json` registers `codebase-memory-mcp`, a local code-graph
index whose binary is installed separately. Install, first use and caveats
are in [docs/guides/agent-tooling.md](docs/guides/agent-tooling.md). The
skills point at this file; when a rule here changes, update the skill that
applies it in the same change.

## Backend (`apps/server`)

- Dependencies live only in `apps/server/pyproject.toml` + `uv.lock`; change
  them with `uv add` / `uv lock` from `apps/server/`. CI fails if the lock
  doesn't match. torch is the CPU build; optional backends this install
  doesn't use are in the `all` extra. See
  [docs/guides/dependencies.md](docs/guides/dependencies.md).
- `make backend` sets `HF_HUB_OFFLINE=1`: embedding and reranking models
  must already be in the Hugging Face cache, or knowledge uploads won't
  embed (see the guide above).
- `make backend` pins `DATA_DIR` to `apps/server/data` (uploads, caches,
  benchmark datasets and reports), so the location never moves with the
  code; a hand-started backend defaults to the same place.
- A served `llama-server` outlives the backend on purpose, so a `--reload`
  restart keeps the model up, and the next backend takes it back from its
  record in `DATA_DIR/serving/served.json` (since 2026-12-24;
  `serving/detached.py`): the Server page shows it running and can stop it. A Tests
  job does not: it is a task in the backend's process, so a restart ends it
  and its log, and the Tests page opens empty until the next job (checked
  2026-12-10). A tune sweep is such a task too and can be resumed. A
  pre-screen does not either: its orchestrator runs in the backend, so every shutdown stops it
  (`stop_in_process_jobs()`), once open responses close (the page's stream ends
  every 30 s). A sweep a dead backend left open is closed at the next
  startup. A retrieval job is stopped and closed the same way. Its optuna-dashboard outlives the backend like the served
  model.
  `LLLM_STOP_JOBS_ON_SHUTDOWN=true` makes the lifespan teardown stop all
  of them, the dashboard included (`routers/benchmarks/__init__.py`'s
  `shutdown()`), for a backend that should leave nothing behind; pair it with a graceful-shutdown timeout, or
  an open stream can keep the teardown from ever running. When the file
  `LLLM_REFRESH_MARKER` names exists, that one teardown leaves the served
  model up (`utils/refresh.py`), for a backend being replaced, not closed.
- The database schema is append-only (see the maintenance policy).

## Frontend (`apps/web`)

- **`astro dev` always daemonizes** in this Astro version, even without
  `--background`. Start it with `astro dev --background` and manage it with
  `astro dev stop`, `astro dev status` and `astro dev logs`. `make frontend`
  already handles this; a bare `bun run dev`
  leaves a server running after Ctrl-C.
- **Run `astro dev` on Node, not Bun** (no `bunx --bun`): Vite's websocket
  proxy calls `socket.destroySoon()`, which Bun lacks.
- Add shadcn/ui components with `bunx --bun shadcn add <name>`.
- **Interface changes follow [docs/guides/ui-standard.md](docs/guides/ui-standard.md)**:
  numbered rules for colour, type, spacing, forms, feedback, states and
  words, shown on `/ui`. Build and check in dark first (it is how the app is
  mostly used), use the tokens in `src/styles/standard.css` and the shared
  components, and name the rules a change was checked against in its pull
  request. Something the standard lacks is added to the document, the
  tokens and `/ui` in the same change. The standard is the app's theme
  (dark by default), and a ratchet (`src/styles/standard.ratchet.test.ts`
  against `ui-standard-baseline.json`) counts what still bypasses it and
  only lets the counts fall; lower the baseline after removing some, and
  never add an exception to it yourself: put the case to the owner.
- More: [docs/guides/frontend.md](docs/guides/frontend.md). Astro's own
  documentation is at https://docs.astro.build; consult the relevant guide
  before working on:
  - [pages, dynamic routes, or middleware](https://docs.astro.build/en/guides/routing/)
  - [Astro components](https://docs.astro.build/en/basics/astro-components/)
  - [React or other framework components](https://docs.astro.build/en/guides/framework-components/)
  - [content](https://docs.astro.build/en/guides/content-collections/)
  - [styles or Tailwind](https://docs.astro.build/en/guides/styling/)
  - [multiple languages](https://docs.astro.build/en/guides/internationalization/)

## Desktop (`apps/desktop`)

- **It loads the server's own pages; it has no frontend of its own.** Any
  feature belongs in `apps/web` or the backend, so the browser gets it too.
  Desktop-only behaviour goes through the preload bridge (`src/preload.ts`),
  and the frontend detects it by `window.lllmDesktop`.
- **A native capability added to the bridge** (the planned local coding-agent
  tools) must check `event.senderFrame.origin` against the configured server
  in its `ipcMain` handler, and refuse unless that origin is `https:` or
  loopback. Otherwise a page in the window could run things on this machine.
- **The `==> ` lines** printed by `make backend` and by the backend's
  `LLLM_STOP_JOBS_ON_SHUTDOWN` teardown drive its progress dialog
  (`src/progress.ts`). Change their text in both places together.
- **Updates in place** (`src/updates.ts`, since 2026-12-24): `RULES` says what
  each changed file takes (a page reload, a new backend process, a full
  restart) and whether the served model outlives it. A file the running stack
  comes to depend on, or serving code outside `benchmarks/serving/`, needs its
  row there and in docs/guides/desktop.md's table.
- It runs `make backend` itself (through the login shell, in its own process
  group). Never send that group a second SIGINT: uvicorn then skips the
  teardown that stops the served model.
- Run it from the checkout with `make desktop`, which runs the Electron binary
  directly with `ELECTRON_RUN_AS_NODE` unset. VS Code's integrated terminal
  can export that variable, and then Electron starts as plain Node. Going
  through electron's `cli.js` (`bunx electron .`) instead would forward a
  second SIGINT on Ctrl-C, and Electron dies of a second one before it has
  stopped the stack.
- More: [docs/guides/desktop.md](docs/guides/desktop.md).

## Maintenance policy

Documentation is the durable record of this project, so keeping it current
is part of every change, not a follow-up task. Whoever makes a change (human
or agent) updates the docs in the same commit:

- **Any change to models, providers, endpoints, or serving flags** is
  reflected in "Models in use" and/or "Local inference" above, and in
  [docs/guides/llama-cpp.md](docs/guides/llama-cpp.md), before the work is
  considered done.
- **Any change that alters a decision** (a model swapped, a provider
  dropped, a tool replaced, an evaluation concluded) gets a new dated entry
  at the top of the list in [docs/decisions.md](docs/decisions.md), stating
  what changed and why. Never edit older entries; they are history, so add a
  new entry instead. Use absolute dates, never "recently" or "last week".
- **Benchmark numbers carry their context**: whenever a measurement is
  recorded in `docs/guides/` (llama-cpp.md or benchmarks.md), record beside
  it the hardware, the model file, the llama.cpp build, and the flags used.
  A number without its configuration is not reusable. Numbers that predate a
  hardware or model change are stale; re-measure or mark them historical.
- **Code and docs must agree**: if `serving/profiles.py`,
  `serving/launcher.py`, the root `Makefile`, or `infra/docker-compose.yml`
  changes its defaults, flags, or function names, update the description of
  it in README.md or the guides in the same change. The configuration lines
  recorded with every serving run mirror the flags the launcher passes, so a
  change to those flags must be reflected in `serving/fingerprint.py` too,
  or old and new runs get fingerprinted as the same configuration.
- **The database schema is append-only.** Migrations are ordinary Alembic
  revisions under `apps/server/local_llm/migrations/versions/`; add
  one, never edit one that has been applied. When a change alters what the
  `config_id` fingerprint covers (which changes every existing id and makes
  rows either side of it incomparable), add a `benchmark_schema_note` row
  saying so, in the same change, so the database explains its own
  discontinuities.
- **Do not document aspirations as facts.** Anything not yet running is
  stated as planned or under evaluation, with what would make it the
  default.
- **Prune what is no longer true.** When a section describes something that
  no longer exists, delete it and log the deletion; dead configuration left
  in place has repeatedly cost time in this project.
- **`docs/ROADMAP.md` and `docs/roadmap-timeline.mmd` move with the
  decisions log.** Whenever a change adds a dated entry to
  `docs/decisions.md`, also add the corresponding milestone to
  `roadmap-timeline.mmd` and, if it changes what's next, revise the
  timeframes in ROADMAP.md's "Planned future additions" table. The `.mmd`
  file is canonical; ROADMAP.md embeds a copy in a fenced `mermaid` block
  only because GitHub cannot transclude a file, so the two are updated
  together and stay byte-identical in their diagram content.
- **`MAP.md` mirrors the repo layout.** Whenever a change adds, removes,
  moves, or repurposes a top-level directory or a major file, update its
  entry in `MAP.md` in the same change. MAP.md is a structural index only;
  rationale and conventions stay here.
- **README.md's "Running it" and "Pages and URLs" mirror how the app runs
  today.** Whenever a change alters how the backend or frontend is started
  (the Makefile targets, ports, required `infra/.env` keys, tool versions),
  or adds, removes, renames or changes the query parameters of a URL the
  frontend serves (`apps/web/src/routes/AppRouter.tsx` / `routePaths.ts`),
  update those sections in the same change.

## The CI tripwire

> [!CAUTION]
> **NO AGENT MAY EVER BYPASS THE CI TRIPWIRE WITHOUT FIRST ASKING THE OWNER
> FOR EXPLICIT PERMISSION AND GIVING EXPLICIT REASONING FOR THE BYPASS.**
>
> **This rule has no exceptions.** It holds even when the change was
> requested, even when the bypass looks harmless, and even when a previous
> bypass was approved. One approval covers one pull request at one commit
> and nothing else.

Nobody reviews pull requests in this repo before they merge, so CI is the
only check on a change, and the agent writing a change could otherwise make
CI pass by weakening CI. The **`PR gate`** check
(`.github/workflows/pr-gate.yml`, rules in `.github/scripts/pr_gate.py`)
trips on any pull request that:

- changes a gate: the workflows, `.github/` scripts, `.pre-commit-config.yaml`,
  `.gitleaksignore`, any `.gitignore`, the Makefile, `conftest.py`, Biome,
  Vitest, Playwright and tsconfig files, the `[tool.*]` tables or dev group
  of `apps/server/pyproject.toml`, or the `scripts` or devDependencies of a
  `package.json`;
- weakens the tests: new skip, only or xfail markers, new lint or type
  suppressions (`noqa`, `type: ignore`, `biome-ignore`, `@ts-expect-error`,
  ...), a deleted test file, fewer test definitions than before, or an
  edited golden file or recorded fixture;
- edits what is append-only: an applied migration, a benchmark prompt file,
  or an existing `docs/decisions.md` entry.

Dependabot's SHA bumps of the same actions are the only exemption.

**Bypassing** means any of:

- adding the `gate-change-approved` label;
- merging around the check (`gh pr merge --admin`, the merge API's
  `bypass_rules`, or the ruleset's admin bypass);
- editing, disabling or weakening the tripwire's workflow, script or
  patterns;
- taking `PR gate` off the main ruleset;
- rewording a change so that it slips past the patterns.

**When the tripwire fails on your pull request, stop and ask the owner.**

1. List every finding.
2. For each finding, explain why the change is needed and why it does not
   weaken what CI catches.
3. Write that reasoning into the PR body under a `## Gate changes` heading.
   The body becomes the squash commit's message, so the reasoning is kept on
   main.
4. Wait for an explicit yes. Only the owner adds the label, unless they
   explicitly tell you to add it for that pull request.

A push removes the label, so the owner approves again after any new commit.
Predict its findings from the diff before pushing (the `pr-gate` skill);
`make pr-gate PR=<number>` reruns it read-only on a pushed pull request.

## Commit policy

All commits use conventional commit style and stay focused on one topic.
The `PR gate` check enforces the PR title's style (the squash merge uses it
as the commit subject) and the attribution rule below, in the title, the
body and every commit message.
Work on a branch and open a pull request: `main` accepts squash-merged PRs
only, after the required `CI passed` check. A non-draft PR from a branch of
this repository merges itself once its required checks pass (auto-merge),
and is kept up to date with `main` until then; open it as a draft, or turn
auto-merge off, to hold it. See
[docs/guides/testing.md](docs/guides/testing.md#merging-auto-merge-and-branch-updates). Do not add yourself as a
co-author in commits or pull requests; this includes adding
"🤖 Generated with Claude Code", a Claude Code session link, or
"Co-Authored-By: Claude <model> <noreply@anthropic.com>". The one exception
is the footer a cloud session appends to a PR body
(`_Generated by [Claude Code](https://claude.ai/code)_`), which cloud
sessions cannot leave out: the gate allows it at the end of a PR body only,
exactly as appended (owner decision 2026-12-18), and the squash merge then
copies it into the commit on `main`. Local sessions add no attribution at
all; `.claude/settings.json` turns it off, and no session writes the footer
by hand (the gate cannot tell who wrote it).

## Deeper docs

| Doc | What it holds |
|---|---|
| [README.md](README.md) | running the app, every page and URL, model setup |
| [MAP.md](MAP.md) | where everything lives |
| [docs/decisions.md](docs/decisions.md) | dated log of why things are the way they are |
| [docs/ROADMAP.md](docs/ROADMAP.md) | history and planned direction |
| [docs/guides/](docs/guides/) | llama.cpp, telemetry, benchmarks, testing, dependencies, frontend, the interface standard, desktop, the app on a phone, model downloads, agent tooling, assistant tools, features and the model harness |
| [docs/proposals/](docs/proposals/) | not yet built (the dedicated inference server, speech, the smart home) |
| [experiments/](experiments/README.md) | one folder per experiment: its report, scripts and output (ling3 with attached files and tools, embedding speed) |
| [docs/history/](docs/history/) | completed records: the migration plan, reviews, migration-era mappings, the sandbox design that was built |
| [docs/serving-baseline/](docs/serving-baseline/README.md) | test input pinning the serving fingerprint |
