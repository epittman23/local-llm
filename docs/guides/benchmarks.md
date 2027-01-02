# Benchmarks: testing serving configurations

The admin-only Benchmarks section (`/benchmarks`) serves, tests, compares,
reports on and tunes local llama.cpp configurations. This guide covers how
it is built, what each page does, and how results are graded and compared.
Serving itself is in [llama-cpp.md](llama-cpp.md) and the recorded GPU and
throughput data in [telemetry.md](telemetry.md).

## Architecture

Benchmarks is not a second app. It is a set of pages inside the same app
as chat, started by the same `make backend` described in [Running
it](../../README.md#running-it)
(port `4000`; `make frontend` adds a dev server on `5174`),
and reached through its own entry in the sidebar (`apps/web/src/components/
layout/Sidebar.tsx`) — admin-only, like Playground, rather than a tab under
Admin like Analytics, since eight interactive pages do not fit
a settings panel. A `benchmarks.enable` config flag (`ENABLE_BENCHMARKS`,
the **Benchmarks** switch in Admin > Settings > General, surfaced to the
frontend as `enable_benchmarks`) gates whether the entry shows at all.

Those are the whole port table, apart from the services `make backend` runs
in containers:

| what | port | started by |
| --- | --- | --- |
| Chat + Benchmarks UI and API (uvicorn, serving `apps/web/dist`) | `4000` | `make backend` |
| UI dev server with hot reload (optional) | `5174` | `make frontend` |
| optuna-dashboard over the pre-screen's studies (optional), always `127.0.0.1` | `8091` (`LLLM_OPTUNA_DASHBOARD_PORT`) | the Pre-screen page |
| `llama-server` with an embedding model (optional), always `127.0.0.1` | `8092` (`LLLM_EMBED_PORT`) | the Server page |

`make backend` still owns Postgres's (and Redis's) lifecycle (`infra/docker-compose.yml`),
starting it before uvicorn and tearing it down via a trap when uvicorn stops,
Ctrl-C included. See [Running it](../../README.md#running-it) for the full command sequence.

The GPU telemetry recorder runs under the backend's venv and writes with
`psycopg` directly. It runs as a
**separate subprocess**, not a task inside the backend's own event
loop, and that part is unchanged on purpose: the whole reason it was ever a
subprocess was so a recording survives a crash or restart of whatever started
it, and folding it into the backend's event loop would trade that guarantee
away for no benefit.

## The pages

Benchmark running, grading, comparison, reporting and tuning are not shell
functions any more. `lllm-test`, `lllm-compare` (`lllm-test compare`),
`lllm-report`, `lllm-tune` and the standalone `lllm-web` dashboard were
retired outright on 2026-09-08, and the whole suite now lives inside the
app itself, as an admin-only **Benchmarks** section at
`/benchmarks`, served by the same `make backend` as the rest
of the app rather than a separate process or port. See the sections
below for the harnesses themselves. `/benchmarks` opens on the Overview.
Since 2027-01-01 the section has four tabs in three groups (Overview | Run,
Tune | Results). Tune and Results each still hold several pages, listed
in a second strip (Pre-screen, Tune sweep; Compare, Answers, Report), at the
addresses they had, until each is rebuilt as one page
([the plan](../plans/benchmarks.md), phases 12 and 13). A line above every
page says what is served, or which run is being recorded, and links to the
[Server page](#the-server-page). A chip beside the tabs names the running job (a pre-screen, a tune
sweep, a Tests job with how many items it has graded, a retrieval job) and
links to its page; a retrieval job has no page yet. Both ask again every 10 s
on every page, so they read light answers only: `GET
/benchmarks/live/status` names the recorded run without reading its samples,
`GET /benchmarks/tests/status` names the Tests job and how far it is
(`{active, job, suite_run_id, started_at, progress}`, from the job's log,
without holding its stream open), and `GET
/benchmarks/tune/recent` carries `running`, whether this backend's sweep task
is alive, and `running_sweep`, which sweep that is. A sweep a dead backend left without a verdict reads `running` in the
list until it is resumed, and the chip goes by the task, not the row; Tune
calls such a sweep Interrupted, in its picker and its result, and enables
Resume sweep for it (resume closes it first and continues from the rounds
already finished, and refuses a sweep still open under a live tuner in
another process, such as a second backend on the same database):

- **Overview** (`/benchmarks`) shows three things. *Now* is the running job:
  its progress, the time left at its mean pace so far, and the outcomes, or
  the last thing to finish when nothing runs. *Leaders* (`GET
  /benchmarks/overview/leaders?tier=`) is the best pass rate on each benchmark
  of one tier, with its 95% interval and Compare's own test against the next
  best. Local models answering as a chat, local models asked directly and
  cloud models each have their own leader, since their results are never
  compared. Where a benchmark was asked in more than one way (another system
  prompt, answer budget, date window or dataset version), the way asked last
  is shown, once a setup has answered at least 95% as many items that way as
  any did another way; a shorter tier or date window therefore keeps the older
  way in view, and Compare shows both. A setup must have answered at least 95% as many items as the
  fullest one beside it to lead or come next, so a cancelled run or a slice
  does not; a run or sweep still going on is left out. *Recent* (`GET
  /benchmarks/overview/recent`) lists what finished, the last first. A tune
  sweep is one entry, not one per candidate, and so is a retrieval start,
  whatever number of setups it scored. Neither list is polled: both are read
  again when a job ends.
- **Run** (`/benchmarks/run`; `/benchmarks/tests` redirects there) gives a model
  a tier of test items, or one item. *What answers* is chosen once for both.
  **Chat**, the default, answers through a Workspace model entry, as
  [harness mode](#through-the-app-harness-mode) describes, and where it runs
  follows from the entry: an entry on the local `llama-server` runs on this
  machine, any other on its own connection, which is paid for. The page opens on
  an entry for the model being served, or else on a local one, never on a cloud
  one, and a cloud tier run asks before it starts. **Bare model** sends the items
  straight to the served model, with or without a system prompt. When the model
  a run needs is not served, the page names it, holds both Run buttons and links
  to Server with its profile chosen; fetching and checking datasets need no
  model. The page knows a server only through the Server page's check and
  recorded run, so a `llama-server` started outside the app, which
  neither sees, keeps a local run held too (an owner decision of 2026-11-16:
  start it from Server). If that check itself fails, the page says so and
  leaves the refusal to the server.
  *Tests* takes a tier (smoke, standard, full), a time limit per item, any of
  the tier's benchmarks and, under Advanced, a slice, LiveCodeBench's dates and
  resuming. *One item* is answered on the page and not recorded.
  While a run goes on, its progress takes the place of the forms: items done of
  the total, the pass rate, elapsed time and an estimate of the time left, the
  item being answered, the outcomes so far and the latest answers, with a link
  to the run in Answers. A reload shows the same, since the job itself says what
  it was asked. *Datasets* is folded at the foot.
  A job runs in-process and streams one structured event per graded item over
  SSE, so stopping it stops the loop directly, and every item is its own
  committed transaction, so a stopped run can be resumed. The server keeps each
  job's events (a run, fetch, reference check or one item) until the next job
  starts, and `GET /tests/stream` replays them from the start to every
  reader before following the job live. So leaving the page and coming
  back, reloading it or opening a second tab picks the running job up
  where it is, or shows the last one finished with the time it took. A
  backend restart clears it, and the page opens empty until a job runs.
- **Compare** (`/benchmarks/compare`) and **Answers** (`/benchmarks/answers`)
  read the same tables and the same stored responses the old `lllm-test
  compare`/`lllm-test answer` printed, through the same underlying query
  logic, ported into the backend rather than rewritten. A row of Compare's
  Failures view opens its item in Answers
  (`?run=<suite run>&benchmark=&item=`). Answers' run list
  (`GET /answers/runs`) includes each run's `config_id`. While Tests grades
  the run Answers shows, Answers reads its rows again every 5 s, so new
  answers appear without a reload and the count says "so far"; the run list
  is read again when a job starts or ends, and both when the window regains
  focus.
- **Report** (`/benchmarks/report`) and **Tune** (`/benchmarks/tune`) drive
  the same code `lllm-report`/`lllm-tune` did: Report renders the same
  design-audited markdown and PNGs unmodified, rather than inventing a
  second output path through the statistics; Tune runs the same
  round-elimination search as an in-process, checkpointed async sweep with
  its own port-guarding and cooldown logic, in place of a CLI subprocess —
  it drives `serving/launcher.py`'s `ServeProcess` directly for each
  candidate (Phase 2b, 2026-09-17) and fingerprints one in-process with
  `serving/fingerprint.py`'s `config_id()` before serving it, rather than
  shelling out to `lllm-serve`/`lllm-config-id`.
  Tune opens on the latest sweep (or the one in `?sweep=`) with its outcome
  first: the verdict, the winner's generation speed against the profile's
  settings (the median log ratio, shown as a percentage), and links to the Server page
  with these overrides, Create profile version (which opens the profile's
  Edit form prefilled; nothing is saved until Save) and Compare.
- **Pre-screen** (`/benchmarks/prescreen`, since 2026-10-28) runs llama-bench
  over a grid of offload and batch flags to find the configurations worth a
  Tests run. See [The pre-screen](#the-pre-screen) below. It names its
  default grid, explains Sampler and Trials, and offers each candidate to
  Serve or as a new profile version. A `?sweep=` the server does not have
  says so in place, with a way to the latest.

The adapter/suite TOMLs and system-prompt text files moved with the code,
into `apps/server/local_llm/benchmarks/data/`; they no
longer live at `tests/adapters/`, `tests/suites/`, `tests/tuning/` or
`prompts/system/` in this repo. The datasets themselves are fetched, not
vendored, into the backend's own `DATA_DIR` on first use.

Direct database access, replacing `lllm-db`, is a normal Postgres client
against the app's own database — `psql "$DATABASE_URL"`, or anything else
that speaks that connection string — rather than a bespoke wrapper: every
table from the old schema is there under a `benchmark_` prefix (`config` →
`benchmark_config`, `result` → `benchmark_result`, and so on — see [The
tables](telemetry.md#the-tables)).

## The Server page

`/server` is a page of its own in the sidebar, after Benchmarks and for the
same accounts (an account that had already arranged its sidebar finds it under
More). Since 2027-01-01 it replaces Benchmarks > Serve and Live, whose
addresses redirect to it with their query. It has three parts:

- **Chat model** starts and stops `llama-server` from a profile. While nothing
  is served it holds the profile, **Manage profiles**, and, folded, the
  profile's details, this start's overrides and the command with the
  `config_id` the run would be recorded under. Serving is held while a
  pre-screen, a tune sweep or a retrieval job has the machine, and the page
  says which. A server that stopped on its own is named, with the end of its
  log, until the next start. While a model is served the page shows the
  *running* server's own facts, which a newer version of its profile does not
  change: its state (Loading, Serving), how long it has been up, its context,
  its `config_id`, and whether a test run is using it. **Switch profile**
  serves another in its place, after saying what that stops, with the new
  profile's own settings. **Stop model** asks first when a test run is using
  the model, and then ends that run; the server itself refuses an unconfirmed
  one (409). The log is open while the model loads and folded afterwards.

  The profile and overrides are in the address
  (`?profile=&ngl=&ctx=&threads=&parallel=&ot=&reasoning=&spec=`), which
  fills the start and never starts anything (`spec=off` drops the profile's
  speculative flags, and any other `spec` text, a Tune winner's flags, is
  offered in the select and replaces them for that run, on the link's own
  profile only: after a switch to another profile the flags are dropped, and
  they come back on a switch back). `spec` text holding anything but
  speculative-decoding options, such as `--host 0.0.0.0`, is never taken: the
  page names it as needing a profile version, and the server refuses it with
  a 422 (llama-cpp.md). A link opened while a model is served waits until it is
  stopped. `?edit=<profile>&def.<field>=…` opens a new profile version
  prefilled, saved only on Save.
- **Live** is there while a model is served or a run is recorded. It polls
  every 5 s, to match the recorder's own sample interval. The
  requests the app's own tests sent (llama-server counts none itself) and the
  prompt and generation speeds worked out from the server's counters lead.
  Four tiles follow: peak video memory with its headroom, GPU utilisation while
  busy, power and temperature, each with a line of the samples seen since the
  page opened. The tables, with the spread over the run and the latest samples,
  are folded under **Every measurement**. Memory is the whole card's, not
  the model's alone. A server this page did not start, such as a Tune
  sweep's, is named here, with **Kill server**.
- **Embedding model** starts and stops the second, CPU-only server
  ([below](#a-served-embedding-model)), and shows its state, its log and
  whether a retrieval run is using it. It cannot be stopped during one. Its
  profile is `?embed=` in the address.

## Correctness, not just speed

Serving configurations used to be judged on speed alone. The telemetry above
records throughput, GPU behaviour and per-request timings in detail, but until
2026-08-30 nothing recorded whether a configuration that ran faster also
answered *correctly* — which is the question that decides whether local
inference can replace OpenRouter.

The Benchmarks section's Run page now runs items from published benchmarks,
grades them with each benchmark's own test code, and records the result
beside the serving telemetry.

**Nothing in this repository states an expected answer.** Every item and every
verdict comes from the dataset. The files under
`apps/server/local_llm/benchmarks/data/adapters/` (moved
there from this repo's own `tests/adapters/` on 2026-09-08, along with the
code that reads them) describe only *adaptation* — how a completion-style
stub becomes a chat turn, which harness grades it, how long it may run.

Adaptation is still an input to the measurement, so each adapter is
fingerprinted: `adapter_sha` is the first 12 hex of a sha1 over its
`prompt_template`, `[item]`, `[filter]` and `[check]`, recorded on every result
and part of the Compare page's grouping key. It covers the parsed fields rather than
the file's bytes — an adapter carries the prose explaining its own shape, and
hashing that would file a comment edit as a measurement discontinuity. What it
buys is that editing a `prompt_template` can no longer make old and new results
silently incomparable, which is the same failure `config_id` prevents for
serving flags and `system_sha` for system prompts.

A **corrected `prompt_template` should be treated as a new benchmark**, not a
better version of the old one. The ds1000 template was corrected on 2026-09-04
(it told every item to assign `result`, which was false for 194 of the 511
in-filter items); rows recorded before that carry a NULL `adapter_sha`, show as
`?` on the Compare page, and are not comparable to rows after it.

## Page actions

| Page / action | What it does |
| --- | --- |
| Run → One item | Ask and grade one item, answered as chosen under What answers, and show the outcome and the answer. Pick a benchmark and an item id (e.g. `HumanEval/0`). Stop ends it at once. **Not recorded**: a one-item run would land in every comparison that spans tiers. It says when a suite here would leave the item out (the library filter, an item the adapter names to leave out, or a reference solution that fails here) |
| Run → Tests | A whole `smoke`/`standard`/`full` tier. Any of its benchmarks can be left out, and Resume the previous run continues the most recent run of that tier. The window dates include LiveCodeBench, drawn from that window; without them it is left out |
| Run → What answers | Chat, through a Workspace model entry ([harness mode](#through-the-app-harness-mode)), or Bare model |
| Run → Bare model → System prompt | Send the selected system prompt with every item of that run — see below |
| Run → Datasets | Each benchmark's dataset: its item count and pinned revision, and its calibration (gradeable items, or why it is stale) |
| Run → Datasets → Fetch datasets / Refetch datasets | A vendored dataset (every one but LiveCodeBench) downloads nothing: Fetch only verifies its file and reports "in the repository, verified". LiveCodeBench downloads the increments ticked under the table, streaming progress; Fetch keeps one already on disk, Refetch (after a confirmation) downloads it again, and a failed or cancelled download leaves the increments already there whole |
| Run → Datasets → Check reference solutions | Grade every dataset's own reference solutions (LiveCodeBench has none, and says "not calibratable"), several at a time, streaming each verdict against the total of every dataset checked, and write the calibrations; cancelling writes none |
| Compare | Rank models and configurations — see below |
| Compare → export answers | Write a whole suite run's stored answers back out as flat markdown files, for grepping/diffing/archiving outside the app |
| Answers → view one | Render one stored answer as markdown directly in the browser |
| Report | The statistical comparison, rendered to the page, without running anything new |
| Pre-screen → Start / Cancel | Run llama-bench over the chosen profile's pre-screen grid, as an Optuna study; Cancel (after a confirmation) stops the point being measured and keeps the rest |
| Pre-screen → Start dashboard | Start optuna-dashboard over the pre-screen's studies, on `127.0.0.1:8091` only, and link to it |
| `psql` (or any Postgres client) against `DATABASE_URL` | Raw access to the app's own database (the `benchmark_*` tables) |

The Run page runs one job at a time (a tier run, a fetch, a selfcheck or one
item), and none while a tune sweep runs, nor a sweep while one of them does: a
fetch would change the datasets under a run, and each competes with a sweep for
the server and the CPU it measures. A pre-screen runs alone too: it refuses to
start while a model is served, a sweep or a Tests job runs, or another process
records a run, and each of those refuses to start while it runs, since they
share one GPU. A retrieval job (below) runs beside none of them either, though a
served model may stay up.

## The pre-screen

The Pre-screen page (`/benchmarks/prescreen`) is a cheap first pass before
Tune or a Tests run. It runs `llama-bench` (beside `llama-server` in
`LLAMA_BIN`) over a grid of the flags llama-bench can measure: `-ngl`,
`--n-cpu-moe`, `-b`, `-ub`, `-t`, the cache types and flash attention. It
reports which configurations fit and which are fastest, so the configurations
that are worth a model load and a run of items are the only ones that get one.

**Not a serving measurement.** llama-bench measures the model at a
test-sized context (`-p 512 -n 128` by default), with no server, no chat
template and no speculative decoding. Its numbers are kept in their own
tables, never shown on Compare or Report, and the page's candidate table
says so in its title. A candidate is confirmed only by a Tests run of it.

**The grids** are `apps/server/local_llm/benchmarks/data/prescreen/<profile>.toml`,
one per profile, in Tune's format (`[knob.LLAMA_*] values = [...]`,
`[[constraint]] expr = "LLAMA_UBATCH <= LLAMA_BATCH"`), restricted to the
knobs above. They are separate from Tune's grids because Tune serves its
candidates, so its grids carry knobs llama-bench cannot measure. The shipped
grids leave the cache type out: at llama-bench's test context the KV cache is
a few MiB whatever its type, so only the load check can see what a quantized
cache buys at the profile's context.

**How a pre-screen runs:**

1. **Trial 0 is the profile's own configuration**, so every study measures
   what it is trying to beat.
2. **The search.** Under **grid** (the default up to 120 points) every point
   that satisfies the constraints runs once. Under **TPE** a seeded,
   multivariate TPE sampler proposes a trial budget's worth. A proposal that
   breaks a constraint is recorded as `invalid`, and one TPE repeats is
   recorded as a `repeat` and told the earlier result; neither runs.
3. **One llama-bench process per point**, in a process group of its own,
   with the GPU sampled every second for its peak VRAM, power, temperature
   and throttle reasons. A point ends `ok`, `oom`, `load_error`, `crash` (a
   signal), `timeout` or `parse_error`. It also ends `parse_error` if
   llama-bench reports measuring other flags than the ones asked for.
4. **Monotone pruning.** When a point runs out of memory, every later point
   that needs at least as much VRAM is recorded as `pruned` and not run, with
   the OOM point named. Such a point has as many GPU layers or more, as few
   layers' experts in RAM or fewer, and every other VRAM-sizing flag equal
   (threads aside). Grid points are walked from the least VRAM up so that
   pruning applies.
5. **What Optuna learns.** An OOM, pruned or invalid point completes with
   throughput 0 and a violated constraint, so TPE learns where memory runs
   out. A failure that says nothing about memory is a FAIL.
6. **Re-measurement.** The top three are measured again in fresh processes,
   since prompt processing has varied by 12-22% between repetitions here,
   and candidates rank on the mean of both measurements.
7. **The load check.** The leading candidates (3 by default) are loaded in
   `llama-server` at the profile's own context, with no telemetry recorded,
   until `/health` answers. The free VRAM is recorded, or `oom_at_ctx` if
   the load runs out of memory. A point can fit at llama-bench's small
   context and still run out at 64K.

The objective is generation speed (`tg`, the default, since generation
dominates wall-clock time on this hardware), prompt processing (`pp`), or
both, which ranks by Pareto front. Each candidate row lists what it changes
from the profile. `ngl` and `threads` can be tried at once as Server page
overrides; anything else (batch, ubatch, n-cpu-moe) needs a new profile
version, under the Server page's Manage profiles.

**One at a time, and it does not outlive the backend.** The orchestrator
runs inside the backend, so a backend shutdown stops a running pre-screen,
whether or not `LLLM_STOP_JOBS_ON_SHUTDOWN` is set, and so does a
`--reload` restart.

- **The shutdown waits for open streams, briefly.** uvicorn waits for open
  responses before that shutdown runs, so the page's live stream ends every
  30 s, and the page reconnects. An open Pre-screen tab delays a Ctrl-C or
  a reload by at most that long.
- **A sweep left open by a backend that died** (a `kill -9`, or a second
  Ctrl-C) is closed as `stale` when the next backend starts, before
  anything else can use the GPU. What it left running is stopped by its
  recorded process group, but only when `/proc` still names llama-bench or
  llama-server and that process started after the sweep did. A sweep whose
  recorded pid now belongs to a process that started later is treated as
  dead, not as running elsewhere.

**The Optuna dashboard.** Each pre-screen is an Optuna study named
`prescreen-<sweep id>`, kept in the `optuna` schema of the app's Postgres
(see [dependencies.md](dependencies.md#optuna)). The page's **Start
dashboard** runs optuna-dashboard (`python -m
local_llm.benchmarks.prescreen.dashboard`) as its own process on
`127.0.0.1:8091`. It shows each study's history, Pareto front and parameter
importance, and its trials match the page's points by trial number.

- **Loopback only.** It always binds `127.0.0.1`, even with
  `LLLM_BACKEND_HOST=0.0.0.0`, because it has no authentication and can
  edit and delete studies. From another machine, use an SSH tunnel
  (`ssh -L 8091:127.0.0.1:8091 <host>`).
- **Deleting a study there removes only Optuna's copy.** The pre-screen's
  own tables are the record.
- **Its lifecycle.** It outlives a `--reload` restart, as a served model
  does (a pid file lets the next backend stop it), and is stopped only by
  `LLLM_STOP_JOBS_ON_SHUTDOWN`.

**First run on the GPU: 2026-11-20** (`qwen38`). Its 43 points and 3 load
checks all completed, with the result recorded in
[llama-cpp.md](llama-cpp.md#preflight-sweeps). The tests run against fake
llama-bench, llama-server and nvidia-smi binaries. The raw llama-bench commands the page
replaces are kept in [llama-cpp.md](llama-cpp.md#preflight-sweeps) as a
fallback.

The profile picker on the Server page names the serving profile whose alias
and `reasoning_effort` are used; the model name itself is read from the
running server (`GET /v1/models`) and a mismatch warns rather than
mislabels, since the profile describes an intended configuration while the
server is already serving something.

## Through the app (harness mode)

Without `harness_model` an item goes straight to `llama-server`, so a run
measures the bare model (Answer as > Bare model on the Run page). With
`harness_model` set on a Tests run (`POST
/api/v1/benchmarks/tests/run` or `/item`, the id of a Workspace model entry),
each item is answered the way a chat answers it instead:

- through that model entry, with its system prompt and params;
- with the builtin tools a chat with that entry offers, skills, memory and
  sub-agents included, but for the few below (until 2027-01-01 only the
  sandbox's `bash`, `view`, `write_file` and `str_replace`). Workspace tools,
  MCP servers and filters attached to the entry are not offered, and the run
  does not say so: an entry that relies on them is measured without them;
- as an account of its own that owns nothing (below);
- through the app's own chat pipeline (`benchmarks/evaluation/harness.py`),
  with a `temporary:` chat id of its own for each item
  (`temporary:benchmark-<hex>`), so the item itself writes no chat row or
  title. Nothing printed is captured as an image, and files written
  to `/workspace/outputs` are listed in the tool result but not stored in
  the owner's Files.

**The tools left out** are `BENCHMARK_EXCLUDED_TOOLS` in `utils/tools.py`:

- `search_web` and `fetch_url`: their answers change from day to day, and can
  hold the item's solution;
- `ask_user`: it waits for a person;
- `timer`, `notify`, the automation tools and the calendar tools: they reach
  past the item. A timer would call the model later, outside the item and
  outside the check on where its requests go;
- `generate_image` and `edit_image`: they send the prompt to the image engine,
  which may be a cloud one, past that check.

`create_tasks` and `update_task` are not offered either, as in any chat that is
not saved. A test holds the list of every builtin tool, so a new one has to be
reviewed before it can reach an item. Memory is on where
the server has it on.

**The account.** Those tools read the user's own notes, chats, memories and
knowledge, so an item runs as `lllm-benchmark` (`utils/benchmark_account.py`),
which owns nothing. The first harness run creates it, not a migration: on a
fresh install the first account becomes the admin. It has no password, every
token and API key for it is refused, and it is not counted as a user when the
app decides who is first. Admin > Users lists it as "Benchmark"; leave its role
as `user`, or the next run refuses to start.
Code in this process that acts as it may use any model and feature, as the
admin whose chat it stands in for may, but it is not an admin, so its tools
cannot open anyone else's data. What is shared with everyone is not shared with
it, for reading or writing. It reads:

- the skills that the admin who started the run can read, private ones included;
- the entry and the knowledge bases, files and notes attached to it, through
  read grants given for the item.

It is emptied before and after every item: what one item saved must not reach
the next, and a saved memory would change the system prompt. That removes the
grants and the sub-agents' chats too.

**Sub-agents.** `delegate_task` works as in a chat, with two differences. A
sub-agent asked for in the background runs while the item waits, since the
item has no saved chat to post a later result into. And a sub-agent is held to
the item's rules: the same tools left out, outputs listed and not stored, and
every chat request to the measured server alone. An item out of time ends its
sub-agents before the next item starts. Their requests count in
`harness_stats.rounds`.

**What the check does not cover.** It watches chat requests. Searching memories
or knowledge sends its query to the embedding engine, so with an external one
set in Admin > Settings > Documents, text from an item goes there.

An item may use both sandbox images, as a chat does; switching keeps its files.
Each item that runs code starts a fresh
ephemeral sandbox of its own (its chat id); that cold start (about 1.4 s
median on the laptop's 12th Gen Intel Core i9-12900H, measured at T29 on
2026-11-13, Kata 4.3.1 runtime-rs with Cloud Hypervisor v54.0, images
`2026-11-12.1`) is inside the item's `wall_ms`. The
harness releases the sandbox (`SandboxManager.release`) as soon as the item
ends, whether it passed, failed, errored or timed out, so the next item
starts from a clean `/workspace` and no idle sandbox holds a slot. The
release is not counted in `wall_ms`, and it never changes the item's
outcome. The harness puts a 60 s deadline on the release, which cannot cut
short a destroy already under way (Kata bounds that at
`DESTROY_TIMEOUT_S`, 60 s), so a release can take about 2 minutes; one
that fails or times out is
logged ("release of harness item ... failed or timed out"), and the idle
reaper removes what it left. A destroy that succeeded after the 60 s may
still be logged that way.

A run reads the app's model list again when the entry or its base model is
missing from it, because the list can still name the model served before. It
refuses an entry for a missing model only after that.

On the Run page this is Answer as > Chat, the default since 2027-01-02. Before
that it could be asked for only through the API.

**The model has to make structured tool calls** for the code interpreter to
run. On 2026-10-24, `qwen25c` (Qwen2.5-Coder-7B) wrote its `execute_code`
call (the Jupyter engine's tool, since removed) as JSON text in a code
fence instead, so `llama-server` never parsed it, no code ran, and a
harness run on it measured the bare model plus the entry's system prompt.
`qwen38` made a structured call; the code ran in Jupyter (historical: that
engine no longer exists); and a second round answered. That one item took 452 s, partly
offloaded and thinking. `harness_stats.code_runs` shows which case a run is.

**What it needs.** The model entry has to be on an OpenAI-compatible
connection that points at the `llama-server` being measured, for example
`http://127.0.0.1:8090/v1` in Admin > Settings > Connections. The code
interpreter has to be on, on the sandbox (a removed engine value in the
configuration leaves it off). Native function calling only.

**What it refuses.** A result is recorded only when the harness can vouch
for where it came from. The run stops, with `not recorded: ...`, when:

- the entry is served by any other URL (on a cloud run, by the `llama-server`
  on this machine), or its base model is missing;
- it turns streaming off, uses legacy function calling, or sets
  `max_completion_tokens` (in its own params or in the global model
  defaults);
- this server has no sandbox manager running, the
  manager's `ready()` gives a reason it cannot run sandboxes (named in the
  refusal), or either image's digest is unknown, so the spec could not
  name the image. The digests are read again for every item (each
  image's id as the backend last saw it), and an unknown one stops the run
  on any item, the first included;
- the entry is not offered the sandbox's code tools;
- a code run fails in the interpreter itself rather than in the code: on
  the sandbox, a sandbox that is unavailable, refuses the chat or fails in
  its backend, never the model's command failing or timing out;
- an item's calls ran in more than one sandbox: its
  sandbox was replaced between two calls, so its files were lost and the
  next call started on an empty `/workspace`. Between calls the sandbox is
  unlocked, so a session needing a slot while all `max_running` slots are
  busy evicts it once it has been idle 60 s (a slow local model often
  generates for longer than that between calls), and the idle reaper
  destroys it if `idle_minutes` is shorter than the gap (the default 30
  minutes is longer than the Tests form's default 15-minute time limit per
  item, but a limit above `idle_minutes` needs `idle_minutes` raised too, or
  a long gap between two calls can stop the run here). Either drops the chat's
  sandbox, so the next call runs under a new sandbox key, which is what
  this check catches. It does not catch a replacement under the same key:
  an eviction whose destroy fails or outlives Kata's `DESTROY_TIMEOUT_S`
  leaves the key mapped and in doubt, and the next call recreates it with
  an empty `/workspace`. That case is not detected; it shows only as the
  eviction's error in the log, in the context of the chat that evicted it.
  During a run, avoid running code in other chats, so a slot is never
  needed while all `max_running` (4 by default) are taken;
- a single upstream request would go anywhere but `127.0.0.1:<port>`, or on a
  cloud run anywhere but the entry's connection. It is stopped before it is
  sent, so the item never reaches that host. A redirect is not followed: where
  it points is checked the same way;
- no upstream request is seen at all;
- the request changes between items: the system prompt, the tools, any
  param, a skill, or either sandbox image's digest. That digest
  is the image's id as the backend last saw it (refreshed by its readiness
  check and by every sandbox create, never cleared), not one read from the
  item's own container: after the image is rebuilt during a run, the next
  create, this run's or another chat's, changes it and the run stops.
  That includes a resume, which continues under the
  spec its run was recorded with: a run started on Jupyter, before that
  engine was removed, cannot resume, since a new request is built on
  the sandbox and its spec differs. Start a new run instead.

**What is recorded.**

- **`harness_sha`.** A sha of what every item shares, read back from the
  item's first request actually sent upstream: the model entry, the system
  message, every tool offered, every other key of the request body (the
  sampling params, whatever their source), and the limits (at most 8 tool
  rounds, no tool approval), plus `code_interpreter_engine` from the
  configuration. Since 2027-01-01 it also holds `features`, `skills` (each
  offered skill's id with a sha of its text and files), `sandbox_images`
  (both images' ids as the backend last saw them, read again for every item),
  `user` (`lllm-benchmark`) and `file_context` (how the entry reads an attached
  file: `whole_file`, `retrieval` or `none`; no item attaches one yet), and,
  when `delegate_task` is offered, `subagents` (a sha of the sub-agent prompt,
  and the iteration and output limits).
  Earlier sandbox specs had `sandbox_image`, the `data` image alone, and keep
  their shas; none equals a new one (migration `7c3e5a9d1f46`).
  The harness can no longer start a Jupyter run, but a stored Jupyter spec
  keeps exactly the keys it had before the sandbox engine, so Jupyter-era
  shas still name their runs, and a sandbox-engine sha never equals one of
  them (migration `2c8cdc04929d` records this in `benchmark_schema_note`).
  `benchmark_harness` holds what each sha stands for. NULL means a bare
  request.
- **The reasoning effort.** `params.effort_used` is the effort the item was
  answered at, for bare runs and Tune too (since 2027-01-01): the one the
  request named, else the server's default from the recorded configuration,
  else `model default`; on a cloud target `provider default`. An older result's
  is worked out from its params and configuration when it is read; one with
  neither has none, shown as unknown.
- **What is graded.** Only the text of the message after the last code run,
  never the code the model ran on the way. The whole structured output is
  kept in `benchmark_answer.output`.
- **No llama.cpp timings.** llama.cpp reports them for the last upstream
  call only, so a speed read from them would mix one-call items with
  multi-round ones. Instead, `harness_stats` holds the rounds, the code runs,
  their total time and the output tokens, and `wall_ms` is the whole item.
- **Errors.** An error with the server still up is the item's
  `fail_error`. A server that stopped answering raises, as in the bare
  mode, and records nothing.

**The sandbox's telemetry.** With the code interpreter on, every `bash`
call also runs the package telemetry
([sandbox guide](sandbox.md#package-telemetry)): a few daemon calls, and
one more exec in the guest when the call ran Python or R, and the image's
hooks add a little to each Python or R exit. So passes per minute under
the sandbox engine are not comparable with sandbox runs from before T21
(2026-11-12). A harness item's `sandbox_package_events` rows carry the
run's `suite_run_id` as `harness_run_id` (the runner sets it on the
harness request), and `GET /api/v1/sandbox/packages` leaves them out
unless `include_harness=true`, so a benchmark run does not skew the
package report (checked on the laptop on 2026-11-13, T30).

**First runs on the sandbox engine (T31, 2026-11-13).** One `smoke`
harness run on the sandbox engine, the owner's choice over a full
HumanEval+ run (Q30 in the sandbox plan): suite run
`20261113T184249Z-a5bd34`, 24 items (HumanEval+, MBPP+ and DS-1000, 8
each, seed 20260830; LiveCodeBench left out without a date window),
through the Workspace entry `harness-qwen38` (base `qwen3.8-27b` on
`http://127.0.0.1:8090/v1`, the `assistant.txt` prompt, native function
calling), `harness_sha` `b8a5ad9285bc`, `config_id` `928cb960`.
Configuration: the laptop (12th Gen Intel Core i9-12900H, 62 GiB, NVIDIA
GeForce RTX 3060 Laptop GPU with 6 GB, driver 615.71.09, Fedora 44 kernel
7.2.8-200.fc44); profile `qwen38`, `Qwen3.8-27B-UD-Q3_K_XL.gguf`,
llama.cpp build 11875 (`f0fb5984b`), `-ngl 20`, `-c 16384`, `-t 12`,
`--parallel 1`, `-fit off`, flash attention on, q8_0 K and V cache,
batch and ubatch 512, `-ot output\.weight=CUDA0,blk\.64\..*=CUDA0`,
`--spec-type draft-mtp --spec-draft-n-max 2`, reasoning `medium`,
`--jinja`, `--metrics`, `-lv 4`, samplers temp 1.0, top-p 0.95, top-k 20,
min-p 0 (the harness sends
temperature 0 and `max_tokens` 2048 per item, which win), 5,586 MiB of
VRAM; Kata 4.3.1 runtime-rs with Cloud Hypervisor, sandbox images
`2026-11-12.1` (data image
`sha256:8f81055aa23d7d2ba0f34a79fbc7b6ff68c60922c95ac6664976af22a2323493`).

| Benchmark | Items | Passed | Minutes | Mean s/item | Items that ran code | Code runs |
|---|---|---|---|---|---|---|
| HumanEval+ | 8 | 6 | 60.8 | 456 | 8 | 8 |
| MBPP+ | 8 | 6 | 41.1 | 308 | 7 | 7 |
| DS-1000 | 8 | 5 | 44.7 | 336 | 6 | 10 |
| All | 24 | 17 | 146.6 | 367 | 21 | 25 |

That is 0.116 passes per minute. The failures were four `fail_assert`,
two `fail_error` from the model's own answers (DS-1000 102, an
`IndentationError`; DS-1000 229, a `SyntaxError`) and one item that ran out of the 900 s item timeout (HumanEval/163). Every
item's sandbox was released after it (none left, no release logged as
failed, no item refused for a replaced sandbox), and 91
`sandbox_package_events` rows over 21 item chats carry the run's id. A
model that "verified" its answer in the sandbox can still fail the hidden
tests: on Mbpp/102 it ran its own three asserts (all passed) and then failed
MBPP+'s first extra input, `'___python_program'`, which its function
mishandled. These numbers are not comparable with the bare runs above
(another mode) or with Jupyter runs (another engine, tools and system
message); they are the first sandbox-engine harness numbers. Historical, as
measured on 2026-11-13: the Jupyter spec they were compared with is `23f1179b8ecb`, from a one-item run on the
Jupyter engine through the same entry the same day
(`20261113T183842Z-6c10fd`, HumanEval/1, passed without running code):
engine `jupyter`, tool `execute_code`, no image. Even the two specs'
`system_sha` differ (`8e0e2749c142` and `2da32069fd89`), since each engine
appends its own code interpreter prompt to the entry's.

**Kept apart.** Compare and Report never pool two harnesses, or a harness
with bare results ([Comparing](#comparing--the-compare-page)). A resume
continues only a run in the same mode and on the same target. Like the system
prompt, the harness is not part of `config_id`.

### A cloud target

`target` on a Tests run or a single item says where the items go (API only so
far, since 2027-01-01). `local`, the default, is the `llama-server` being
measured. `cloud` answers through the entry's own connection, which can be any
OpenAI-compatible one but that `llama-server`, and needs `harness_model`
(without it the request is a 422).

- **It is stated, never guessed.** A cloud run sends the items to that provider
  and is paid for, so an entry on the other kind of connection is refused
  rather than followed.
- **What leaves the machine** is the entry's prompt, the public dataset's items
  and what the item's tools return. The benchmark account owns nothing, but the
  skills offered are those of the admin who started the run, and what the entry
  attaches can be read too.
- **Every request must stay on that connection**: same scheme, host and port,
  and below its path. Anything else is stopped before it is sent, a redirect is
  not followed, and the run ends. A sub-agent's requests are held to it too.
- **No serving configuration.** `config_id`, `run_id` and `profile` are empty
  and `model` is the connection's model id. The harness spec gains `target` and
  `connection` (the host, and the port when the URL gives one); a local spec has neither, so local shas did not
  change.
- **A provider's failure is not the model's.** No credit, a rate limit, an
  outage, an error inside the stream or a content filter stops the run and
  records nothing, whether the item or one of its sub-agents met it, and a
  resume asks that item again. Only a time limit or a full context window is
  recorded as the item's. A prompt over the window is recognised by the words
  `context_length_exceeded` or `maximum context length`; a provider that says
  it another way counts as failing. An item the provider refuses every time
  stops the run, and every resume of it. An answer whose stream just ends, with
  no reason given, is graded as it stands.
- **Resume** continues the newest cloud run of the same entry, connection and
  model.
- **Speed** is shown as passes per minute and never ranked against local runs.

## System prompts

By default a request carries one message: the item. Selecting a system
prompt on the Run page puts the text of the matching file under
`apps/server/local_llm/benchmarks/data/prompts/` in front
of it as a `system` message, which is where the app puts its own, and is
the only place it can go — this `llama-server` build has no system-prompt
flag.

On the Run page, under Bare model: pick `smoke` with no system prompt and run it as the
baseline, then pick `smoke` again with the `assistant` system prompt — the
same items, with one difference — and read both off the Compare page.

Both runs are recorded, and **they are separate rows**: `system_sha` joins
`model`, `config_id` and `tier` in the grouping key, so a run with a prompt is
never averaged with a run without one. That is the whole point — the question
is what the prompt costs or buys on a given serving configuration, and a
comparison that mixed the two would answer it wrong while looking fine.

What is recorded is the prompt's **name and a sha of its exact bytes** (the
first 12 hex digits of the SHA-1, the same length the run banners print). The
sha is the identity: a file edited in place is a different prompt under the same
name, so runs either side of an edit stay separate rows, and the Compare page
prints a note when a name shows up with more than one sha. The Answers page
names the prompt in its header, since the stored prompt text is the user
message alone.
A result with no system prompt records NULL, which the database's own schema
note (migration 2) defines as "none was sent" rather than "unknown" — every row
recorded before 2026-09-04 is a genuine baseline, because there was no way to
send one.

The system prompt is deliberately **not** part of `config_id`. That fingerprint
covers the serving flags and is computed by `config_id()` before any request
is made; a system prompt is part of the request. So it is a second grouping key
beside it, in the pass-rate query and on the Compare page, and every existing
`config_id` still means what it always did.

`assistant.txt`, under that same `benchmarks/data/prompts/` directory, is a
copy of the text configured per-model in the app (see [Model
setup](../../README.md#model-setup)), kept so a benchmark run can be made under the prompt
the assistant actually serves. The app remains the source of truth for
that; if it changes there, copy it here in the same change or the comparison
measures a prompt nobody is using. This is a different directory from the
`prompts/` this repo's own 2026-08-30 decision deleted (that one held ad hoc
saved prompts, eyeballed rather than graded); the rule that deleted it still
holds regardless of which repo the file lives in: nothing here is a test
item, nothing here is graded, and ground truth still comes only from the
published datasets.

The four files beside it are a rewrite of that prompt for a local model and an
ablation of the rewrite, so a comparison attributes a difference rather than
just showing one (the standalone `prompts/system/README.md` that used to
carry this reasoning did not move with the files; the reasoning below is now
the only copy of it). The shape is:

| name | what it is |
| --- | --- |
| `assistant` | the deployed prompt, verbatim |
| `assistant-local` | the same six intents, rewritten for a small local model |
| `assistant-direct` | `assistant-local` without "explain the steps" |
| `style-only` | the tone and punctuation rules alone |
| `minimal` | answer directly, code in one fence: the floor |

Three things the rewrite changes, because they matter on a 7B model with the
2048-token cap these prompts were written under (8192 from 2026-12-08, and
no cap but the context window since 2026-12-10) and do not on a hosted 27B. The deployed prompt's "do not hesitate to
ask clarifying questions before providing a full response" is a scored failure
on a single-turn item, since a model that asks instead of answering produces no
code; the rewrite keeps the intent and puts the question *after* the answer. Its
"delve into topics" can spend the token budget on prose and truncate the code
mid-function, which grades as wrong and reads as a quality problem rather than a
length one. And the rewrites name the code fence, which the graders extract
from. **That last one is a confound and is stated rather than buried**: all four
rewrites name the fence and `assistant` does not, so an `assistant` versus
`assistant-local` delta mixes the rewrite with formatting compliance. The
comparison among the four rewrites is clean, since that instruction is identical
across them.

**None of these is deployed.** The app still serves `assistant.txt`, and if a
rewrite measures better it is adopted there, with `assistant.txt` updated to
match in the same change. Winning a benchmark here changes nothing on its own.

**An answer may use the whole served context window** (since 2026-12-10,
owner decision; docs/plans/benchmarks-rework.md). No request carries
`max_tokens`, bare or through the app, and a run through the app refuses a
model entry, or global defaults, that set `max_tokens` or
`max_completion_tokens`. llama-server's context shift is off by default
(build 13085), so an answer that fills the window stops with
`finish_reason: "length"`, recorded as `context_limit`. Each result records
its budget as `params.max_tokens = "context"`, shown as "full context". The
budget was 8,192 tokens from 2026-12-08 and 2,048 before, set by
`LLAMA_TEST_MAX_TOKENS`, which is no longer read.

**A run sets a time limit per item**, the Tests form's "Time limit per item
(minutes)" (1 to 240, 15 by default), sent as `time_limit_s` and recorded in
each result's `params`. An answer still coming when it runs out is recorded
as `timeout` and the run goes on, as long as the server still answers
`/health` (it does while a slot is busy). Closing the request frees
llama-server's slot within about a second, streamed or not (checked on build
13085 with a CPU-only server, 2026-12-10), so the next item does not queue
behind it. Before 2026-12-10 a timeout ended the whole run as if the server
had gone. Compare and Report do not group by the limit: a `timeout` already
says it was hit. With no cap, a thinking model at 7-8 tokens/s can spend
hours on one item, so a long tier on a slow profile takes much longer than
it did, and the limit is what bounds it.

Request knobs, unchanged from the shell version and read the same way, just
now by the backend process rather than a CLI: `LLAMA_TEST_TIMEOUT` (900 s,
the time limit per item for a run that does not send its own: a Tune sweep,
or an API caller that leaves `time_limit_s` out; the Run page always sends
one, so setting this does not change its runs),
`LLAMA_TEST_CACHE_PROMPT` (`0`;
prompt-cache reuse makes a prefill figure meaningless, so it is off unless
asked for), `LLAMA_TEST_STREAM` (`1`), and `LLAMA_REASONING` for the effort
level — set them for `make backend` the same way any other override is set
(exported in the shell before running it; the Makefile only loads
`infra/.env` for the three secrets, everything else in the environment
passes through to uvicorn as normal).
`temperature` is pinned to 0 and is not overridable — two runs must
differ only by the flags under test. `LLAMA_TEST_RAW` is gone: it used to keep
the response's temp file, and every response is now stored in full in the
`benchmark_answer` table regardless. `LLAMA_GRADER_PYTHON` overrides the
interpreter the graders execute against. `LLAMA_PLAIN=1` (or `NO_COLOR`)
still forces plain output, and the backend now sets it itself on every
subprocess it streams into an SSE connection (the Serve and Tune pages, for
`llama-server`'s and a sweep's own output) — Rich's escape codes would
otherwise show up raw in a browser rather than being rendered.

## The benchmarks

| Benchmark | Items | Ground truth | License | Citation |
| --- | --- | --- | --- | --- |
| [HumanEval+](https://github.com/evalplus/evalplus) (`humanevalplus`), release v0.1.10 | 164 | `base_input` + `plus_input` (a median of 973 inputs per task); the expected outputs come from `canonical_solution` | Apache-2.0 (EvalPlus), over HumanEval (MIT) | Liu et al. 2023, [arXiv:2305.01210](https://arxiv.org/abs/2305.01210); Chen et al. 2021, [arXiv:2107.03374](https://arxiv.org/abs/2107.03374) |
| [MBPP+](https://github.com/evalplus/evalplus) (`mbppplus`), release v0.2.0 | 378 | the same, a median of 105 plus inputs | Apache-2.0 (EvalPlus), over MBPP (CC-BY-4.0) | Liu et al. 2023; Austin et al. 2021, [arXiv:2108.07732](https://arxiv.org/abs/2108.07732) |
| [DS-1000](https://github.com/xlang-ai/DS-1000) (`ds1000`), revision `4416080a` | 1000 (511 Pandas/Numpy) | `code_context`, which defines `test_execution(solution)` | CC-BY-SA-4.0 | Lai et al. 2022, [arXiv:2211.11501](https://arxiv.org/abs/2211.11501) |
| DS-1000 SciPy/Sklearn (`ds1000-stats`), the same file | 220 (106 SciPy, 114 scikit-learn) of those 1000 | the same | the same | the same |
| [MATH-500](https://github.com/openai/prm800k) (`math500`), prm800k commit `7ecc7947` | 500 competition problems, 7 subjects, levels 1 to 5 | each problem's `answer`, compared for equivalence | MIT (prm800k), over MATH (MIT) | Lightman et al. 2023, [arXiv:2305.20050](https://arxiv.org/abs/2305.20050); Hendrycks et al. 2021, [arXiv:2103.03874](https://arxiv.org/abs/2103.03874) |
| [MMLU statistics](https://github.com/hendrycks/test) (`mmlu-stats`), cais/mmlu commit `c30699e8` | 330 four-choice questions: 216 high school statistics, 114 econometrics | each question's `answer`, the correct letter | MIT | Hendrycks et al. 2021, [arXiv:2009.03300](https://arxiv.org/abs/2009.03300) |
| [LiveCodeBench](https://livecodebench.github.io/) (`livecodebench`), release_v6 at commit `0fe84c39` | 1055, dated 2023-05-07 to 2025-04-06 | public and private tests per problem (stdin, or functional for LeetCode); no reference solutions | unclear (card `cc`, loader MIT), fetched, not redistributed | Jain et al. 2024, [arXiv:2403.07974](https://arxiv.org/abs/2403.07974) |

HumanEval+ and MBPP+ replaced HumanEval and MBPP (sanitized) on 2026-10-25.
They are the same problems with EvalPlus's corrected reference solutions and
many more inputs, so an answer that passed the original three or so asserts
but breaks on an edge case now fails. The ids are new (`humanevalplus`,
`mbppplus`), although the task ids are not (`HumanEval/0`, `Mbpp/2`): a
resume, which skips items by benchmark and item id, can never mistake an old
item for a new one. MBPP+ keeps 378 of the 427 sanitized problems; EvalPlus
removed the ones it found ill-posed.

**The datasets are vendored.** Each file is in the repository under
`apps/server/local_llm/benchmarks/data/datasets/<id>/`, and its adapter's
`[source]` names the release, the upstream URL and the SHA-256 of its
decompressed rows. The loader checks that hash whenever the file changes on
disk (the verified bytes are cached by path, modification time and size) and
refuses a file that does not match, so an edited dataset is never graded. The
Datasets panel shows the refusal on that dataset's row.

- The HumanEval+ and MBPP+ files are upstream's release assets, byte for
  byte.
- The DS-1000 file is the pinned revision's `test.jsonl`, gzipped. Its 1000
  rows are identical, field for field, to what the datasets-server fetch
  returned before. Two benchmarks read it: `ds1000` takes the Pandas and NumPy
  problems, `ds1000-stats` (since 2027-01-01) the SciPy and scikit-learn
  ones. They are separate so that `ds1000` keeps its `adapter_sha` and its recorded
  results. `ds1000-stats` leaves out problem 819, which downloads
  its data each time it is graded, and tells the model to answer with a function's body
  where the problem ends inside one (21 of them).
- The MATH-500 file (since 2026-12-08) is `prm800k/math_splits/test.jsonl` at
  openai/prm800k commit `7ecc7947`, gzipped: the 500 MATH test problems
  "Let's Verify Step by Step" held out, chosen at random. The pinned SHA-256
  is the file's own Git LFS object id. Hugging Face's `HuggingFaceH4/MATH-500`
  copy states no licence, so it is not the source.
- The MMLU statistics file (since 2027-01-01) holds the test questions of MMLU's
  `high_school_statistics` and `econometrics`, from `cais/mmlu` at commit
  `c30699e8`. Its two Parquet files became one file of JSON lines, in their
  order, with one field added: `id`, `<subject>/test/<row>`, because MMLU
  numbers nothing. The pinned SHA-256 is of that file; the adapter also gives those of the
  two it was made from.

**Every result records the dataset's revision**, `<release>@<sha256[:12]>`
(for example `v0.1.10@42526ec0e7d5`). DS-1000 is the exception: its rows are
the fetched ones, so it keeps the revision the fetch recorded
(`4416080ac5cb…`, the adapter's `revision`), and its results from before and
after vendoring stay comparable. Per this project's convention a number
without its configuration is not reusable, and for a pass rate the
configuration includes which items were asked.

Until 2026-10-25 the datasets were fetched from upstream branch heads into
`<DATA_DIR>/benchmarks/datasets/`, which resolve to different content over
time. A fresh data directory had nothing to run until someone pressed Fetch.
Vendoring reverses that decision; the 2026-10-25 entry in
[docs/decisions.md](../decisions.md) gives the reasons, and
[NOTICE](../../NOTICE) carries their licenses. The fetch machinery stays,
for LiveCodeBench, which is too large to vendor, and calibrations still live in
that directory (`BENCHMARKS_DATA_DIR` overrides it).

### LiveCodeBench and the release-date window

LiveCodeBench (added 2026-10-25) is competition problems from LeetCode,
AtCoder and Codeforces, each dated by its contest. A run draws them from a
**release-date window** the user gives on the Run page ("Window from", and
optionally "Window to"): only problems from contests inside it. A model can
then be measured on problems published after its training data was
collected. The newest problem in the newest release is from **2025-04-06**,
so for a 2026 model no window is guaranteed unseen. Its problems are still far
less common than HumanEval's, which every training set has.

**Fetching is by increment.** The release is six files, 4.5 GB in all, pinned
in `livecodebench.toml`. Tick the ones wanted in the Datasets panel, then
Fetch:

| Increment | Problems | Contest dates | Download |
| --- | --- | --- | --- |
| `test.jsonl` | 400 | 2023-05-07 to 2024-03-02 | 1.17 GiB |
| `test2.jsonl` | 111 | 2024-03-09 to 2024-05-25 | 680 MiB |
| `test3.jsonl` | 101 | 2024-06-01 to 2024-08-10 | 594 MiB |
| `test4.jsonl` | 101 | 2023-08-26 to 2024-10-05 | 1.12 GiB |
| `test5.jsonl` | 167 | 2024-09-22 to 2025-01-04 | 532 MiB |
| `test6.jsonl` | 175 | 2025-01-04 to 2025-04-06 | 128 MiB |

- **What a fetch does:** each file is streamed to disk and checked against its
  pinned SHA-256. It is then decoded once, into `items.jsonl` and one gzipped
  file of private tests per problem, and the raw file is deleted. test6 takes
  about 40 s and 97 MB.
- **Decoding:** the private tests are pickled upstream. They are unpickled at
  fetch time by an unpickler that refuses every global, and never when an
  answer is graded.
- **Coverage:** a window needs **every increment whose dates it touches.** The
  ranges overlap (test4 reaches back to 2023-08-26), so a run refuses a window
  until those are all fetched, and names the missing ones. The pool then
  depends on the window alone, never on what happens to be on disk.
  - A window from 2025-01-05 needs test6 only.

**The window's edges are LiveCodeBench's own.** A problem is in the window when
`window_min <= contest_date <= window_max`, each date taken at midnight. So the
last day holds only problems stamped 00:00 that day. LeetCode problems carry
their contest's start time (18:30, 02:30 and so on), so one from the last
day's evening falls outside, exactly as in LiveCodeBench's own loader. To
include a whole day, end the window the day after.

**In a tier**, LiveCodeBench is the fourth benchmark (8, 100 or every
problem), but only when a window is given:
- Without one, the run leaves it out and says so in the run's notes. Tune's
  sweeps and every unwindowed run behave as before.
- Picking `livecodebench` in the benchmark filter without a window is refused.
- A window that holds fewer problems than the tier asks for uses all of them,
  and says so.
- The window is recorded on every LiveCodeBench result (`item_window`) and
  shown on the running stream. Compare and Report keep each window's results
  in a block of their own.
- Resuming a run that drew LiveCodeBench under a different window is
  refused. A run started without a window has no LiveCodeBench pool yet, so
  it can be resumed with one, which adds LiveCodeBench to it.
- An increment that repeats a problem already fetched is refused, since a
  result is keyed by its problem id.


**Saturation, stated plainly:** HumanEval and MBPP are heavily contaminated for
a 2026 model, and their `+` versions share those problems, so they still sit
near ceiling. The extra inputs make them stricter, not unseen. That is
acceptable here because the question is not model capability but whether a
*serving configuration* degrades output, and a ceiling-hugging benchmark still
detects a config that breaks things. DS-1000 is explicitly perturbed against
memorization and carries most of the discriminating power.

MATH-500 is old and widely trained on too, and a 27B model scores high on
it. The same reasoning applies: it is here to show that a configuration
breaks math answers, not to rank capable models.

MMLU is from 2021 and as widely trained on, so the same holds for MMLU
statistics. Its scores also start well above zero: guessing gets 25%, and a
model that always answers D gets 39% (129 of 330), because D is correct for 102 of
the 216 high school questions. The choices keep their published order, as in
every published MMLU score. So read 25 to 39% as no better than picking a letter:
a model that still ends with an answer line but reasons badly lands there. One whose output is
garbled gives no letter, and scores zero as on the others.

**Coverage gap:** [AGENTS.md](../../AGENTS.md#why) lists math and statistics among four primary use
cases. MATH-500 measures math (since 2026-12-08) and MMLU statistics measures
statistics as knowledge (since 2027-01-01): choosing one of four answers to a
textbook question. DS-1000 SciPy/Sklearn (since 2027-01-01) measures it as code:
fits, tests, distributions, optimization, and scikit-learn models and
preprocessing. Many of its problems are about using the library rather than choosing
a method, so neither says whether a model picks the right analysis for a question or
reads its result correctly.

## Tiers

| Tier | Composition | Purpose |
| --- | --- | --- |
| `smoke` | 8 per benchmark: 48 items, 56 with a window (24 and 32 until MATH-500 joined, 2026-12-08; 32 and 40 until MMLU statistics and DS-1000 SciPy/Sklearn joined, 2027-01-01) | The tuning loop: fast enough to run between two serving configurations |
| `standard` | 100 per benchmark: 600 items, 700 with a window | An overnight run |
| `full` | Every gradeable item (163 + 377 + 456 = 996 on 2026-10-25, plus MATH-500's 500 since 2026-12-08 and MMLU statistics' 330 and DS-1000 SciPy/Sklearn's 207 since 2027-01-01; both DS-1000 counts depend on the grading environment), plus every LiveCodeBench problem in the window | The only tier comparable to a published score |

Sampling is seeded (`seed = 20260830`, recorded in each result) and sorted by the
dataset's own id before sampling, so `smoke` is the same items on every run
and under every configuration. Each benchmark is sampled on its own, so adding
one (MATH-500, MMLU statistics, DS-1000 SciPy/Sklearn) leaves the others' items unchanged. It does
change what the tier as a whole holds: compare two runs of a tier from either side of
such a date benchmark by benchmark, and a Tune sweep over the whole tier started before it cannot be resumed.

**`smoke` is n=48. One item is about two percentage points.** Use it to detect
that a configuration *broke* something, not to rank two that both work. The
comparison output prints `passed/attempted` beside every rate and refuses to
rank rows from different tiers against each other.

## Grading

Each harness uses the benchmark's own evaluation logic:

- **HumanEval+ and MBPP+** (`grading/evalplus.py`, one harness for both) —
  EvalPlus's own evaluation, ported from v0.3.1 into
  `grading/evalplus_runtime.py`, which is embedded in every grading program:
  - The last fenced block containing a `def` wins. For HumanEval+, when the
    model returned only a body, the stub is prepended so that answer is
    graded rather than discarded.
  - The canonical solution (`prompt` + `canonical_solution`) runs first, on
    deep copies of every input, giving the expected outputs and how long each
    took. Only then is the answer loaded, as the module `solution`.
  - The answer is called on every base input, then every plus input, and each
    output is compared as EvalPlus compares it: exact match, or
    `allclose(rtol=1e-7, atol)` for floats, with `atol` forced to 1e-6 once
    a float output appears. EvalPlus's special oracles apply: set equality
    for eight MBPP+ tasks, presence for three, Mbpp/164, 295, 558 and 581,
    and HumanEval/32 (`find_zero`), where any root within `atol` passes.
    That last one is a deliberate difference: in EvalPlus 0.3.1 the oracle
    skips the progress counter, so every answer fails it.
  - MBPP+ inputs are deserialized by EvalPlus's rules first: JSON stores
    tuples as lists, and 62 special-cased task ids need tuples, sets,
    complex numbers or dicts of tuples back.
  - The first failure ends the item, and its reason names the input set, the
    input and what differed (`plus input 0: expected 49, got 0`).
  - Before any of that, the answer is sanitized as EvalPlus sanitizes it: its
    imports, then the entry point and the top-level definitions it reaches,
    and nothing else. A model's own `assert`s and example calls never run,
    so a wrong self-test cannot fail a correct function. Two of EvalPlus's
    quirks come along: a function with no `return` is dropped, and so is a
    decorated one. EvalPlus starts from the longest run of lines in the reply
    that parses. This harness starts from the block `extract_code()` chose
    (the last fenced block with a `def`).

  `allclose` is numpy's formula, reimplemented so the program can run with
  `-S`, and tested against `numpy.allclose` on every float task's real
  outputs.
- **DS-1000** — `code_context` is executed and its own `test_execution(solution)`
  is called with the extracted code as a string literal; `test_string(solution)`
  too when the item defines it. DS-1000 SciPy/Sklearn adds one thing
  (`fit_function_body` in its `[check]`): 21 of its problems end inside a function, and
  upstream splices the reply in as it is, so a reply without the body's indentation is
  a syntax error whatever it computes. There it is indented, and a reply that restates the whole function
  is used as that function. `ds1000`, with 29 such problems, still grades as
  upstream does, because changing it would cut off its recorded results.
- **LiveCodeBench** (`grading/livecodebench.py`) — LiveCodeBench's own
  semantics from `lcb_runner/evaluation/testing_util.py` at commit
  `28fef95e`:
  - The code is the text between the reply's last two fence lines, as
    LiveCodeBench extracts it. A reply with no fenced block is `no_code`.
  - LiveCodeBench's import header goes in first. It brings in `gcd`, `deque`,
    `List` and the like without an import, and raises the recursion limit to
    50000.
  - Public tests run first, then private ones. The first failure ends the
    problem, and its reason names the test.
  - **Functional (LeetCode):** one grading program, under the driver below.
    It calls `Solution().<func_name>` (or a module-level function, when the
    reply has no `class Solution`) with each test's JSON arguments, and
    compares the result exactly, a tuple counting as a list.
  - **Stdin (AtCoder, Codeforces):** the reply runs as `__main__` once per
    test, in its own subprocess, with the test's input piped to stdin. Its
    stdout is compared in the grader: stripped lines, each equal exactly or
    as `Decimal` tokens. A `SystemExit` after the output is ignored, as
    LiveCodeBench ignores it. Any other exception is `fail_error`. The
    verdict never comes from the program's own exit status. A script that
    printed its answer and exited is graded on that output even if something
    it started still holds the pipe; one still running at the limit is
    `fail_timeout`.
  - Like LiveCodeBench, answers run with `OMP_NUM_THREADS=1`. A functional
    problem's tests file is deleted before the answer loads, so it cannot
    read the expected outputs.
  - LiveCodeBench grades stdin problems in one process instead, with stdin
    mocked. That mock fails two common correct idioms (repeated
    `sys.stdin.buffer.readline()`, and a `global` in a helper), so real stdin
    is used here; the decisions entry records it.
- **MATH-500** (`grading/mathanswer.py`, harness `math`, since 2026-12-08) —
  no model code runs. The prompt asks the model to reason step by step and
  put its final answer in `\boxed{}`.
  - The answer is the content of the **last** `\boxed{...}` (or `\fbox{...}`)
    in the final message, braces nested and `\{`, `\}` escaped. The reasoning
    field is never read. No box, an empty last box, or a last box that is never
    closed (a reply cut off by the budget) is `no_answer`.
  - It is compared with the item's `answer` by
    [Math-Verify](https://github.com/huggingface/Math-Verify), which parses
    both as LaTeX and asks SymPy whether they are equal: `\frac{1}{2}`,
    `1/2` and `0.5` agree. A mismatch, or a box Math-Verify cannot read, is
    `fail_answer`, with both answers in the reason.
  - The comparison runs in a subprocess under the grading interpreter
    (`-I`, the answer on stdin as JSON, never in source text), with the
    adapter's 30 s timeout and a 4 GiB address-space limit:
    `\boxed{9^{9^{9^{9^{9}}}}}` hangs SymPy, and Math-Verify's own timeout
    needs `SIGALRM`, which grading's worker threads cannot use. Past the
    timeout is `fail_timeout`. Hitting the memory limit is `fail_error`
    ("ran out of memory"), never `fail_answer`: Math-Verify and SymPy swallow
    a `MemoryError` and call the answer unequal (`\boxed{2^{10^{10}}}` under
    1 GiB, measured 2026-12-08), so the comparison program watches for one
    itself through `sys.monitoring` (Python 3.12 or later in the grading
    interpreter; an older one would let such a case read as a wrong
    answer).
  - **The verifier's versions are pinned in the adapter** (`[check.versions]`:
    math-verify 0.9.0, sympy 1.14.0, antlr4-python3-runtime 4.13.2), so they
    are part of `adapter_sha`. A test fails when the backend's installed
    versions differ, and the grading interpreter reports its own versions
    with every verdict, so a dependency bump (Dependabot's included) cannot
    change verdicts without a deliberate adapter change, which starts a new
    Compare block. A grading interpreter without math-verify, or with other
    versions, stops the run with a message instead of scoring items: a Tests
    run ends with an error event and the item stays resumable, and a Tune
    sweep closes that visit as aborted, ends with the verdict `incomplete`
    ("the grading environment cannot grade: ...") and resumes the same round
    once the environment is fixed.
  - **Known leniencies,** Math-Verify's own, measured on 2026-12-08: `x=5`
    matches `5`; `90^\circ` matches `90`; `52_8` matches `52`; an interval's
    open and closed ends are not told apart (`(2,\infty)` matches
    `(2,\infty]`); `1,-2` matches `(-2,1)`, so order and tuple-versus-list
    are not checked; `\$36` matches `36`. It is stricter about `4.667`
    against `\frac{14}{3}` (no match) and a Unicode `°` (no match). Comparing
    every item's answer with every other item's found one false positive
    that matters among 250,000 pairs: `0` against a plane equation ending in
    `= 0`.
  - Calibration (every reference answer, boxed, through the same path)
    passes 500 of 500 here. That shows the grader reads every answer the
    dataset gives; it cannot show false positives, which is what the
    leniencies above are for.
- **MMLU statistics** (`grading/choice.py`, harness `choice`, since
  2027-01-01) — no model code runs, and no subprocess. The prompt shows the
  question and its choices as `A.` to `D.`, and asks the model to think it through
  and end with a line of the form `Answer: X`.
  - The letter after the **last** `Answer:` of the final message counts, in
    either case. The reasoning field is never read. Markdown, brackets and
    `\boxed{}` around the letter are ignored, and the choice's text may follow it
    (`Answer: B) 0.05`), or a reason (`Answer: B, because ...`).
  - Another choice's letter is `fail_answer`. `no_answer` is everything that
    does not name one choice: no `Answer:` at all (a bare final letter is not
    guessed at), nothing after the last one, two letters, a letter past
    the choices, or a sentence (`Answer: a larger sample`).
  - Calibration passes 330 of 330.

**How a verdict is reached.** The program is not run directly: a small
driver (`DRIVER` in `evaluation/grading/__init__.py`) runs it as the module
`__graded__`, then prints a random per-run nonce, and **`pass` means that
nonce was printed** — the model's code and the dataset's tests ran to the
end. Until 2026-10-19 the verdict was the exit status, so code that called
`sys.exit(0)`, `os._exit(0)` or a bare `unittest.main()` before the tests
ran passed (#126). Running as `__graded__` rather than `__main__` means a
model's `if __name__ == '__main__':` block does not run, as it would not when
a benchmark's own runner imports a solution; such a block that read stdin
used to fail a correct answer. The nonce reaches the driver on stdin, which
is replaced with `/dev/null` before any graded code runs, so the program has
no file, argument or environment variable to read it from. A program that
exits early fails with `fail_error`, "exited before its tests finished".

**Time limits.** DS-1000 items have a fixed subprocess timeout (60 s, the
adapter's `[check] timeout`). LiveCodeBench's are its own: 6 s per test
(`timeout_per_test`, plus 1 s for a stdin test's interpreter to start), and
(6 + 1) x tests + 5 s for the whole problem. It has no reference to scale
against, so these are absolute. Its answers get the same 4 GiB address-space
limit, which LiveCodeBench does not set. HumanEval+ and MBPP+ follow EvalPlus, from
their adapters' `[check]`, so a change to any of these changes `adapter_sha`:

| Limit | Value | EvalPlus's |
| --- | --- | --- |
| Per input | `max(min_time_limit, time_limit_factor x the reference's time on that input)` = `max(1.0 s, 4 x ref)` | the same defaults |
| Per item | `cap` = 120 s, the reference's run included; the answer gets what is left of it, or the sum of its per-input limits if that is less | `min(60, sum) + 1` s per input set, the reference timed separately |
| Subprocess | `cap` + 5 s, for start-up | none |
| Memory | `memory_limit_gib` = 4 GiB of address space | 4 GiB |

The cap is wider than EvalPlus's because the reference now runs inside it, on
a laptop slower than EvalPlus's machines. Reference times are measured in the
same run, under the same load as the answer, rather than cached from an
earlier one. A per-input timeout is `fail_timeout`, with a reason naming the
input, its limit and the reference's time (harness version 3 recognises
it).

Outcomes are `pass`, `fail_assert`, `fail_error`, `fail_timeout`, `no_code`,
`fail_answer`, `no_answer`, `timeout`, `context_limit` and `skipped`. The two
answer outcomes (since 2026-12-08, revision `7d2b9e4a1c58`) are for benchmarks
whose answer is not code: `fail_answer` ("wrong answer") is an answer found and
not equal to the dataset's, `no_answer` ("no answer") is none found. Both are
failures in every rate.

`timeout` ("out of time") and `context_limit` ("out of context") (since
2026-12-10, revision `b3e9c4f17a26`) are not grades: no complete answer
arrived to grade. On a run straight to llama-server whatever did arrive is
stored for Answers to show; through the app it is stored only for an answer
cut off at the window (a tool call included), since a timeout or a refused
request leaves the pipeline no message to keep.
`timeout` is the run's time limit per item running out while the model was
still answering. `context_limit` is the answer not fitting the served
context window, and its reason says how: cut off at the window
(`finish_reason: "length"`, with the tokens generated), or the request alone
too long (llama-server's HTTP 400 `exceed_context_size_error`, with both
sizes). Through the app, the cut-off is read from the pipeline's last
`chat:completion` event, and an oversized request in any round of tool calls
is matched on llama-server's message. Both count as failures in every rate,
Tune's objective included. `fail_timeout` is the grader's own limit on an
answer's tests, shown as "tests timed out" since the same date so that the two
never share a word. `reasoning_content` is never graded — it is chain of thought, not the
answer. **`skipped` is not a failure** and is excluded from every rate; counting
it would make installing a library look like a quality improvement.

Every outcome is a statement about the model's answer, so **a server that stops
answering produces no outcome at all**. A connection refused, or a stream that
dies mid-read, aborts the run: nothing is written for the item, the Tests
page's stream ends with an error event, and the resume action picks up from
there. Recording those as `fail_error` instead is what the 2026-09-04 entry in
[docs/decisions.md](../decisions.md) describes — it filed a serving failure as a model failure, and
because `(suite_run_id, benchmark, item_id)` is unique, resuming then skipped
the item permanently. An HTTP error is deliberately not treated this way: the
server answered, and a 400 can be specific to one item.

> **The Run page executes model-generated Python.** It runs in a
> subprocess, in a temporary working directory, under a timeout, and with
> `-I` (and `-S` for HumanEval+/MBPP+, which need only the standard library).
> It has no stdin and an environment of `PATH`, `LANG`, `LC_ALL`, `HOME`
> and `TMPDIR` only (the latter two pointing at the temporary directory),
> never the backend's own. It runs in its own session, and the whole
> process group is killed when it ends or times out, so nothing it starts
> outlives the grade (#142). Grading runs in a worker thread, so a slow
> grade does not stall the backend's other requests (#140).
> That is **process isolation, not a sandbox.** It is what the upstream
> benchmark runners do and is acceptable on a single-user local box; it is
> not safe against adversarial output. Do not point this at a model you do
> not trust.

## Retrieval, scored on its own

Since 2027-01-01 the app's document search can be measured without a chat model
answering: whether the documents known to answer a query come back, and how near
the top. It is an API (`/benchmarks/retrieval`, admin only) until the Retrieval page is
built (phase 14 of [the plan](../plans/benchmarks.md)). The code is in
`benchmarks/retrieval/`.

**The dataset** is SciFact as BEIR packages it: 5,183 abstracts, and 300 claims
with the abstracts that bear on each. `POST /fetch` downloads its three files (4.3 MiB)
from Hugging Face, pinned by commit and SHA-256 in
`benchmarks/data/retrieval/scifact.toml`. It is not vendored, because its copies
disagree about the licence; that file says how.

**A question** is what a run asks: a number of the claims (50 unless given),
over a corpus of a given size (500 documents unless given). The corpus holds every document judged
for those claims plus a seeded sample of the others. A smaller corpus is an easier
question, so scores are compared only within one question (`question_sha`), and
none is a published SciFact score unless it used all 5,183 documents and 300 claims.

**A setup** is every setting that can change what comes back: the embedding
model and its number format, the splitter and chunk sizes, hybrid search and its
keyword weight, how many results, the threshold, what a token splitter counts with, and the reranker and its number
format. Unset fields take what Admin > Settings > Documents has, so an empty setup is
the app as configured. `setup_sha` groups results. It covers the prefix actually
sent with queries and the number format the models really loaded in, and
leaves out what the setup does not use (a keyword weight without hybrid search).
With hybrid search and no reranker, results are ordered by embedding similarity, as
they are in a chat.

**A run** uses the app's own code: documents are stored by
`save_docs_to_vector_db`, and queries go through the search a chat calls, one at a
time. It differs from a chat in four ways:

- The claim is searched as written. By default a chat first has a model write its search
  queries, which would put that model's quality into the score.
- The models are its own, loaded in the backend on the CPU, so the ones chats use are not
  touched. The embedding model can also be the one being served ([below](#a-served-embedding-model)). A model that was never downloaded, any other model service, or an embedder whose
  vectors are longer than the store's column is refused.
- The documents go in a collection of its own, named `benchmark-retrieval-…`, which only an admin can
  reach and which is dropped at the end.
- Where a chat works around a failed reranker or search, a run fails
  (`retrieval/strict.py`), so a workaround is never scored under a setup's name.

Setups with the same chunks and vectors share one index. Embedding is what takes the time, so
comparing rerankers or weights costs one embedding pass. A setup that fails is recorded as
failed and the next one goes on.

**The scores** are recall at 1, 3, 5 and 10, nDCG at 10, and the reciprocal rank,
per query and as means. Chunks are first made into documents, each at the place of its
best chunk. So recall at k covers the first k different documents among the `depth` chunks
returned. Smaller chunks give fewer documents for the same number of chunks (10 chunks came
from 4 or 5 documents in one check), which matters when chunk sizes are compared. Recall at a depth the setup never returns is left empty: with the
configured 5 candidates reranked to 3 there is no recall at 5. Such a setup's nDCG and reciprocal
rank cover the 3 it returned, so read them beside `depth` when setups return
different numbers.

`GET /compare` gives each run's difference from a baseline, query by query, with a 95%
bootstrap interval. The times to index and to answer are recorded with the processor, threads,
library versions, CPU turbo and whether a model was being served.

A run, a Tests job, a Tune sweep and a pre-screen refuse to start beside each
other, and Serve does not start a model during one. A model already up is left alone. Switching
model lists the run among what it stops. The job ends with the backend, and the
next start closes what a dead one left open and drops its collections. Results are in
`benchmark_retrieval_run` and `benchmark_retrieval_answer`.

### A served embedding model

Since 2027-01-01 a setup can embed with a `llama-server` in place of a model loaded in
the backend, which makes a GGUF file's number format and its speed measurable. Start an embedding
profile ([llama-cpp.md, "Embedding profiles"](llama-cpp.md#embedding-profiles)),
on the [Server page](#the-server-page) or as below, wait for `ready`, and name the profile in the setup:

```
POST /benchmarks/embedder/start     {"profile": "qwen3-embed-f16"}
GET  /benchmarks/embedder/status
POST /benchmarks/retrieval/start    {"setups": [{"embedding_server": "qwen3-embed-f16"}]}
```

Leave `embedding_model` and `embedding_format` out: the profile decides both. The run embeds through the
app's `openai` engine, always at that server's loopback address and without a
key, whatever address and key Admin > Settings > Documents holds. The server's
`config_id` is part of `setup_sha`, so two files of one model are two setups. That id leaves out the
power caps, which change speed and not vectors; CPU turbo and the server's llama.cpp build are
recorded with the times.

The model cannot be started or stopped during a run, and only one is served at a time, so
comparing two files takes two runs. They compare when they ask the same question
(`question_sha`). If the server dies, the run fails.

One check of the whole path, on 2027-01-01: Qwen3-Embedding-0.6B three ways over the same 10
claims and 30 documents (91 chunks), by vectors alone (10 results) and with hybrid search (5
results, no reranker). All three scored the same: recall@1 0.733 both ways, nDCG@10 0.913 and 0.890. So few
queries cannot rank them; it shows only that the served copies work like the app's own.

| Copy | Index, 91 chunks | Median query, vectors | Median query, hybrid |
|---|---|---|---|
| loaded in the backend, float32 | 62.4 s | 245 ms | 3,893 ms |
| `qwen3-embed-f16` | 40.1 s | 153 ms | 2,396 ms |
| `qwen3-embed-q8` | 43.6 s | 173 ms | 2,580 ms |

Measured once each on the laptop's CPU with turbo off and no chat model served. The served
copies ran llama.cpp build 13085 with the profiles' flags (`-c 8192 -t 6 -ngl 0 --device none
-b 512 -ub 512`, f16 KV cache, `--embedding --pooling last`) on
`Qwen3-Embedding-0.6B-f16.gguf` and `Qwen3-Embedding-0.6B-Q8_0.gguf`.

## Calibrating the graders

Check reference solutions (the API's `selfcheck`) grades every benchmark's **own reference solution**
(`canonical_solution`, `reference_code`). No model is involved, so a
correct harness scores 100%; anything less is a bug in the grader, or in the
dataset.

**LiveCodeBench ships no reference solutions**, so selfcheck reports it as
"not calibratable" and excludes nothing. Its harness was checked by hand
instead, on 2026-10-25, against test6's real tests:
- Hand-written correct answers passed every test of their problem. They were
  `atcoder/abc387_b` (40 tests) three ways (`input()`, repeated
  `sys.stdin.buffer.readline()`, and `open(0)` behind a main guard), plus
  `leetcode/3708` and `leetcode/3731` (31 tests each).
- Wrong, crashing, looping and unfenced answers came out as `fail_assert`,
  `fail_error`, `fail_timeout` and `no_code`.

The reference solutions of the other three were measured on 2026-10-25 on the
NVIDIA GeForce RTX 3060 Laptop machine under native Fedora 44 (grading runs on the CPU), with harness version 3,
dataset revisions HumanEval+ `v0.1.10@42526ec0e7d5`, MBPP+ `v0.2.0@b54e76275524`
and DS-1000 `4416080ac5cb`, and the grading environment Python
3.12.14, numpy 2.5.3, pandas 3.0.6, scipy 1.18.1, scikit-learn 1.9.1, pyyaml
6.0.3:

| Benchmark | Reference solutions passing | Ungradeable here |
| --- | --- | --- |
| HumanEval+ | 163/164 | 1 (HumanEval/32) |
| MBPP+ | 377/378 | 1 (Mbpp/630) |
| DS-1000 | 456/511 | 55 |

**HumanEval/32 is EvalPlus's own inconsistency**, twice over: under EvalPlus
0.3.1 no answer can pass it (see Grading). Its task is `find_zero`,
graded by evaluating the polynomial at the returned root. The canonical
solution is a Newton iteration (tolerance 1e-5, at most 1000 steps), and on
plus input 119, whose constant term is 9,450,000, it ends at a point where
|p(x)| = 0.0023, above the task's `atol` of 1e-4. Graded as EvalPlus
grades it, the reference fails, so calibration excludes the item rather than
score every model against a test its own answer cannot pass.

**Mbpp/630 is EvalPlus's sanitizer.** The reference's helper `adjac` is a
generator, with `yield` and no `return`, and EvalPlus's sanitizer keeps only
functions that contain a `return`. EvalPlus never sanitizes its references,
so it never sees this; graded as an answer, which is what selfcheck does, the
reference loses its helper and fails with a `NameError`. A model that wrote
the same helper would fail under EvalPlus too.

The DS-1000 slice is the same 55 items as on 2026-10-19, under harness
version 2 and the fetched copy of the same rows. The 2026-10-19 figures for
the benchmarks HumanEval+ and MBPP+ replaced were HumanEval 164/164 and MBPP
427/427. Every reference solution got the same verdict under the harness
before the 2026-10-19 verdict change and under the one after it, item for
item. The
historical figure, measured on 2026-08-30 under WSL2 with Python 3.14.7, numpy
2.5.2 and pandas 3.0.5, was 439/511 for DS-1000 (72 ungradeable); the
environments differ in those three versions, and which difference moved the 17
items was not established.

**What calibration cannot catch**, stated because this repo has already been
bitten by it: it runs the reference solutions, so it never sees the
`prompt_template`. A template that misinstructs the model — as ds1000's did
until 2026-09-04, naming an output variable that 194 of 511 items do not use —
scores a correct answer wrong, and calibration reports 100% throughout, because
the reference solution uses the variable the problem actually names. Only
reading the failures finds that class of bug.

The ungradeable DS-1000 items are not a grader bug. **DS-1000 was published in 2022 against pandas 1.x**,
and on pandas 3 a chunk of it fails before any model is involved:
`DataFrame.append` was removed in pandas 2.0, `replace(method=)` and
`read_csv(delim_whitespace=)` in 3.0, and the string dtype changed. Grading a
model against a test the dataset's own answer cannot pass measures the library
versions, not the model — it would understate every model by about 11 points
on that benchmark here (55 of 511), and did by about 14 under the 2026-08-30
environment.

**DS-1000 SciPy/Sklearn: 207 of 220 pass**, measured 2027-01-01 on the same laptop (CPU only)
under Ubuntu 26.04, with the same dataset revision, harness version 3 and Python 3.12.16,
numpy 2.5.3, pandas 3.1.2, scipy 1.18.1, scikit-learn 1.9.1, pyyaml 6.0.5.
The 13 left out:

| Problems | Why the reference fails here |
| --- | --- |
| SciPy 726, 727, 775, 794, 795, 796 | removed from SciPy since 2022 (`misc.face`, a sparse matrix's `.A`, `integrate.quadrature`, `dok_matrix._update`) |
| SciPy 810; scikit-learn 919, 920, 931 | pandas and NumPy refuse what they used to accept |
| scikit-learn 837, 838 | need `xgboost`, which is not installed |
| scikit-learn 915 | scikit-learn refuses a table with repeated column names |

So selfcheck writes `<DATA_DIR>/benchmarks/datasets/<benchmark>/CALIBRATION.json`,
and those items are **skipped** when a suite runs, with the benchmark's own
verdict as the evidence. The calibration records the dataset hash, the
grading environment's library versions and the grader's `HARNESS_VERSION`,
and reports itself stale when any of them changes — a calibration is only
valid for the environment and the grader that produced it. Bump
`HARNESS_VERSION` with any change to how programs are run that can change a
verdict.
Re-run Check reference solutions, under Datasets on the Run page, after upgrading pandas or refetching a
dataset.

Note the consequence for comparability: a `full` DS-1000 pass rate from this box
is over the gradeable items (456 here on 2026-10-19), not 511, so it is not directly comparable to a published
DS-1000 number. Nor is a DS-1000 SciPy/Sklearn one. The excluded items are in `benchmark_suite_exclusion`, and
their counts are reported beneath every comparison table.

## Where results are stored

Results go into the same Postgres database as the serving telemetry, which is
the point: the question this harness exists to answer — did the configuration
that ran faster also answer correctly — is a join, not a comparison between two
files.

| table | one row per | holds |
| --- | --- | --- |
| `benchmark_result` | attempted item | `suite_run_id`, timestamp, model, profile, benchmark, `item_id`, dataset revision, tier, seed, outcome, reason, `reasoning_chars`, `wall_ms`, the `system_name`/`system_sha` of the system prompt sent (NULL when none was), the `adapter_sha` of the adapter it was asked under (NULL when it predates the fingerprint, which here means *unknown*), the `cluster` the problem belongs to (NULL when the benchmark's problems are independent), the request `params` and the full llama.cpp `timings` — plus foreign keys to the `benchmark_request`, the `benchmark_run` and the `benchmark_config` it was measured under |
| `benchmark_answer` | result | the prompt, the answer that was graded, and the reasoning that was not, as three fields rather than one rendered blob |
| `benchmark_suite_exclusion` | item | what no run can attempt: outside an adapter's library filter, named by the adapter to be left out, or marked ungradeable by calibration |

Three constraints do work a comment used to do:

- **`outcome` is a `CHECK`**, so an unknown outcome is unwritable rather than
  merely discouraged, and the pass-rate query method excludes `skipped` from
  the denominator rather than depending on every caller remembering to.
- **`request_id` links the throughput measurement to the verdict.** The same call
  used to write two rows to two independent stores with nothing connecting them;
  it is now one transaction and one foreign key.
- **`(suite_run_id, benchmark, item_id)` is unique**, which is what makes an
  interrupted-and-resumed suite idempotent — a re-run cannot double-count an item
  even if the resume check is skipped.

`config_id` is a foreign key to `benchmark_config`, so a row's serving flags
appear beside its pass rate. A hand-started server records NULL, displayed as
`unrecorded`, rather than a guess — a string sentinel would have to be exempt
from the constraint, and then the constraint would guarantee nothing. It is
denormalised onto `benchmark_result` deliberately: a result keeps its
configuration identity even if its run row is later pruned.

**Exclusions are recorded once, not per run.** They are a property of the
adapter, the calibration and this box's library versions — not of any serving
configuration — and are keyed by dataset revision so a refetch that changes the
items invalidates them. Recording them per run made a 24-item `smoke` suite write
569 rows, 545 of them exclusions: 23x the tier it described, and a count of a
suite's rows that meant nothing. It now writes 24.

**Every item is one committed transaction**, so an interrupted run leaves a
valid partial store. Resuming from the Run page continues where it stopped.
A `full` run is many hours on this hardware and will be interrupted.

The serving telemetry is fed by the same transaction: a test run's requests
land in `benchmark_request` as before, and the Compare page's **by serving**
view reports them. Nothing was displaced.

Reading one answer back is the Answers page (`/benchmarks/answers`): pick a
suite run, pick `humanevalplus/HumanEval/0` (or any other item that run
attempted) from its list, and it renders that answer as markdown directly in
the browser — headings, and the model's own fenced code with syntax
highlighting, which is most of what there is to read. The prompt shows as the
chat shows a message the user wrote: in the same bubble, as markdown. "Show the
prompt and answer as" Raw text gives the exact text of both instead, which
matters for whitespace-exact code. The model's thinking shows by default,
collapsed past 24 lines with Show all; `?thinking=0` turns it off and keeps it
off across a reload. There is no terminal/file duality any more: the browser
is always the destination for a single answer.

`--export <dir>`'s whole-run dump survives, but moved to the Compare page's
**export-answers** action rather than a flag on the single-answer viewer.
It recreates the pre-database `<dir>/<run>/*.md` layout on demand — every
graded item's answer already lives in `benchmark_answer`, so this just writes
it back out as flat files, named `<benchmark>__<item>.md`, under
`<DATA_DIR>/benchmarks/answers/<run>/` — for anyone who wants to grep, diff,
or archive a suite run outside the app. Unlike the single-answer view, the
export always includes the full chain of thought (there is no reader to
protect from the wire cost once it is already a file on disk).

One shape difference in the single-answer view follows from what a trace
costs to send rather than from the document format: the chain of thought
defaults to hidden, requested from the server only when a checkbox is
switched on — a trace can run to tens of thousands of characters, and it
should not cross the wire by default. That is the same reasoning collapsing
it in a `<details>` used to serve, just enforced earlier, at the request,
rather than left to whether the viewer happens to expand an element.

## Comparing — the Compare page

Results are grouped into **blocks**: one tier, benchmark, adapter, system
prompt, release-date window, dataset revision and answer budget
(`max_tokens`, read from the result's recorded `params`; a result without
one is its own block, labelled `?`, since 2026-12-08, and one answered with
the whole context window is labelled "full context", since 2026-12-10), and who
answered: `llama-server` directly, or the app with a local or a cloud model
(since 2027-01-01). Inside a block every
configuration was asked the same problems, so a difference is the
configuration's; across blocks it is not, and rows are never ordered or
compared across them. Each block is one table, headed by what defines it (the
release-date window first, when the benchmark has one), with one row per
setup: the configuration (model and config-id, or the connection's host for a
cloud model, which has no flags), the model entry with its `harness_sha`, and the reasoning effort.
Two entries, or two efforts, on one configuration are two rows that are
compared with each other (`analysis/setups.py`; Report and Tune's audit group
the same way). In Tune's audit, where configurations are what is compared, the
server's default effort is part of the configuration, so only an effort a
request named separates two blocks.

Columns: the group letter (below), the configuration, `passed/attempted`, the
problem count (and cluster count), the pass rate with its 95% interval, its
standard error and whether it is `iid` or `cluster`-robust, **passes per
minute** with its interval, generation and cold prefill t/s, a column for
each flag that differs between the block's configurations (joined from
`benchmark_config` with the same helpers that render the serving
comparison), the time it was last run, and Set as baseline. The flags every
configuration in the block shares are listed once under Shared flags, and
every flag of a configuration is in the tip on its id. A baseline, chosen
from the configurations present or with Set as baseline on a row, adds each
row's difference from the baseline's rate *in the same block* and marks the
baseline's row; a baseline in the address that is not in the results says
so. The address names the whole setup; a bare config-id still works and means
that configuration's first row in each block.

The statistics follow Evan Miller, "Adding Error Bars to Evals"
(arXiv:2411.00640), in `local_llm/benchmarks/analysis/estimators.py`, which
Report uses too:

- **Per problem first.** A problem asked in several suite runs (the only way
  this store gets more than one sample, since temperature is pinned to 0) is
  averaged before anything else, so it counts once. `passed/attempted` still
  counts samples.
- **Interval:** Wilson. With one sample per problem and independent problems
  it is plain Wilson at n; otherwise it is Wilson at the design-effect sample
  size n_eff = p(1-p)/SE^2, falling back to n problems (or G clusters) at 0%
  and 100%, where the variance estimate is zero. Wilson because the normal
  interval collapses at 0% and 100%, which is where a good configuration on
  an easy benchmark sits.
- **Clusters.** Problems are not always independent: DS-1000's 511
  Pandas/Numpy problems are perturbations of 195 StackOverflow questions, and
  perturbations of one question share most of their difficulty. An adapter
  names its cluster with `[item] cluster_fields`, the runner writes it to
  `benchmark_result.cluster`, and the standard error is then cluster-robust
  (CR1). DS-1000 clusters by `(library, perturbation_origin_id)`; library
  alone would give two clusters, too few for the estimator to mean anything.
  DS-1000 SciPy/Sklearn clusters the same way: 220 problems from 103 questions.
  Fewer than 20 clusters is reported with a warning.
- **Pairs.** Every two configurations in a block are compared as paired
  differences on the problems both answered: the mean difference, its
  interval, and the correlation of their per-problem scores. The test is
  exact McNemar when every shared problem is one pass/fail sample and the
  problems are independent, and otherwise a paired t test with the matching
  standard error (n-1 or G-1 degrees of freedom). Holm corrects across every
  pair tested in the block; a pair with no shared problems is reported and
  left out of the family.
- **Groups, not a ranking.** Configurations that are not significantly
  different after Holm share a letter (a compact letter display, Piepho
  2004). `a` is the best group. Read the letters rather than the row order.
- **Power.** Each pair carries its minimum detectable difference,
  (z_{1-a/2} + z_{0.80}) x SE of the paired difference, at alpha 0.05 and at
  the Holm worst case alpha/m. A pair that is not significant and whose
  observed difference is below that is marked **underpowered**: the design
  could not have found it.

`passes/min` is the honest combined metric on this hardware: pass rate alone would
rank a configuration that answers correctly at one token a second above a usable
one, and throughput alone is what the **by serving** view already reports.
It is the per-problem mean passes over the per-problem mean wall-clock minutes
(`wall_ms`, measured around the HTTP request, so grading time is excluded). A
ratio of two sums is not a mean, so its interval comes from the **delta
method**, clustered like the standard error and formed on the log scale so it
stays positive.

Things the output refuses to do, each learned from a mistake in this
project's decisions log ([docs/decisions.md](../decisions.md)):

- **Never a bare percentage.** `passed/attempted` and an interval are printed
  beside every rate.
- **Blocks never mix.** A 24-item `smoke` rate and a 164-item `full` one, two
  benchmarks, two dataset revisions or two release-date windows are different
  questions, so they are different blocks; the baseline difference reads
  `baseline not measured on this block` rather than crossing one. (Until
  2026-10-19 the rows of every tier were ranked together, #132.)
- **No strict ranking.** Two configurations that are not significantly
  different after Holm share a group letter, however their rates happen to
  order.
- **A pair of configs differing in more than one flag is flagged as such.** This
  project lost a measurement to exactly that (the 2026-08-23 `--parallel` entry).
- **A system prompt is not a footnote.** Rows sent one are grouped separately
  from rows sent none, and a name appearing under two shas is called out: the
  file was edited between the runs, so the two rows are different prompts
  wearing the same name.
- **The adapter is part of the question.** `dataset_revision` pins the published
  items; `adapter_sha` pins the wrapper this repo puts around them. Rows either
  side of an adapter edit stay separate, and `?` — recorded before the
  fingerprint existed — is its own group rather than pooled with a known one,
  because it is unknown rather than none.

What each row could not attempt is reported once beneath the table, split by
reason, rather than as a per-configuration column — the exclusion set is identical
across every configuration, so a column for it said nothing.

Four views: **by config** (the default, the block tables above, each followed
by its pairs), **by benchmark** (one row per setup, with a
`passed/attempted` and a pass-rate column per benchmark; a cell shows the
newest results when a benchmark was measured under more than one budget,
adapter, revision or window, and a note counts the sets left out), **by failures** (every
item that did not pass, with its reason, the size of its reasoning and its
suite run, newest first; a row opens the item in Answers), and **by serving** (throughput and GPU telemetry per configuration,
with no test run involved, and the derived table beneath it). The view, the
tier and the baseline are in the address (`?by=&tier=&baseline=`). Warnings
that decide whether a comparison may be read are shown above the tables; the
other notes are under How to read this. There is no built-in table
export any more (see above) — a measured table pasted into these guides, per the
maintenance policy, is copied out of the rendered page by hand.

## Reporting — the Report page

The Report page's form takes the same scope filters the CLI's flags used to:
tier, model, benchmark, and a toggle for figures (off falls back to the same
unicode text plots, inline in the rendered markdown, that `--no-figures` used
to print). Generating a report writes `report.md` and its PNGs to
`<DATA_DIR>/benchmarks/reports/<run>/` — a fresh, timestamped directory per
report, never overwritten — and the page fetches and renders that markdown
document directly; there is no separate `--stdout` mode, since the browser
*is* the destination.

Report figures are drawn in the page's theme: the report request takes
`theme` (`light` or `dark`, default `light`), and reports made before keep
their light figures. The answer carries `figures_skipped`, the reason a
report has no figure files (figures turned off, matplotlib missing, or
nothing in scope to plot: figures belong to system-prompt comparisons and to
requests timed during a recorded serving run). Each report writes
`report.json` beside `report.md` (since 2026-11-16; older reports have none
and are still listed), and `GET /api/v1/benchmarks/report/` lists the saved
reports, newest first, so the Report page can reopen them (`?report=<dir>`).
The listing holds the newest 50 (`?limit=`, at most 500); `?id=<dir>` answers
just that report, however old, which is how a link to an older one reopens.
A report with no `report.json` is labelled by its directory name, since its
file time is all it has.

The Compare page's rankings say nothing about whether a difference they show is real. At
`smoke` the gap between two adjacent rows is routinely one item, and this repo's
own rule — never a bare percentage — exists because that gap reads as 4pp.
The Report page is the other half: it audits the design first, refuses the
comparisons the design cannot support, and runs the *paired* test where it can,
which matters because the tiers are seeded so every configuration draws the same
items and a test that ignores the pairing throws away the only thing that makes
8 items informative.

Eight sections after a headline, ordered so each gates the next:
**provenance** (which database, which rows, which revisions and release-date
windows — the app's Postgres is not something a reader can casually open
elsewhere, so a number without this is not checkable), **design audit**,
**reliability floor**, **paired accuracy** (system prompts), **configuration
comparison**, **power/MDE**, **throughput**, **throttle audit**.

The design audit ends with a **power check** (added 2026-10-19): per block,
how many shared problems the configuration comparisons rest on, the smallest
difference they could detect at 80% power after Holm, and how many of them are
underpowered, so a comparison the design cannot resolve is known before its
result is read.

The **configuration comparison** (section 5, added 2026-10-19) is the Compare
page's statistics written out with their methods: per block, every
configuration's rate with its Wilson interval and standard error, passes per
minute with its delta-method interval, every pair's paired difference, test,
Holm p and minimum detectable difference, the group letters, and one sentence
per underpowered pair saying how large a difference it could have found. The
**headline** is derived from the tests: a system-prompt or configuration
difference that survives Holm is reported as one, and the reliability-floor
sentence dismisses differences as noise only when none survived and all are
below the floor (until 2026-10-19 the headline was fixed text that always
reported no difference, #128). The page shows the release-date windows in scope
above the document.

Since 2026-12-08 the answer budget (`max_tokens` from each result's
`params`) is one of the design's factors, beside the model, configuration,
tier, benchmark, adapter and system prompt: a paired test never crosses two
budgets, a repeat counts as one only at the same budget, and the audit names
the budget when it varies in scope. Results at 2048, at 8192 and with the whole
context window (`context`, since 2026-12-10) therefore stay apart.

The design audit is the part that earns the report. It is mechanical, and
against the current store it finds:

- **`model` and `config_id` are perfectly confounded** (one real config plus
  NULL), so no result here separates the model from the flags it was served
  under. `is_cold` is constant across all 297 requests. Both are reported as
  untestable rather than tested.
- **Levels ran sequentially, one suite per level, never interleaved**, and the
  GPU changed power state partway through run 4. Generation fell from a 39.6–50.8
  t/s band (40 requests, median 49.4) to 6.06–6.12 t/s at 03:05:59 and never
  recovered — not one of the 72 requests after that point exceeded 20 t/s. GPU
  telemetry says why: mean board power 27.2 W against 51.2 W before, and after
  the cliff *every non-idle sample* carries the throttle word `36`
  (`SwPowerCap | SwThermalSlowdown`), the remainder being `GpuIdle` between
  requests. The levels therefore do not share one GPU state, and the report
  prints which regimes each level actually ran under. **Four throughput
  contrasts are refused**, naming both the ordering and, where it applies, the
  power state.

  The naive test is computed anyway and printed beside the refusal, because it
  is what a reader would otherwise have run: for the mbpp × `9b503170` block a
  one-way ANOVA of generation t/s by system prompt returns **F = 419.3,
  p < 0.001** (Kruskal-Wallis H = 36.0), and it is measuring the power cap.
  Stratifying by regime collapses most strata to a single level, which is the
  honest picture: after the cliff there is no within-regime contrast left to
  make. `predicted_n` and `prompt_n` are analysed as the defensible
  responses, being properties of the response rather than of the clock, and a
  prompt-token manipulation check confirms `--system` actually reached the
  request body — this repo has already shipped a bug where it did not (the
  2026-09-04 second entry).

On accuracy the answer is null and the report says so with an interval rather
than a shrug: over the two complete blocks (mbpp × `9b503170` and ds1000 ×
`107a9a47`, each 8 items × 6 system levels, 48/48 cells, no holes), pooled
**Cochran's Q = 0.926 on 5 df, exact permutation p = 1.000 over all 10800
arrangements**. Twelve of the sixteen items are constant across all six prompts
and contribute nothing to a within-item test, so the comparison rests on the
four that vary at all — which the report states in those words rather than
printing `8/8` beside `7/8` and leaving a reader to infer a winner from one
item.

The power section then says what that null is worth, which is the part a ranking
table can never supply. Discordance — the share of item comparisons that change
verdict, and the quantity a paired binary test's power actually depends on — is
15/104 = 14.4%. At the 32 items entering a baseline comparison, **even a 14.4 pp
difference, the largest that can exist under that discordance rate, would be
found only 58% of the time**: there is no effect size this experiment had an 80%
chance of detecting, so its null is a statement about the experiment and not
about the prompts. Detecting 5 pp needs 451 items; 15 pp and 20 pp are reported
as `impossible` rather than as a number, because in a paired design the
difference in pass rate cannot exceed the discordance rate. The output is
therefore "run this next" — re-run one condition unchanged first, since **nothing
in this store measures run-to-run variability at all** and there is currently no
noise floor to read any difference against.

That figure pooled the items of every block into one count (32), which no test
in the report actually ran on (#133). Since 2026-10-19 the power section
assesses each block at its own item count and at the Holm worst-case level
alpha/m, m being the number of levels compared with that block's baseline.

Statistics: the configuration comparison uses `analysis/estimators.py`, with
statsmodels for the cluster-robust errors, Wilson intervals, exact McNemar and
Holm, and scipy for the distributions; each estimator is tested against values
worked by hand (`tests/test_estimators.py`). The system-prompt sections keep
their own implementations: Cochran's Q, its permutation p (exact by enumeration
when the arrangement count allows, Monte Carlo with the `+1` correction
otherwise), Wilson intervals, Holm correction and the MDE search are written
out in `local_llm/benchmarks/analysis/report.py` (a direct port of the original
`scripts/llama_report.py`), and were cross-checked against statsmodels. Every test prints its `n` and its
assumption check; a test whose assumptions fail is printed as refused with
the reason, never dropped silently.

**Reads only.** No migration, no `benchmark_schema_note` row, no row
written — verified by checksum and row counts either side of a run. Rather
than opening the database itself in a read-only mode the way `mode=ro` did
against a SQLite file, the report goes through the same read-only async
Table-wrapper query methods every other read path in the backend uses, and never
touches the migration/stale-run-sweep path that a normal connection runs on
first use and that would therefore write.

Four figures, each drawing the test printed beside it rather than a
friendlier one. `fig1-timeline-run<n>` is generation throughput over run 4 in
request order, with the throttled spans shaded, the system-prompt boundaries
ruled, and the cliff labelled with its UTC timestamp and the medians either
side — the confound itself, in one picture. `fig2-matrix-<benchmark>-<config>`
is the item x level pass/fail grid with the *varying* rows drawn in full colour
and the constant ones muted, because the constant rows are the majority and
carry none of the information. `fig3-discordance-<benchmark>-<config>` is the
paired difference against the baseline — items lost and gained per level, the
`b` and `c` of the McNemar tables above it — and deliberately **not** a bar
chart of marginal pass rates, which would be the picture of the unpaired
comparison this report exists to refuse. `fig4-mde` is the detectable
difference against items per level, with the psi ceiling drawn as a horizontal
asymptote and this experiment's `n` marked whether or not any effect is
reachable at it. A figure with nothing to show is suppressed and replaced by
the sentence saying so, rather than drawn empty.

scipy is required and the Report page's request fails with a 503 naming the
install line rather than degrading (`SciPyUnavailable`, raised as an
`HTTPException`). matplotlib is optional: without it every figure becomes a
unicode block plot in a fenced code block, naming the reason, and the
document is otherwise byte-identical.
