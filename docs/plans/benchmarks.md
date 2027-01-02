# Benchmarks: one plan for the section, chat mode, retrieval and math and statistics

> **Status: phase 1, the mockup, approved 2027-01-01; phase 2, the chat
> harness, phase 3, targets and result keys, phase 4, retrieval made ready
> to compare, phase 5, the retrieval runner, phase 6, served embedding models,
> phase 7, MMLU statistics, phase 8, DS-1000 SciPy/Sklearn, phase 9,
> navigation and the Overview, and phase 10, the Server page, built
> 2027-01-01; phase 11, the Run page, built 2027-01-02; phases 12 to 15 are
> planned, not built.** Written 2026-12-18 from the owner's answers of the
> same day (see "Decisions"). Each phase is one pull request.
> This is the only live plan for the Benchmarks section. It supersedes four
> plans, which stay at their paths, marked superseded, because applied
> migrations and older decisions entries cite them; their designs and
> decisions are the detailed record behind each phase here:
> [benchmarks-rework.md](benchmarks-rework.md) (phases 3 to 7),
> [benchmark-chat-mode.md](benchmark-chat-mode.md),
> [retrieval-benchmarks.md](retrieval-benchmarks.md) and
> [math-stats-benchmarks.md](math-stats-benchmarks.md) (phases 3 and 4).

## What the owner asked for

On 2026-12-18 the owner noted that three benchmark plans, all written in
December, had never been checked against each other, and asked for one
unified plan. The three reach into the same section: the rework replaces
the eight tabs with an overview and three pages, chat mode changes the
Tests page and moves serving out, and retrieval adds a page of its own. The
owner folded in the on-hold math and statistics phases too.

When the plan is done:
- Serving and its live telemetry are on a top-level **Server** page.
- **Benchmarks** opens on an Overview, with Run, Tune, Results and
  Retrieval pages instead of eight tabs.
- A Tests run answers each item as a temporary chat through a Workspace
  model entry by default (the bare model stays an option), against a local
  or an OpenRouter target kept apart in the results.
- Retrieval is scored on its own, and the embedding model and reranker in
  use are the ones that scored best.
- Statistics is measured, beside coding, data analysis and math.

Each page is built once, inside the approved layout, so no page is built
twice.

## What exists today

| Piece | Today |
|---|---|
| The section | Four tabs since phase 9 (Overview, Run, Tune, Results), Tune and Results each holding the older pages in a second strip. Serve and Live are the Server page since phase 10, and Tests is the Run page since phase 11. The rework's phases 1 and 2 are built (#1192, #1225). |
| Tests | On the Run page, as a chat by default since phase 11; through the API, bare by default, straight to `llama-server`. The chat is the harness mode (a `temporary:` chat per item through a Workspace entry, the builtin tools a chat offers less a few since phase 2, the local `llama-server`, or a cloud connection since phase 3; `harness_model` in the API). |
| Results | Compare and Report group by `harness_sha`, target, model entry and reasoning effort (phase 3); `params.max_tokens = "context"` marks full-context results. |
| Retrieval | Runs `BAAI/bge-m3` and `bge-reranker-v2-m3` with hybrid search (stored settings); nothing measures it. |
| Benchmarks | HumanEval+, MBPP+, DS-1000 (Pandas/Numpy), MATH-500, LiveCodeBench. No statistics. |
| Serving | One `llama-server` on port 8090, started from the Server page (Benchmarks > Serve until phase 10). |

## How the three plans conflicted, and how this plan settles it

| Conflict | Settled as |
|---|---|
| The rework's **Run** page held Serve, Live and Tests; chat mode moved Serve and Live out. | Serve and Live are the top-level **Server** page (phase 10). Run holds Tests only. |
| Chat mode's Tests form changes (phase 3 of that plan) and the rework's Run page (phase 5) would each rebuild the Tests form. | Built once, in the Run page (phase 11). |
| Chat mode needs Compare and Report to group by `harness_sha` and target; the rework rebuilds them as Results. | The grouping is a back-end change (phase 3); the Results page shows it (phase 12). |
| Retrieval planned "a Retrieval page in Benchmarks", which the rework's structure had no place for. | Retrieval is a page of the section, placed by the mockup (phases 1 and 14). |
| Retrieval's embedding `llama-server` is started "from the Server page", which did not exist yet. | Its profile kind and launcher are back-end work (phase 6); its controls go on the Server page (phase 10). |
| Retrieval's throwaway collections belong to the benchmark user, which chat mode creates. | Phase 2 comes before phase 5. |
| Recording the reasoning effort a run used (#1264, decided 2026-12-18), chat mode's target and the Workspace entry all change the grouping key. | One back-end change to the key (phase 3), applied to every run, bare and Tune included. |
| Phase 3 changes the keys before the Results page exists. | The current Compare and Report tabs keep working and show the new keys as plain labels until phase 12. |
| Retrieval's served embedders (phase 6) feed the Retrieval page. | Phase 14 offers them once phase 6 is in; it works with in-process models alone before that. |
| The math and statistics phases add items to every tier, and chat mode makes items slower. | Both are measured; the tier sizes are revisited after phase 11 if runs are too long. |

## The approved layout

The owner approved the mockup on 2027-01-01, without changes. It is the
routes `/benchmarks-next/*` and `/server-next` on the branch
`mockup/benchmarks-section` (`d9503c71`), which stays on the owner's machine
and is neither pushed nor merged. All its figures are invented. This section
is the record the page phases build from; each phase says what is built.

**The section.** Five tabs in three groups: Overview (Now); Run, Tune and
Retrieval (Measure); Results (Read). One line above every page says what is
served and links to Server. Beside the tabs, a chip names the running job and
its progress and opens its page. What a page shows is in its address (NAV-1).

**Overview** (phase 9)
- The running job: its name, progress, time left and the outcomes so far. With
  nothing running, the last run.
- Leaders, for one tier at a time: each benchmark's best pass rate with its 95%
  interval, its verdict against the next best, and its last run. Each group
  (below, under Results) has its own leader. A benchmark opens its results.
- Recent: finished runs and searches, newest first.

**Server** (phase 10), a page of its own beside Benchmarks
- Chat model, when nothing is served: a profile, Manage profiles, this start's
  overrides and the command it would run. When one is: its state, context,
  `config_id`, memory and what is using it, with Switch, Stop, the log, the
  command and the endpoint. Switch and Stop ask first when they would end a
  test run.
- Live, while a model is served: the main measurements as tiles, and the rest
  folded under Every measurement.
- Embedding model: start and stop the second, CPU-only server (phase 6), and
  what uses it.

**Run** (phase 11)
- What answers, shared by the tests and a single item: Answer as Chat (the
  default) or Bare model. Chat picks a Workspace model entry, and where it runs
  (this machine or OpenRouter) follows from the entry. Bare uses the served
  model, with or without `assistant.txt`.
- When the model a run needs is not served, the page says which one and links to
  Server with its profile chosen.
- Tests: the tier, a time limit per item, the benchmarks, and under Advanced a
  slice, LiveCodeBench's dates and resuming.
- One item: asked and answered on the page, not added to the results.
- While a run goes on, its progress, outcomes and latest answers take the place
  of the forms.
- Datasets, folded at the foot: what is ready, fetching LiveCodeBench, and
  checking the reference solutions.

**Tune** (phase 13)
- New search: the profile, what to search for, the points to pre-screen and the
  tier that scores the leaders; the grid, load checks, how many candidates each
  round keeps, and the seed are under Advanced.
- A search is two steps, Pre-screen and then Tune. Pre-screen lists the
  candidates by raw speed and says which load at full context; its leaders go
  on to Tune, which lists each round's pass rate and verdict against the
  profile. Starting the second step is a separate click. A paused one can be
  resumed, and its best candidate saved as the profile's next version.
- A list of past and running searches. Tune is always the bare model.

**Retrieval** (phase 14)
- New run: a dataset and the configurations to score. Add configuration starts
  from what the app uses today.
- The comparison is led by the share of questions answered in the first five
  passages, judged against what the app uses today. Top 1, 3 and 10, nDCG@10,
  MRR and the time per question are beside it.
- A row opens its settings and how to use them in chats. The owner applies them
  in Admin > Settings > Documents; this page changes nothing there.

**Results** (phase 12)
- One tier and benchmark at a time, in three groups that are never pooled: local
  models answered as a chat, local models bare, and OpenRouter answered as a
  chat. Each setup shows its reasoning effort, and is judged against the leader
  of its own group.
- Show narrows the page to one group. Columns switch between Pass rate,
  Failures and Serving.
- A row opens its answers beside the tables: the failures, or all of them, each
  with its prompt, thinking, tool calls, answer and why it failed, rendered or
  as raw text.
- Two or more ticked rows can be written up as a report, which shows its design
  checks before it is written. Saved reports and exporting a run are at the foot.

**Jobs share the machine.** Tests, a retrieval run and a search run one at a
time, OpenRouter tests included, so that timings are not skewed. While one runs
the others cannot be started, and their pages say what is running; nothing is
queued. A chat model cannot be served while a search runs either, and Server
says so. Retrieval runs and OpenRouter tests need no served chat model, and
leave one that is up alone.

## Phases

Three stages, in this order (owner decision): the layout, then the back
ends, then the pages, then end to end. Within the back-end stage the order
is free except where a phase names a dependency.

### Stage 1: the layout

1. **The clickable mockup of the whole section** (approved 2027-01-01; see
   "The approved layout"). A throwaway route on its
   own branch, built with the app's real components and theme and invented
   data, from the throwaway stack: Overview, Run, Tune, Results and
   Retrieval, plus the top-level Server page. The Overview shows what is
   running now (linking to the Server page) and the current leader per
   tier; Run's Tests and Run item forms include "Answer as" (Chat or Bare
   model), the model entry and the target; in Results, Answers opens beside
   a Compare row and Report is the "write it up" action on a selection. It
   follows the interface standard, and anything the standard lacks is added
   to the document, the tokens and `/ui` together. Old URLs redirect with
   their parameters (NAV-1). Revised until the owner approves; nothing in
   stage 3 starts before that. (Rework phase 3.)

### Stage 2: the back ends

2. **The chat harness offers what a chat offers.** Every builtin tool but
   the exclusions (`search_web`, `fetch_url`, `ask_user`, the automation
   and calendar tools, `notify`), as an empty `lllm-benchmark` user that
   cannot sign in, a `benchmark_chat` flag beside `internal`, all skills,
   both sandbox images, the `delegate_task` check under a `temporary:`
   parent, each entry's file-context setting (whole file or retrieval)
   recorded in the harness spec for phase 15, and a schema note. (Chat
   mode phase 1.) **Built 2027-01-01**, with these differences from the design:
   - The account is created by the first harness run, not by a migration: the
     first account on a fresh install becomes the admin.
   - `timer` is left out too. It writes a chat and calls the model later,
     outside the item and the check on where its requests go. So are the image
     tools: their engine may be a cloud one, which that check does not see.
   - `delegate_task` stays: a test runs one through the real pipeline. A
     sub-agent asked for in the background runs while the item waits, and no
     sub-agent can delegate further.
   - The account is emptied before and after every item, not once per run: a
     saved memory would change the system prompt and stop the run, and a saved
     note could give a later item an earlier one's work.
   - Model access goes by the account's id, not a grant: the served model
     usually has no Workspace row, and only admins may use such a model. What
     the entry attaches is readable through grants that last for the item.
   - Skills are those the admin who started the run can read.
   - What is shared with everyone is not shared with the account: an item could
     otherwise write to a note shared for writing.
   - Workspace tools, MCP servers and filters attached to an entry are not
     offered; the phase covers the builtin tools.
3. **Targets and result keys.** A `cloud` target for OpenRouter entries
   with its own routing check; Compare and Report group by `harness_sha`,
   target, Workspace entry and the reasoning effort a run used, so none of
   them pool, and stop leaving harness results out. Every run records its
   effort, bare runs and Tune included (the server default when the
   request sets none). The current Compare and Report tabs keep working
   until phase 12: the new keys show there as plain labels. Keying by
   Workspace entry also lets the Arena's ratings join later (see "Not in
   this plan"). (Chat mode phase 2, the back end of its phase 3, and
   #1264's benchmark decision.)

   Built 2027-01-01. What the code settled:
   - `target` is stated with the run, never read off the entry, since a cloud
     run sends the items out and is paid for. Any OpenAI-compatible connection
     but the measured `llama-server` will do, one on the home network included.
   - Entry and effort are what is compared; bare or app, and local or cloud,
     are the question, so those never share a block. The harness's sha could
     not be: two entries never share one, and would never be compared.
   - On Tune's axis, the configuration, only an effort the request named splits
     a block: the default effort is part of the configuration.
   - Older results get their effort from what they recorded, so they join new
     ones of the same setup.
   - A provider's failure stops a cloud run and records nothing, whether the
     item or a sub-agent met it: an error status, a lost or failing stream, or
     a content filter. A redirect is refused.
   - A resume continues the newest run of the same entry, and on a cloud run
     the same connection.
4. **Retrieval made ready to compare.** The code default moves to the
   configured bge-m3; Qwen3-Embedding-0.6B and Qwen3-Reranker-0.6B join the
   download guide; the query prefix; embedding throughput of both models
   measured. Nothing the app runs changes. (Retrieval phase 1.)

   Built 2027-01-01. What the code settled:
   - The query prefix follows the model's name rather than being one setting, so
     bge-m3 goes on getting none and a switch needs no second step.
     A served model whose name lacks `qwen3-embedding` gets none either, so the
     runner records the prefix actually sent with each run.
   - Qwen3-Embedding loads as bfloat16, which the laptop's CPU runs at a third
     of float32's speed (0.37 against 1.06 documents per second; bge-m3
     1.48; [report](../../experiments/embedding-throughput/report.md)). Phase 5
     makes the number format part of the retrieval configuration, and chooses
     one before timing Qwen3.
5. **The retrieval runner.** A public dataset (SciFact first, licence
   confirmed), the app's own retrieval code under a flag in throwaway
   collections owned by the benchmark user, recall@1/3/5/10, nDCG@10, MRR
   and timings, its tables (a migration), the dimension guard, and an API.
   Depends on phase 2. (Retrieval phase 2, back end.)

   Built 2027-01-01. What the code settled:
   - SciFact's copies disagree about the licence: the authors' repository says CC BY
     4.0 and ODC-By 1.0, their Hugging Face card CC BY-NC 2.0, BEIR CC BY-SA 4.0. It is
     fetched, never vendored.
   - A run draws a question of a chosen size rather than always using the whole corpus, which
     takes hours per embedding model on the laptop. Scores compare only within one question.
   - Collections have no owner in the vector store, so a reserved name that only admins
     can reach takes the place of the benchmark account's ownership.
   - The number format is part of a setup. None is preferred yet: phase 14's first
     comparisons choose it.
   - Serve does not start a model during a run, and a switch of model stops one after asking.
     One already up is left alone, as planned.
   - Progress is polled, not streamed: an open stream would hold up the backend's shutdown.
6. **Embedding models served by `llama-server`.** An `embedding` profile
   kind, a second CPU-only `llama-server` on `LLLM_EMBED_PORT` (8092) with
   `--pooling last`, reached through the `openai` engine, following the
   `serving-change` skill. (Retrieval phase 3, back end.)

   Built 2027-01-01. What the code settled:
   - Two profiles are seeded, f16 and Q8_0 of Qwen3-Embedding-0.6B. f16 matches the model loaded by
     the app in float32; Q8_0 is very close.
   - It is an API of its own, `/benchmarks/embedder`, not a second slot of Serve, because
     everything that asks what is being served means the chat model.
   - One embedding model is served at a time, so comparing two files takes two runs.
   - A setup names the profile (`embedding_server`). The run's address is always that
     server's, and the address and key stored for chats are never used.
   - Chats cannot use it yet. Phase 14's comparisons decide whether they should.
7. **MMLU statistics and econometrics**, one multiple-choice benchmark in
   every tier, the licence confirmed. (Math and statistics phase 3.)

   Built 2027-01-01. What the code settled:
   - The id is `mmlu-stats`; nothing objected to the hyphen. 330 questions, both subjects in one
     vendored file, MIT at every source.
   - Grading reads the letter of the last `Answer:` and guesses at nothing less plain.
   - `smoke` grows from 32 to 40 items, `standard` from 400 to 500. The other benchmarks keep their
     items, but a Tune sweep over a whole tier begun earlier cannot be resumed.
   - D is correct for 129 of the 330, so always answering D scores 39%. The published
     order of the choices is kept, and the guide says so.
8. **DS-1000 SciPy and Sklearn**, a new adapter over the vendored file;
   scikit-learn becomes a direct dependency. (Math and statistics phase 4.)

   Built 2027-01-01. What the code settled:
   - The id is `ds1000-stats`. Problem 819 is left out, because it downloads its data while it is
     graded; an adapter's filter can now name items to leave out, with the reason.
   - 207 of the 220 left can be graded here. The others fail on their own reference solution and are
     skipped, as `ds1000`'s are.
   - Its prompt adds one sentence to `ds1000`'s, for the 21 problems answered inside a function.
     Its grader also indents such a reply when the model did not; upstream fails it as a syntax error.
     `ds1000` itself is unchanged.
   - `smoke` grows from 40 to 48 items, `standard` from 500 to 600.

### Stage 3: the pages, one per pull request

9. **Navigation and the Overview**, with redirects from the old URLs.
   (Rework phase 4.) **Built 2027-01-01.** What the code settled:
   - Only `/benchmarks` changed what it shows. The pages that phases 10 to 13
     replace keep their addresses until then, in a second strip under Run,
     Tune and Results, and each of those phases redirects the addresses it
     replaces. Redirecting now would have moved every link twice.
   - Retrieval gets its tab with its page (phase 14), and until phase 10 the
     line above the pages links to Serve rather than Server.
   - A leader opens Compare on its tier; Compare cannot show one benchmark
     alone before phase 12.
   - A leader must have answered at least 95% as many items as the fullest
     setup beside it, so a cancelled run or a slice cannot lead. The same holds
     between ways of asking: a slice under a new prompt does not replace them.
   - A search under way shows its name and a link, not its progress, until
     phase 13.
10. **The Server page**, `/server` in the sidebar: what Serve and Live do
    today, arranged as in "The approved layout", and the embedding server's
    controls from phase 6; Benchmarks
    keeps a one-line status of what is served. The row is shown by default,
    to the accounts that see Benchmarks. An account that has already arranged
    its sidebar finds it under More, as [app-layout.md](app-layout.md) settled
    for rows added later. (Chat mode phase 4.) **Built 2027-01-01.** What the
    code settled:
    - The chat model's memory is left out of its facts: the recorder reads the
      whole card, so the figure is not the model's own. Live shows it as the
      card's, with its headroom.
    - Stop asks, and the server refuses an unconfirmed one, only for a test run
      on the served model. A search starts its own server, a retrieval run uses
      the embedding server, and a cloud run uses neither. Switch still stops
      every job it names, because the new model needs the machine.
    - The facts come from the running server, not its profile, which may have a
      newer version by then.
    - A model that stops on its own is said, with the end of its log.
    - Overrides are not shown beside a served model; a link that fills them in
      waits until it is stopped.
    - Kill stays for a recorded server the page did not start, such as a Tune
      sweep's.
11. **The Run page**: Tests and Run item, sharing one choice of what
    answers: Answer as, and the model entry, which decides the target. Chat is the default; Tune and Pre-screen stay bare. (Rework
    phase 5 and chat mode phase 3's form.) **Built 2027-01-02.** What the code
    settled:
    - The page opens on an entry for the served model, or else on a local one,
      never on a cloud one. A cloud tier run asks before it starts.
    - A job's first event says what it was asked, so a reload, or another tab,
      shows the same run.
    - A run takes any of its tier's benchmarks, not one or all.
    - A single item's tool steps wait for phase 12, which shows them in Answers.
    - `/benchmarks/tests` redirects, and a link with a `system` opens Bare model.
12. **The Results page**: Compare, Answers and Report, grouped and labelled
    by the keys of phase 3, and Answers showing a chat-mode item's tool
    steps. (Rework phase 6 and chat mode phase 3's results.)
13. **The Tune page**: Pre-screen and Tune as two stages of one search.
    Starting one while a model is served asks first, then stops the model;
    today a pre-screen is refused instead, and a Tune sweep fails once it finds
    the port taken. (Rework phase 7.)
14. **The Retrieval page**: pick a dataset and configurations, run,
    compare. The first comparisons are the configured setup against
    Qwen3-Embedding-0.6B, Qwen3-Reranker-0.6B, no reranker, a wider
    candidate net and smaller chunks. The owner then picks the winner,
    applied in Admin > Settings > Documents with a reindex. Depends on
    phase 5, and on phase 6 for the served-embedder option (without it,
    in-process models only). (Retrieval phase 2, page.)

### Stage 4: end to end

15. **Retrieval end to end.** Chat-mode items with attached documents,
    graded on the answer, measuring each entry's file-context setting and
    the embedding configuration together. Depends on phases 2, 3 and 11.
    (Retrieval phase 4.)

Every phase carries its tests and docs as its source plan describes, and
every page phase carries dark-first screenshots at 1440×810 and 390×693.

## Not in this plan

- **The Arena** (owner direction, 2026-12-18): the benchmarks make a short
  list, then blind side-by-side replies in ordinary chats pick among it,
  and Results shows both. It needs its own plan and waits for local models
  worth comparing; phase 3 keys results by Workspace entry so it can join.
  See benchmark-chat-mode.md, "Arena and Playground".
- **The reasoning-effort dropdown in the chat** (#1264): its own issue; only
  its benchmark decision (every run records its effort) is in phase 3.
- **All local models in the model picker** (#1240): its own issue; it
  links to the Server page of phase 10.

## Decisions

Made by the owner on 2026-12-18:

| Question | Decision |
|---|---|
| Scope | The rework, chat mode and retrieval plans, and the math and statistics phases 3 and 4. |
| The old plan files | Superseded by this one; their decisions stay on record. (They stay at their paths, marked superseded, rather than move to `docs/history/`: applied migrations and older decisions entries cite those paths, and both are append-only. Decided here from AGENTS.md.) |
| Order | The layout first, then the back ends, then each page once inside it. |
| Tracking | One parent issue for this plan, #1265; the still-valid phase issues move under it in phase order (phase 14 is the new #1266), and the four old parents and chat mode's old Tests issue (#1245) close as superseded. |

Made by the owner on 2027-01-01, by approving the mockup as it was shown. The
last four were put to the owner as open points beside it, and the approval
changed none of them:

| Question | Decision |
|---|---|
| The layout | Approved without changes, as "The approved layout" records it. |
| Where Server goes | In the sidebar by default, beside Benchmarks, not under More, except for an account that has already arranged its sidebar (phase 10). |
| Tests and retrieval runs together | Neither can start while the other runs, as with Tests, Tune and Pre-screen today. |
| A report across groups | Allowed, with a warning. It compares pass rates, says what differs and leaves speed out. The groups are still never pooled or ranked together. |
| A search while a model is served | The page asks, stops the model and starts. It does not serve the model again afterwards. |

Every decision recorded in the four source plans still holds, except where
the conflicts table above settles it differently. Most notably, Serve and
Live leave the Run page for the Server page.

## Risks

- **Chat-mode runs are slower,** and the new benchmarks add items to every
  tier. The per-item time limit bounds each item; tier sizes are revisited
  after phase 11 if needed.
- **A page phase grows.** Each moves existing logic rather than rewriting
  it, and keeps or ports every existing test (the PR gate counts them).

## Docs that move with it

- This plan's PR: this file; "Superseded" notes at the top of the four
  source plans; a decisions entry; the timeline and ROADMAP rows; MAP.md,
  AGENTS.md "Measuring" and `docs/guides/benchmarks.md` where they point at
  the superseded plans for planned work.
- Each phase: as its source plan lists.
