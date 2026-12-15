# Agent token service and backend unit

Two systemd **user** units (no root) that let test agents use the real stack
without ever reading `infra/.env`. The design, and what it does not protect
against yet, is in
[docs/plans/agent-account.md](../../docs/plans/agent-account.md). How agents
use it is in [docs/guides/testing.md](../../docs/guides/testing.md#agent-account).

| Unit | What it does |
|---|---|
| `lllm-agent-tokens.service` | `python -m local_llm.utils.agent_tokens serve`: the only holder of the signing key agents ask. On the socket `$XDG_RUNTIME_DIR/lllm-agent/tokens.sock`, for allowed uids only (`SO_PEERCRED`), it mints one-hour tokens for the agent account (`lllm-test-agent`), one session at a time, and revokes a session's tokens. Enabled, so it runs from login. |
| `lllm-backend.service` | `make backend`, started on demand by `agent-token backend up` when nothing answers on `:4000`. Stopping it sends one SIGINT to make's process group, as Ctrl-C does, and waits up to 300 s until the whole group, uvicorn included, has exited. |

The backend must run with `LLLM_AGENT_ACCOUNT=true` in `infra/.env`, or the
agent account does not exist and every agent token is refused.

## Install

From any checkout, as yourself:

```bash
infra/agent/install.sh
```

It writes both units to `~/.config/systemd/user/` with this checkout's path
and your current `PATH`, then enables and starts the token service. Run it
again after moving the checkout. Check it:

```bash
systemctl --user status lllm-agent-tokens
```

## Settings

- `LLLM_AGENT_TOKEN_UIDS` (comma-separated, in the unit's environment): the
  uids that may ask for tokens. The default is the service's own uid. Once
  agents run as their own Linux user (phase 3), it is theirs, and the socket's
  directory must be opened to them.
- `REDIS_URL` is fixed in the unit's command line to the Redis `make backend`
  uses (`redis://127.0.0.1:6379/0`), so a `REDIS_URL` in `infra/.env` cannot
  send revocations elsewhere. `REDIS_KEY_PREFIX` comes from `infra/.env`, as
  the backend's does.
- `LLLM_AGENT_TOKEN_SOCKET`: another socket path, honoured by the service and
  the client alike.

## Remove

```bash
systemctl --user disable --now lllm-agent-tokens
rm ~/.config/systemd/user/lllm-agent-tokens.service ~/.config/systemd/user/lllm-backend.service
systemctl --user daemon-reload
```
