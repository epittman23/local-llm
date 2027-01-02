# Agent tooling

What a coding agent (Claude Code, or any agent that reads `.claude/` and
`.mcp.json`) gets from this checkout beyond `AGENTS.md`. Added 2026-10-24.

The skills and the reviewer agent are instructions to the agent. They run
inside it, so whatever the agent reads goes to its model provider as
usual; they add no other network path. codebase-memory-mcp runs on this
machine; its README says it makes no network requests of its own and
collects no telemetry (stated upstream). On 2026-10-24 a full index ran
with networking disabled (`unshare -rn`), so indexing at least needs none.

## Project skills (`.claude/skills/`)

Each skill is a procedure for applying a rule `AGENTS.md` already states.
The skills point at the rule rather than restating it, so `AGENTS.md`
stays the one source of truth. When a rule there changes, check the skill
that applies it.

| Skill | Use it when | It covers |
|---|---|---|
| `docs-sync` | before any commit that changes behaviour, layout, models, flags, targets, routes or a decision | the maintenance-policy checklist, including the roadmap byte-identity check |
| `pr-gate` | before opening or updating a PR, and when `PR gate` fails | predicting the tripwire's findings from the diff, the no-attribution rule, `make pr-gate`, the `## Gate changes` section, asking the owner |
| `new-migration` | any model or table change, or a recorded discontinuity | finding the head revision, an append-only revision, the `benchmark_schema_note` row, the schema-drift test |
| `serving-change` | any edit to `benchmarks/serving/` or a profile | every place a launch-flag change touches, so `config_id` stays right |
| `ui-standard` | any change to what a page looks like or how it behaves | checking it against `docs/guides/ui-standard.md`: dark first, two widths, keyboard, the four states, the words; keeping the document, the tokens and `/ui` in step |
| `reindex` | after a pull, checkout or merge, or when graph answers look stale | rebuilding the codebase-memory-mcp index, `full` vs `fast`, checking it against `grep` |
| `workflow` | starting a change, opening or watching a PR, briefing a subagent, verifying on a real backend, planning an unattended run | the order of work from issue to merged PR, PR shape, the gate stop rule, subagent briefs, real-backend checks, the owner's stack, unattended-run pacing, keeping the GitHub Project in step with the issues (`board.sh` beside it, since 2027-01-02; `gh` needs the `project` scope: `gh auth refresh -h github.com -s project`) (added 2026-11-26; AGENTS.md requires loading it before every change and PR since 2026-12-09) |

Claude Code offers them automatically when a task matches their
description, and `/docs-sync` (and so on) runs one by name.

## Throwaway stack (`scripts/throwaway-stack/`)

Added 2026-11-26. Scripts for checking a change against a real backend
without touching the owner's stack: `up.sh` (throwaway pgvector Postgres and
Redis containers on `:55440` and `:56380`), `stub.sh` (an OpenAI-compatible
stub model, including the `bash` tool-call path for sandbox outputs),
`backend.sh` (a backend without `--reload` on a port you choose) and
`down.sh`. The `workflow` skill says when to use them; the README beside
them has the rules (never the owner's ports, data or containers).

## Reviewer agent (`.claude/agents/reviewer.md`)

A subagent that reviews the branch's diff
against `main` before a PR is opened. It checks what CI cannot judge:
correctness, whether the tests assert the behaviour asked for, the
maintenance policy, serving-fingerprint safety, the project's principles
and the interface rules the ratchet does not count. Since 2026-12-13 it
leaves to CI what CI enforces (the PR gate, lint, types, baselines, diff
coverage and the ratchet), runs on Sonnet unless the brief passes another
model, and is skipped for documentation that describes no code and no
rule, such as a report (the `workflow` skill,
step A.6). Its tools are Read, Grep, Glob and Bash; it
is instructed not to edit anything, and Bash is there for `git`, but that
is an instruction, not an enforced restriction. It reports findings in four groups: blocking,
should fix, unverified, and checked and clean. Ask for it by name ("use the
reviewer agent on this branch"). Nobody reviews PRs here before they merge,
so it is the only second reader a change gets besides CI. It does not
replace CI.

## Project settings (`.claude/settings.json`)

The tracked project settings hold Claude Code's attribution setting, added
2026-11-03, and, since 2026-12-11, the agent account's hooks (below). The
attribution setting:

```json
{"attribution": {"commit": "", "pr": "", "sessionUrl": false}}
```

The empty `commit` and `pr` strings stop Claude Code from adding its
co-author trailer to commits and its "Generated with" line to pull request
bodies, and `sessionUrl: false` keeps a session link out of both. The
commit policy in `AGENTS.md` forbids all three, and the `PR gate` check
rejects a pull request whose title, body or commits carry one. The setting
removes the text Claude Code would otherwise add to commit messages and
pull request bodies, in every checkout and in cloud sessions, where no
personal settings file exists. It is not a check: the gate still is.

It does not reach the footer a cloud session's platform appends to every
pull request body it opens (a "Generated by" line linking to Claude Code),
which the platform puts back when it is removed: every squash commit from
the cloud sessions of 2026-11-03 to 2026-11-06 carries it. From #786 the
gate rejected that footer; since 2026-12-18 it allows it at the end of a PR
body, exactly as appended, and still rejects it anywhere else, along with
any session link. A squash merge copies the body into the commit, so a
cloud session's commits on `main` carry the footer.

It does not touch the commit's **author**. A cloud session's global git
identity can be `Claude <noreply@anthropic.com>`, and a squash merge adds a
`Co-authored-by:` trailer for every branch commit author other than the
merge's own, so such a commit would put that identity on `main`. The
`PR gate` reads commit messages, not authors, so it would not notice. Set
the owner's identity in the checkout (`git config user.name` and
`git config user.email`; the squash commits on `main` use the owner's
GitHub noreply address) before the first commit, and check
`git log origin/main.. --format='%an <%ae>'` before pushing.

### The agent account's hooks

Three hooks run `scripts/agent-account/agent-token`, the client of the
agent token service (docs/guides/testing.md, "Agent account"):

| Hook | What it does |
|---|---|
| `SessionStart` | Appends `export LLLM_AGENT_SESSION=<session id>` to `$CLAUDE_ENV_FILE`, so later Bash commands know which session's token is theirs, and deletes token files whose tokens have expired. |
| `SessionEnd` | Revokes the session's agent tokens, deletes its token file, and stops the backend if this session started it (`--no-block`). After `/clear` or `/resume` it hands the backend to the session that follows instead, which `SessionStart` (source `clear` or `resume`) takes over, so the window does not stop and start it again. |
| `PreToolUse` (Bash) | Refuses (exit status 2) a subagent's `agent-token mint`, `revoke`, `backend` or `hook` (a hook run by hand could end the main session's tokens), a `systemctl --user` start, stop, restart, kill, enable or disable of an `lllm-` unit, and `make backend`, also inside a shell's `-c` script (`bash -c`, `sh -lc`; another command's `-c`, such as `grep -c`, is not a script). It matches the command's words (`shlex`, with a newline ending a command as `;` does, a `#` that starts a word beginning a comment to the end of the line, and a `#` inside a word not taken for one), so the same words inside a quoted argument or a heredoc's body, such as a grep pattern or a commit message, pass. A subagent's hook input carries an `agent_id`, the main agent's does not (seen in a live session on 2026-12-13). |

The documentation promises `SessionEnd` only on exit, `/clear` and
`/resume`. Whether it fires when the desktop app archives a session or
quits is not documented, and it cannot fire after a crash. The one-hour
token life, and the sweep at the next mint or session start, are the
backstop. The `PreToolUse` hook catches mistakes, not intent: a command
built at run time (`t=agent-token; $t mint`), a shell tool other than Bash,
or a direct write to the socket gets past it. The hooks are Claude Code's alone: another harness has to run the
same `agent-token` commands itself, and nothing makes it. The boundary that
holds for every harness is phase 3 of docs/plans/agent-account.md, a
separate Linux user for agents.

Personal permission allowlists stay in the untracked `settings.local.json`
(see "Not tracked" below).

## codebase-memory-mcp (`.mcp.json`)

A local MCP server ([DeusData/codebase-memory-mcp](https://github.com/DeusData/codebase-memory-mcp),
MIT) that parses the repository with Tree-sitter into a graph of functions,
classes, calls and routes, so an agent can ask "what calls X?" without
reading files. `.mcp.json` registers it by command name, so it needs the
binary on `PATH`.

**Install** (pinned, verified by hand; not the project's `curl | bash`
installer, and not its `install` subcommand, which rewrites agent configs
such as `~/.claude.json`):

```sh
d=$(mktemp -d) && cd "$d"
base=https://github.com/DeusData/codebase-memory-mcp/releases/download/v0.12.1
curl -fsSLO "$base/codebase-memory-mcp-linux-amd64.tar.gz"
curl -fsSLO "$base/checksums.txt"
grep ' codebase-memory-mcp-linux-amd64.tar.gz$' checksums.txt | sha256sum -c -
tar xzf codebase-memory-mcp-linux-amd64.tar.gz
install -m 755 codebase-memory-mcp ~/.local/bin/
codebase-memory-mcp --version   # 0.12.1
```

**First use:** restart Claude Code in the checkout and approve the project
server when asked (or under `/mcp`). Then index the repository once. The
`reindex` skill does this and checks the result; from a shell:

```sh
codebase-memory-mcp cli index_repository --repo-path "$PWD" --mode fast
codebase-memory-mcp cli trace_path --project home-epittman-local-llm \
  --function-name config_lines --direction inbound --depth 1
```

The project name comes from the checkout's path; `list_projects` shows it.
On 2026-10-24 a fast index of `main` at `8d1e1b7` took about 7 s
(16,307 nodes, 59,695 edges). The trace above matched `grep`: `config_id`,
`telemetry_argv` and `tune_schedule.config_id_of` call `config_lines`
directly.

**What to know:**

- The index is SQLite under `~/.cache/codebase-memory-mcp/`, outside the
  repo. It skips what `.gitignore` skips (so `infra/.env` is never read)
  and `.claude/`. What else it reads depends on the mode. A `full` index
  (the default) includes `docs/` and `.github/scripts/`, so they can be
  searched through the graph too. A `fast` index also leaves out those two
  directories and test files (checked on 2026-10-24).
- Its optional shared snapshot (`.codebase-memory/graph.db.zst` in the
  repo) stays off. Turning it on would need a `.gitignore` entry, which is
  a PR-gate change.
- It serves a graph UI on `127.0.0.1:9749` while it runs (loopback only).
  `codebase-memory-mcp config set ui_enabled false` turns that off.
- `auto_index` is off, so a new checkout needs the index step above.
  After that, while the server is connected, it watches the checkout
  through git (`index_status` shows `watch: strategy: git`, polling every
  7 s) and refreshes the index as files change. Index again (the `reindex`
  skill) after working with the server off, or when an answer disagrees
  with the files.
- It answers structure, not intent. `MAP.md` and `AGENTS.md` still say
  why things are where they are.

## Not tracked

`.claude/settings.local.json` (personal permission allowlists) and
`.claude/worktrees/` are local state, and both are gitignored. So is
`.omc/`, the oh-my-claudecode plugin's runtime state, at the root and in
any subdirectory a session ran from.
