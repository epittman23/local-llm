---
name: workflow
description: How work is done in this repo, from a new idea or issue to merged PR, and how an unattended multi-PR run is driven. Use when the owner describes a new feature or idea, when starting any change, opening, closing or reopening an issue, opening or watching a PR, briefing a subagent, verifying against a real backend, or planning a long unattended run.
---

# workflow

The rules are in `AGENTS.md`; this skill is the order of work. It points at
the other project skills instead of repeating them. Sections B to G are
owner decisions of 2026-11-26; intake step 7 and section A's steps 5 to 9
were revised by the owner on 2026-12-13, and intake step 6 (tracking
issues) added on 2026-12-18. Section I (the project board) was added on
2027-01-02 (`docs/decisions.md`).

## Intake: from an idea to an approved plan

The owner explains the idea in their own words and nothing more is required
of them (owner decision 2026-11-26). Turning it into a plan is this skill's
job, and nothing is built until the plan is approved.

1. **Restate it.** One or two sentences: the problem, who meets it, what
   "done" lets the owner do. If the restatement could be wrong, it is the
   first question.
2. **Explore before asking.** Read the code, docs, decisions log, open
   issues and existing plans that touch it (Explore or a planning agent for
   anything broad). Never ask what the repository can answer; reuse what
   exists.
3. **Ask every foreseeable question at once, up front,** with AskUserQuestion
   (several rounds if needed, up to four questions each), before planning:
   - Only what only the owner can decide: scope and what is out, phasing,
     behaviour choices, where it lives in the interface, privacy or
     self-hosting constraints, trade-off priorities, anything touching their
     real stack or data, PR-gate findings the work will predictably raise
     (asked as pre-approvals, listing each one).
   - Each question gives 2-4 concrete options, the recommended one first and
     marked, with what each would mean, so the owner can answer by picking.
   - Whether the owner will be present or the work runs unattended (section
     G); for an unattended run, ask everything now, since there is no later.
   - Anything decidable from the code, the interface standard or AGENTS.md
     is decided, not asked, and stated in the plan.
4. **Write the plan** in `docs/plans/<feature>.md`, on a branch fresh from
   `main` that becomes the docs PR of step 7 (the canvas plan is the
   model): what the owner asked for; what exists today and what changes;
   the design; a **Decisions** section recording each owner answer with its
   date; phases, each one PR with its tasks, tests and docs; risks and how
   they are handled; the docs that move with it. Mark it planned, not built.
5. **Get explicit approval** of the plan (ExitPlanMode or a direct yes).
   Open questions found while planning go back to the owner before
   approval, not after.
6. **Open its tracking issues** (owner decision 2026-12-18), so the owner
   can follow every feature on GitHub without reading the docs: one parent
   issue for the plan, labelled `tracking` and `enhancement`, linking the
   plan file; and one sub-issue per phase, labelled `enhancement` and its
   areas but not `tracking`, attached with the sub-issues API
   (`gh api -X POST repos/epittman23/local-llm/issues/<parent>/sub_issues
   -F sub_issue_id=<id>`, where the id is the child's database id from
   `gh api repos/epittman23/local-llm/issues/<n> --jq .id`, not its number).
   A single-step item gets a `tracking` issue with no sub-issues. The plan
   PR's body names the parent without `Closes`, which would close it at
   once; each phase PR's body holds `Closes #<its sub-issue>`.
   Add the parent and every sub-issue to the project board as you open them
   (section I).
   A phase added, split or dropped later changes its sub-issue and its card
   in the same PR; close the parent when its last sub-issue closes (section H).
7. **Land the plan in its own docs PR first, always** (owner decision
   2026-12-13). It holds the plan file and the docs that record it as
   planned (its own decisions entry and roadmap line), and no code. It
   follows section A like any PR, the reviewer and Auto-fix included, and
   must merge before phase 1's PR opens. Phase 1 may be built meanwhile on
   a branch stacked on it (section B); if the plan PR goes red or is gated,
   phase 1 waits, and A.9 tells the owner. Each phase PR later adds its
   own new decisions entries and never edits the plan's (the PR gate
   trips on an edited entry).
8. **Build by phase** with section A for each PR. A choice the plan did not
   settle and that only the owner can make stops the work for a question;
   anything else is decided, recorded in the plan and `docs/decisions.md`,
   and named in the PR body.

## A. Every change

1. Branch fresh from an updated `main`. `main` takes squash-merged PRs only.
   If the change has an issue, move its card to In Progress, and its
   parent's too (section I).
2. Plan first. For broad work explore before planning, so the plan fits what
   is there.
3. Build, with tests that have no skip, only or suppression markers. Never
   delete or weaken a test to get green: the PR gate trips on it.
4. Docs in the same change (`docs-sync`); a UI change also follows
   `ui-standard`.
5. **Run what the change touches, not the whole suite.** CI runs all of
   `make check` on every PR, and auto-merge never merges a red one, so the
   full suite is CI's job. Before pushing, run:
   - `make lint`;
   - the tests of the code that changed: `.venv/bin/python -m pytest
     tests/<files>` from `apps/server/` (with `LLLM_SECRET_KEY` set, as in
     docs/guides/testing.md), `bunx vitest run <files>` from `apps/web/`
     or `apps/desktop/`, and the Playwright specs of a changed page
     (`bunx playwright test e2e/<spec>`, serialized with `flock` on one
     shared lock file, since two runs on one machine interfere);
   - `make test-types` when Python changed.

   New code goes up with its tests in the same push: CI's 80%
   diff-coverage bar is not checked locally, and each miss costs a round
   trip. A change across the frontend/backend seam also needs section E.
   Run the full `make check` locally only when the change is to the
   Makefile's check targets or a test runner's configuration, so the
   Makefile still mirrors CI.
6. **The reviewer, scaled to the change.** The owner does not read the code,
   so the `reviewer` agent reads it for them: whether the code and its tests
   do what was asked, and whether the docs are still true. It does not
   re-check what CI enforces. Finish it before opening the PR, because a
   ready PR merges itself once green.
   - **Documentation that describes no code and no rule** (a report, the
     decisions log, the roadmap): skip it. Docs that describe how the code
     behaves or the repo's rules (AGENTS.md, README, the guides, skills,
     agent files) get the reviewer, which checks them against the code,
     and so does a plan PR (intake step 7), whose "what exists today" must
     match the code and which must read as planned, not built.
   - **Everything else:** the reviewer on its default model, Sonnet.
   - **Authentication, sessions, tokens, permissions, the sandbox, the
     desktop bridge, migrations or the serving fingerprint:** pass
     `model: "opus"`.

   Fix its blocking and should-fix findings before the PR.
7. Predict the PR gate from the diff (`pr-gate`, "Before pushing"). Open
   the PR **from the main session**, never from a subagent: Auto-fix (step
   8) wakes the session that opened the PR. Open it ready, not draft, so
   auto-merge applies. The body holds
   `Closes #N` (the squash commit uses the body, and the issue only closes
   from it). A plan phase's PR closes that phase's sub-issue (intake
   step 6). For UI changes add dark-first screenshots, 16:9 at 1440×810
   and 9:16 at 390×693 (`ui-standard`): push them to the
   `ux-review-2026-11-14` evidence branch and link them by raw URL at a
   commit, so the link never moves.
8. **Turn on Auto-fix at once, and confirm it.** CI is the main check now,
   so a failed check must never sit unnoticed (owner requirement,
   2026-12-13). Right after opening the PR, and again for every PR of a
   stack:
   1. `mcp__ccd_pr__get_status`. If it does not report this PR, bind it
      with `mcp__ccd_pr__bind_pr` and its URL.
   2. `mcp__ccd_pr__set_monitor` with `auto_fix: true` and the PR's URL.
   3. `mcp__ccd_pr__get_status` with the PR's URL again, and check that
      `auto_fix` reads true **for that PR**.

   When the `ccd_pr` tools are missing (the CLI, a cloud session) or
   `auto_fix` does not read true, use the fallback: a Monitor over
   `gh pr checks <n>` that emits every finished check, passed, failed or
   cancelled, and exits when the PR merges or closes. Re-arm it each time
   it expires. Tell the owner, in the reply, that Auto-fix is off for that
   PR and why.
9. **Act on every wake.** While Auto-fix is on, do not poll or watch the
   checks yourself: the app wakes the session with a `<ci-monitor-event>`
   on a failed check, a merge conflict or a review comment.
   - A failure: fix it at the cause and push.
   - A conflict from `update-branches.yml`: merge `origin/main` by hand
     (section B) and push.
   - A CodeQL review thread: resolve every one. They are required, and an
     open one blocks the merge.
   - A PR-gate trip: section C.
   - Anything the session cannot fix (it needs the owner, a decision, or
     an outside service that keeps failing): PushNotification the owner
     with the PR number and the failing check, and say the same in the
     reply. A red PR is never left without telling the owner.
   - A fallback Monitor that exits with an error (`gh` auth, network):
     re-arm it once; if it fails again, push-notify the owner.

   Never archive the session, or hand the work off, while a PR it opened is
   still open: the wake goes to that session. When it must stop (the work
   moves elsewhere, a usage limit is near), push-notify the owner with
   the open PR numbers first.
10. After the merge, check the issue closed; close it by hand if the body
    lacked `Closes #N`. Then check its card reads Done (section I).

## B. PR shape

- One focused PR per issue or plan phase, and one PR open at a time, so a
  failure has one suspect.
- Later items may be built meanwhile on stacked branches.
- After each squash merge, **merge** `origin/main` into the next branch,
  never rebase (a rebase rewrites commits main already holds). Conflicts
  resolve to the branch side, because main holds the squash of those same
  commits. Then restore any fix main gained after the branch point, and
  check `git diff origin/main --stat` shows only that item.

## C. The PR gate

- Any finding not explicitly pre-approved for that PR: stop, write
  `## Gate changes` in the body, push-notify the owner, wait.
- Never add the label, reword, or restructure a change to slip past a
  pattern. A push removes the label; re-add it only when the owner's
  approval covers the new commit.
- Prevention: the patterns are textual and match inside strings, so a new
  fixture must not contain `fit(`, `xit(`, `.only`, `.skip`, `noqa` and
  the like (a Python `def fit(x)` in a fixture tripped "focused tests").

## D. Subagents

- Default model Sonnet. Pick effort by the task: low for lookups, medium
  for scoped builds and reviews, high for security-sensitive or
  architectural work.
- Each brief names the worktree and branch, the files the agent owns, the
  binding decisions, the checkpoints to report verbatim, and the PR-gate
  cautions of C.
- A subagent never opens a pull request: the main session opens it, so
  Auto-fix wakes a session that can act (A.7, A.8). It never changes the
  project board either: it reports the number of every issue it opens or
  closes, and the main session changes the card (section I).
- The orchestrator reads the diffs, screenshots and claims before committing
  or pushing; an agent's "done" is not evidence.
- Parallel executors only on disjoint files. Retry on a git `index.lock`;
  never `git add -A` (it stages a worktree's `node_modules` symlink, which
  `.gitignore`'s `node_modules/` pattern does not match).
- Planners cannot write files: they return the plan as their final message
  and the orchestrator saves it.
- A resumed agent keeps its context, so send follow-ups with SendMessage
  instead of spawning a new one.

## E. Real-backend verification

Required when a change crosses the frontend/backend seam or touches the
sandbox, because Playwright mocks the backend. docs/guides/testing.md,
"Agent account", has the commands.

1. **The owner's real stack, with the agent account, is the default.** The
   main agent, and only it:
   - runs `scripts/agent-account/agent-token backend up`, which starts
     `lllm-backend` only if `:4000` is down;
   - runs `agent-token mint` before each round of checks;
   - runs `agent-token backend down` once, when the session's work is done.

   Start once and keep the backend up between checks: no start and stop
   per check.
2. **Subagents** get the token file's path (`agent-token path`) in their
   brief, and read it and nothing else. They never mint, revoke, or start
   or stop the backend; a hook refuses the plain forms of those commands,
   as a guardrail against mistakes, not a boundary. Their briefs say so.
3. **Act as the agent account only on its own data.**
   - The server refuses it every settings write and every change to a
     user, and blanks keys in the settings it reads (section F).
   - No changes to global Workspace models unless the owner asks.
   - Never read `infra/.env` or the owner's database directly.
   - Never use the owner's account or sessions.
4. **Use `scripts/throwaway-stack` instead** (its README has the commands
   and rules) for destructive tests, migration checks, a fresh-database or
   first-user flow, and sandbox-image work. Never against the owner's
   `:5432`, `:6379`, `apps/server/data` or containers.
5. Build `apps/web` first when the frontend changed. Run the flow in the
   browser with the agent's token.
6. Record in the PR body what ran: the stack used, the flow, and what was
   seen.

## F. Changing the owner's settings on the real stack

Only when the owner explicitly asks. The agent account can update Workspace
model entries with its token as in E. It cannot write settings (Connections,
Admin > Settings, valves) or users: the server refuses them, so the owner
makes those changes in the app, with values the agent gives them. Settings
the agent reads come back with their keys blanked. The backend is stopped by
`agent-token backend down`, or by one SIGINT to a `make backend` the agent
started itself, never two: the second skips the teardown that stops the
served model.

## G. Unattended runs

1. Plan with the owner first: every foreseeable question, and the gate
   pre-approvals listed per PR.
2. Keep a hand-back file (`RESUME.md`) and the run's working ledger (which
   PRs, in what order, how far) outside the repo, and update the hand-back
   after every checkpoint, so a fresh session resumes from it. The
   feature's plan itself is in `docs/plans/` from its docs PR on (intake
   step 7). Track goals under an ultragoal plan id.
3. A session cron, about every 23 minutes at an off-minute, reads the
   hand-back and continues. Each firing also runs `mcp__ccd_pr__get_status`
   on every open PR of the run (or `gh pr checks` without it), so a failure
   that arrived while the session was rate-limited or busy is still acted on
   (A.9).
4. Read usage from OMC's usage cache; a stale cache means unknown. Above
   about 85% of the 5-hour window start no new subagents and only finish the
   step in hand. After a limit hits, resume background agents with
   SendMessage once it resets.
5. Push-notify the owner only for a decision only they can make, a blocking
   failure, or run complete.
6. Never self-certify a final quality gate; leave it to the owner.
7. Pitfalls: a `pgrep -f` wait loop matches itself and never ends; `make
   backend`'s shutdown removes the sandbox mirror container; see D for the
   `node_modules` symlink.

## H. Closeout

Every PR merged, issues closed, the plan's parent (`tracking`) issue closed
with a summary once its last sub-issue is closed, every card of the work
matching its issue on the project board (section I), the cron deleted, memory updated, and a final report to the owner.

## I. The project board

The owner follows the work on a GitHub Project, `local-llm`
(https://github.com/users/epittman23/projects/2, private), so an issue
that is missing from it or sits in the wrong column misleads them. Whoever
opens an issue or works on one keeps its card right, in the same step
(owner decision 2027-01-02). Only the main session does this, with the
script beside this file:

```bash
.claude/skills/workflow/board.sh set Todo 1276 1277
.claude/skills/workflow/board.sh set "In Progress" 1276
.claude/skills/workflow/board.sh show 1276
```

`set` adds an issue that is not on the board yet, and both commands print
the status the board then holds.

| When | Card |
|---|---|
| An issue is opened: a parent, a phase, a single-step item, a bug | `set Todo`. Always add it yourself: the project's auto-add has missed most issues |
| Work on it starts (A.1) | `set "In Progress"`, for the issue and for its parent |
| Its work is put aside with no PR open | `set Todo`, and say why in a comment on the issue |
| Its PR merges | Nothing to set: the closed issue moves its card to Done. Check with `show` |
| A parent's last sub-issue closes | Close the parent by hand (section H), which moves its card to Done. Check with `show` |
| It is dropped or superseded | Close the issue as not planned; if it has a card, wait for `show` to read Done; then `set Archived` |
| It is closed, and has no card or one that stayed put | `set Done` |
| A closed issue is reopened | `set Todo` or `"In Progress"`, whichever is true |

- **Never move an open issue's card to Done.** The project closes the issue
  of a card moved there, which would close it before its PR merged. The
  script refuses it.
- There is no column for waiting or blocked work: it stays In Progress, and
  the owner is told as in A.9.
- Change only the cards of the issues you work on. The project's columns,
  fields, views and automations are the owner's, and so is any other card
  that looks wrong: mention it in the reply.
- **When the board cannot be reached**, carry on with the work. `gh` needs
  the `project` scope, which only the owner can grant
  (`gh auth refresh -h github.com -s project`), and a cloud session cannot
  reach it at all. Say in the reply which cards were not changed and what
  each should read, and give the command if the scope is what is missing.
