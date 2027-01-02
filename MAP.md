# Repo Map

A fast index of this repo's layout: what lives where, and what each
directory/major file is for. Use this to orient before searching — it
answers "where would X be," not "how does X work." For the *why* behind
decisions see [`docs/decisions.md`](docs/decisions.md); for conventions and
rules see [`AGENTS.md`](AGENTS.md); for running the app see
[`README.md`](README.md).

This file is a structural index only. It does not restate rationale that
already lives in `AGENTS.md` or `docs/decisions.md`; it points there
instead.

## Top-level tree

```
local-llm/
├── .github/                   CI workflows (ci.yml; pr-gate.yml, the tripwire; auto-merge.yml + update-branches.yml), Dependabot, scripts/ (PR gate, lint ratchet)
├── .pre-commit-config.yaml    the only definition of lint and format checks (CI runs it)
├── .gitleaksignore            gitleaks findings that are not secrets, with reasons
├── .git-blame-ignore-revs     bulk formatting commits that `git blame` skips (GitHub's blame reads it)
├── .gitignore                 what stays untracked (see "Local/generated" below)
├── .claude/                   agent skills (incl. `.claude/skills/workflow/`), the reviewer subagent and project settings (docs/guides/agent-tooling.md)
├── .mcp.json                  project MCP servers: codebase-memory-mcp
├── AGENTS.md                  agent and contributor guide (CLAUDE.md links to it)
├── LICENSE, LICENSE_HISTORY   the license texts the derived code is under (see NOTICE)
├── NOTICE                     what is derived, the license boundaries, the branding basis, benchmark data
├── LICENSE_EVALPLUS           Apache-2.0, for the vendored EvalPlus datasets and ported evaluator (see NOTICE)
├── CONTRIBUTOR_LICENSE_AGREEMENT  referred to by LICENSE
├── CLAUDE.md                  symlink to AGENTS.md
├── Makefile                   make backend, make frontend, make check, make help
├── README.md                  what it is, running it, pages and URLs
├── MAP.md                     this file
├── scripts/throwaway-stack/   up/stub/backend/down scripts for a disposable real-backend check (README beside them)
├── scripts/agent-account/     agent-token: per-session agent tokens, starting and stopping the backend, the Claude Code hooks (docs/guides/testing.md)
├── apps/                      the applications themselves
│   ├── server/                FastAPI backend (package local_llm)
│   ├── web/                   Astro + React + shadcn/ui frontend
│   └── desktop/               Electron desktop app (Linux), loading the backend's pages
├── docs/                      decisions log, roadmap, guides, proposals, history
├── experiments/               one folder per experiment: report.md, scripts/, output/ (README beside them)
└── infra/                     docker-compose for Postgres + pgvector, Redis, SearXNG and the sandbox mirror; the host's power caps; the agent token service
```

The old shell orchestrator and `llama-console` CLI helpers (the former `scripts/`) and
the root `requirements.txt`/`.venv` are gone as of Phase 2c of the migration
(2026-09-18) — see `docs/decisions.md`. `make backend`/
`make frontend` are the replacement entry points; serving configuration
itself lives in the backend as Python (`apps/server/local_llm/
benchmarks/serving/`), not in a shell profile table.

Local/generated (not tracked by git — see "Local/generated" section below
for detail): `.vscode/`, `.claude/`'s local state, `logs/`, the backend's runtime data
directory, and scattered `__pycache__/` directories.

## `AGENTS.md` and `CLAUDE.md`

The one agent and contributor guide for the whole repo: why the project
exists, models in use, conventions, commands, backend and frontend
specifics, the maintenance policy (this file's own upkeep rule lives there)
and the commit policy. `CLAUDE.md` is a symlink to it, so every agent reads
the same file. Read it before making structural or config changes.

## `.claude/` and `.mcp.json`

Agent tooling, described in `docs/guides/agent-tooling.md`:

- **`.claude/skills/`** — project skills, one directory each: `docs-sync`
  (the maintenance-policy checklist), `pr-gate` (the CI tripwire before and
  after a push), `new-migration` (append-only Alembic revisions and
  `benchmark_schema_note` rows), `serving-change` (launch flags and the
  `config_id` fingerprint), `ui-standard` (checking a UI change against the interface standard),
  `reindex` (refreshing the codebase-memory-mcp
  index), `workflow` (issue to merged PR, subagents, unattended runs).
- **`.claude/agents/reviewer.md`** — a pre-PR reviewer subagent (reports, never edits).
- **`.claude/settings.json`** — tracked project settings: Claude Code's
  attribution setting, which keeps Claude Code's co-author trailers,
  "Generated with" lines and session links out of commits and pull
  requests (a cloud session's PR-body footer is outside its reach; the PR
  gate allows it at the end of a PR body only), and three hooks that run
  `scripts/agent-account/agent-token`: SessionStart exports the session id
  as `LLLM_AGENT_SESSION`, SessionEnd revokes the session's agent tokens,
  and PreToolUse refuses minting, revoking and starting or stopping the
  backend to subagents.
- **`.mcp.json`** — project MCP servers; today only `codebase-memory-mcp`,
  a local code-graph index (binary installed by hand
  from the v0.12.1 release; `.mcp.json` runs whatever is on `PATH`).

## `LICENSE`, `LICENSE_HISTORY`, `NOTICE`, `CONTRIBUTOR_LICENSE_AGREEMENT`

The license files, moved verbatim from `apps/server/` on 2026-10-10.
`LICENSE` (the license the derived code is under) and `LICENSE_HISTORY` (the
earlier BSD and MIT terms) are the legal texts; `CONTRIBUTOR_LICENSE_AGREEMENT` is kept because
`LICENSE` refers to it. `NOTICE` merges the two former `LICENSE_NOTICE` files:
which parts of `apps/server/` and `apps/web/` are derived, the upstream
multi-license commit boundaries, the required copyright notice, and the clause
4(i) basis for the changed branding. These are the one place the original
project's name is required to stay. NOTICE's last section, and
`LICENSE_EVALPLUS` (added 2026-10-25), cover the Benchmarks section's
vendored datasets and the evaluation code ported from EvalPlus.

## `README.md`

The run guide: what the app is, "Running it" and "Pages and URLs" (which the
maintenance policy keeps current), model setup, and an index of the guides.
Start here for "how do I run/use this."

## `docs/`

- **`decisions.md`** — the dated decisions log explaining *why* things are
  the way they are. Entries are history and never edited; new ones go at the
  top.
- **`ROADMAP.md`** + **`roadmap-timeline.mmd`** — project history and
  timeline. The `.mmd` file is the canonical mermaid source; `ROADMAP.md`
  embeds a copy of it (GitHub can't transclude external files), so the two
  are kept byte-identical in their diagram content.
- **`guides/`** — long-form operational docs, one per topic:
  `features.md` (every user feature and the model harness, as Mermaid
  diagrams whose sources are the `features-*.mmd` files beside it),
  `llama-cpp.md` (building llama.cpp, serving profiles, measurements),
  `telemetry.md` (the recorded GPU/throughput tables and how to read them),
  `benchmarks.md` (the Benchmarks section: overview, tests, grading, compare, report),
  `testing.md` (the app's own test suites), `dependencies.md` (the backend
  venv and offline model cache), `frontend.md` (`apps/web` dev server,
  build, rough edges), `ui-standard.md` (the interface standard: the
  numbered rules every UI change is checked against, shown on `/ui`), `model-downloads.md` (`hf download` commands for the
  GGUF weights), `agent-tooling.md` (the project skills, the reviewer
  agent and codebase-memory-mcp), `assistant-tools.md` (the code interpreter in brief,
  SearXNG web search, and the retrieval models), `oauth.md` (turning OAuth
  sign-in on through environment variables), `phone.md` (the app on a phone:
  Tailscale on the laptop, the home screen, household accounts, a lost phone),
  `sandbox.md` (the per-chat
  microVM sandbox, the code interpreter: its Kata host setup, images,
  backend, uploads, outputs and call sites).
- **`plans/`** — implementation plans awaiting or under execution:
  `app-layout.md` (named sidebar rows each person can reorder, a centred new
  chat, Activity as one summary, neutral greys; built,
  2026-12-31),
  `mobile-app.md` (a phone app: `apps/web` made installable and reached over
  Tailscale, with reply notifications, then a React Native experiment;
  phase 1 of 6 done, phases 2 and 3 built and used on an iPhone, phases 4
  and 5 built, phase 6 written and not yet run on a phone, 2026-12-30; also the
  direction of 2027-01-02, one iPhone app that shows these pages),
  `mobile-review.md` (a review of every page at phone size, mockups of three
  phone layouts, then the fixes; planned, 2027-01-02),
  `agent-account.md` (the test agents' admin account on the real stack:
  hour-long tokens, a guard on what it may change, per-session tokens from a
  token service, and a separate Linux user later; phases 1 and 2 built
  2026-12-11),
  `gpu-power-cap.md` (the host power caps, a ~100 W GPU clock ceiling and
  CPU turbo off, with their calibration; built 2026-12-09),
  `benchmarks.md` (the one live plan for the Benchmarks section, 2026-12-18:
  a mockup of the whole section, the chat harness, cloud targets and result
  keys, retrieval scoring and served embedders, MMLU statistics and DS-1000
  SciPy/Sklearn, then the Server, Run, Results, Tune and Retrieval pages, in
  15 phases; phases 1 to 8 built 2027-01-01, the pages planned),
  `chat-tools.md` (new chat tools, 2026-12-19: tool search, background
  sandbox jobs, `fetch_url` paging, a `preview_data` tool, `replace_all`
  and PDF pages, and display widgets, in 10 phases; planned),
  `desktop-start-options.md` (the desktop app's Start Options window,
  verbose boot, and updates applied in place from a notification, in three
  phases; approved 2026-12-24; built),
  `math-stats-benchmarks.md` (MATH-500, MMLU statistics and econometrics,
  and DS-1000 SciPy/Sklearn in four phases; approved 2026-12-08; Phases 1
  and 2 built; superseded by `benchmarks.md` 2026-12-18, which built
  Phases 3 and 4 as its phases 7 and 8),
  `chat-visibility.md` (the plan above the composer, a context meter, the
  Agents and Files tabs of a Workspace panel, in four phases; approved
  2026-12-12; Phase 1, the plan, built),
  `chat-sidebar.md` (one header button opening one chat sidebar, now called
  Activity, with Plan,
  Agents, Files, Context and Controls tabs, and the pinned plan restyled as
  step lines; approved 2026-12-13; built; its tabs replaced 2026-12-31 by
  `app-layout.md`),
  `skills.md` (`/` in the chat box offers skills and prompts move to the
  `+` menu, a skill as a folder with an upload, models loading skills on
  their own, and skill files at `/workspace/skills` in the sandbox, in four
  phases; decisions settled 2026-12-13; all four phases built
  2026-12-14),
  `in-reply-compaction.md` (a long reply summarizes its own older steps,
  and compaction's threshold stays below the window llama-server serves;
  built 2026-12-11),
  `benchmarks-rework.md` (the Benchmarks section reworked in seven phases:
  full-context answers, a time limit per item and the `timeout` and
  `context_limit` outcomes, Answers fixes, then a mockup-approved overview
  plus Run, Tune and Results pages; approved 2026-12-10; Phases 1 and 2
  built; superseded by `benchmarks.md` 2026-12-18),
  `benchmark-chat-mode.md` and `retrieval-benchmarks.md` (chat mode, a
  Server page, and retrieval scoring; planned 2026-12-18 and superseded by
  `benchmarks.md` the same day),
  `canvas.md` (the document viewer and text editor beside a chat: the viewer
  and the editor are built, the version comparison, the HTML editor with
  its preview, a cited knowledge file and the CSV table editor too; its interface is on `/ui` and in the
  standard's CNV rules),
  `benchmark-upgrade.md` (EvalPlus datasets, LiveCodeBench, the llama-bench
  pre-screen, and error bars in Compare and Report);
  `benchmarks-through-the-app.md` (scoring the assistant as deployed: items
  sent through the app's chat pipeline with the code interpreter, under a
  routing guard and a harness grouping key; approved 2026-10-24);
  `local-model-recommendations.md` (the Artificial Analysis shortlist checked
  against this machine: fit, tool calls, uncensored variants, the exact
  Hugging Face file for each; analysis for the owner's decision);
  `sandbox-implementation.md` (the task-by-task build of the sandbox
  design and its ledger, complete 2026-11-14 when #889 merged), and the
  two session procedures that drove it: `sandbox-sessions-local.md` (the
  owner's laptop, with the oh-my-claudecode plugin) and
  `sandbox-sessions-cloud.md` (a hosted session from a fresh clone).
- **`proposals/`** — not yet built: `proposed-inference-server.md`, a
  hardware proposal (Dell R730 + Tesla V100) for a dedicated inference
  server; `speech.md`, dictation, better speech models and their tests; and
  `smart-home.md`, a local-only smart home and voice assistant through Home
  Assistant, with its threat model.
  The sandbox proposal is built and lives in `history/` now;
  `sandbox-code-interpreter.md` here is only a notice pointing there, kept
  because the never-edited decisions entries and an applied migration link
  to this path.
- **`history/`** — completed records, kept because code comments cite them
  and not updated any more: `migration-plan.md` (the monorepo /
  shell-removal / Astro-frontend migration, complete 2026-09-27),
  `bug-review-2026-09-27.md` and `code-review.md` (reviews with a "Status"
  section mapping each finding to its fix), and the migration-era mapping
  docs `common-components-mapping.md` (where each SvelteKit `common/`
  component landed) and `icons-mapping.md`; `restructure-plan.md`, the
  2026-10 restructure into one project (plan, decisions, and each phase's
  PRs and verification); and `sandbox-code-interpreter.md`, the design of
  the per-chat microVM sandbox that replaced the Jupyter and Pyodide code
  interpreters (built; `docs/guides/sandbox.md` describes what exists).
- **`audit/`** — the 2026-10-19 full-repository bug audit of `7a4088b`:
  `COVERAGE.md` (review units and what was covered), `FINDINGS.md` (each
  non-security finding with its issue number), `FIX_PLAN.md` (batches and
  acceptance criteria for the fixing sessions), `NOTES.md` (non-bug
  observations and invariants checked) and `repro/` (minimal reproductions).
  `2026-10-28-desktop/` holds the same set of files for the 2026-10-28
  audit of `apps/desktop` at `6c07575`. Its repros are Vitest files run with
  the desktop app's own Vitest.
- **`serving-baseline/`** — test input, not prose: `config-id` fingerprints,
  profile seed data and the verbatim profile rationale, captured from
  `scripts/shell/main.sh` on 2026-09-14 before the shell layer was ported to
  Python, plus `fingerprints-v2.json` for the nine-line fingerprint of
  2026-10-19. Its own `README.md` explains what each file pins and why. It is
  also the record of what the shell layer meant.

## `experiments/`

One folder per experiment, with `report.md` (the record), `scripts/` (what
produced the output) and `output/` (the results). Raw output that holds a
chat or a third party's text goes in `output/raw/`, which is gitignored.
`README.md` lists the experiments and the conventions; reports are not
updated afterwards. Not linted or tested.

- **`embedding-throughput/`** — 2027-01-01: how fast bge-m3 and
  Qwen3-Embedding-0.6B embed documents on the laptop's CPU.
- **`react-native-chat/`** — 2026-12-30: a native phone app (Expo) in
  `app/`, to compare with the installed web app; not yet run on a phone.
- **`ling3-files-and-tools/`** — 2026-12-10: `ling3` on an attached paper,
  retrieval against full context, why it seldom calls tools in the app,
  forced tool calls, and a router prototype.

## `infra/`

Infrastructure this repo runs but does not write.

- **`docker-compose.yml`** — Postgres + pgvector and Redis (session
  revocation, required since 2026-10-19) backing the backend.
  Its Compose project name is **pinned** to `local-llm` rather than
  inherited from this directory's name; the volume name derives from the
  project name, so the pin keeps the data in `local-llm_postgres-data`
  however the directory moves. Role and database are both `local_llm`. (It
  was pinned as `open-web-ui` from 2026-09-14 until the 2026-10-10 rename;
  see the file's own comment.) Since 2026-10-24 it also runs **SearXNG** (web search) on its own network
  so it cannot reach Postgres or Redis; see
  `docs/guides/assistant-tools.md`. It ran **Jupyter** (the code
  interpreter's engine) too until 2026-11-13.
  It also runs the code sandbox's **`sandbox-mirror`** (nginx serving the
  wheelhouse) on the `internal` `sandbox` network at a fixed address; see
  `docs/guides/sandbox.md` "Mirror and wheelhouse".
- **`searxng/settings.yml`** — SearXNG's settings: only what differs from
  its defaults (JSON output on, limiter off). Its secret comes from
  `infra/.env`.
- **`sandbox/`** — the code sandbox's two images (`Dockerfile.data`,
  `Dockerfile.web`), the files they share (`common/`), per-image inputs
  (`data/`, `web/`; `data/sitecustomize.py` and `data/Rprofile.site` are
  the package-telemetry hooks), the image tag (`TAG`) and the data image's package
  list (`image-freeze.txt`, `image-freeze-r.txt`). Built by `make sandbox-images`;
  `docs/guides/sandbox.md` "Images". Also the package allowlist
  (`allowlist.in`), its hash-locked wheel list (`requirements.lock`; `make
  wheelhouse` downloads it) and the mirror's nginx configuration
  (`mirror/nginx.conf`); `docs/guides/sandbox.md` "Mirror and wheelhouse".
- **`power-cap/`** — the host's power caps, since 2026-12-09: a GPU SM clock
  ceiling (~100 W) and CPU turbo off. It holds a root systemd unit, the
  script it runs, a system-sleep hook that re-applies the caps after resume,
  and the settings file installed as `/etc/lllm/power-cap.conf`. Its
  `README.md` has install, check and remove. The app reads the result in
  `apps/server/local_llm/benchmarks/serving/power_cap.py`.
- **`agent/`** — systemd user units for test agents, since 2026-12-11:
  `lllm-agent-tokens.service` (the token service, the only holder of the
  signing key agents ask, `apps/server/local_llm/utils/agent_tokens.py`) and
  `lllm-backend.service` (`make backend` on demand), with `install.sh`. Its
  `README.md` has install and remove; docs/plans/agent-account.md has the
  design.
- **`.env.example`** — the keys `infra/.env` needs, with empty values.
- **`.env`** — secrets (API keys, DB password, webui secret key); not
  enumerated here, and not tracked. Compose resolves it relative to the
  compose file, so it lives beside it.

## `apps/`

The applications themselves, all of it this project's own code (see
`AGENTS.md`'s Conventions).

- **`server/`** — the FastAPI backend (mapped below).
- **`web/`** — the Astro + React + shadcn/ui frontend (mapped below), which
  replaced the original SvelteKit app over Phases 3-11 of
  `docs/history/migration-plan.md`; its build (`dist/`) is what the backend's
  `main.py` serves at `/`.
- **`desktop/`**: the Electron desktop app (mapped below), added
  2026-10-23. It shows the backend's own pages, and it starts and stops the
  local stack through `make backend`.

### `apps/server/` (the backend)

The FastAPI backend. It began as a fork of Open WebUI v0.11.3, vendored into
this repo on 2026-09-14 and owned outright since (no upstream sync path; see
`NOTICE` for what is derived and `docs/decisions.md` for the history). The
fork's pre-import history is kept read-only at
`https://github.com/epittman23/open-webui.git` (branch `customizations`, at
`67d4039`). Its SvelteKit frontend (last present at `d863707`) was replaced by
`apps/web/`:

- **`local_llm/`** — the FastAPI app (the Python package): `main.py` (entrypoint),
  `routers/` (API endpoints, including `routers/benchmarks/`; `routers/files.py` also
  keeps a text file's saved edits as versions, `/files/{id}/versions`), `models/` (DB
  models, including `models/benchmarks/`), `internal/` + `migrations/`
  (Alembic DB migrations), `retrieval/` (RAG), `socket/` (websocket/
  real-time), `tools/`, `tasks.py`, `utils/` (`utils/skill_files.py` checks a skill's file paths and limits, parses `SKILL.md` frontmatter and reads an upload; `utils/web_push.py` encrypts, signs and sends a push, and `utils/push_notifications.py` decides which devices are told about a reply; `utils/benchmark_account.py` is the empty account benchmark items run as), `config.py`, `sandbox/`
  (the per-chat microVM sandbox, the code interpreter: its core types, the `SandboxBackend` protocol, the fixed limits,
  command wrapping and output capping, the in-memory `FakeBackend` for
  tests, the `SandboxManager` (per-chat lifecycle, slots, sweeps), and
  `workspace.py`, the file tools' path confinement and guest helpers, whose
  in-guest half is `infra/sandbox/common/lllm-path`; its four tools,
  `bash`, `view`, `write_file` and `str_replace` in `tools/builtin.py`, are
  the code interpreter's tools; `kata.py`, `KataDockerBackend`, the
  backend that runs each chat in a Kata microVM through Docker, with its
  fixed-size workspace volumes; `lifespan.py`, which `main.py`'s
  lifespan uses to start and stop the manager; `skills.py`, which
  copies a chat's offered skills into the read-only `/workspace/skills`
  mount; and `outputs.py`, which
  attaches the files a `bash` call leaves in `/workspace/outputs` to the
  message, renders PDF previews, and puts the policy in front of an HTML
  output for `routers/sandbox.py`'s `/outputs/{id}/html`, and writes a saved
  version back over its file in the workspace (`write_back`, behind
  `/outputs/{id}/write-back`); `browse.py`, the Files section's fixed listing
  and zip scripts and path checks behind `routers/sandbox.py`'s
  `/chats/{id}/tree`, `/file` and `/zip`; and `runs.py`,
  where the tag path's `<code_interpreter>` blocks and the Run endpoint's
  code are written, `/workspace/.runs/<n>.py`, before
  `tools/builtin.py`'s `run_code_in_sandbox` runs them; and
  `workspaces.py`, the record of each chat's persistent workspace (owner,
  last use, a pending keep-or-remove request) that the per-user cap and
  the retention sweep read, stored in `models/sandbox.py`'s
  `sandbox_workspace` table; and `telemetry.py`, which collects the
  packages a chat imports, installs or misses into
  `sandbox_package_events` for the admin report at
  `/api/v1/sandbox/packages`), and
  **`benchmarks/`** (see below).
- **`tests/`** — the backend's pytest suite, run from `apps/server/`
  (`tests/test_paths.py` pins the package's default paths).
- Root-level: `pyproject.toml`/`uv.lock` (backend deps; `pyproject.toml`
  also holds the version). There is no `backend/` level any more: it was
  flattened into `apps/server/` on 2026-10-10. The license files are at the
  repository root. The original project's Docker images, compose variants,
  CI workflows, start scripts and community files are gone; this repo runs
  through the root `Makefile` and `infra/`.

#### `local_llm/benchmarks/`

The testing/comparison/reporting/tuning suite that used to be this outer
repo's standalone `lllm-test`/`lllm-compare`/`lllm-report`/`lllm-tune` CLI
and `lllm-web` dashboard, migrated in whole into the backend so it is native
functionality (own routers, own pages, own Postgres tables) rather
than a second app glued on by a userscript. See `docs/decisions.md` for the migration and why each piece landed where it did.

- **`serving/`** — the serving layer ported from shell in Phase 2a/2b of the
  migration (2026-09-14 to 2026-09-17): `profiles.py` (`ServingProfile`,
  `Overrides`, `resolve()`), `fingerprint.py` (the `config_id` sha1, ported
  bit-for-bit from `_vramlog_config`), `launcher.py` (`ServeProcess`: argv
  assembly, spawns `llama-server` and the telemetry recorder), `detached.py`
  (children that outlive the backend, and the record the next one takes them
  back from), `weights.py`
  (`FetchProcess`, the `lllm-fetch` port), `build_info.py`/`model_name.py`
  (small `vram-log.sh` parsers). Also `env_profile.py` (resolves a serving
  profile and what's actually being served, in-process) and
  `gpu.py` (one `nvidia-smi` reading, shared by the recorder and the
  pre-screen), `power_cap.py` (the host's GPU clock cap and CPU turbo state,
  which the fingerprint covers; since 2026-12-09),
  `recorded_run.py` (which run is being recorded, closing one whose recorder is
  gone) and `telemetry_recorder.py` (the GPU telemetry recorder: a detached subprocess
  for crash-independence, spawned by `ServeProcess.start()` as
  `python -m local_llm.benchmarks.serving.telemetry_recorder`, inheriting the
  backend's `DATABASE_URL` and writing to Postgres via plain `psycopg`).
  Profiles themselves are rows in Postgres (`models/benchmarks/profiles.py`),
  versioned and CRUD'd through `routers/benchmarks/profiles.py`.
- **`evaluation/`** — `adapters.py`, `suites.py`, `datasets.py` (adapter and
  suite loading, reading the vendored datasets against their pinned hashes,
  dataset fetch and manifests), `effort.py` (the reasoning effort a result
  was answered at), `runner.py` (the run/grade/
  record loop, `prepare_suite`/`run_items`, callback-driven so a router can
  stream live progress), `harness.py` (answering an item through the app's
  own chat pipeline instead, under a routing guard; see
  `docs/plans/benchmarks-through-the-app.md`), and `grading/` (the
  harnesses: `evalplus.py` for HumanEval+ and MBPP+, with
  `evalplus_runtime.py`, the EvalPlus comparison embedded in each grading
  program; `ds1000.py`; `livecodebench.py`, with `livecodebench_runtime.py`
  for its LeetCode problems; `mathanswer.py`, harness `math`, with
  `mathanswer_runtime.py`, MATH-500's Math-Verify comparison run in a
  subprocess; `choice.py`, the multiple-choice letters of MMLU statistics), and `livecodebench_data.py` (fetching
  LiveCodeBench's release increments, decoding them, and its release-date
  window). `utils/upstream_trace.py` is the
  observer `harness.py` relies on: the upstream requests and code runs one
  pipeline call makes.
- **`analysis/`** — `setups.py` (what answered each result: target, model
  entry, effort; every grouping starts there), `compare.py`, `report.py` + `report_figures.py` (config
  comparison by block and the design-audited statistical report: Wilson
  intervals, Cochran's Q, exact McNemar, power/MDE; reads the DB read-only),
  `estimators.py` (the error bars both use: per-problem averaging,
  cluster-robust errors, paired comparisons, Holm, letter groups, the
  passes-per-minute delta method; pure functions) and
  `stats.py` (percentiles, GPU throttle-bitmask decoding, config-text and
  load-log parsing; pure functions shared with serving and tuning).
- **`tuning/`** — `tune.py` + `tune_schedule.py` + `tune_probe.py` (the
  round-elimination configuration search: staged explore/refine, paired
  throughput ranking, GPU-cooldown/drift handling, driving `ServeProcess`
  directly for each candidate) and `proc.py` (`Command`, the async subprocess
  wrapper; its only caller is `tune_probe.py`'s `LLAMA_TUNE_LAUNCH`
  fault-injection escape hatch).
- **`prescreen/`** — the llama-bench pre-screen (2026-10-28, the
  Benchmarks > Pre-screen page): `grid.py` (pre-screen grids, their
  constraints and the pruning order), `bench.py` (one llama-bench point: its
  argv, its run in a process group of its own, its outcome), `study.py`
  (Optuna's storage in the `optuna` Postgres schema, and the samplers),
  `sweep.py` (`Prescreen`, the orchestrator: search, re-measure, load
  check, stale-sweep recovery) and `dashboard.py` (optuna-dashboard as its
  own loopback process, `python -m local_llm.benchmarks.prescreen.dashboard`).
  Its tables are `models/benchmarks/prescreen.py`.
- **`retrieval/`** — the app's document search scored on a public dataset (2027-01-01):
  `dataset.py` (fetch, read, draw a question), `setup.py` (the settings and their
  sha), `runner.py` (the app's own indexing and search), `metrics.py`, `job.py`.
  Datasets are pinned in `data/retrieval/`, the API is
  `routers/benchmarks/retrieval.py`, the tables `models/benchmarks/retrieval.py`.
  `routers/benchmarks/embedder.py` serves an embedding model for it.
- **`data/`** + **`paths.py`** — the version-controlled TOML/text config
  (`data/adapters/`, `data/suites/`, `data/tuning/`, `data/prescreen/` (the
  pre-screen grids, 2026-10-28), `data/prompts/`, moved
  here from this repo's old `tests/adapters/`, `tests/suites/`,
  `tests/tuning/`, `prompts/system/`), the vendored datasets
  (`data/datasets/<id>/`, HumanEval+, MBPP+ and DS-1000 since 2026-10-25,
  MATH-500 since 2026-12-08, MMLU statistics since 2027-01-01),
  and the one module that locates them.

### `apps/web/` (Astro + React + shadcn/ui)

The frontend, which replaced the original SvelteKit app surface by
surface (see `docs/history/migration-plan.md`'s Phases 3-11).
`docs/guides/frontend.md` covers usage; this is a structural summary.

- **`astro.config.mjs`** — `output: 'static'`, `@astrojs/react`,
  `@tailwindcss/vite`; the dev-server proxy mirrors the Svelte app's
  `vite.config.ts` (`d863707:apps/openwebui/vite.config.ts`) exactly (`/api`, `/ollama`, `/openai`, `/oauth`, `/ws`
  → `:4000`); `base` is `/`, where `main.py` mounts the build.
- **`dev-server-identity.mjs`** — the dev-server plugin answering
  `/__lllm/dev-server` with the `apps/web` it serves, which the desktop app
  checks before loading `:5174` in place of the build.
- **`components.json`** — shadcn/ui's own config: `radix-nova` preset,
  Lucide icons, CSS variables. See `docs/decisions.md`'s 2026-09-18
  entry for why this preset and not the migration plan's original
  "new-york" (the CLI's own style system changed).
- **`src/layouts/Base.astro`** — `<html>`/`<head>` shell: the anti-FOUC
  dark-mode script (mirrors the Svelte app's `src/app.html`) and the
  `--app-text-scale` CSS variable's declaration.
- **`src/pages/[...path].astro`** + **`src/middleware.ts`** — the single
  static entry. The catch-all alone doesn't give `astro dev` a deep-link
  fallback (`output: 'static'` enumerates dev routes from `getStaticPaths`);
  the middleware rewrites a 404 back to the root, matching what `main.py`'s
  `SPAStaticFiles` mount already does in production.
- **`src/components/App.tsx`** — the one persistent `client:only="react"`
  root: i18n, TanStack Query, auth, and Socket.IO providers around
  `routes/AppRouter.tsx`.
- **`src/components/layout/`** — `RootLayout` (every route's tab title from
  its `handle`, the system-theme listener), `AppShell` (skip link, collapsible
  sidebar, mobile Sheet, the boot splash, and the auth gate for everything
  beneath it), `Sidebar` (the Main nav; it also exports `UserMenu`, the
  account menu with the theme, and `SidebarRail`, the 48 px rail a closed
  sidebar becomes), `sidebarRows` (which rows it shows, in the account's
  order), `CustomizeSidebarDialog`, `SidebarSection` (its lists that close), `SectionTabs` (the tab strip of
  Benchmarks, Workspace, Admin and Playground), `BootSplash`,
  `ConnectionBanner` (the lost-connection pill, FBK-1), `UpdateNotice` (the
  desktop app's "Update available", FBK-5; its bridge is `src/lib/desktop/updates.ts`), `SidePanel` (the
  right-hand panel beside a page: a resizable column, or a full-screen sheet
  when there is no room; it holds the chat's Controls and the canvas, CNV-2) and
  `ShellBarSlot` (`ShellBarPortal`: a page's own header buttons in the phone's
  app bar; `ShellBarHeading`: its own name there).
- **`src/components/common/`** — app-level components shared across
  surfaces (not shadcn primitives): `SplitCreateButton`, `Spinner`, `Tip`
  (tooltip wrapper), `ConfirmDialog`, `LoadFailed` (a list that could not load,
  STA-4), `Gone` (something that no longer exists, said in place, NAV-3),
  `FilterSelects` (the workspace
  View/Tag selectors), `ListChrome` (search bar, sortable header, empty
  state and match count shared by every workspace list), `TableSkeleton` (a
  table's loading placeholder, STA-2), `failureToast.tsx`
  (`toastFailure`: a failure toast with the server's words behind Details,
  FBK-4), `EditorError.tsx` (an editor's inline parse or save error, and the
  words for save failures, FBK-1), `codeSource.ts` (where imported code came
  from, and the one-sentence acknowledgement, S4-D4), `PagePagination`, `Tags`, and the access-control
  family (`AccessControl`, `AccessControlModal`, `AddAccessModal`,
  `MemberSelector`, `AccessButton`), `CodeEditor` (CodeMirror, lazy-loaded
  by its one caller), `Valves`/`ValvesModal`, `ManifestModal`,
  `ImportUrlModal`, `SafeMarkdown` (marked + DOMPurify), `AttachWebpageDialog`,
  and `AdvancedParams` (table-driven request parameters,
  `advancedParamDefs.ts`).
- **`src/components/settings/`** — the Settings modal (personal tabs, plus
  a "Server settings" link for admins) and the frame the server's tabs share
  with their Admin pages: `SettingsModal`
  (the two-pane dialog, setting search, the unsaved-changes guard, and the
  URL param via `lib/settings/useSettingsUrl.ts`), `SettingsTabContent.tsx`
  (one tab's body, in the dialog or on a page), `useServerTabs.ts` (the
  server tabs this install offers: Pipelines only with a pipelines server;
  never Analytics, which is its own Admin tab, `/admin/analytics`, gated by
  `adminGate` and `AdminLayout`), `formFields.tsx` (the form language of the
  settings forms and connection dialogs: `FormField`, `FieldLabel`, the
  `Disclosure` row of FRM-6, `ConnectionUrlField` with Test connection,
  `SecretInput`, `SelectField`, `SwitchField`), `SettingsNav.tsx` (the
  vertical tab list), `settingsIndex.ts` (the setting labels search
  matches), `settingsTabs.ts` (every tab id), `adminTabComponents.ts` (lazy
  tab bodies), `controls.tsx` (the compact form vocabulary every tab uses:
  `SettingsForm`, with a `SaveBar` or saving at once, and `SavedNote`), and
  the pieces the personal tabs (`settings/personal/`) reuse: `AddConnectionModal`,
  `AddToolServerModal`, `AddTerminalServerModal` and `InterfaceSettings`
  (table-driven, `interfaceSettingDefs.ts`), each with its rules in a
  `*Model.ts`/`*Defs.ts` and a unit test. The app's toast system
  (`ui/sonner.tsx`, mounted in `App.tsx`) reads the theme from the `<html>`
  class rather than `next-themes`.
- **`src/components/ui/`** — shadcn/ui components (`bunx shadcn add <name>`),
  plus hand-written ones the interface standard defines: `row-button.tsx`
  (ACT-7), `image-button.tsx` (ACT-8), `page-header.tsx` (LAY-5),
  `app-mark.tsx` (the product's mark, WRD-3), `save-bar.tsx` (FRM-3),
  `field-message.tsx` (the help or error line under a field, FRM-2),
  `segmented-control.tsx`, `slider.tsx` and `colour-input.tsx` (FRM-4),
  `status-notice.tsx` (a section's state,
  STA-4) and `command.tsx` (a list chosen from by keyboard, on cmdk, NAV-5).
  `table.tsx` adds `TableSortHead`, `TableRow onOpen`, `stickyFirstColumn`
  and `stickyHeader` to shadcn's table (DAT-6).
- **`src/routes/`** — react-router. `AppRouter.tsx` has two kinds of
  route: gated ones under `AppShell` (the chat, `benchmarks/`,
  `workspace/`, `admin/`, the Phase 9 surfaces and, last, `NotFound`, the
  catch-all 404, which never navigates on its own); and the public ones
  (`public/`: `/auth`, `/error` (`ErrorPage`, which polls until the server
  answers), `/watch`, `/s/:id`), which are top-level siblings because they
  must render without a session. `benchmarks/`
  holds the Overview (`OverviewPage.tsx`) and the six pages under Run, Tune
  and Results (Run is `RunPage.tsx`, with `answering.ts`, what answers a run and
  what holds it; `useTestsJob.ts` and `JobProgress.tsx`, the running job; and
  `DatasetsPanel.tsx`); the Server page at `/server` (`ServerPage.tsx`, with
  `ChatModelPanel.tsx`, `LivePanel.tsx` and `EmbeddingPanel.tsx`, whose shared
  parts are in `serverParts.tsx`); the admin/feature-flag gate of both, and
  their shared pieces: `BenchmarksLayout.tsx` (the tabs, the strip of pages
  under each, the line saying what is served and the status chip),
  `useBenchmarksStatus.ts` (what is running and served, for all of them), `OutcomeBadge.tsx` (the six graded outcomes as status
  badges, for Tests, Answers and Compare), `resultLinks.ts` (Tune and
  Pre-screen results as Server and profile-version links) and
  `ResultActions.tsx` (those links as buttons, plus the status badge),
  `ServeLog.tsx` (the served model's log panel), `fields.tsx` (the chat model's and
  profile forms' shared fields: a setting's name with its flag, a select
  whose empty choice is the profile's own) and `profileForm.ts` (a profile definition's
  fields, enumerations and argv text).
  `workspace/` is Phase 7's surface: `WorkspaceLayout` (per-section
  permission gate, the five tabs with live counts, the split Create button)
  and `workspaceAccess.ts` (the pure permission rules, unit-tested, and
  `useSingleUser`, whether the install has one account, which hides the
  multi-user chrome, S4-D1); the
  five sections mount beneath it as they are ported. `workspace/prompts/`
  is the first: list, create dialog, and the edit page with version history;
  `workspace/skills/` and `workspace/tools/` follow (tools: list with
  client-side filtering, a CodeMirror editor, valves, import/export) and
  `workspace/knowledge/` (an infinite-scroll list; the detail page with a
  folder tree, uploads, incremental folder sync and a file-text sheet --
  `knowledgeFiles.ts` holds its path/diff logic and the content-save toast,
  `useKnowledgeUploads.ts` the upload flows), and `workspace/models/` (list
  with pinning and bulk actions, those in `modelBulk.ts`; `ModelEditor` with its data flow in
  `modelEditorLogic.ts`, the
  pickers in `EditorPickers`/`KnowledgePicker`, and import
  sanitizers in `modelImport.ts`). `admin/` is Phase 8's surface:
  `AdminLayout` (admin-only gate, tab bar, the sub-tab strip), `adminAccess.ts`
  and `adminVisibility.ts` (`useAdminSingleUser`: one account and sign-ups
  off, which hides the multi-user parts, S5-D2); `users/`
  (users and groups, permissions table in `permissionRows.ts`),
  `evaluations/` (leaderboard with the chart.js activity chart, feedback),
  `functions/` (list and editor). The server's settings are pages:
  `settings/AdminSettingsPage.tsx` serves `/admin/settings/<tab>` (the tab
  list with its own search beside the tab, one page guard) and the
  `/admin/analytics` page; old `?settings=admin:<tab>` links redirect there.
  The tab bodies live in `admin/settings/` (plus `admin/analytics/` and
  `admin/settings/models/`), each with its rules in a `*.ts` beside it and a
  unit test. Phase 9's surfaces sit beside them, each gated by
  `common/FeatureGate` on the rules in `lib/access/features.ts`: `notes/`
  (list, TipTap editor with autosave; the editor is
  `components/common/RichTextEditor`; pinned notes in the sidebar
  (`notes/SidebarPinnedNotes`); math is a decoration
  (`lib/editor/mathPreview`) and code blocks are
  `components/common/RichTextCodeBlock` (lowlight), pictures
  `RichTextImage`, and its HTML is written by `lib/editor/inertHtml`, which
  loads nothing), `calendar/`
  (`calendarModel.ts`'s `layoutDay` places the time grid), `automations/`,
  `playground/` (`playgroundStore.ts`: each tab's work, Chat, Completions and
  the Images prompt, kept in sessionStorage) and `channels/`, the first
  Socket.IO consumer: `ChannelsPage` (the `/channels` index: the list, an
  empty state, the new-channel dialog at `?new=1`), the page,
  `MessageList`/`ChannelMessageView`, `MessageComposer` (mentions,
  attachments), `ThreadPanel`, `ChannelDialogs` (pinned, members, webhooks,
  create/edit), `SidebarChannels`, `useMessageFeed` (one feed for a channel
  or a thread: paging, live events, optimistic actions), `useChannels` (the
  `['channels']` list and the app-wide unread listener mounted in
  `AppShell`), and the pure rules in `channelModel.ts`. `home/` is the
  start page at `/home` (`HomePage`): quick actions, pinned and recent chats
  read through the sidebar's chat queries (`chat/sidebar/useChatList`), and
  today's events through the Calendar page's day-view query. `chat/` is Phase 10's
  surface: one layout route for `/`, `/c/<id>` and `/folders/<id>`
  (`ChatPage`; a folder's page above the message box is `FolderHome`), `useChatSession` (load, send, stream over the socket, stop,
  regenerate, save), `ChatMessages`/`MessageActions`, `ChatInput` with
  `InputMenus` (`AddMenu`, the + menu), `ComposerSheet` (the same choices in the phone's sheet), `ChatPlaceholder` (a new chat's greeting and suggested prompts) and `useAttachments`, `ModelSelector` (with
  `modelPickerStore.ts`, whose `openModelPicker()` opens the picker from
  code), `ChatControls`, `canvas/` (the canvas, CNV: `Canvas.tsx` and `CanvasPanel.tsx` the
  panel, `DocumentCard.tsx` the reply's cards, `useCanvas.ts` the `?canvas=`
  state and history, `useCanvasAutoOpen.ts`, and `views/`, one renderer per
  kind, with `SandboxedHtmlFrame.tsx`, the scripts-only frame; the editor:
  `useDocumentEdit.ts` the draft and the save, `useDocumentVersions.ts` a
  document's saved versions, `useWriteBack.tsx` Save to workspace (one
  request at a time, and its Replace dialog), and `present.ts`'s `canEditDocument` and
  `withVersion`; the comparison: `views/ChangesView.tsx`, a diff of two
  versions, over `lib/utils/lineDiff.ts`, the line diff; the page editor:
  `views/HtmlEditView.tsx`, the source and the sandboxed preview side by side,
  and `present.ts`'s `editabilityOf`; a CSV edited as a table:
  `views/CsvEditView.tsx` over `lib/utils/csvTable.ts`, its faithful model;
  a cited knowledge file:
  `views/KnowledgeFrame.tsx` and `views/PassagesNote.tsx`, opened from
  `CitationDialog.tsx` as `?canvas=file:<id>`), `ChatMenu`,
  `ChatTitle` (the header's title with Rename, Pin and Tags), `JumpToLatest`,
  `DropOverlay` (the drop target for files), `TemporaryNotice` (the
  temporary-chat switch and chip), `ErrorReply` (a failed reply, FBK-4),
  `GenerationInfo` (a reply's tokens and speed), and `sidebar/` (the chat
  list, `ChatList.tsx`, with its folders and search; `usePinChat` pins a chat for the sidebar and the
  header alike). Its pure rules are in `src/lib/chat/` (history tree,
  request body, sources, attachments, import, `drafts.ts`, the message
  box's unsent text per chat in `sessionStorage`, `documents.ts`, the pure
  function from a chat's messages to its canvas documents (and to a cited
  knowledge file, `knowledgeDocument`), and
  `htmlPolicy.ts`, the content-security policy put in front of a fenced
  block's HTML, kept equal to the server's by a test) and its
  Markdown in `src/lib/markdown/` + `src/components/chat/markdown/`
  (`useScrollEdges.ts` shades the hidden edge of a code listing or an
  equation that scrolls).
  `src/components/chat/CodeSurface.tsx` is the one highlighted, line-numbered
  code surface: the canvas's Source view and, with a transparent textarea over
  it, its editor (`/ui` imports it); `src/lib/markdown/highlight.ts` is the
  one highlight.js instance it and the chat's code blocks share.
  `src/components/chat/UserBubble.tsx` is the bubble a user's message sits
  in, shared by the chat and Benchmarks > Answers' prompt.
  `src/components/chat/ReplySteps.tsx` shows a reply that has structured
  output as it happened: its texts and, between them, each step (thoughts,
  tool calls with their input and result), built by
  `src/lib/chat/replySteps.ts`.
  `src/components/chat/PlanList.tsx` is the model's plan pinned above the
  message box (the `create_tasks` checklist) and its steps (`PlanSteps`,
  also Activity's Plan section), its state in `src/lib/chat/tasks.ts`.
  `src/components/chat/ContextMeter.tsx` is the context meter under the message box
  and the breakdown behind it (`ContextBreakdown`, Activity's
  Context section), its arithmetic in `src/lib/chat/contextMeter.ts`.
  `src/routes/chat/ChatSidebar.tsx` is Activity (the chat sidebar until 2026-12-19), the side panel's
  occupant beside the canvas, and its one header button
  (`ChatSidebarButton`); its open state and place are in
  `src/lib/stores/uiStore.ts` (`chatPanel`), where the Controls shortcut
  reaches them. It is one summary with the sections Plan,
  Agents, Files and Context, and Controls (`ChatControls.tsx`) as its other
  view. The Agents section (`AgentsList.tsx`, data from
  `useSubagents.ts`, helpers in `src/lib/chat/subagents.ts`) lists a chat's
  sub-agents; `SubagentBanner.tsx` heads a sub-agent's own chat. The Files section
  (`FilesList.tsx`, data from `useWorkspaceFiles.ts`, helpers in
  `src/lib/chat/workspaceTree.ts`, downloads in `workspaceDownload.ts`)
  browses the chat's sandbox workspace.
  `src/routes/chat/PendingWorkspacesDialog.tsx`, mounted by `AppShell`,
  asks the user to keep or remove a sandbox workspace that expired or
  stands in the way of the per-user cap.
- **`src/lib/apis/`** — the SvelteKit app's `src/lib/apis/**` ported
  verbatim (six files `@ts-nocheck`ed for inherited looseness), plus
  `benchmarks/profiles.ts`, new code for the profile CRUD endpoints that
  never had a frontend, and `files/versions.ts`, typed, for a file's saved
  versions (`/files/{id}/versions`, the canvas editor's save).
- **`src/lib/auth/`**, **`stores/`** (Zustand: auth, config, UI),
  **`socket/`**, **`i18n/`** (i18next setup and the one shipped locale, `en-US`),
  **`push/`** (this device's notifications: `device.ts` subscribes it, `presence.ts` reports whether the page is on screen; the service worker is `public/sw.js`),
  **`query/`**, **`utils/`** (only the functions from the SvelteKit app's
  `utils/index.ts` that ported pages actually use, plus small React hooks: `useDebouncedValue`, `useDebouncedCallback`),
  **`access/`** (`accessGrants.ts`: the pure grant-rewriting rules behind
  `AccessControl`; `useAccessGrants`, the save-on-change state of the skill,
  prompt and tool access dialogs, which shows the grants the server stored), and **`settings/`** (`userSettings.ts`: the user's saved
  UI settings through TanStack Query, for model pinning; `useConfigDraft`
  and `useAdminSaved`, the load-edit-save pattern of the admin tabs;
  `useSettingsUrl`, the `?settings=` param; `useThemeChoice`, the theme
  applied at once and saved with the account).
- **`src/lib/emoji/`** — emoji data and shortcode lookup behind
  `components/common/EmojiPicker`.
- **`src/styles/global.css`** — the Tailwind v4 entry and the shadcn Nova
  preset's design tokens.
- **`src/styles/standard.css`** — the interface standard's tokens
  (`docs/guides/ui-standard.md`), which are the app's theme, and the rules
  that bring the shared components to it; `standard.contrast.test.ts` checks
  the contrast ratios the standard promises, and `standard.ratchet.test.ts`
  holds the count of bypasses to **`ui-standard-baseline.json`** (in
  `apps/web/`), which only shrinks. **`src/lib/ui/contrast.ts`** is
  the WCAG arithmetic both use; `src/lib/ui/useCopy.ts` is every copy
  control's "Copied" and refusal toast (FBK-3); `src/lib/ui/useUnsavedChanges.ts`
  is a page's 'Discard changes?' guard (FRM-3); `src/lib/ui/unsavedWork.ts` is
  whether a reload would lose something; `src/lib/ui/pageTitle.ts` is the route
  `handle` and title format (LAY-5), `focusSource.ts` marks keyboard focus
  (A11Y-1), `returnFocus.ts` returns focus to what opened a layer (NAV-4) and
  `outsideMedia.ts` decides which addresses are on another site, for
  `components/common/OutsideMedia`, the box that asks before loading one (CNT-9). **`src/routes/ui/`** is `/ui`, the
  standard's demo page (public, static); its `canvas.tsx` is a mock of
  the canvas's editor and its Changes view (`docs/plans/canvas.md`, Phases 3 and 4; the real one is in
  `routes/chat/canvas/`), beside a demo of the real `SidePanel`; its
  `chatSidebarDemo.tsx` shows the real Activity panel with invented contents.
- **`e2e/`** — Playwright, against the built app: `static-server.ts` serves
  the build (made into `.astro/e2e-dist/` by `playwright.config.ts`'s
  `webServer`) the way `main.py`'s `SPAStaticFiles` serves `dist/`, with a
  502 for the backend's paths. The exception is `dev-server.spec.ts` (its
  own project), which checks `src/middleware.ts` against `astro dev` on
  `:5175`; `global-teardown.ts` force-stops that daemon after a run. Other
  specs import `test` from `e2e/test.ts`, not
  from `@playwright/test`: it auto-applies `no-socket-proxy.ts`, which
  answers the app's Socket.IO connection in the browser and never
  completes the handshake (it began as the fix for a proxied websocket
  that crashed the dev server the suite used to run against). `accessibility.ts`
  is the axe scan the page specs call; `ui-screenshots.spec.ts` compares `/ui`
  with the pictures in its `-snapshots/` folder. `workspace-helpers.ts` is the shared session/config mock for
  the workspace and admin specs; `fake-socket.ts` is a minimal Socket.IO
  server (over `page.routeWebSocket`) for specs that need live events.

### `apps/desktop/` (Electron)

The desktop app. `docs/guides/desktop.md` covers usage; this is a
structural summary.

- **`src/main.ts`**: the lifecycle. It holds the startup paths (attach,
  adopt, own, remote), the app and dialog windows, shutdown, the menu, what
  windows may open, and the dialog's IPC handlers, which check their sender.
- **`src/stack.ts`**:
  - the start decision and the UI-staleness check;
  - crash adoption (`owned.json` against `/proc/<pid>/stat`, and the address
    and checkout it records), or stopping a mismatched stack, or waiting for
    one a crashed launch was stopping;
  - the `make backend` / build / `compose down` commands, run in a login
    shell;
  - `stopGroup()`, one SIGINT (none for a stack already sent it) and a
    bounded wait;
  - `probe()`, `fetchText()` and `LogTail`;
  - `isOwnDevServer()`, whether `:5174` is this checkout's `make frontend`.
- **`src/updates.ts`**: finding, classifying and applying an update in place
  (snapshots through git, `RULES`, the offer the page sees), with the parts
  that touch the stack passed in.
- **`src/progress.ts`**: the progress dialog's step reducer, driven by the
  Makefile's and the backend's `==> ` markers.
- **`src/config.ts`** (settings in `~/.config/Local LLM/config.json`: pure
  parsing, plus reading it and writing changed fields over it) and
  **`src/policy.ts`** (navigation and permission rules, pure).
- **`src/preload.ts`**: the app window's bridge (`window.lllmDesktop`, with the
  update on offer), the seam for future native features. **`src/status-preload.ts`** is the
  dialog's bridge.
- **`static/`**: `status.html`/`.css`/`.js`, the progress and settings
  dialog and the Start Options window; `static/fonts/` holds its Atkinson Hyperlegible Next and Mono
  (latin woff2) with their OFL licences, and `mark.svg` is a copy of the
  web app's `favicon.svg` (the mark) for its header.
- **`test/fixtures/`**: `make backend` logs the progress tests replay.
- **`electron-builder.yml`**: the `.deb` (and the untested `.rpm`, Arch, Windows
  and macOS packages) and its fuses.
  **`scripts/build-info.mjs`** records the checkout and commit a build came
  from.
  `tsconfig.json` type-checks everything and `tsconfig.build.json` emits
  the app.

## `Makefile`

Root-level process lifecycle and CI-mirroring checks: `make lint`/`make secrets`/`make
test`/`make check` (the same commands as `.github/workflows/ci.yml`'s jobs,
`make test-desktop` among them; see `docs/guides/testing.md`), `make desktop`
(the desktop app from the checkout), `make backend` (Postgres +
`apps/server`'s `uvicorn --reload` on `:4000`, with `DATA_DIR` pinned to
`apps/server/data`, Postgres torn down
on exit including Ctrl-C; it also serves `apps/web/dist` at `/`), and
`make frontend`, alias `make astro` (`apps/web`'s `astro dev` on `:5174`,
proxying to `:4000` — added Phase 3 as `make astro`, renamed in Phase 11e
when the Svelte `make frontend` went; works around
that Astro version's `dev` command always daemonizing, see the target's own
comment). Replaces `scripts/` (deleted in Phase 2c of
the migration, 2026-09-18 — see `docs/decisions.md`), which held
a shell orchestrator, `lllm-*` commands, and a Rich/plain terminal CLI
(`llama_console.py`, backing `lllm-profiles`/`lllm-check`/`lllm-vram`) with
no replacement of its own; those diagnostics now live in the app's own
Server page, same as serving itself since
Phase 2a/2b. What each target does is in [`AGENTS.md`](AGENTS.md)'s
"Commands" section and `make help`, and the check targets in
[`docs/guides/testing.md`](docs/guides/testing.md); this entry is a
summary, not a replacement.

## Local/generated (not tracked)

Present on disk but gitignored — won't show up in `git ls-files`, but worth
knowing about when navigating the filesystem directly:

- **`.vscode/`** — editor config (currently empty).
- **`experiments/*/output/raw/`** — each experiment's raw output (chat
  exports, captured requests), kept on the machine that ran it only.
- **`.claude/`**'s local state — `settings.local.json` (personal permission
  allowlists), `worktrees/` (agent
  checkouts), both gitignored, and scheduled task locks, which are not. `.claude/skills/`,
  `.claude/agents/` and `.claude/settings.json` beside them **are** tracked (see above).
- **`.omc/`** — runtime state written by the oh-my-claudecode Claude Code
  plugin (session state, notepads, project memory), at the root and in any
  subdirectory a session ran from; gitignored.
- **`logs/`** — local logs. On a checkout that has one,
  `llama.db.retired-<date>` is the old SQLite store from before 2026-09-08;
  its Postgres backfill was lost with the old database on 2026-10-09, so that
  file is the only copy of that history. Absent on the current machine.
- **`apps/server/data/`** — the backend's `DATA_DIR` (pinned by the
  Makefile): uploads, caches, the Benchmarks section's fetched datasets and calibrations,
  answer exports and reports. Created at boot if missing. A checkout from
  before 2026-10-10 has it at `apps/server/backend/data/` until moved.
- **`apps/server/.venv/`** — the backend's own virtualenv (uv's default
  location),
  bootstrapped by `make backend` on first run. The only Python virtualenv in
  this repo since Phase 2c deleted the root `.venv/` along with `scripts/`.
- **`apps/web/node_modules/`**, **`apps/web/dist/`**, **`apps/web/.astro/`** —
  the new frontend's dependency tree, production build output (served at
  `/` when present — `FRONTEND_BUILD_DIR` in `apps/server/local_llm/env.py`),
  and Astro's generated type cache (plus `.astro/e2e-dist/`, the e2e
  suite's build). `bun.lock` beside them **is** tracked.
- **`apps/web/test-results/`**, **`apps/web/playwright-report/`** — Playwright
  output from `bun run test:e2e`.
- **`apps/desktop/node_modules/`**, **`apps/desktop/dist/`** (tsc output),
  **`apps/desktop/release/`** (electron-builder's packages). The app's own
  state lives outside the repo, in `~/.config/Local LLM/`.
- **`__pycache__/`** — Python bytecode cache, scattered under `apps/server/`.
