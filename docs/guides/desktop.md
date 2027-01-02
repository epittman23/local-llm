# The desktop app

`apps/desktop` is a small Electron app. It shows local-llm in a window of its
own and, when the server is this machine, starts and stops the local stack
itself, so the app needs no terminal. It does **not** carry its own copy of
the frontend. Its window loads the backend's own address
(`http://127.0.0.1:4000` by default), which serves the last build of
`apps/web` at `/`. The desktop app and a browser therefore run the same pages
from the same origin, with the same features. A UI or backend change never
needs the desktop app rebuilt.

Built and used on Linux, packaged as a `.deb` for the owner's Ubuntu 26.04
machine (docs/decisions.md, 2026-12-09; an `.rpm` for Fedora until then).
Packages for other systems can be built too, but **only the `.deb` has been
installed and used**; see "Other packages" below.

## Installing it

```bash
cd apps/desktop
bun install
bun run package                     # writes release/local-llm-desktop_<version>_amd64.deb
sudo apt install ./release/local-llm-desktop_*.deb
```

The `.deb` needs nothing installed to build it: electron-builder brings its
own `fpm`, which assembles the package with `ar` (binutils, installed here with the
system) and `tar`. It installs
the app to `/opt/Local LLM`, links `/usr/bin/local-llm`, and adds an AppArmor
profile (`/etc/apparmor.d/local-llm`). Ubuntu needs that profile: since 24.04
it stops unprivileged programs from creating user namespaces
(`kernel.apparmor_restrict_unprivileged_userns = 1`), which Chromium's
sandbox needs, and the profile lets this one app do it. Its dependencies use
the pre-`t64` library names (`libgtk-3-0`, `libatspi2.0-0`), which
Ubuntu 26.04's renamed packages still provide. Installing a build of the same
version again needs `sudo apt install --reinstall ./release/...`. After
pulling changes to `apps/desktop`, build and install it again; changes to the
backend or `apps/web` need nothing.

It then appears in the app launcher as **Local LLM** (its `.desktop` entry). The package records the
checkout it was built from as the default repository folder
(`dist/build-info.json`). Build it from the checkout you use, or set the
folder in Settings.

### Other packages

None of these has been built, installed or run; they are electron-builder's
standard targets, configured in `electron-builder.yml`, so the first build of
each is its first test.

| Command | Writes | Builds on | Needs on the build machine |
|---|---|---|---|
| `bun run package:rpm` | `local-llm-desktop-<version>.x86_64.rpm` (Fedora, RHEL) | Linux | `rpmbuild` (`rpm` on Ubuntu, `rpm-build` on Fedora) and `libcrypt.so.1` for fpm's bundled Ruby (`libxcrypt-compat` on Fedora) |
| `bun run package:arch` | `local-llm-desktop-<version>.pacman` (Arch) | Linux | `bsdtar` (`libarchive-tools` on Ubuntu), which fpm calls for the package's file list (read in its code, not run) |
| `bun run package:win` | `Local LLM Setup <version>.exe`, an unsigned NSIS installer that asks whether to install for this user or all users and lets you choose the folder | Windows; from Linux it needs `wine` on `PATH`, which runs the built installer to write the uninstaller | nothing else on Windows |
| `bun run package:mac` | a `.dmg` and a `.zip`, unsigned (a copy downloaded to another Mac is likely blocked until allowed in Privacy & Security) | macOS only (a `.dmg` cannot be made on Linux) | unchecked |

**On Windows and macOS the app is a client only, at best.** Starting and
stopping the local stack is written for Linux: it runs `make backend` through
the login shell (`$SHELL`, else `/bin/bash`), stops it by process group, and
recognises a stack it started from `/proc/<pid>/stat`. None of that exists on
Windows, and macOS has no `/proc`. With File > Settings pointed at a server
on another machine the app only loads that server's pages, which is the part
expected to work there; nothing has checked it.

## Running it from the checkout

To run it from the checkout instead, while working on it, use `make desktop`.
Ctrl-C there closes the app, the same way as closing its window. Press it
**once**: Electron takes a first SIGINT as "quit" and dies of a second, which
leaves the stack finishing its stop with no app to see it through (the next
launch waits for it, forcing it once the stop budget runs out, and never
signals it again).

## What happens when it opens

**Start Options** opens first, and nothing starts until **Start** (or Enter):

- **Automatically Fetch Updates** looks for changes while the app runs and
  says so in the page (see "Updates"). Nothing is updated until you click.
- **Enable verbose boot** opens the progress dialog with its log showing,
  while starting and while stopping. The steps fold into the running one and
  a count of those done, so the log gets the room.
- **Don't ask again** starts straight away from the next launch on.

All are saved in `config.json` and can be changed in File > Settings, where
**Show start options when the app opens** brings the window back. Quit, or
closing the window, starts nothing, and leaves a stack that a crashed launch
left running as it is. It is skipped when the server is on
another machine, after **Restart now** in Settings, and by Retry. Choices
that cannot be saved still apply to that launch, and the first step says so.

Then a progress dialog lists each step as it runs, with its time, the latest line
of output (replaced by a hint when a step runs long), and **Show log** for
the whole log. If the start fails, the finished steps fold into one line, the
alert leads with the log's last error line in plain words, and Retry is the
primary button. The dialog has a fixed size, which tiling compositors such as
Hyprland and sway take as a cue to float it rather than tile it; its log
scrolls inside it, so nothing is drawn over the buttons. It uses the
interface standard's dark colours and its fonts, Atkinson Hyperlegible Next
and Mono, bundled under `static/fonts/` with their OFL licences. What it does depends on what is already
running:

| Found | It does | On close |
|---|---|---|
| Nothing on `:4000`: `/health` does not answer, a connection to the port is refused, and none of the Compose services runs | builds `apps/web` if any source is newer than `dist/`, then runs `make backend` | stops everything it started |
| Something holds `:4000` but `/health` does not answer (a terminal `make backend` starting, reloading or busy, or another program on the port), or the Compose services run with nothing on the port yet (a `make backend` still bringing them up or syncing, or services an earlier run left up) | starts nothing and says what it found: wait for it and Retry, or stop it first; for the services it names the `docker compose ... down` that stops them. It never runs a second `make backend` beside one, whose exit would take the services down under the first | nothing to stop |
| A backend already up (from a terminal) | connects to it: nothing is restarted or rebuilt | leaves it running |
| The stack it started before it crashed, for the same server address and checkout (`http://localhost` and `http://127.0.0.1` count as one address; `[::1]` and `https://` forms are never managed, so there is nothing to adopt) | adopts it (`owned.json`; the same `make`, by pid and start time) | stops it |
| That stack, started for another address or checkout, recorded by an earlier version of the app (which named neither), or found by a launch for a remote server | stops it first, as closing the app would, then goes on as if it had not been found; if the stop had to be forced and left containers or a `llama-server` running, it says so and waits for Retry | as the row that then applies |
| That stack, which it was stopping when it crashed or was killed (`owned.json` says `"stopping": true`, written just before the one SIGINT) | never adopts it or sends it SIGINT again, since a second one makes uvicorn skip the teardown that stops the served model: it waits for it to exit, forcing it once the stop budget runs out, then goes on as in the row above | as the row that then applies |
| `make frontend` on `:5174`, from the configured checkout | loads the hot-reloading dev server instead of the build, and skips the build; it asks the dev server at `/__lllm/dev-server` which `apps/web` it serves, so another project's server that took `:5174`, or another checkout's, is ignored | the dev server is left alone |
| A server address that isn't plain `http:` at `127.0.0.1` or `localhost` | connects only (after stopping an earlier stack, above) | nothing to stop |

`:5174` and `:4000` are different origins, so each keeps its own login.

A `/health` that does not answer in 1.5 s is not taken for nothing running
(#422). The app then connects to the port on `127.0.0.1` (only a refused
connection means nothing listens; the kernel accepts for a backend too busy
to answer, and during a `--reload` restart) and, if that is refused, asks
Compose for the services' running containers (`docker compose ps -q`, up to
5 s). Compose that cannot be asked does not stop a start; `make backend`
then says what is wrong with Docker. A `make backend` process is not looked
for directly, so one that has not started a container yet (still pulling
images on a first run or after an update) is not seen: the app starts its
own beside it, and whichever of the two exits first brings the services down, as
before. Wait for a terminal `make backend` to get past its image pulls
before opening the app.

The sources it compares with `dist/` are `apps/web`'s `src/` and `public/`
(every file and folder in them, so a renamed or deleted file counts),
`package.json`, `bun.lock`, `astro.config.mjs` and `tsconfig.json`.

The backend it starts runs `make backend LLLM_UVICORN_FLAGS='--timeout-graceful-shutdown 10'`
with `LLLM_STOP_JOBS_ON_SHUTDOWN=true`.
- **No `--reload` on the code:** backend code edits don't take effect while the
  app owns the stack, until you apply them as an update (below). Use a terminal `make backend` while working on the backend; the
  app then attaches to it.
- **A bounded shutdown:** without the timeout, uvicorn waits forever on an
  open stream, such as the Server page's log.
- **The backend stops its own jobs on exit:** a Tests job, a tune sweep, a
  retrieval job, a pre-screen and its Optuna dashboard, and then the served `llama-server`s
  (the chat model, and an embedding model when one is up).
  By default the served models and the dashboard outlive the backend
  (llama-cpp.md, Serving; benchmarks.md, The pre-screen). They are stopped under the same
  `==> Stopping benchmark jobs` step.

It runs `make` through your login shell (`$SHELL -lc`), so `uv`, `bun`, `node`
and `docker` are found as in a terminal. An app started from the launcher
otherwise has a minimal PATH. The requirements are the same as for
`make backend` (README, "Running it").

## Updates

With **Automatically Fetch Updates** on, the app looks for changes to the
stack it started: every 30 s in the checkout, and every 5 minutes on GitHub
(`git fetch` of `main`, which never prompts). When something that runs has
changed, a small **Update available** appears at the top right of the page.
Clicking it updates. If that would stop or lose something, a dialog lists it
first, with **Cancel** and **Update Anyway**. Dismissing the notice hides it
until something newer changes. The app never updates by itself.

There is no notice for a terminal's backend, a remote server or dev-server
mode, and none for a stack that was started with the option off: turn it on,
then restart the app. An installed app from before this feature has no
notice either.

What an update does depends on the files that changed (`RULES` in
`src/updates.ts`):

| Changed | What happens | Asks first |
|---|---|---|
| `apps/web`'s sources | builds the interface, then the page reloads | no |
| `apps/server/local_llm`, or `apps/web/public/static` and `icon-512.png` (which the backend copies at start) | replaces the backend process, building first if the interface changed; the served model keeps running | if a chat reply, a benchmark job, an upload or a Playground reply is running |
| `benchmarks/serving/` | the same, and the served model stops, since its results could change | also if a model is served |
| the Makefile, `pyproject.toml`, `uv.lock`, and what `make backend` reads in `infra/` (the Compose file, `searxng/`, `sandbox/mirror/`) | stops everything and starts the app again | if anything is running, the model included, or a window holds unsaved work |
| `apps/desktop` | nothing here can apply it: rebuild and reinstall the app | no |
| anything else (docs, tests, scripts) | no notice | no |

What is running comes from `GET /api/running`, which only an admin may read.
When the server does not say, the dialog says so instead of assuming that
nothing is. Replies, Tests runs, Tune sweeps (which can be resumed),
pre-screens, retrieval jobs and running chat sandboxes always stop with the backend process.
So does the Optuna dashboard, which the dialog does not name: it only shows
stored results, and Benchmarks > Pre-screen starts it again. A served embedding model
(since 2027-01-01) is kept or stopped with the chat model, and the dialog does not name it either.

- **Unsaved work survives an update.** The page that asked reloads itself only
  when it holds nothing a reload would lose: no unsaved edits, no temporary
  chat, no message being edited, no unsent attachments. Otherwise it stays as
  it is, on the new backend, with a **Reload** button that asks. Until then, parts of that page
  it had not opened yet (a settings tab, a diagram) may not load. A full
  restart does close the windows, so its dialog names unsaved work first; it
  does not name what the Playground's boxes hold, which is lost.
- **The page can be used while the interface is built.** When the backend is
  to be replaced after a build, the page asks once more what is running, and
  the dialog comes back only if more would stop than you agreed to.

- **What counts as changed** is content, not commits: the watched files are
  compared with how they were when the stack started, or was last updated.
  Committing an edit that already runs is not an update, and a manual
  `git pull` is one. A local edit is offered once it has not changed between
  two looks. The comparison writes only to the app's own folder.
- **GitHub's changes** come in only as a fast-forward of a checkout on
  `main`. On another branch, or with commits GitHub does not have, the notice
  says why it cannot. Git refuses when a file you edited would be
  overwritten, and the notice names it. The app never stashes, resets or
  switches branches.
- **More changed than was offered?** If the files changed after the click so
  that the update would take more than the notice said, it stops and offers
  again.
- **A build that fails** changes nothing in use: it goes to a folder under
  `node_modules/.cache` and replaces `dist/` only when it succeeds.
- **A backend that does not come back** (new code that fails to import) is
  noticed within seconds. The notice then has **Open log** and **Restart
  local-llm**. Fix the code first, or the restart stops at the same error.
  Closing the app instead offers to stop the model that was served, and so
  does closing it after such a restart has failed (`llama.json` names it until
  then).
- **Closing during an update** waits up to 60 s for the backend to be
  replaced, so that the one SIGINT reaches a process that can still stop the
  model.
- **Other app windows** say "local-llm was updated" and have **Reload**.
- **A backend that is not replaced** (too busy to answer, or it did not react
  within 45 s) goes on as it was, with the interface it had, and the notice offers
  **Try again**.
- **`infra/.env`** is not in git, so a change to it is never offered. Restart
  the app for it.

How the process is replaced: with the option on, uvicorn runs with
`--reload --reload-dir ~/.config/Local LLM/reload`, a folder that holds one
file the app rewrites. The Makefile and the services are not involved. A
marker written just before (`LLLM_REFRESH_MARKER`) tells the old process to
leave the served model, which the new one takes back
(`apps/server/local_llm/utils/refresh.py`; llama-cpp.md, Serving). uvicorn's
reloader outlives a backend that fails to start, so the app watches `/proc`
for that, at the first start too.

## What happens when it closes

If it started the stack, the dialog shows the shutdown:
1. **The app window is destroyed.** Hiding it would keep its streams open.
   First it loads a blank page, so the page's `pagehide` sends any edit
   still in its autosave pause; it waits up to 2 s for that, then destroys
   the window whether or not the page has finished.
2. **One SIGINT goes to `make`'s process group,** exactly as Ctrl-C would.
   Never a second one: uvicorn takes a second SIGINT as "force exit" and skips
   the teardown that stops the served model.
3. **uvicorn finishes open requests** (cancelled after 10 s), then stops any
   chat reply still being written, saving what arrived (up to 10 s more), then
   benchmark jobs and the served model.
4. **The Makefile's trap brings the Compose services down** (Postgres,
   Redis, SearXNG and the sandbox mirror). It brings down only what its own run
   started: any already running when `make backend` began are left up. The
   app starts its stack only with none running, so this is all of them.

The app waits until the whole group has exited, with a budget of 90 s. Past
that, it kills the group, marks the steps it never reached as "not reached"
and runs `docker compose down` itself. Either way it then asks Compose
(`docker compose ps -a`, up to 15 s more) whether any of the services' containers
are left. If some are, or Compose cannot be asked, the step fails and the
dialog stays open with the log and Quit, since `docker compose down` did not
work or could not be confirmed. Otherwise, past the budget, it offers to stop
the `llama-server` this stack served, if it is still running. That server runs
in its own session, outside the group, so it is offered rather than killed
unasked: the dialog says "A llama-server is still running and holding GPU
memory. Stop it?", and "Stop it" stops it and quits, while "Leave it running",
closing the dialog or quitting leaves it running and quits. While the stack runs, the app
asks the backend's `/check` (as the admin signed in in its window, every 10 s
and once more just before the stop) for the served model's port, and records
the process listening there, by pid and start time, in `owned.json`. Only
that process is ever offered or signalled, and only while it is still the same
one (a reused pid is not); any other `llama-server` you run is left alone. A served embedding model is not
offered either; it uses no GPU memory, and the next start takes it back.
With none recorded (no admin signed in, nothing served, or another process
also listening on that port), nothing is offered. The sign-in cookie is looked
up for the page actually loaded, so dev-server mode (`localhost:5174`) works too.

A Cancel in the startup dialog (or closing it) runs the same stop. Once a stop
has begun, the app window does not open, even if the backend answers just
then, so nothing can start a second stop.

The steps follow the `==> ` marker lines that the Makefile and the backend's
shutdown hook print. Those lines are an interface: change their text only
together with `src/progress.ts`.

## Settings, and moving to the remote server

**File > Settings…** (Ctrl+,) has two fields and three start options:
- **Server URL.** At `http://127.0.0.1` or `http://localhost` (plain
  `http:`, any port), the app manages the local stack, because that is what
  `make backend` serves. At any other address, it only connects and never
  runs `make backend`: that includes `http://[::1]` and `https://` at
  `127.0.0.1`, `localhost` or `[::1]`. Such an address is for a server you
  started yourself. A managed start fails with a message after 5 minutes
  without progress (the backend log not growing), rather than waiting forever;
  attaching to a running backend waits 5 minutes in all for `/ready`.
- **Repository folder.** The checkout whose `make backend` it runs.
- **Automatically Fetch Updates**, **Enable verbose boot** and **Show start
  options when the app opens** (see "What happens when it opens"). They apply
  from the next start.

Opened from the menu once the app is running, its **Back** reads
**Close**. **Help > About local-llm** shows the app's version, the commit it
was built from (recorded by `scripts/build-info.mjs`), its Electron version
and the server URL in use. Reload and the developer tools are under
**View > Developer**.

Moving to the dedicated server means setting the server URL to its
`https://` address and restarting the app. Nothing else changes. Use a real
certificate (Tailscale serve, Caddy); a self-signed one is not handled.
`--server-url=<url>` or `LLLM_SERVER_URL` override the setting for one launch
without saving it. Settings says when one is in use. Saving there replaces it
for the rest of that launch, so Retry starts with what was saved, and
**Restart now** starts the next launch without it.

A save that cannot be written says why in the dialog. When the server URL in
`config.json` is not an `http://` or `https://` address, the app uses the
local default and says so in the startup dialog's first step and in
Settings. Saving the window's size or the settings rewrites only those
fields, so a hand edit stays in the file to be fixed. A `config.json` that is
not a JSON object at all is left alone too: the defaults are used, and the
window's size is not saved until Settings saves over it.

## Files

Everything lives in `~/.config/Local LLM/`, the same for the packaged app and
`make desktop`:
- `config.json`: the settings and the window's size, saved on every way of
  quitting;
- `owned.json`: the process group of the stack it started, and the server
  address and checkout it was started for, while it runs; `"stopping": true`
  from just before its one SIGINT, until it is gone; `llama`, the pid and start
  time of the `llama-server` the stack served (#434); `baseline`, what the stack
  runs, for finding updates after a crash. While a launch stops a
  stack an earlier launch started, it names that earlier stack. It is written
  to `owned.json.tmp` and renamed into place, so it is never left half
  written;
- `logs/backend.log`: the build and `make backend` output of the stack it
  started (the previous run's is `backend.log.1`);
- `updates/`, `reload/` and `refresh`: the snapshots, the reload trigger and the
  marker described under "Updates".

The rest of the directory is the window's browser profile, including local
storage with the login.

## Security model, and adding native features

- **The windows:**
  - the app window runs sandboxed, with context isolation and no Node;
  - navigation off the server's origin goes to the system browser;
  - a sub-frame showing `about:srcdoc` or `about:blank` (a sandbox output's
    HTML frame, the canvas's preview of a fenced block) may navigate only to another of
    those, unless the app's own page starts the navigation, as an iframe's
    `src` does, and a navigation the handler cannot check is refused
    (`will-frame-navigate`). This stops model-written script sending what it
    holds to a URL by navigating its frame. It does not stop WebRTC: a
    script in an HTML output can still reach the network through a STUN or
    TURN host it names, which neither this rule nor the frame's
    content-security policy covers, and so leak what the model wrote, what
    the user types into the output, and the user's IP. The owner accepted
    this (docs/guides/sandbox.md, "Outputs"). A link clicked in the canvas's
    preview goes nowhere in the desktop app;
  - only the server's origin gets the permissions the app uses
    (notifications, clipboard, microphone, fullscreen). The rules are in
    `src/policy.ts`.
- **Fuses:** the packaged app's Electron fuses turn off `ELECTRON_RUN_AS_NODE`,
  `NODE_OPTIONS` and the inspector.
- **The two bridges:**
  - the dialog's bridge (`src/status-preload.ts`) exists only in its own
    window, and its handlers refuse any sender but the bundled page;
  - the app window's bridge (`src/preload.ts`) exposes
    `window.lllmDesktop = { platform, version, updates }`: where the frontend
    runs, and the update on offer. `updates` can read its state, apply it,
    dismiss it and open the log. Apply and dismiss take only the number of
    the offer the page was shown, so a page can name no path, command or
    commit, and at most applies what is already in the checkout or on
    GitHub's `main`. The handlers refuse anything but the top frame of the
    configured server's page, over `https:` or loopback (`isAppPage` in
    `src/policy.ts`).
- **Adding a native feature** (a local coding-agent tool, say) goes through
  `src/preload.ts` and an `ipcMain` handler, and the handler **must**:
  - check `event.senderFrame.origin` against the configured server, as the
    dialog's handlers check their sender;
  - refuse unless that origin is `https:` or loopback.

  Otherwise any page the window shows, or anyone able to tamper with plain
  HTTP on the way, could run things on this machine.

OAuth sign-in is unused (no provider is configured). If it is ever turned on,
its provider's origin must be allowed to navigate in-app (`src/policy.ts`), or
sign-in would break in the desktop app only.

## Testing

`make test-desktop` (CI's "Desktop" job) runs the type check, the unit tests
and an unpacked package. The unit tests cover:
- `src/config.ts`, `src/policy.ts` and `src/stack.ts`'s decisions and stop
  sequence;
- `src/updates.ts`, against real git repositories: what each kind of change
  takes, a refused fast-forward, a failed build and a backend that does not
  come back;
- `static/status.js`, the dialog's page script, against a stand-in DOM
  (`src/status-page.test.ts`);
- `src/progress.ts`, replayed against logs from real runs in
  `test/fixtures/`;
- `src/main.ts`'s start and stop: a Cancel during startup, a quit while the
  window loads, Retry during a stop, the "Leave it running" offer, services left
  after a stop, a stack an earlier launch left running or was stopping, and
  a login shell that cannot be spawned, the Start Options window (shown,
  skipped, closed, and choices that cannot be saved), the sub-frame navigation
  handler's wiring, and Help > About and the menu layout, run against a
  fake Electron in
  `src/main.stop.test.ts`.

Launching, closing and attaching the real stack are checked by hand: see
[testing.md](testing.md#desktop-appsdesktop).
