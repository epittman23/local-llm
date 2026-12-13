# Agent test account: per-session tokens, no secrets in agents' reach

Status: phases 1 and 2 **built** (2026-12-11); phase 3 **planned, not built**.

## What the owner asked for

Claude and other agents test against the real stack (`:4000`) as their own
admin account, a second concurrent user beside the owner. The original idea
was a token per agent session that dies with the session. The owner is
concerned about security: once the app controls the home, a leaked or
long-lived agent credential would matter a great deal.

## What exists today

- Agents check real-backend behaviour on `scripts/throwaway-stack`. The workflow skill's section E forbids the owner's stack; section F allows it only when the owner asks, using an ad-hoc `create_token` call that no tooling provides.
- Every agent runs as the owner's Linux user. It can read `infra/.env` (`LLLM_SECRET_KEY`, the Postgres password) and can use Docker, which is equivalent to root. With the signing key, an agent can sign a token for any account, the owner's included.
- Tokens issued by sign-in, `/auths/add` and OAuth use the global `auth.jwt_expiry` (4 weeks). Open chat sockets outlive their token, because only `connect`, `user-join` and the join handlers check it.

## Design

### 1. The account, with a short-token rule the server enforces
- Fixed user id `lllm-test-agent` (`agent@local-llm.test`, "Test agent", admin). Nothing in the API can change a user id. The constants and the check live in `utils/agent_account.py`, which imports nothing from the app.
- **Creating the account:** the backend creates it at startup when `LLLM_AGENT_ACCOUNT=true` is in `infra/.env`, which `make backend` exports. It has a random password nobody knows. Its role is set only at creation: if the owner later sets it to `pending` in Admin > Users, that switches the account off and nothing turns it back on.
- **Token rule:** every token for that id must carry `exp` with `exp - iat` of at most 1 hour (plus 60 s of slack). The check runs wherever a JWT becomes a user (`get_current_user` and `get_verified_user_by_token`). So a longer token for the agent, however it was made, is refused when it is used; `create_token` also never issues one (below).
- **No API keys:** the agent's `sk-` key is refused, and `POST /auths/api_key` gives 403 for the agent.

- **The one-hour rule binds the agent's own account only.** The account is an admin, and an admin can make credentials for others: create a user with a password and a token at the global expiry, set another user's password, lengthen the session expiry, repoint a connection, read the connection keys. So the server holds the account back, going by the user it resolved for the request, never by headers read a second time (the backend takes a token from a Bearer header, the cookie, `x-api-key` or any other scheme):
  - **Refused (403, in `get_current_user`, before the route runs):** writes to settings and connections (any path with a `config`, `configs`, `oauth`, `valves`, `embedding`, `connections` or `webhooks` segment), and creating, updating or deleting users (`/auths/add`, `/users/{id}/update`, `DELETE /users/{id}`). The agent's own per-user valves (`.../valves/user/update`) are allowed. All settings writes are refused, not only those holding keys, because any settings page can come back blanked and a save would write the blanks over the real values.
  - **Blanked (`AgentGuardMiddleware`, innermost of the HTTP middlewares):** fields that look secret (api keys, keys, secrets, passwords, tokens, `api_auth`, `authorization`, whole `headers` objects) in what those paths return, in exports (`.../export`, which carry function and tool valves and the whole config), in user reads (a user's `settings` hold personal Direct Connections keys and a notification webhook), and webhook URLs wherever they appear, which are credentials themselves. A valves `spec` is a schema and is left whole. A blanked key is never written back, because the writes are refused.
  - **Capped:** `create_token` issues no token for the account that lives longer than an hour, whatever the caller asks, so the benchmark harness and automations work for it. A Tests run the agent starts that lasts more than an hour loses its token partway.
  - **Not covered:** anything the account can reach in ways other than these routes, such as a tool or function it writes and runs. Nor is what any admin may read: with admin chat access on, that includes other users' chats and their chat workspaces (`/api/v1/sandbox/chats/{id}/tree`, `/file`, `/zip`). Acting only on its own chats and files is a rule agents are given, not one the server enforces. That is phase 3's to close, along with the rest of the admin role it does not need.
- **Never the primary admin:** `Users.get_first_user` skips the account, so the primary-admin guard always protects the owner, even when an admin from the environment and the agent are created in the same second.
- **Startup never fails on it:** a failed insert (another backend starting at the same moment, a stray row) is logged.

### 2. Sockets close when the token expires or is revoked (all users)
- `connect` and `user-join` store the token's `exp`, `jti` and `iat` in the socket session.
- `heartbeat`, `events:chat` and `events:channel` re-check them against the clock and the Redis revocation markers (`is_valid_token`), and disconnect a session that fails.
- A sweep every 60 s does the same for each socket of the process, so a socket that only listens is closed too.
- The page, when the server closes its socket, asks whether its session still holds. If not, it signs out and the sign-in page says the session expired. If it does (a role change), it connects again.
- `/api/config` applies the same checks before it treats a token as signed in.
- This also closes the gap for the owner's own sessions.

### 3. A token service that holds the key, so agents need not
- **The service:** `lllm-agent-tokens`, a systemd user unit (`infra/agent/`), running `python -m local_llm.utils.agent_tokens serve` with the backend venv.
  - It imports only `utils/agent_account.py` from the app, so it starts without the database.
  - It reads `LLLM_SECRET_KEY` from `infra/.env` through the unit's `EnvironmentFile`.
  - It listens on a unix socket in `$XDG_RUNTIME_DIR/lllm-agent/`, a tmpfs cleared at reboot, with the directory at mode 0700. It answers only peers whose uid is allowed (`SO_PEERCRED`).
- **What it can do:** mint a token for the agent id only, and revoke a session's tokens. Nothing else.
  - **Mint:** a one-hour token with claims `id`, `typ: agent`, `sid`, `jti`, `iat` and `exp`. The service records the jti in Redis against the session.
  - **Revoke:** a per-jti revocation marker in Redis for each of the session's tokens.
- **The client:** `scripts/agent-account/agent-token`, standard library only, takes the session from `$LLLM_AGENT_SESSION`.
  - It writes the token to `$XDG_RUNTIME_DIR/lllm-agent/sessions/<sid>/token` (mode 0600) and prints only the path and the expiry.
  - It reuses the session's token while it has 20 minutes or more left.
  - `revoke` deletes the session's directory.
  - Each mint, and each session start, deletes the directories of tokens that have expired. A session that ended without its hook therefore leaves nothing usable once its token expires.
- Anything running as the owner's user can ask for an agent token; that is intended. The server refuses any token for the agent account that lives longer than an hour, and the guard (section 1) refuses the agent the routes that would make credentials for other accounts.

### 4. Sessions, with no secrets
- **The hooks** live in `.claude/settings.json` and run `agent-token hook …`.
  - **SessionStart:** writes `export LLLM_AGENT_SESSION=<session_id>` to `$CLAUDE_ENV_FILE`. It mints nothing; minting happens on first use.
  - **SessionEnd:** revokes the session's tokens and stops the backend if the session started it. After `/clear` or `/resume` the window goes on as a new session, so it hands the backend over instead (a `handoff` marker that the next SessionStart, or `backend up`, takes), rather than stopping and starting it again. The docs only promise that it fires on exit, `/clear` and `/resume`, not on app quit, archive or a crash. In those cases the one-hour expiry and the sweep are the backstop.
- **Only the main agent mints, revokes, starts or stops.** A PreToolUse hook refuses those commands, and `make backend`, when the hook input carries an `agent_id`, which means a subagent. It matches the command's words, so it catches mistakes, not intent: a command built at run time or a shell tool other than Bash gets past it. Subagents get the token file's path in their brief and only read it.
- **The backend as a unit:** `lllm-backend`, a systemd user unit that runs `make backend`.
  - Stopping sends one SIGINT to make's process group, as Ctrl-C does, and waits up to 300 s. `KillMode=process` leaves alone what the backend runs in its own session, such as a served llama-server.
  - `agent-token backend up` starts it only if `:4000` is down and the unit is not already starting for another session, and records the session that did. `backend down` stops it only for that session.
  - The owner can keep using `make backend` in a terminal or the desktop app. Whichever answers on `:4000` is used.
- **The token in use:**
  - API: `Authorization: Bearer $(cat "$(agent-token path)")`.
  - Browser: the `token` cookie, or `localStorage.token`, on `http://localhost:4000`.

### 5. Agent rules
The workflow skill and the testing guide tell agents to act only on the agent's own chats, files and models. Agents do not change Admin > Settings, Connections, global Workspace models or users unless the owner asks.

### What this does not protect against yet
Today every agent, whatever its harness, runs as the owner's Linux user. It can read `infra/.env` and use Docker, so a determined or prompt-injected agent can still sign any token or reach the database. Claude Code's own sandbox and deny rules would bind only Claude Code: any other harness, and the desktop app's planned coding-agent tools, would get around them. So they are not part of this plan.

What holds for every harness is the operating system, and that is phase 3. Until then, phases 1 and 2 provide:
- **Guardrails against accidents:** short tokens that die with the session, sockets that close, only the main agent minting.
- **A design that won't need redoing:** nothing an agent does needs the secrets.

## Decisions (owner, 2026-12-11)
- The credential is a JWT session token, not an `sk-` key.
- The real stack is the default for real-backend checks. Destructive, migration, fresh-database and sandbox-image work stays on the throwaway stack.
- If `:4000` is down, the agent starts the backend itself, without churning starts and stops.
- Only the main agent starts or stops the backend, or mints or revokes tokens.
- Tokens are per session, not one shared 12-hour token.
- The boundary that holds for every harness is a separate Linux user for agents (phase 3). Claude-only guardrails are not enough, because other harnesses get around them.
- The admin agent may not write settings or users, and reads settings with their secrets blanked (after the review of phase 1).
- Phases 1 and 2 are built now. Phase 3 waits for the home server: this laptop will not be the main device by the time a vulnerability would have real consequences.

## Phases (one PR each)
1. **Server (now):**
   - the account and its creation at startup;
   - the 1-hour token rule;
   - API-key refusal;
   - socket expiry and revocation;
   - tests.
2. **Token service and sessions (now):**
   - the `lllm-agent-tokens` unit and its client;
   - the SessionStart, SessionEnd and PreToolUse hooks;
   - the `lllm-backend` unit;
   - the workflow skill E/F rewrite and the testing guide.

   The service accepts socket peers only from an allowed uid (`SO_PEERCRED`). On this laptop that uid is the owner's own; in phase 3 it becomes the agent user's.
3. **Agent OS user (later, on the home server; required before any home integration):**
   - a `lllm-agent` Linux user (a root step) with its own clone and its own GitHub token, limited to this repository;
   - no read access to `infra/.env`;
   - not in the `docker` group, with its own rootless Docker if the throwaway stack or sandbox images need one;
   - sessions run as that user, for example over SSH to localhost, which is to be tested with the desktop app;
   - the agent account becomes a scoped role instead of an admin held back by a guard: no user management, auth settings, connection keys, tool or function code, and no home-control tools.

## Tests and checks
- **pytest:**
  - 1-hour agent tokens are accepted; longer ones, ones without `exp`, and expired ones are refused for the agent but not for other users;
  - per-jti revocation works;
  - the agent's API key is refused;
  - an expired or revoked socket session is disconnected on `heartbeat`;
  - the startup creation is idempotent and leaves a changed role alone.
- **Token service tests** (`tests/test_agent_tokens.py`):
  - mint, reuse, revoke and sweep;
  - the backend accepts its tokens (signed with the test key);
  - the client never prints the token.
- **Real run:**
  - start the backend through the unit;
  - mint;
  - check the API with `role: admin`;
  - use the UI in the built-in browser;
  - confirm the owner's session is unaffected;
  - revoke: the API returns 401 and the socket drops;
  - a subagent's mint is blocked.
- **Hooks on the desktop app:** SessionEnd's behaviour on archive and on quit is tested and recorded.

## Docs that move with it
- `docs/decisions.md`, a new entry, with the matching roadmap timeline line.
- `MAP.md`: `infra/agent/`, `scripts/agent-account/` and the hooks in `.claude/settings.json`.
- README "Running it", for `LLLM_AGENT_ACCOUNT` and the units.
- `docs/guides/testing.md` "Agent account", plus the `testing.md:278` contradiction.
- The workflow skill E/F.
- CLAUDE.md "Agent tooling".
