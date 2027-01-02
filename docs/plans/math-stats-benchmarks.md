# Plan: math and statistics benchmarks

> **Superseded on 2026-12-18 by [benchmarks.md](benchmarks.md),** the one
> live plan for the Benchmarks section. This file stays as the record of its
> design and decisions; where the two differ, benchmarks.md holds.

> **Status: approved 2026-12-08; Phase 1 (the answer budget, #1181) and
> Phase 2 (MATH-500, #1186) built. Phase 3 (MMLU statistics) and Phase 4 (DS-1000
> SciPy/Sklearn) were built 2027-01-01 as phases 7 and 8 of benchmarks.md.** Both were on
> hold from 2026-12-09, when the owner paused the run after Phase 2. Written 2026-12-08 from the owner's answers of the same
> day (see "Decisions"). Each phase is one pull request; this file landed
> with Phase 1. Since 2026-12-10 the 8,192-token budget it describes is
> gone: answers may use the whole served context window, under a time limit
> per item, and `LLAMA_TEST_MAX_TOKENS` is no longer read
> (`benchmarks-rework.md`, Phase 1). Phases 3 and 4 follow that when they
> resume.

## What the owner asked for

AGENTS.md names math, statistics, data analysis and coding as the
assistant's primary uses. The Tests page measures only coding and data
analysis (HumanEval+, MBPP+, LiveCodeBench, DS-1000 Pandas/Numpy), so no
result says anything about math or statistics (benchmarks.md, "Coverage
gap"). The owner chose to close that gap next (2026-12-08), following the
`workflow` skill.

When the plan is done, a Tests run measures any served model, bare or
through the app (harness mode), on:

- **MATH-500**: competition math, answers checked for equivalence.
- **MMLU statistics**: MMLU's high-school statistics and econometrics
  questions, multiple choice.
- **DS-1000 SciPy/Sklearn**: applied statistics and modelling, graded by
  running the code as DS-1000 is.

All three appear in Compare and Report with error bars like the coding
benchmarks.

## What exists today

| Piece | Where | What changes |
|---|---|---|
| Adapters (one TOML per benchmark: prompt, source, item fields, filter, check) | `benchmarks/data/adapters/` | Three new ones |
| Vendored datasets, hash-checked on every read | `benchmarks/data/datasets/<id>/` | MATH-500 and the MMLU subset added; DS-1000 SciPy/Sklearn reuses the DS-1000 file |
| Grading: `grade()` dispatches on `check.harness` to a module (`evalplus`, `ds1000`, `livecodebench`); a module with its own `grade()` grades the answer itself. Every module runs model code. | `benchmarks/evaluation/grading/` | Two modules that do not run code: `math` and `choice` |
| Outcomes: `pass`, `fail_assert`, `fail_error`, `fail_timeout`, `no_code`, `skipped`, enforced by a check constraint (`b3f8a1d94e70`) | models, estimators, compare, report, answers router, `OutcomeBadge`, TestsPage | Two more: `fail_answer` and `no_answer` |
| Calibration: graders are checked against each dataset's own reference answers | `grading/__init__.py` | The new modules take part (reference answer dressed as a model reply) |
| Suites: `smoke` (8 per benchmark), `standard` (100), `full` (all); seeded per benchmark, so adding a benchmark leaves the others' items unchanged | `benchmarks/data/suites/` | All three tiers gain the three benchmarks |
| Answer budget: `max_tokens` 2,048 (`LLAMA_TEST_MAX_TOKENS`), reasoning included, in `runner.py` and `harness.py`; recorded in `params` but **not** in Compare's grouping key or Report's cells | runner, harness, compare, report | Default 8,192; the budget joins the grouping key |
| `render_prompt` substitutes `{prompt}` and `{starter_code}` only | `evaluation/adapters.py` | Learns `{choices}` for multiple choice |
| Benchmark names in the UI | `compareFormat.ts` `BENCHMARK_NAMES` | Three new names |

No new table is needed: `benchmark` and `outcome` are text columns, and only
the outcome check constraint changes.

## Design

### Outcomes for answers that are not code

A math or multiple-choice answer either matches the dataset's answer, does
not, or has no answer that can be found. `fail_assert` ("assert failed")
and `no_code` ("no code") would put false words on the page (the standard's
WRD rules), so there are two new outcomes:

- `fail_answer`, shown as **wrong answer**: an answer was found and is not
  equivalent to the dataset's.
- `no_answer`, shown as **no answer**: no `\boxed{}` (MATH-500) or no answer
  letter (MMLU) was found. This includes a reply cut off by the budget.

Both count as failures everywhere `FAILURES`/`GRADED` are defined (they keep
the `fail_`/`no_` prefixes TestsPage's failure pattern relies on, which is
widened to `no_answer`). One new Alembic revision replaces the check
constraint; the model's `OUTCOMES` tuple changes with it, so schema drift is
unchanged. DS-1000 SciPy/Sklearn keeps the code outcomes.

### The `math` grader (MATH-500)

- **Extraction and equivalence by Math-Verify** (Hugging Face, Apache-2.0,
  owner decision 4): the last `\boxed{}` in the final answer is parsed
  and compared with the dataset's `answer` via SymPy, so `\frac{1}{2}`,
  `1/2` and `0.5` match. Dependency: `math-verify` with its pinned ANTLR
  extra (`uv add "math-verify[antlr4_13_2]"`), in the main dependencies
  because the grader runs in the backend's venv.
- **Run in a subprocess under the grader interpreter with a timeout**, as code is.
  No model code runs, but SymPy can hang on hostile LaTeX, and
  Math-Verify's own timeout uses signals, which do not work in the worker
  threads grading runs in. A timeout is `fail_timeout`.
- Only the final message's content is graded, never the reasoning field, so
  a model that thinks of the answer but never states it gets `no_answer`.
- Prompt: the problem, then "Please reason step by step, and put your final
  answer within \boxed{}." (the instruction MATH-500's usual evaluations
  and Qwen's model cards use).
- Calibration: the reference answer is `\boxed{<answer>}`, pushed through
  the same path; an item Math-Verify cannot match against its own answer is
  recorded as ungradeable and skipped, never failed.
- **A verifier upgrade cannot change verdicts silently.** The backend pins
  exact versions and Dependabot's grouped bumps merge themselves, and
  neither `adapter_sha` nor the calibration's `env_fingerprint()` covers
  math-verify, SymPy or the ANTLR runtime. So the adapter's `[check]`
  names the three exact versions it was calibrated with, which puts them
  in `adapter_sha`, and a test fails when the installed versions differ.
  A bump then fails CI until someone updates the adapter on purpose, which
  starts a new Compare block instead of averaging old and new verdicts.
- If the grading interpreter (`LLAMA_GRADER_PYTHON`) cannot import
  math-verify, the run stops with that message instead of scoring every
  item `fail_error`.
- Source: `math_splits/test.jsonl` from `openai/prm800k` (the 500
  problems "Let's Verify Step by Step" held out), at a pinned commit, the
  file's SHA-256 recorded. The repository is reported as MIT; Phase 2
  reads its LICENSE file before vendoring and **stops for the owner** if
  it does not say so. (Hugging Face's `HuggingFaceH4/MATH-500` copy has no
  licence on its card, so it is not the source.)

### The `choice` grader (MMLU statistics)

- Items: MMLU `high_school_statistics` and `econometrics` test rows (about
  216 and 114; owner decision 6), from the MIT-licensed `cais/mmlu`
  release, vendored as one file and reported as **one** benchmark,
  `mmlu-stats`. `subject` is kept on each row. With only two subjects,
  clustering would give too few clusters to mean anything, so items are
  treated as independent. The counts are the test split's (216 and 114 per
  evalscope's table; Hugging Face's viewer shows every split); Phase 3
  confirms them from the file and the MIT licence from the dataset card,
  and **stops for the owner** if the licence is unclear.
- Prompt: the question, the four choices as `A. ...` to `D. ...` (a new
  `{choices}` placeholder filled from the item's choices list), and "Think
  it through, then end with a line of the form `Answer: X`, where X is the
  letter of the correct choice."
- Grading: the last `Answer: X` (A to D) in the final message; a bare
  final letter is not guessed at. Mismatch is `fail_answer`, none found is
  `no_answer`. No subprocess: it is a regular expression over text.
- Calibration: the reference is `Answer: <letter>`.

### DS-1000 SciPy/Sklearn

A new adapter, `ds1000-stats`, over the **same vendored DS-1000 file**, with
the filter `metadata.library` in `["Scipy", "Sklearn"]` (106 + 115 items)
and the `ds1000` harness. The existing `ds1000` adapter (Pandas/Numpy) is
not touched, so its `adapter_sha` and every past result stay as they are.
Calibration runs per benchmark id, so items that need a network download
or a missing module show up as ungradeable and are skipped. scikit-learn
is in `uv.lock` only as a transitive dependency today; it becomes a direct
one so the grader's environment cannot lose it silently.

### Tiers (owner decision 3)

All three join `smoke`, `standard` and `full`:

| Tier | Today | After |
|---|---|---|
| smoke | 32 items (24 without a window) | 56 (48 without a window) |
| standard | 400 (300) | 700 (600) |
| full | every item | adds 500 + ~330 + ~221 |

Sampling is seeded per benchmark, so the coding benchmarks' smoke items do
not change. Tune's sweeps use smoke and get slower; that was accepted.

### The answer budget (owner decisions 5 and 5a)

- The default `max_tokens` becomes **8,192** in both `runner.py` and
  `harness.py`; `LLAMA_TEST_MAX_TOKENS` still overrides it. 8,192 plus
  DS-1000's longest prompts fits the 16,384-context profiles (`qwen38`,
  `qwen25c`).
- **Results measured under different budgets are never averaged.** Today
  Compare groups by model, config, tier, system prompt, adapter, benchmark,
  window and revision, and Report's cells by the same; the budget is in
  `params` only. Both gain `params.max_tokens` in their keys (a row without
  one is its own group, as a row without `adapter_sha` is). Every result
  from before the change stays readable, in a block of its own.

## Decisions

All settled by the owner on 2026-12-08.

1. **Which math datasets?** *Decided: MATH-500 only.* GSM8K and GSM-Plus
   were offered; the owner chose the one harder set.
2. **How is statistics measured?** *Decided: both a DS-1000 SciPy/Sklearn
   benchmark (code-graded) and MMLU's statistics questions (multiple
   choice).*
3. **Which tiers?** *Decided: every tier, smoke included.* Tune's loop gets
   slower; coding benchmarks' smoke items are unchanged.
4. **How strict is math matching?** *Decided: Math-Verify* (a new
   dependency), over a home-made normaliser or exact match.
5. **Answer budget?** *Decided: one larger global budget*, over a
   per-benchmark budget or keeping 2,048. **5a.** *Decided: 8,192.*
6. **MMLU scope?** *Decided: `high_school_statistics` plus `econometrics`*,
   one benchmark.
7. **How it runs.** *Decided: the plan lands in Phase 1's PR; the owner is
   present while the phases are built, one PR at a time.*
8. **Does the item timeout move with the budget?** *Decided: no, it stays
   at 900 s (`LLAMA_TEST_TIMEOUT`).* A slow profile can time out on a long
   answer, which counts as a failure; the variable raises it when wanted.

The owner approved this plan on 2026-12-08.

Decided here rather than asked, from the code and the standard: the two new
outcomes and their words; math grading in a subprocess; grading the final
message only; the MMLU answer format; no clustering for MMLU; scikit-learn
made direct; the budget in the grouping key; the verifier's versions
pinned in the MATH-500 adapter; the dataset sources.

## Phases

Each phase is one PR, opened ready (auto-merge), one open at a time, with
`make check` green, the `reviewer` agent's pass and `make pr-gate`. Every
phase updates the decisions log, the roadmap timeline and ROADMAP.md
together. **No PR gate finding is expected** in any phase: everything is new
files or ordinary source and docs edits, no test is removed or weakened,
and no golden file, applied migration, benchmark prompt file or gate file
changes. If one appears anyway, the work stops for the owner (workflow C).

### Phase 1: the answer budget, and this plan

- **M1.** Default `max_tokens` 8,192 in `runner.py` and `harness.py`.
- **M2.** `params.max_tokens` in Compare's group and block keys, shown in
  the block label, and in Report's cells and design audit (beside the
  temperature check).
- **M3.** Tests: the default, the override, two runs at different budgets
  landing in different Compare blocks and Report cells, a row without
  `params` grouped on its own.
- **Docs:** benchmarks.md (request knobs, Compare's blocks), this file,
  decisions entry, roadmap.

### Phase 2: MATH-500 and the `math` grader

- **M4.** Migration: the outcome check constraint gains `fail_answer` and
  `no_answer`; `OUTCOMES`, `GRADED` and `FAILURES` in models, estimators,
  compare, report and the answers router; `OutcomeBadge` ("wrong answer",
  "no answer"), TestsPage's failure pattern, the `/ui` benchmarks demo.
- **M5.** `uv add "math-verify[antlr4_13_2]"`; `grading/mathanswer.py`
  (named so that it cannot shadow the standard library's `math` inside the
  package; its harness name and REGISTRY key are still `math`): its own
  `grade()`, extraction and verification in a subprocess under
  `grader_python()` with a timeout, `reference_answer()`; registered. The
  adapter's pinned verifier versions and the test comparing them with the
  installed ones; the stop when the grading interpreter lacks math-verify.
- **M6.** `data/adapters/math500.toml` and the vendored file (pinned
  release and SHA-256; licence in NOTICE); added to the three suites;
  `BENCHMARK_NAMES` gets "MATH-500"; `TIER_SIZE` wording checked.
- **M7.** Tests: the grader on equivalent forms, a wrong answer, no
  `\boxed{}`, nested braces, a hostile input timing out; calibration over
  the real file (every item passes or is recorded ungradeable, with the count
  written in the PR); a Tests run end to end against a stub server; Vitest
  for the badges; the outcome migration up and down.
- **Real backend (workflow E):** the throwaway stack with its stub model:
  calibrate MATH-500 and run one item from the Tests page, seen in Answers
  and Compare with the new outcome words, in dark.
- **Docs:** benchmarks.md (adapters, outcomes, coverage gap now partly
  closed, tiers), AGENTS.md "Local inference" (math covered), NOTICE,
  MAP.md if a new file is major, decisions, roadmap.

#### Phase 2: what was built (2026-12-08)

As planned, with these choices made during the build:

- **Files.** `grading/mathanswer.py` and `grading/mathanswer_runtime.py`, the
  comparison program run as `python -I -c`, as LiveCodeBench's runtime is.
  The answer and the gold reach it as JSON on stdin.
- **Gold read as `\boxed{<answer>}`.** Both forms (boxed and `$...$`) parse
  identically on all 500; boxed matches how the model's answer is read.
- **Extraction.** `\boxed{` and `\fbox{` only (Math-Verify reads no other
  form); the last box alone decides. An empty last box (a model echoing the
  instruction) and an unclosed one (a reply cut off) are `no_answer`.
- **Limits.** The adapter's 30 s timeout and a 4 GiB address-space limit
  (`memory_limit_gib`), since hostile LaTeX can exhaust memory as well as
  hang. Math-Verify's own timeouts are off in the child (`0`). Math-Verify
  and SymPy swallow a `MemoryError` and report "not equal", so the child
  watches for one (`sys.monitoring`) and a limit hit is `fail_error`.
- **Versions.** `[check.versions]` pins math-verify 0.9.0, sympy 1.14.0 and
  antlr4-python3-runtime 4.13.2. Besides the test against the backend's
  venv, the child reports its versions with every verdict and any
  difference raises `GraderUnavailable`, so a `LLAMA_GRADER_PYTHON` pointing
  elsewhere stops the run too. A grading interpreter that cannot start or
  import math-verify raises it as well; the run ends with an error event and
  nothing is recorded for the item, which stays resumable. In Tune the visit
  closes as aborted and the sweep ends (`ended_reason` `grader`, verdict
  `incomplete`), leaving the round open for a resume.
- **Migration** `7d2b9e4a1c58` uses `batch_alter_table`, so SQLite (which the
  app also migrates) works; its downgrade refuses while any row holds one of
  the new outcomes rather than rewriting results.
- **Smoke** is 32 items without a window (40 with one); `smoke.toml`'s
  description and `tune_schedule.py`'s docstring say so. `tune.py`'s own
  failure list gained the two outcomes.
- **Calibration** passes 500 of 500. The leniencies Math-Verify has (listed
  in benchmarks.md) were probed directly, and a 22-item sample of tricky
  answers is a test.

### Phase 3: MMLU statistics and the `choice` grader

- **M8.** `{choices}` in `render_prompt` (letters A to D from a list field),
  covered by `adapter_sha` through the template.
- **M9.** `grading/choice.py` and `data/adapters/mmlu-stats.toml` with the
  vendored subset (both subjects, one file, pinned, licence in NOTICE);
  added to the three suites; name "MMLU statistics".
- **M10.** Tests: rendering, extraction (last `Answer: X` wins, lower case,
  no answer, a letter outside A to D), calibration over the file, a stub run.
- **Docs:** benchmarks.md, AGENTS.md, decisions, roadmap.

### Phase 4: DS-1000 SciPy/Sklearn

- **M11.** `data/adapters/ds1000-stats.toml` over the existing vendored
  file, filter Scipy and Sklearn, cluster fields as `ds1000`'s; scikit-learn
  made a direct dependency at its locked version; added to the three suites;
  name "DS-1000 SciPy/Sklearn".
- **M12.** Calibration on this machine, with the gradeable count and the
  reasons for the rest in the PR body and benchmarks.md; tests that the
  `ds1000` adapter's sha is unchanged and that the two adapters share the
  file but not their calibrations.
- **Docs:** benchmarks.md (the coverage gap closed, with what each
  benchmark does and does not say), AGENTS.md, ROADMAP's medium-term row
  (the math and statistics item removed), decisions, roadmap.

## Risks and how the plan handles them

- **Saturation and contamination.** MATH-500 and MMLU are old and widely
  trained on; a 27B model scores high. As with HumanEval+, the question
  here is whether a serving configuration degrades output, which a
  near-ceiling benchmark still shows. benchmarks.md says so beside them.
- **Math-Verify mis-grades.** It is asymmetric (it treats the gold answer
  as a guide) and can miss unusual forms. Calibration catches items it
  cannot match against their own answer; a sample of `fail_answer` results
  from the first real run is read by hand and reported.
- **The 8,192 budget and the item timeout.** At 7 to 8 tokens/s (`qwen36`,
  historical) 8,192 tokens take about 18 minutes, longer than
  `LLAMA_TEST_TIMEOUT`'s 900 s. A slow profile can then time out on long
  answers. The timeout is unchanged by this plan (the owner can raise it
  with the variable); benchmarks.md states it beside the budget.
- **Context overflow.** Prompt plus 8,192 must fit a profile's context;
  16,384 is the smallest today. A future profile with a smaller context
  needs `LLAMA_TEST_MAX_TOKENS` lowered; benchmarks.md says so.
- **Harness mode on a 16k profile.** There the budget caps each upstream
  call, and the conversation grows across rounds: a second round carrying
  a long first answer plus tool output can overflow 16,384 tokens and end
  the item as an error. The rounds are already recorded
  (`harness_stats`), so it can be seen; benchmarks.md states it beside the
  budget.
- **Tune follows the default.** Tune's probe asks through the runner, so
  its budget moves to 8,192 with everything else; its sweeps get slower
  for that reason too.
- **Benchmark ids with a hyphen.** Existing ids are alphanumeric. Phase 3
  checks that nothing (routes, query parameters, file paths, the
  `datasets/<id>/` layout that `ds1000-stats` deliberately does not follow)
  assumes otherwise, and falls back to `mmlustats`/`ds1000stats` if it does.
- **Smoke and Tune slower.** Accepted by the owner (decision 3).
- **Two answer formats in one run.** Code, `\boxed{}` and `Answer: X`
  prompts mix in one suite. Each adapter's template carries its own
  instruction, and harness mode grades the final message (D6) in every case.

## Documentation that moves with it

benchmarks.md (adapters, outcomes, tiers, request knobs, coverage gap),
AGENTS.md "Local inference" ("Measuring"), NOTICE (MATH-500 and MMLU
licences), MAP.md where a new file is major, `docs/decisions.md` and
`docs/roadmap-timeline.mmd` with ROADMAP.md's copy in every phase,
ROADMAP's "Planned future additions" in Phase 4, and this file's status
line as each phase lands.
