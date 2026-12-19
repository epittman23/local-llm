# Chat tools: tool search, background jobs, paging, data preview and display widgets

> **Status: planned, nothing built (2026-12-19).** This is the plan of
> record for a set of additions to the chat's builtin tools, chosen by
> comparing the app's tools with a reference list of the tools another
> assistant's session offers. Ten phases, each one pull request, tracked
> under one parent issue. Run mode (owner present or unattended) is not yet
> decided; it is asked again before phase 1 opens.

## What the owner asked for

On 2026-12-19 the owner shared a reference of the tools loaded in a Claude
session and asked which of them suit this app's chat harness. The
comparison found most of them already covered (sub-agents, questions to
the user, the sandbox's file and shell tools, task lists, web search,
skills, memory, chat search, timers and automations, attached outputs, the
canvas). The owner then asked for **one plan covering every gap**, and
widened the scope beyond the recommendation to include display widgets:

1. **Tool search:** offer most tools by name only, and load a tool's full
   schema when the model asks for it.
2. **Background sandbox jobs:** commands that may run past the 300-second
   limit, with the chat resuming when one finishes.
3. **`fetch_url` paging:** read a long page in pieces instead of losing
   everything past the cut.
4. **A budgeted data preview:** a builtin tool that describes a data file
   (shape, columns, types, a few rows, a summary) within a byte budget.
5. **Small additions:** `replace_all` on `str_replace`, and PDF pages in
   `view`.
6. **Display widgets:** a native chart, a quiz, a comparison card, and a
   generic HTML widget, each drawn by the app inside the reply.

Widgets that fetch outside data (weather, sports, places, products) were
offered and **left out** by the owner: each would send queries to a third
party, against the project's privacy priority.

## Why

- **Context and prefill cost.** `apps/server/local_llm/tools/builtin.py`
  has 62 public top-level functions, about 55 of them tools (the rest are
  sandbox helpers). With every category on, their schemas come to an
  estimated 8,000 to 9,000 tokens (docstrings and parameters at about 4
  characters a token; not measured). At `qwen36`'s last recorded prompt
  speed, 72 to 78 tokens/s (historical, WSL2, build 10472), that is about
  two minutes of prefill whenever the cached prefix is lost. Small models
  also choose worse among many tools; `ling3` already seldom calls tools in
  the app (experiments/ling3-files-and-tools/report.md).
- **Statistics work outgrows 300 seconds.** Bootstraps, MCMC, simulation
  and cross-validation regularly run longer than the `bash` tool's limit.
- **Long pages and large data files** currently either flood a small
  context or are cut with no way to read further.
- **Charts and practice material** read better drawn by the app than as
  code output, and the owner's stated use is learning as well as doing.

## What exists today

| Area | Today | Where |
|---|---|---|
| Tool assembly | `get_builtin_tools` runs `_BUILTIN_TOOL_SELECTORS`; each category is gated by its config key, the model's capability, the chat's feature switch and the user's permission, and a Workspace entry can turn a category off (`meta.builtinTools`). `_builtin_tool_spec(func, ctx)` builds each schema per request. | `utils/tools.py` |
| Sending tools | Every tool in `tools_dict` is sent upstream in `form_data['tools']`. | `utils/middleware.py`, `_resolve_payload_tools` |
| Calling tools | On the native path the name is looked up in the server-side `tools` dict and an unknown one is answered `Error: Tool "<name>" not found.`; the legacy path's `tool_call_handler` only logs it. | `utils/middleware.py` (the native tool-call execution) |
| Sandbox commands | `bash` runs one command, 1 to 300 s (default the admin's setting, normally 60), stdout and stderr each cut to their first and last 10,000 characters. One command at a time per chat (a per-chat lock); after each command the backend kills every UID 1000 process and checks none is left (owner decision Q10). An idle sandbox stops after 30 minutes; with no free slot, one idle for 60 s may be evicted. | `tools/builtin.py`, `sandbox/manager.py`, docs/guides/sandbox.md |
| Background work | Background sub-agents and timers: a background `delegate_task` posts an internal `[ASYNC SUBAGENT COMPLETE ...]` message into the parent chat and, when the parent is idle, wakes it with `process_pending_internal_messages`, which picks up only internal messages of `meta.type` `subagent` or `timer`. | `utils/subagents.py`, `run_background` |
| File tools | `view` pages text by line (about 20,000 characters a page), shows images, refuses files over 10 MiB; it does not read PDFs. `str_replace` refuses an `old_str` that occurs more than once. | `tools/builtin.py`, `sandbox/workspace.py` |
| Images | Both sandbox images carry `poppler-utils` and the DuckDB CLI (`infra/sandbox/common/install-common.sh`); the `data` image adds Python with pandas and R. | `infra/sandbox/` |
| Web fetch | `fetch_url` returns the page's text cut at `web.fetch.max_content_length`, ending "[Content truncated...]"; the rest cannot be reached. | `tools/builtin.py` |
| Benchmark harness | The harness spec, whose sha groups results, records the offered tools **by name only**, so a changed schema keeps the same sha. | `benchmarks/evaluation/harness.py` |
| Embedded results | A tool can return inline HTML, which the middleware collects into the message's `embeds`; the React chat stores `embeds` (`lib/chat/history.ts`) but a search of `apps/web/src` found no component that draws them (to be confirmed in phase 10). | `utils/middleware.py`, `apps/web` |
| HTML frames and charts | The canvas draws HTML in `SandboxedHtmlFrame` (`sandbox="allow-scripts"`). chart.js is a dependency, lazy-loaded by its one user, `ModelActivityChart`. | `apps/web/src/routes/chat/canvas/views/`, `apps/web/src/routes/admin/evaluations/` |

## Design

### Tool search (phases 7 to 9)

- **A per-entry setting.** Workspace > Models > Capabilities gains "Load
  tools": *All up front* (default) or *On demand*
  (`meta.toolLoading: 'all' | 'on_demand'`). Entries keep today's behaviour
  until the owner switches one (owner decision, below).
- **On demand.** A core set is always sent with full schemas: the four
  sandbox tools (`bash`, `view`, `write_file`, `str_replace`),
  `view_skill` and the new `tool_search`. Every other offered tool is
  listed by name and a one-line summary in a `<deferred_tools>` block of
  the system message, and is sent with its schema only once loaded.
- **`tool_search(query, max_results?)`** returns the full schemas of the
  matching offered tools. Query forms follow the reference: `select:a,b`
  for exact names, and keywords ranked over names and descriptions. It can
  only return tools this request offers.
- **Calling a deferred tool.** The server still holds every offered tool,
  so dispatch is unchanged. A call to a tool not yet loaded in the chat is
  answered, on the native path beside today's "not found" answer, with an
  error naming `tool_search`, so the model never calls a tool whose
  arguments it has not seen.
- **How a loaded schema reaches the model** is settled by phase 7's
  experiment, between:
  - **(A) In the result only.** The schema arrives in `tool_search`'s
    result and `tools` stays the core set, so the prompt prefix and
    llama-server's cache survive. This works only if llama.cpp's
    tool-call parser (build 13085, `--jinja`) accepts a call to a name
    absent from `tools`, and only while compaction keeps that result.
  - **(B) Added to `tools`.** Loaded tools join `tools` for every later
    round, recorded on the chat so they survive compaction and reloads.
    Each load changes the rendered system prompt and costs one cache miss.
    OpenRouter providers are expected to need (B) whatever llama.cpp does,
    since they validate calls against `tools`.

### Background sandbox jobs (phases 5 and 6)

- **The model's side.** `bash` gains `background: bool`. A background
  command returns a job id at once; its stdout, stderr and exit code are
  written to `/workspace/.jobs/<id>/`. Two new tools: `job_status(job_id)`
  (non-blocking: state, elapsed time, the tail of its output so far) and
  `cancel_job(job_id)`. There is no blocking wait: when the job ends the
  **chat resumes on its own** (owner decision), on the path background
  sub-agents and timers use: an internal message of a new `meta.type`,
  `job`, reading `[BACKGROUND JOB COMPLETE <id>]` with the command, status,
  duration, exit code and output tails, posted under the latest finished
  reply, and a wake through `process_pending_internal_messages` when the
  chat is idle (or marked pending while a reply runs). That function's
  filter is widened to `job`, and the job stores the `run` it was started
  under (model and settings), as a timer stores `timer.meta.run`, so the
  wake answers with the same model.
- **Limits** (owner decision): one running job per chat; at most
  `code_interpreter.sandbox.job_minutes` minutes each (Admin > Settings >
  Code Execution, "Background job limit (minutes)", default 60). The job
  is stopped at the limit and reported as `timed_out`.
- **Why the job needs its own guest user.** After every foreground
  command the backend kills **every** UID 1000 process and confirms none
  survived (Q10); that guarantee is a security property and is kept. A
  job running as UID 1000 would either die at the next foreground call or
  force an exemption into that check. The proposed design runs jobs as a
  second unprivileged user, UID 1001 (`lllm-job`), in group 1000. The Q10
  kill and check then run for UID 1001 when the job ends or is cancelled.
  RLIMIT_NPROC counts per real UID, so a job and a foreground command
  should each get their own 512 (`sandbox/limits.py` calls it per-UID;
  phase 5 proves it on Kata).
- **The verdict while a job runs.** The Q10 verdict (`VERIFY_SCRIPT` in
  `sandbox/kata.py`) passes only when no UID 1000 process is left **and**
  no PID was allocated in the guest during its scan (the last-PID field of
  `/proc/loadavg`), which is what catches a process that keeps forking.
  A job that forks (joblib, multiprocessing, R workers, a shell loop)
  allocates PIDs all the time, so the verdict would fail and every
  foreground call would error while the job runs. The design therefore
  **freezes the job during the foreground kill and verdict**: an exec as
  UID 1001 sends `kill -STOP -1` (which reaches every UID 1001 process but
  the sender), repeated until the PID counter holds still, then the UID
  1000 kill and the unchanged verdict run, then `kill -CONT -1` as UID
  1001 resumes the job. A stopped process cannot fork, so the verdict
  stays exact and nothing is exempted; the job loses a fraction of a
  second per foreground call. If phase 5's security review rejects this,
  the fallback is to refuse foreground sandbox calls while a job runs
  (the chat can still talk, read the job's output with `job_status`, or
  cancel it); that fallback would go to the owner before phase 6.
- **Files.** `/workspace` is `0755 1000:1000` today, and files the
  model's commands make are `0644`, so UID 1001 could neither create its
  output folder nor write the model's files. From phase 5, the backend
  makes `/workspace`, `/workspace/outputs` and `/workspace/.jobs` group
  1000, mode `2775` (setgid, so new files keep group 1000), at each
  sandbox start, as UID 1000, which owns them; foreground commands and
  jobs both run with `umask 002`. A file made before phase 5 stays `0644`:
  a job can read it but not change it, and `job_status` says so when a
  write fails for that reason.
- **Holding the sandbox.** The job's exec stream is held by a backend task
  outside the per-chat command lock, so foreground calls go on while it
  runs. A sandbox with a running job counts as in use: the idle reaper
  and eviction skip it, and switching images (`bash`'s `image`) is refused
  until the job ends.
- **Records.** A `sandbox_job` table (new migration) keeps each job's
  chat, user, command, state, start, end, exit code and limit, so the job
  list survives a page reload and startup can close what a dead backend
  left. A backend restart (`--reload` included) ends running jobs, like a
  Tests job: at the next startup they are marked `interrupted` and the
  chat receives the completion message saying so.
- **Where jobs are not offered.** Only saved chats can resume, so the
  `background` parameter, `job_status` and `cancel_job` are left out of
  the schemas for unsaved chats (`temporary:` ids, the benchmark harness
  included) and for sub-agents, which share their parent's sandbox.
- **Shutdown.** `LLLM_STOP_JOBS_ON_SHUTDOWN=true` also cancels running
  jobs. If that adds a stage, its `==> ` line changes in the backend and in
  `apps/desktop/src/progress.ts` together.

### `fetch_url` paging (phase 3)

- New optional parameters `offset` (characters, default 0) and
  `max_chars` (default and ceiling `web.fetch.max_content_length`). The
  result states the page's total length and, when there is more, the
  `next_offset` to ask for.
- A fetched page is kept in an in-process cache keyed by user and URL for
  15 minutes, so paging does not fetch again. Nothing is persisted.
- The reference's extra `prompt` parameter (summarise the page with a
  second model call) is **not** adopted: on local hardware it doubles the
  latency and adds a second model's errors.

### `preview_data` (phase 4)

- **`preview_data(path, columns?, rows?, budget_bytes?)`**, in the code
  interpreter's category, for a file in `/workspace` (uploads included).
  It runs a fixed helper script in the sandbox, never model-written code.
- It returns the format, size, row and column counts, each column's type
  and null count, a numeric summary (min, max, mean, quartiles) and the
  first `rows` rows (default 5, at most 50), trimmed to `budget_bytes`
  (default 8,000, at most 32,000) with a note saying what was cut.
- Formats: CSV, TSV, Parquet, JSON and JSON Lines through the DuckDB CLI,
  which both images carry, with no size limit beyond DuckDB's own; Excel
  through pandas, on the `data` image only. An image path is pointed to
  `view`.

### Small additions (phase 2)

- **`str_replace(..., replace_all=false)`**: with `true`, every
  non-overlapping occurrence is replaced and the result gives the count
  and the edited line ranges.
- **`view(path, pages=...)` for a PDF**: the text of the given pages
  (`"3"`, `"1-5"`; at most 20 pages a call) through `pdftotext`, numbered
  by page; without `pages`, the first 20 pages and the page count. A PDF
  previously gave an error.

### Display widgets (phase 10)

- **A new builtin category, `display`**, with a global switch
  (`display.enable`, default on) and the usual per-entry toggle. Each tool
  returns structured data that the middleware emits as a typed message
  event; React components draw it. No HTML from the model is ever placed
  in the app's own document.
- **`display_chart(style, series, x_axis?, y_axis?, title?)`**: line, bar
  or scatter, at most 12 series and 2,000 points each, log scale and axis
  bounds as in the reference. Drawn with chart.js (lazy-loaded, as
  `ModelActivityChart` does), its colours from the interface standard's
  tokens, with the data available as a table for keyboard and screen
  reader users.
- **`display_comparison(items, attributes, summary)`**: two or three
  options side by side under the same attribute rows. Adapted from the
  reference's product card to the owner's uses: methods, libraries,
  models.
- **`display_quiz(title, questions, summary)`**: multiple choice, exactly
  one correct option per question, each with an explanation; also as
  flashcards. The user's answers stay in the browser unless they press
  "Send my results", which adds them to the chat as their own message.
- **`display_html(title, code)`**: an HTML or SVG snippet in
  `SandboxedHtmlFrame` (scripts allowed, no same-origin, no network), at
  most 200 KB, with "Open in canvas". The reference's `sendPrompt`, which
  lets a widget send chat messages as the user, is **not** adopted: a
  model-written page could then speak for the user.
- Each new component goes into docs/guides/ui-standard.md, its tokens and
  `/ui` in the same PR, built dark first.

### The benchmark harness (phase 1)

The harness spec records a sha of the full tool schemas sent upstream
beside their names (owner decision). Every harness result recorded before
it gets a different sha from those after it, so old and new never pool;
a `benchmark_schema_note` row (new migration) records the discontinuity.
Every later schema change in this plan then shows as a new sha instead of
passing silently.

Which new tools the harness offers, once Benchmarks phase 2 (#1243) has
it offer every builtin tool but a list of exclusions:

- `preview_data`, the `str_replace` and `view` additions and `fetch_url`
  paging: offered as in a chat (web search is excluded there already).
- The job tools: never, since the harness's `temporary:` chats are
  unsaved (above).
- `tool_search`: only for an entry set to *On demand*, as in a chat; the
  setting shows in the request and so in the sha.
- The `display_*` tools: excluded (phase 10), since nothing draws or
  grades them in a benchmark run.

## Decisions

All answered by the owner on 2026-12-19.

| # | Question | Answer |
|---|---|---|
| D1 | How tool search is switched on | Per Workspace entry, default *All up front*; turned on per entry after measurement. |
| D2 | What happens when a background job ends | The chat resumes on its own, as with a background sub-agent. |
| D3 | Harness spec and tool schemas | Hash the full schemas; old and new harness results stop pooling, with a schema note. |
| D4 | Scope | The five core items plus charts and display widgets. |
| D5 | Which widgets | Chart, quiz, comparison card, generic HTML widget. Outside-data widgets (weather, sports, places, products) left out. |
| D6 | Background job limits | Admin setting, default 60 minutes; one job per chat. |
| D7 | Data preview | A builtin tool, not a skill. |
| D8 | Run mode | Not decided ("Not sure"). Asked again before phase 1 opens; until then, owner present, phase by phase. |

Decided in planning (not owner questions; each phase's PR names it again):
the core set for tool search; job output in `/workspace/.jobs/`; a
separate guest UID for jobs, frozen during each foreground kill and
verdict (subject to phase 5's security review); which new tools the
benchmark harness offers (below); no
`await` tool, since D2 replaces it; no `prompt` parameter on `fetch_url`;
no `sendPrompt` in HTML widgets; quiz answers kept in the browser unless
sent; the `display` category default on.

## Phases

One PR each, in this order. A phase's PR closes its sub-issue and adds its
own `docs/decisions.md` entry and timeline line; none edits this plan's
entry.

### Phase 1: the harness spec hashes tool schemas

- **Tasks:** add `tools_sha` (sha of the canonical JSON of the `tools`
  array sent upstream) to the spec in `harness.py`; a migration adding the
  `benchmark_schema_note` row (`new-migration`).
- **Tests:** a spec test where two requests with the same tool names and
  different schemas get different shas; identical schemas keep one sha.
- **Docs:** docs/guides/benchmarks.md (what the spec covers), decisions,
  timeline.
- **Coordination:** Benchmarks phase 2 (#1243) edits the same module;
  whichever merges second merges `main` and re-checks the spec test.

### Phase 2: `replace_all` and PDF pages

- **Tasks:** `replace_all` in `sandbox/workspace.py`'s `str_replace` and
  the tool; `pages` in `view`, with a helper running `pdftotext` per page.
- **Tests:** unit tests on the fake backend for both; the real sandbox
  suite for `pdftotext` on both images.
- **Docs:** docs/guides/assistant-tools.md, docs/guides/sandbox.md.
- **Reviewer:** Opus (the sandbox).

### Phase 3: `fetch_url` paging

- **Tasks:** `offset`, `max_chars`, `next_offset` and total length; the
  15-minute cache.
- **Tests:** paging over a long fixture page; the cache hit; a page
  shorter than one window.
- **Docs:** assistant-tools.md ("Web search").

### Phase 4: `preview_data`

- **Tasks:** the tool, the helper script (installed in both images,
  `make sandbox-images`), budget trimming.
- **Tests:** each format, the budget cut, column selection, a missing
  file, an image path; Excel on `data` only.
- **Docs:** assistant-tools.md, sandbox.md (the helper), MAP.md if a new
  module is added.
- **Reviewer:** Opus (the sandbox).

### Phase 5: background jobs, the sandbox side

- **Tasks:** the `lllm-job` user (UID 1001, group 1000) in both images;
  the job runner (exec held outside the command lock, the limit, the Q10
  kill and check for UID 1001 at the end); freezing the job around each
  foreground kill and verdict; the group-writable `/workspace` folders and
  `umask 002`; idle reaper, eviction and image switch respecting a running
  job; the `sandbox_job` table and startup closing; the admin setting's
  backend side.
- **Tests:** a job outlives several foreground calls; a **forking** job
  (a process pool, a shell loop) runs while foreground calls succeed and
  their verdicts stay exact; a foreground `kill -9 -1` cannot reach it;
  the limit stops it; a cancelled job leaves no UID 1001 process; a job
  writes into `/workspace/outputs` and a file the model made after phase
  5; the reaper and eviction skip it; startup marks a left job
  `interrupted`. On Kata: `exec --user 1001` works under the container's
  options, and two UIDs forking in one guest each get their own `nproc`
  count. The real-sandbox suite runs on a throwaway stack (workflow
  section E).
- **Docs:** sandbox.md (the second user, the job lifecycle), decisions.
- **Reviewer:** Opus, and a security re-review of the Q10 guarantee.

### Phase 6: background jobs, the tools and resume

- **Tasks:** `bash`'s `background`, `job_status`, `cancel_job`; the
  completion message with `meta.type` `job`, the widened filter in
  `process_pending_internal_messages` and the stored `run`; omission for
  unsaved chats and sub-agents; the admin field on Code Execution; the
  shutdown teardown.
- **Tests:** backend tests of the completion message, the pending path
  while a reply runs, the wake when idle with the job's model; a job
  completion arriving beside a sub-agent's and a timer's, none of them
  lost; Playwright for the settings field; a real-backend run (section E)
  of a job that resumes a chat.
- **Docs:** assistant-tools.md, sandbox.md, the `ui-standard` check for
  the settings field.

### Phase 7: tool search, the experiment

- **Tasks:** an `experiments/tool-search/` folder with a report and
  scripts: on llama.cpp build 13085, does `llama-server` parse a call to a
  tool absent from `tools` (design A), for `ling3`, `qwen4` and
  `qwen25c`? The prefill cost of (B) per load. Whether OpenRouter accepts
  an undeclared call for the two cloud entries.
- **Needs the owner's laptop** (the GPU); a cloud session cannot serve the
  local models. Documentation only: no reviewer.
- **Outcome:** the report picks (A), (B) or (A) for local and (B) for
  cloud, and phase 8 follows it.

### Phase 8: tool search, the build

- **Tasks:** `meta.toolLoading` and its Capabilities field; the core set;
  `tool_search`; the `<deferred_tools>` block; the "load it first" error
  on the native tool-call path; the loaded set kept on the chat (if B).
- **Tests:** with *All up front* nothing changes (a request snapshot);
  with *On demand* only the core set is sent, a search returns only
  offered tools, a call before loading is refused, a loaded tool survives
  compaction; Playwright for the field.
- **Docs:** assistant-tools.md (a new "Tool search" section),
  features.md, decisions.

### Phase 9: tool search, the measurement

- **Tasks:** Tests runs in harness mode, *All up front* against *On
  demand*, on `ling3` and `qwen4`: pass rate, prompt tokens, time to first
  token. Recorded with hardware, file, build and flags.
- **Docs:** benchmarks.md; a decisions entry with the result and the
  owner's choice of entries to switch.

### Phase 10: display widgets

Split into two PRs if the diff is large (chart first, then the other
three); the sub-issue is split with it.

- **Tasks:** the `display` category and switch; the typed message event
  and its renderer; the four tools and components; confirming, and if
  needed adding, the rendering of message `embeds`; the `display_*` tools
  added to the benchmark harness's exclusions.
- **Tests:** backend validation of each tool's limits; Vitest for each
  component (data, empty, error); Playwright of a reply holding each
  widget; a real-backend run.
- **Docs:** ui-standard.md, its tokens and `/ui`; assistant-tools.md;
  features.md; screenshots in the PR at 1440x810 and 390x693, dark first.

## Risks and how they are handled

| Risk | Handling |
|---|---|
| llama.cpp rejects calls to tools absent from `tools` | Phase 7 decides before anything is built; design (B) works either way. |
| Compaction drops a loaded schema | (B) keeps loaded tools on the chat record; phase 8 tests it. |
| A second guest user weakens the Q10 kill guarantee | Phase 5 keeps Q10 for both users, adds no exemption, and gets an Opus review and a security re-review. If the review fails it, phase 6 waits and the owner is asked. |
| A forking job makes the Q10 verdict fail, so foreground calls error | The job is frozen (`SIGSTOP`) during each foreground kill and verdict; a forking-job test in phase 5. Fallback, put to the owner: no foreground calls while a job runs. |
| UID 1001 cannot write the workspace | Group-writable, setgid folders and `umask 002` from phase 5; files made earlier stay read-only to jobs, and `job_status` says so. |
| A job completion is swallowed by the sub-agent and timer wake path | A new `meta.type` `job`, a widened filter and a test with all three arriving together. |
| A job holds a sandbox slot for an hour on a laptop | One job per chat, an admin limit, and `max_running` still caps sandboxes. |
| A restart kills jobs silently | Startup marks them `interrupted` and the chat is told. |
| Harness results stop pooling at phase 1 | Intended (D3); the schema note explains it. |
| Benchmarks phase 2 (#1243) and phase 1 edit the same module | One PR open at a time; the second merges `main` and re-runs the spec test. |
| A model-written widget acts for the user | No `sendPrompt`; HTML only in the sandboxed frame; quiz results sent only by the user. |
| More tools mean more schema tokens | Display tools are deferred under *On demand*; with *All up front* an entry can turn the `display` category off. |

## PR gate

No finding is predicted with certainty. Phase 1 may need to change a
recorded harness-spec fixture, which would be a finding: it is listed
under `## Gate changes` in that PR and the owner is asked before it
merges. Phase 10 must not raise the interface-standard ratchet's counts;
a case it cannot avoid goes to the owner, never into the baseline. No
pre-approval is assumed.

## Docs that move with it

- This plan's PR: this file, a `docs/decisions.md` entry, a line in
  `docs/roadmap-timeline.mmd` and its copy in `docs/ROADMAP.md`, a row in
  ROADMAP.md's "Planned future additions", and its entry in MAP.md's
  `plans/` list.
- Per phase, as listed above; every phase adds its own decisions entry
  and timeline line, and MAP.md moves with any new module or folder.
