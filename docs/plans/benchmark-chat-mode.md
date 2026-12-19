# Benchmark chat mode, and a Server page of its own

> **Superseded on 2026-12-18 by [benchmarks.md](benchmarks.md),** the one
> live plan for the Benchmarks section. This file stays as the record of its
> design and decisions; where the two differ, benchmarks.md holds.

> **Status: planned, not built.** Written 2026-12-18 from the owner's
> answers of the same day (see "Decisions"). Each phase is one pull request.
> It revises two earlier plans: the Tests switch planned as PR 2 of
> [benchmarks-through-the-app.md](benchmarks-through-the-app.md) is built
> here instead (Phase 3), and the Run page of
> [benchmarks-rework.md](benchmarks-rework.md) loses Serve and Live to the
> Server page (Phase 4).

## What the owner asked for

On 2026-12-18 the owner asked for two things.

1. **Benchmarks that test the assistant, not the bare model.** In their
   words, a test should look like a real chat: "I want the tests that we do
   in the benchmarks to essentially just be a temporary chat." What is being
   chosen is the whole system: how the model works with the harness, its
   tools, retrieval and the sandbox. A model that scores well bare but
   fumbles the tools is not useful to the owner.
   - It is reached only from Benchmarks, never from the chat.
   - It is the same chat pipeline with a flag, not a copy of it, so a
     feature added to chat later is measured without anyone remembering to
     add it here.
   - Web search is off for scored runs, since the datasets' answers are
     public.
   - The owner should not have to set any of this up per run.
2. **Serving apart from testing.** Serving a model is an operation that
   stays on; a test run is an experiment that comes and goes. The owner
   wants a page where they can see what is being served and its live
   telemetry, separate from the pages where tests are run.

When the plan is done:
- A Tests run answers each item as a temporary chat through a Workspace
  model entry, with the tools a chat has, by default.
- The same run can target an OpenRouter model entry, so the harness can be
  exercised before the inference server exists, and its results never mix
  with local ones.
- Serving and live telemetry are on a Server page in the sidebar, outside
  Benchmarks.

The owner also asked what the inherited Arena and Playground are and how
they fit; that is answered under "Related: Arena and Playground" and is not
built here.

## What exists today

| Piece | Today | Changes in |
|---|---|---|
| Harness mode | `benchmarks/evaluation/harness.py` answers an item through the chat pipeline: a Workspace model entry's prompt and params, a `temporary:benchmark-<hex>` chat id per item (no chat row), an ephemeral sandbox per item, the reply's whole `output` list stored (output files listed but not stored), the final message graded. Reached only through the API (`harness_model` on `POST /api/v1/benchmarks/tests/run` or `/item`). | Phases 1-3 |
| Tools offered | Cut to the sandbox's four code tools (`ENGINE_TOOLS`: `bash`, `view`, `write_file`, `str_replace`), decision D3 of benchmarks-through-the-app.md, because the other builtin tools browse the user's notes, chats and knowledge, and `ask_user` would pause the reply. Skills are limited to the entry's own (`offer_all_skills: False`), so `view_skill` is not offered. | Phase 1 |
| The user | The admin who starts the run. The synthetic request is `internal` (`request.state.internal` and `metadata['internal']`), which drops the sub-agent (`delegate_task`) and memory-writing tools, and also leaves chat timers uncancelled, skips pending sub-agent messages, and runs fan-out in turn instead of as a task (`main.py`). | Phase 1 |
| Sandbox image | Pinned to `data` for every call; a `bash` call naming `web` is told so. | Phase 1 |
| Routing guard | D4: the entry must resolve to `http://127.0.0.1:<served port>` or `localhost`, checked before the call (`prepare`) and on every upstream request (`tracing(allow=...)` over `utils/upstream_trace.py`); anything else is refused. | Phase 2 |
| Grouping | `harness_sha` beside `system_sha` and `config_id`. Compare and Report leave harness results out until they group and label by `harness_sha` (`models/benchmarks/tests.py`). | Phase 3 |
| Tests page | No switch; every run from the page is bare (`runner.ask` straight to `llama-server`). | Phase 3 |
| Tune | Asks through the bare runner. | Unchanged |
| Serving | Benchmarks > Serve (`/benchmarks/serve`) and Live (`/benchmarks/live`). The rework plan's Phase 3 mockup puts Serve, Live and Tests on one Run page. | Phase 4 |

## Design

### Phase 1: the harness offers what a chat offers

- **Tools.** The harness stops cutting the tool list to `ENGINE_TOOLS`. It
  offers what the pipeline offers the entry in a chat
  (`_BUILTIN_TOOL_SELECTORS` in `utils/tools.py`), minus a named exclusion
  list kept in `harness.py`, for one of two reasons:
  - **The answer could be looked up:** `search_web` and `fetch_url` (the
    datasets and their solutions are on the open web; `fetch_url` is web
    access by another name).
  - **It acts outside the item:** `ask_user` (it pauses the reply and no
    one is there to answer); the automation tools (`create_automation`,
    `update_automation`, `toggle_automation`, `delete_automation`,
    `list_automations`), since a scheduled job would outlive the run and
    fire later; the calendar tools, which write events; and `notify`, which
    reaches the owner.

  What stays: the sandbox's code tools, memory, notes, chats, channels,
  knowledge, skills (`view_skill`), the time tools, `timer`, and image
  tools when image generation is on. `create_tasks` and `update_task` are
  offered only on saved chat ids, so a `temporary:` item never gets them;
  that is recorded, not changed. `delegate_task` stays only if its check
  below passes. The offered list is read back from the upstream request, as
  today, and recorded in the harness spec, so a run under a different tool
  set gets a different `harness_sha`.
- **Skills.** `offer_all_skills` is no longer forced off, so the model sees
  the skills a chat would show the benchmark user (those shared with all
  users) and can load one with `view_skill`. The list offered is recorded in
  the spec, so adding a skill changes the `harness_sha`.
- **A benchmark user.** Items run as a dedicated user, `lllm-benchmark`,
  that owns no notes, chats, memories, channels or knowledge, so the tools
  above find nothing of the owner's. It is created by a data migration,
  cannot sign in (no password, no OAuth link), and is given read access to
  the Workspace model entries a run names. The admin who starts the run is
  recorded with the run, as today. Builtin tools are offered by model, not
  by user (D3), so the user is what keeps the owner's data out of reach.
- **A `benchmark` flag, not "not `internal`".** The request stays
  `internal`, so timers, pending sub-agent messages and fan-out keep their
  current harness behaviour. A separate flag, `request.state.benchmark_chat`,
  tells the tool selector to offer `delegate_task` and the memory-writing
  tools that `internal` drops. Memory writes land on the benchmark user,
  whose memories are cleared at the start of each run, so one run cannot
  help the next.
- **Sub-agents under a temporary parent.** `utils/subagents.py` looks up a
  parent `Chat` row and writes sub-agent chats as real rows, and a
  `temporary:` item has no parent row. Phase 1 first checks, with a pytest
  that makes one `delegate_task` call from a harness item, whether the path
  works. If it does, the sub-agent chats it writes belong to the benchmark
  user and are deleted when the item ends, with its sandbox. If it cannot
  work without a parent row, `delegate_task` joins the exclusion list, the
  decisions entry says why, and making it work is its own later change.
- **Both sandbox images.** The `data` pin is lifted: the model picks
  `data` or `web` as it would in a chat. Both images' digests go in the
  spec, and an unknown digest still refuses the item.
- **Retrieval.** An item has no attached files today, so retrieval is
  offered but idle; the entry's file-context setting (whole file or
  retrieval) is recorded in the spec so that a later dataset with
  attachments measures the setting the owner uses.
- **Unchanged:** a `temporary:` chat id per item, an ephemeral sandbox per
  item released when it ends, output files listed but not stored, the
  reply's full `output` list kept for Answers, the final message graded.
- A `benchmark_schema_note` row records that harness specs now carry the
  tool list, both images and the user, so runs either side never share a
  `harness_sha`.

### Phase 2: OpenRouter entries as a target, kept apart

- A run states its **target**: `local` (today's guard, unchanged) or
  `cloud`. A cloud run accepts an entry whose connection is any configured
  OpenAI-compatible connection, and the per-request check becomes "every
  upstream request goes to that entry's connection", so a fallback or an
  inlet filter that reroutes is still refused.
- A cloud result has no `config_id` (nothing local is served) and records
  the connection's host and the upstream model id in the spec. Compare,
  Report and Tune never pool cloud results with local ones: they are shown
  in their own group labelled with the provider and model, for example
  "OpenRouter · qwen/qwen3.6-27b".
- Privacy: a cloud run sends the public dataset prompts and whatever the
  benchmark user's tools return, which is nothing of the owner's (Phase 1).
  The decisions entry says so.
- Speed figures (passes per minute) for cloud runs are shown but not ranked
  against local ones; they measure the provider's load, not the hardware.

### Phase 3: the Tests page runs in chat mode by default

- The Tests form gains **Answer as**: **Chat** (default) or **Bare model**.
  - Chat needs a **Model entry** (a Workspace entry picker, remembered per
    browser) and a **Target** (Local or Cloud, filled from the entry's
    connection and shown, not chosen by hand).
  - Bare model is today's path, unchanged, for isolating the model from
    the harness. Tune and Pre-screen stay bare.
- Compare and Report group and label by `harness_sha` (and by target), and
  stop leaving harness results out. Old bare results keep their meaning.
- Answers shows a chat-mode item as the chat would: tool calls, their
  results and sub-agent steps from the stored `output` list.
- The item form (Run item) gets the same two fields.

### Phase 4: a Server page in the sidebar

- **`/server`**, a top-level sidebar item for admins, holds what Serve and Live hold today:
  start, stop and profiles at the top, the served model's live telemetry
  below. Nothing about it changes but where it lives.
- It stays behind the `features.enable_benchmarks` flag for now, because
  serving, telemetry and the benchmarks share one backend router and one
  switch; splitting the flag is not needed until a deployment wants one
  without the other.
- `/benchmarks/serve` and `/benchmarks/live` redirect to `/server`, keeping
  their query parameters (NAV-1).
- Benchmarks keeps a one-line status of what is served (model, profile,
  since when) linking to `/server`, because a run needs to know it.
- The rework plan's Phase 3 mockup is revised to match: its **Run** page
  holds Tests only (with this plan's Answer as field), and the Overview's
  "what is running now" links to the Server page for serving.

## Arena and Playground

Both are inherited from Open WebUI.
- **Playground** (`/playground`, admin) is a bare chat: no Workspace
  entry, no tools, no retrieval. The system prompt and sampling settings
  are set by hand. Its Completions tab continues raw text. It is a
  scratchpad for poking a model directly, and stays as it is.
- **Arena** is blind comparison. An "arena model" in the picker answers
  with one of the real models chosen at random, and thumbs on its replies
  feed an Elo-style leaderboard under Admin > Evaluations. It has been off
  since 2026-11-15 (#990), with message rating.

**Direction (owner, 2026-12-18), not built here.** The two work in
sequence. The benchmarks make a short list: the configurations that clear
the bar on coding, math and data analysis. The Arena then picks among that
short list from real use. It is not a page to visit: for a week or two it
runs quietly in ordinary chats, and every so often a reply comes as two
answers side by side from two short-listed entries, and the owner keeps
one. That is the honest signal, since it is the owner's own questions, not
test items. Results shows both: benchmark scores beside the Arena's
ratings for the same entries.

This needs its own plan (side-by-side replies, picking which chats get
them, how often, and joining ratings to Results) and waits until there are
local models worth comparing, on the inference server. One `llama-server`
serves one model at a time (owner's concern, 2026-12-18), so until the
inference server two local entries cannot answer side by side without
swapping models between replies, which is slow on the 6 GB card. Until then
the realistic pairing is one local entry against one OpenRouter entry. Nothing in Phases
1-4 depends on it, but Phase 3 keys Results by Workspace entry so the
ratings can join later.

## Retrieval and embedding models

Testing retrieval on its own (embedding models, the reranker, chunking,
the hybrid weight) and end to end with attached documents is a separate
plan, by the owner's choice on 2026-12-18, with its own docs PR. This plan
only records each entry's file-context setting in the harness spec, so
the two connect.

## Decisions

All made by the owner on 2026-12-18.

| Question | Decision |
|---|---|
| Default mode | Chat mode is the Tests default; the bare model stays as an option. Tune stays bare. |
| Tools | Everything a chat offers except web search, run as an empty benchmark user so the tools cannot reach the owner's notes or chats. |
| Where serving lives | A top-level sidebar item, outside Benchmarks. |
| Cloud runs | Allowed, against OpenRouter entries, kept apart from local results everywhere. |
| Mechanism | A flag on the one chat pipeline, not a copy of it (stated by the owner during the same conversation). |
| Arena | Later, in its own plan: the benchmarks make a short list, then blind side-by-side replies in ordinary chats over a week or two pick among it, and Results shows both. |

Decided here from the code and AGENTS.md (not asked):
- `fetch_url`, `ask_user`, the automation and calendar tools and `notify`
  are excluded with `search_web`;
- the request stays `internal`, with a `benchmark_chat` flag for the tools
  `internal` drops;
- `delegate_task` stays only if a sub-agent works under a `temporary:`
  parent;
- the benchmark user is created by a data migration and cannot sign in;
- its memories are cleared at the start of each run;
- the `data` pin is lifted, both image digests recorded;
- cloud speed is shown but not ranked against local;
- `/server` sits behind the existing benchmarks feature flag;
- old Serve and Live URLs redirect.

## Phases

| Phase | PR | Tests | Docs |
|---|---|---|---|
| 1 | Harness tool set, benchmark user, `benchmark_chat` flag, skills, both images, schema note | pytest: the offered list equals the chat's minus the exclusions, against a reviewed list; one `delegate_task` call from a harness item; the user owns nothing and cannot sign in; memories cleared per run; spec carries tools, skills, images, user | benchmarks.md "Through the app"; decisions; roadmap |
| 2 | Cloud target and guard, grouping key | pytest: a cloud run refuses a reroute; cloud and local never pool in Compare | benchmarks.md; decisions |
| 3 | Tests form, Compare/Report by `harness_sha`, Answers shows tool steps | Vitest and Playwright for the form and grouping; a real-stack run on the agent account (workflow E) | benchmarks.md; README "Pages and URLs" if a query parameter is added |
| 4 | `/server`, redirects, the status line, the rework plan's Run page revised | Playwright for the redirects and the page; route tests | README "Pages and URLs"; MAP.md; frontend.md; benchmarks-rework.md |

Phases 1 and 2 are backend only; 3 and 4 follow the interface standard.
Phase 4 does not depend on 1-3 and may be built with the rework's Phase 4.

## Risks

- **Chat-mode runs are slower and noisier.** More tools mean longer
  prompts and more rounds; on the laptop a run takes far longer than a bare
  one. The per-item time limit already bounds an item, and the owner does
  not plan to rely on local numbers before the inference server.
- **A tool could still reach outside data or outlive the run.** The
  exclusions are by name; a tool added later that reaches the web or
  schedules something would be offered automatically. Phase 1 adds a test that fails when the offered
  list gains a tool not on a reviewed list, so a new tool is a conscious
  choice.
- **Sub-agents multiply cost and time.** A `delegate_task` call opens a
  sub-agent within the same item; its time counts against the item's limit,
  and its rounds are recorded in `harness_stats`.
- **Cloud results drift.** A provider may change the model behind an id.
  The spec records the upstream model id and the date; Report notes that
  cloud groups are not reproducible.
- **The benchmark user is an account.** It holds no data and cannot sign
  in, but it is a user row; the agent-account rules (docs/plans/agent-account.md)
  do not apply to it, and its token is minted in-process per run as today.

## Docs that move with it

- `docs/guides/benchmarks.md`: every phase.
- `docs/decisions.md`, `docs/roadmap-timeline.mmd`, ROADMAP.md: this plan's
  PR, then Phases 1, 2 and 4.
- README.md "Pages and URLs" and MAP.md: Phase 4.
- `docs/plans/benchmarks-rework.md`: Phase 4 revises its Run page.
- AGENTS.md "Measuring" and "Serving": Phases 3 and 4.
