# Desktop start options and in-place updates

Status: **built**, all three phases (2026-12-24). "What exists today" is how it
was before. Approved by the owner on 2026-12-24. Three phases, one PR each, after this plan's
own docs PR.

## What the owner asked for

On 2026-12-24 the owner asked for a **Start Options** window that opens first
in the desktop app, with three options:

- **Automatically Fetch Updates** (first named "Enable back-end refresh"):
  get the latest changes without restarting everything;
- **Enable verbose boot**: show the terminal output while starting;
- **Don't ask again**: never show the window again. The options stay
  editable in the app's settings.

## What exists today

- **The app starts at once.** `apps/desktop/src/main.ts` calls `startup()` as
  soon as Electron is ready. Its one small window (`static/status.html`)
  shows either the progress steps or File > Settings, which holds the server
  URL and the repository folder (`config.json`).
- **The log is there but folded.** The progress view has a **Show log**
  section, which opens by itself only when a start or a stop fails.
- **No reload.** The app runs `make backend` with
  `LLLM_UVICORN_FLAGS='--timeout-graceful-shutdown 10'` and
  `LLLM_STOP_JOBS_ON_SHUTDOWN=true`. New backend code needs the app closed
  and opened again, which also takes Postgres, Redis, SearXNG and the
  sandbox mirror down and up.
- **The interface is built at start**, when a source is newer than `dist/`.
- **Nothing looks at GitHub.** The owner runs `git pull`.
- **What a backend restart ends.** Chat replies being written (what arrived
  is saved), Tests jobs, Tune sweeps (resumable) and pre-screens all run
  inside the backend process or are driven from it. An upload still being
  processed is marked failed at the next start. Running chat sandboxes are
  stopped too under `LLLM_STOP_JOBS_ON_SHUTDOWN`. `AGENTS.md` and a comment
  in `main.py` say a sweep outlives the backend; the code does not bear that
  out (`routers/benchmarks/tune.py` runs it as an asyncio task). Phase 2
  checks this and corrects them.
- **A served model outlives a restart, but is lost track of.**
  `llama-server` runs in its own session. The backend knows it only through
  `_job` in memory (`routers/benchmarks/serve.py`). After a restart the
  Serve page reads "Stopped", a new start is refused (its recorded run is
  still active, or the port answers), and a normal shutdown no longer stops the model. Its output is a
  pipe the old process was reading, so the log the telemetry recorder reads
  stops growing too.

## Decisions (owner, 2026-12-24)

1. **Scope:** an update covers the backend and the interface.
2. **Nothing refreshes by itself.** A small "Update available" notification
   appears at the top right of the page. The update runs when it is clicked.
3. **Warning:** if something is running, clicking opens a dialog with
   **Cancel** and **Update Anyway**.
4. **The served model keeps running** where possible, unless the update
   changes something that would alter the results of ongoing inference.
5. **Source:** GitHub's `main` and changes in the local checkout. A
   fast-forward only when it is safe; local edits are never touched.
6. **Settings:** the options live in the desktop app's File > Settings
   window, not in the in-page Settings dialog.

## Design

### The Start Options window

- A third view, `options`, of the existing status window. It keeps the fixed
  size that makes tiling compositors float it, and the interface standard's
  dark colours.
- Three checkboxes with the owner's labels and one line of help each, then
  **Quit** and **Start** (primary, focused, so Enter starts).
- Start saves the choices and begins the usual startup. Closing the window
  quits without starting anything. Retry after a failed start, **Restart
  now** in Settings and a full restart for an update do not show it again.
- It shows on every launch until **Don't ask again** is ticked. For a remote
  server it is skipped, since none of the options applies.
- `config.json` gains `autoUpdate`, `verboseBoot` and `showStartOptions`
  (default off, off, on).
- File > Settings gains the same choices, the last as **Show start options
  when the app opens**, so the window can be brought back.

### Verbose boot

The progress view opens with the log section expanded, during startup and
shutdown. The window's size does not change: the log scrolls inside it, and
the steps fold to the running one and a count of those done.

### Finding updates

- Only for a stack this app started, with the option on. A terminal's
  backend, a remote server and dev-server mode get no notification.
- **Baseline:** at each start and after each update the app records what the
  running backend and `dist/` were built from: the commit plus a hash of
  uncommitted changes to the watched paths. It compares against that, not
  against `HEAD`, so a manual `git pull` still counts as an update.
- **GitHub:** `git fetch origin main` at start and every 5 minutes, through
  the login shell, with prompts disabled and a timeout. A failed fetch goes
  to the log and is retried; it never interrupts.
- **Local:** the checkout is compared every 30 s. A change is offered once
  it has been still for 30 s, so half-finished edits do not flicker.
- Dismissing the notification hides it until there is a newer change.

### What an update does, by what changed

| Changed | What happens | Warning |
|---|---|---|
| `apps/web` only | rebuild, then reload the page | only if the page holds unsaved work |
| `apps/server` code | rebuild if needed, restart the backend process, reload the page; the served model stays | if anything it ends is running, or the page holds unsaved work |
| anything that shapes inference: `benchmarks/serving/**` | as above, and the served model is stopped | also names the model |
| `uv.lock`, `pyproject.toml`, `Makefile`, and what `make backend` reads in `infra/` (narrowed while building: the rest changes nothing that runs) | the full restart the app already has | if anything is running, the model included |
| `apps/desktop` | cannot be applied in place; the notification says to rebuild and reinstall the app | none |
| only docs or tests | no notification | none |

As built, only a full restart asks about unsaved work: otherwise the page keeps
it and offers Reload instead of reloading itself.

A reload throws away unsaved edits and a temporary chat, and the browser's own
"leave this page?" question is off in the desktop app. So the page checks its
own unsaved state (the stores behind `useUnsavedChanges` and
`TemporaryNotice`) and the dialog names it.

A change to the benchmark harness (`benchmarks/evaluation/**`) needs no rule
of its own: a Tests job always ends with the backend process, so none can go
on under a changed harness. The model process is not affected by it.

### Applying one

1. **Fast-forward**, when GitHub is ahead and the checkout is on `main`:
   `git merge --ff-only origin/main`. Git itself refuses when a local edit
   would be overwritten; unrelated edits do not block it. On a refusal, or
   on another branch, the app says why and changes nothing. It never
   stashes, resets or switches branches.
2. **Build** into a temporary directory and swap it for `dist/` only when it
   succeeds.
3. **Restart the backend process** without `make` exiting, so the services
   stay up. The app runs uvicorn with `--reload --reload-dir <folder>` on a
   folder that holds only a trigger file, and rewrites that file. It must be
   a non-hidden `.py` file, the only kind uvicorn watches by default. Editing
   code therefore restarts nothing by itself. This goes through
   `LLLM_UVICORN_FLAGS`, so the Makefile does not change. The folder's
   path is quoted, since `~/.config/Local LLM` has a space, and it must exist first,
   or uvicorn watches its working directory instead.
4. **Wait for the new process.** The old one still answers `/ready` just
   after the trigger, so the backend reports an id made at each start and
   the app waits for a new one. If it does not come (new code that fails to
   import), the app shows the log and offers a full restart. The same holds
   at first start: with `--reload`, `make` no longer exits when the backend
   fails, so the app must notice it another way than by that exit (the
   backend's process ending, or its traceback in the log) instead of waiting
   out the 5 minutes of quiet it allows now.
5. **Reload the page** and record the new baseline. A step that fails leaves
   the update pending.

**Closing the app during step 3 or 4** waits for the new process to be ready,
or to have failed, before the one SIGINT. A signal reaching the old process
while it is already stopping makes uvicorn skip its teardown, which would
leave the model running and replies unsaved.

### The backend's part

- **Refresh or shutdown.** The teardown gets the same signal for both, so
  the app leaves a marker just before the trigger. It is used once and
  cleared at startup, and the app deletes it before a real close, so an old
  one cannot leave the model running. A refresh stops Tests, Tune and
  pre-screens cleanly and leaves only the served model. Chat sandboxes stop,
  as on a close; their files are kept.
- **Taking the served model back.** `llama-server` writes to its log file
  directly instead of to a pipe. A record in `DATA_DIR` holds the pids and
  start times of the server and its telemetry recorder, the configuration,
  the port and the log path. At startup a backend that finds both still the
  same processes takes them back: Serve shows the model as running, Stop
  works, and closing the app stops it. The launch flags do not change, so
  neither does the `config_id` fingerprint.
- **What is running:** one admin endpoint lists the chat replies, the
  benchmark jobs, the uploads being processed and the served model, for the
  dialog (`GET /api/running`). Sandboxes are left out: a command in one
  belongs to a reply that is counted already.

### The notification and the dialog

- Built in `apps/web`, shown only in the desktop app. The interface
  standard puts toasts bottom right (FBK-2) and has no lasting notice at the
  top right, so that pattern is added to the standard and `/ui` in the same
  PR.
- It says **Update available**, with a dismiss button. While an update runs
  it shows the step, and on failure the reason and the log.
- The dialog reuses `ConfirmDialog`. It names what would stop, for example
  "2 replies being written and a Tests run will stop. The served model
  keeps running."
- **A bridge is needed.** The page has to learn of an update and ask for it.
  `window.lllmDesktop` gains the update's state, a call to apply it, one to
  dismiss it and one to open the log, and nothing else. The page can name
  no path, command or commit. Each handler checks that
  `event.senderFrame.origin` is the configured server's and is `https:` or
  loopback, as docs/guides/desktop.md requires. This is the first native
  capability on that bridge.

## Phases

1. **The window, settings and verbose boot** (`apps/desktop`). The updates
   option is left out until it does something. Tests: config parsing and
   saving, the window shown or skipped, close quits, Retry does not show it
   again.
2. **The backend can restart and keep its model** (`apps/server`): the log
   file, the record and taking it back, the refresh marker, the start id and
   the running-work endpoint. Tests: a recorded server taken back, a reused
   pid refused, a stale marker ignored, a real shutdown that still stops a
   model taken back. Checked for real with a small local model, first
   that `llama-server` survives losing its backend today, which the docs
   state and this plan has not tested.
3. **Updates** (`apps/desktop`, `apps/web`): finding, classifying and
   applying them, the bridge, the notification and dialog, and the option in
   the window and settings. Tests: each row of the table, a refused
   fast-forward, a failed build, the bridge refusing another origin.

Phases 1 and 3 reach the installed app only after a new `.deb` is built and
installed.

## Risks

- **A half-updated checkout.** Between the fast-forward and the restart the
  old process runs over new files, as after a `git pull` today. The build is
  the only slow step between them.
- **Database migrations** run when the new process starts, and cannot be
  undone by going back a commit. The same is true of a restart today.
- **Merged code runs on one click.** Updates come only from `origin`'s
  `main`, and only when the owner clicks.
- **The PR gate:** no finding is expected. Existing startup tests get a
  configuration that skips the window; none is removed or loosened.

## Docs that move with it

`docs/guides/desktop.md` (every phase), `testing.md`'s manual checks,
`llama-cpp.md` and `telemetry.md` (phase 2), `ui-standard.md` (phase 3),
`AGENTS.md`'s backend and desktop sections, `MAP.md`, the decisions log and
the roadmap.
