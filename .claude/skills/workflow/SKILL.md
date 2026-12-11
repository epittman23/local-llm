---
name: workflow
description: How work is done in this repo, from a new idea or issue to merged PR, and how an unattended multi-PR run is driven. Use when the owner describes a new feature or idea, when starting any change, opening or watching a PR, briefing a subagent, verifying against a real backend, or planning a long unattended run.
---

# workflow

The rules are in `AGENTS.md`; this skill is the order of work. It points at
the other project skills instead of repeating them. Sections B to G are
owner decisions of 2026-11-26 (`docs/decisions.md`).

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
4. **Write the plan** in `docs/plans/<feature>.md` (the canvas plan is the
   model): what the owner asked for; what exists today and what changes;
   the design; a **Decisions** section recording each owner answer with its
   date; phases, each one PR with its tasks, tests and docs; risks and how
   they are handled; the docs that move with it. Mark it planned, not built.
5. **Get explicit approval** of the plan (ExitPlanMode or a direct yes).
   Open questions found while planning go back to the owner before
   approval, not after. The plan lands in the first phase's PR, or in its
   own docs PR when the owner wants to read it first.
6. **Build by phase** with section A for each PR. A choice the plan did not
   settle and that only the owner can make stops the work for a question;
   anything else is decided, recorded in the plan and `docs/decisions.md`,
   and named in the PR body.

## A. Every change

1. Branch fresh from an updated `main`. `main` takes squash-merged PRs only.
2. Plan first. For broad work explore before planning, so the plan fits what
   is there.
3. Build, with tests that have no skip, only or suppression markers. Never
   delete or weaken a test to get green: the PR gate trips on it.
4. Docs in the same change (`docs-sync`); a UI change also follows
   `ui-standard`.
5. `make check` green locally. Two runs at once on one machine interfere
   (ports, stub processes), so serialize the Playwright step with
   `flock` on one shared lock file.
6. The `reviewer` agent pass; fix its blocking and should-fix findings
   before the PR. Nobody else reads the PR.
7. Open the PR ready, not draft, so auto-merge applies. The body holds
   `Closes #N` (the squash commit uses the body, and the issue only closes
   from it). For UI changes add dark-first screenshots, 16:9 at 1440×810
   and 9:16 at 390×693 (`ui-standard`): push them to the
   `ux-review-2026-11-14` evidence branch and link them by raw URL at a
   commit, so the link never moves.
8. `make pr-gate PR=<n>` (`pr-gate` skill).
9. Watch the checks with a Monitor until the PR merges. Resolve every
   CodeQL review thread: they are required, and an open one blocks the
   merge. Fix failures at the cause.
10. After the merge, check the issue closed; close it by hand if the body
    lacked `Closes #N`.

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
2. Keep a hand-back file (`RESUME.md`) and the plan outside the repo, and
   update the hand-back after every checkpoint, so a fresh session resumes
   from it. Track goals under an ultragoal plan id.
3. A session cron, about every 23 minutes at an off-minute, reads the
   hand-back and continues.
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

Every PR merged, issues closed, the tracking issue closed with a summary,
the cron deleted, memory updated, and a final report to the owner.
