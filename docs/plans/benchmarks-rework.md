# Benchmarks rework: clearer failures, full-context answers, and a section that reads as one tool

> **Superseded on 2026-12-18 by [benchmarks.md](benchmarks.md),** the one
> live plan for the Benchmarks section. This file stays as the record of its
> design and decisions; where the two differ, benchmarks.md holds.

> **Status: approved 2026-12-10; Phase 1 built (#1192, the pull request this
> file landed with) and Phase 2 built (its own pull request). Phases 3-7 are
> planned, not built.** Written 2026-12-10 from
> the owner's answers of the same day (see "Decisions"). Each phase is one
> pull request.
>
> **Revised 2026-12-18:** Serve and Live leave the Run page for a top-level
> Server page, so Run holds Tests only; see
> [benchmark-chat-mode.md](benchmark-chat-mode.md), Phase 4.

## What the owner asked for

On 2026-12-10 the owner asked for five changes, plus a rework of the whole
Benchmarks section. In their words, it "looks kinda sloppy" and is "only
kinda useful".

1. Make failure reasons more granular with two new outcomes, **timeout**
   and **context limit**.
2. Let a test answer use the **full context window** being served.
3. In Answers, render the prompt **as though a user wrote it**. It appears
   as a code block only when "Raw text" is selected.
4. In Answers, show **thinking by default**.
5. In Answers, show **new answers without reloading** the page.
6. **Rework the Benchmarks section** so it is useful as a whole.

When the plan is done:
- A run keeps going past a slow or overlong answer and records why that
  answer failed.
- Answers follows a run as it is graded.
- The section opens on what is running and which configuration leads, with
  three working pages instead of eight tabs.

## What exists today

| Piece | Today | Changes in |
|---|---|---|
| An answer slower than `LLAMA_TEST_TIMEOUT` (900 s) | `runner.ask` treats the timeout as the server being gone, so **the whole run ends** (`ServerGone`). Through the app, `harness.py` records it as a pipeline error. | Phase 1 |
| An answer cut off at `max_tokens` | `max_tokens` is 8,192, reasoning included. The cut-off text is graded as it is, which usually gives `no_code` or `no_answer`. `finish_reason` is never read. | Phase 1 |
| A prompt longer than the context window | llama-server answers HTTP 400, recorded as `fail_error` with the response text. | Phase 1 |
| `fail_timeout` | The *grader's* program ran past its limit, shown as "timed out". This is not the model being slow. | Phase 1 (label only) |
| Allowed outcomes | The `benchmark_result` outcome check constraint, last widened by `7d2b9e4a1c58`. The `FAILURES`/`GRADED` sets live in `estimators.py`, `compare.py`, `report.py` and `tune.py`. | Phase 1 |
| Answers' prompt | Always a `<pre>` block, even under "Rendered". | Phase 2 |
| Answers' thinking | Off until "Show thinking" is ticked. | Phase 2 |
| Answers' freshness | The runs and rows are fetched once; a run being graded needs a reload. | Phase 2 |
| A Tests job's state | Only through `/tests/stream` (replayable since #1189). The status chip cannot see a Tests job. | Phase 2 |
| The section | Eight tabs in workflow order (#1053), each page a long single column of forms, logs and tables. | Phases 3-7 |

## Design

### Phase 1: the two outcomes, full context, a per-run time limit

**Outcomes**

- **`timeout`**, shown as **out of time**: no complete answer arrived within
  the run's time limit.
  - After a request times out, the runner asks the server's `/health`. If
    the server answers, the item is recorded as `timeout` and the run goes
    on. Only a server that does not answer still ends the run as
    `ServerGone`.
  - Through the app (`harness.py`), the existing `asyncio.wait_for` timeout
    becomes `timeout` instead of an error.
- **`context_limit`**, shown as **out of context**: the answer did not fit.
  The reason line says which case it was:
  - the stream ended with `finish_reason: "length"` ("cut off at the
    context window after N tokens");
  - the server refused the prompt as larger than its context ("the prompt
    does not fit in N tokens").
  - Through the app, the harness reads the upstream `finish_reason` from
    the request it already observes.
- Both count as **failures** everywhere a pass rate is computed: the
  `FAILURES`/`GRADED` sets, Compare, Report and Tune's objective. This is
  the same treatment `no_answer` gets.
- **`fail_timeout`** is relabelled **tests timed out**, so the two kinds of
  time running out never share a word (WRD rules).
- A migration widens the outcome check constraint. No `config_id` changes,
  so no `benchmark_schema_note` is needed.

**Full context**

- `max_tokens` is no longer sent, in `runner.build_body` or in the
  harness.
  - Context shift is off by default in llama-server (build 13085, checked
    2026-12-10), so an answer stops when the window is full and reports
    `finish_reason: "length"`. That is the `context_limit` signal above.
  - The launcher already serves every profile at its own `--ctx-size`, so
    "full" means that profile's window.
- `LLAMA_TEST_MAX_TOKENS` is removed. The harness's refusal of entries that
  set `max_completion_tokens` stays and widens to `max_tokens`: with no cap
  of its own in the request, an entry's cap (or the global defaults') would
  silently cut answers short (decided while building, 2026-12-10).
- Each result records `params.max_tokens = "context"`, not null: a result
  with no budget is one from before budgets were recorded, shown as "?", and
  the two must not be grouped together (decided while building). Compare and
  Report already group by the budget, so full-context results stay apart
  from the 8,192 and 2,048 ones, labelled **full context**. Through the app
  the marker is added to the result's params, not to the harness spec, which
  stays a read-back of what was sent.
- Through the app on an API model, "full" means whatever the provider
  allows. That is recorded the same way.

**Time limit per run**

- The Tests form gains **Time limit per item** (minutes, default 15, range
  1 to 240). It is sent as `time_limit_s` in `TestRunForm` and recorded in
  each result's `params`.
- `LLAMA_TEST_TIMEOUT` stays only as the default for runs started without
  the field (the CLI-era path and older clients).
- The item form (Run item) sends the same limit.
- The time limit is not part of the grouping key: a `timeout` outcome
  already says the limit was hit. (Planned here was a note of the limit in
  each Report cell's details; it is not built, and moves to the Results
  page of Phase 6.)

**Docs:**
- `docs/guides/benchmarks.md`: the outcomes, the budget and the time limit;
  the 8,192 history noted as historical.
- `docs/decisions.md`: a dated entry for "full context, two outcomes".
- `docs/roadmap-timeline.mmd` and ROADMAP.md.
- AGENTS.md's "Measuring" line, if its wording changes.

### Phase 2: Answers fixes and a Tests status

- **The prompt as a user message.**
  - Under "Rendered", the prompt shows the way the chat shows a user's
    message (the same component and markdown renderer), so headings, lists
    and inline code read as written.
  - Under "Raw text", it shows the exact text in a `<pre>`, as it does
    today.
  - The view control moves above both blocks and says what it governs:
    "Show the prompt and answer as".
- **Thinking on by default.**
  - "Show thinking" starts ticked. Its state is kept in the address
    (`?thinking=0` when off), so a reload keeps it (NAV-1).
  - Long thinking stays in its scroll box, collapsed past 24 lines, with
    "Show all".
- **`GET /benchmarks/tests/status`.**
  - It returns `{active, job, suite_run_id, started_at}`, read from the
    job log without consuming any stream.
  - The status chip uses it to name a running Tests job. This replaces the
    comment in `BenchmarksLayout.tsx` that says the chip cannot see one.
- **New answers without reloading.**
  - While the status says the shown run is the one being graded, Answers
    refetches its rows every 5 s, and the run list refetches when a job
    starts or ends.
  - Otherwise both refetch on window focus.
  - A new row appears without moving the selection or the scroll
    position. The count line says "N answers so far" while the run is
    live.

### Phase 3: the clickable mockup (not merged)

- A throwaway route, `/benchmarks-next/*`, on its own branch. It is built
  with the app's real components, tokens and theme, and filled with
  invented but realistic data.
- It is served from the throwaway stack so the owner can click through:
  - **Overview**: what is running now (model, profile, job, progress) and
    the current leader per benchmark tier, with what changed since the
    last run.
  - **Run**: Serve, Live and Tests on one page. Starting a model, its
    telemetry and the job against it sit together. The running job is the
    page's main object.
  - **Tune**: Pre-screen and Tune as two stages of one search.
  - **Results**: Compare, Answers and Report. Answers opens beside a
    Compare row rather than on its own tab, and Report is the "write it up"
    action on a selection.
- Old URLs redirect to their new place, with their query parameters kept
  (NAV-1).
- The owner's reactions are recorded under Decisions, and the mockup is
  revised until approved. Nothing in Phases 4-7 starts before that.
- Design direction:
  - Follow `docs/guides/ui-standard.md`: dark first, its tokens, its
    components. The rework is about structure, hierarchy and words, not a
    new look.
  - Anything the standard lacks is added to it, its tokens and `/ui` in
    the same change.

### Phases 4-7: build the approved design, one page per PR

Each phase takes one page:
- **4:** Overview and the new navigation, with redirects.
- **5:** Run.
- **6:** Results.
- **7:** Tune.

Each phase:
- moves the existing logic, without rewriting it;
- keeps every existing test passing, or ports it to the new page with no
  fewer test definitions (the PR gate counts them);
- adds Playwright coverage for the new structure;
- carries dark-first screenshots at 1440×810 and 390×693.

The exact page contents are settled by the mockup, and this section is
revised when it is approved.

## Decisions

All decisions were made by the owner on 2026-12-10.

| Question | Decision |
|---|---|
| Phasing | The concrete asks ship first (Phases 1-2), then the redesign. |
| Structure | Fewer pages plus an overview: Overview, Run (Serve + Live + Tests), Tune (Pre-screen + Tune), Results (Compare + Answers + Report). |
| A slow answer | Recorded as `timeout`, and the run continues. The limit is per run, set on the Tests form (default 15 min). |
| Answer budget | Always full context, with no cap. |
| Counting | `timeout` and `context_limit` count as failures in every pass rate. |
| `context_limit` scope | Both an answer cut off by the window and a prompt that does not fit. The reason says which. |
| Approval of the redesign | A clickable mockup first. Nothing in Phases 4-7 is built before it is approved. |
| Working mode | The owner is present. One PR at a time, steered between them. |
| Tune's budget | Tune follows Tests: its sweeps also run at the full context window, under `LLAMA_TEST_TIMEOUT`'s 15 minutes per item. The owner chose this over keeping 8,192 tokens for Tune or giving Tune a shorter limit of its own, so Tune and Tests scores measure the same thing; sweeps get slower, and they don't compare on budget with the ones before. Asked while Phase 1's PR was open. |

Decided here from the code and the standard (not asked):
- the labels "out of time", "out of context" and "tests timed out";
- the 15-minute default and its 1-240 range;
- thinking's state kept in the address;
- the 5 s refresh while a run is live;
- the status endpoint;
- old URLs redirecting.

## Risks

- **Full-context runs are much longer.** A thinking model at 7-8 tokens/s
  can spend most of a 65,536-token window on one item, which is over two
  hours. The per-run time limit bounds that, and `timeout` records it.
  Expect long tiers to take longer, and pick the limit to match.
- **Full-context results are not comparable with earlier ones.** This is
  handled by the existing budget grouping key. The decisions entry says so.
- **llama.cpp may change its context-shift default.** If it turned on, an
  uncapped answer would never end at the window. The launcher could pin
  `--no-context-shift`, but that changes the `config_id` fingerprint (the
  `serving-change` skill) and is not done unless the default changes.
  Phase 1 adds a test that a capped stream ending in `length` becomes
  `context_limit`.
- **The harness cannot always see `finish_reason`.** Built: the pipeline's
  `chat:completion` event carries the last response's `finish_reason`, which
  the harness collects, and an oversized request in a later round of tool
  calls arrives as an error event holding llama-server's message, which is
  matched. Not verified against a real sandbox run in Phase 1.
- **An abandoned request could hold llama-server's single slot.** Checked
  before building (2026-12-10, CPU-only server, build 13085): closing the
  request frees the slot within about 1.5 s, streamed or not, and `/health`
  answers 200 while the slot is busy.
- **The redesign can sprawl.** It is bounded by the mockup approval and by
  one page per PR.

## Docs that move with it

- `docs/guides/benchmarks.md`: every phase.
- `docs/decisions.md`, `docs/roadmap-timeline.mmd` and ROADMAP.md: Phase 1,
  and Phase 4 (new structure).
- README.md "Pages and URLs" and MAP.md: Phase 4 (new routes, redirects).
- `docs/guides/ui-standard.md`, its tokens and `/ui`: whatever the mockup
  needs that the standard lacks.
