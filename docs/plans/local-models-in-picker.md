# Local models in the chat's model picker

Status: built (#1240): phase 1 in #1287, phase 2 in its PR; approved by the owner on 2026-12-19.
Two phases, one PR each, after this plan's own docs PR.

## What the owner asked for

On 2026-12-18 the owner asked for every local model to be listed in the
chat's model picker, not only the one being served:

- the models that are not being served are dimmed;
- choosing one opens a small dialog: "This model is not being served. Serve
  it now?", with **Serve now**, **Open the Server page** and **Cancel**.

## What exists today

- **The picker** (`apps/web/src/routes/chat/ModelSelector.tsx`) lists the
  backend's merged model list (`GET /api/models`, built by
  `utils/models.py` `get_all_models`): every connection's `/models`, plus
  Workspace model entries.
- **One model is served at a time.** `llama-server` on port 8090 holds one
  model and its `/v1/models` lists only that one, under the profile's
  `alias` (`--alias`, passed by `benchmarks/serving/launcher.py`).
- **The other local models** exist only as serving profiles: versioned rows
  in Postgres (`benchmark_profile`, `benchmark_profile_version`), resolved by
  `benchmarks/serving/profiles.py`, each with an `alias`. Today these are
  `qwen38`, `qwen36`, `qwen25c`, `qwen3c`, `qwen4` and `ling3`. The picker
  never reads them.
- **A Workspace entry on a model that is not served still shows.**
  `_preset_model` in `utils/models.py` appends every active entry whose
  `base_model_id` is not in the list, whether or not its base model is
  there. An entry on a local alias that is not served therefore shows for
  everyone, as a plain model, and a chat with it fails.
- **Serving** (`routers/benchmarks/serve.py`, admin only):
  - `POST /serve/start` refuses (409) while a server is running, while a
    recorded run is active in another process, while a pre-screen runs,
    and when something it did not start answers on the port.
  - `POST /serve/stop` stops the server it started.
  - `GET /serve/check` returns the port, the served model and the profile.
    It reads the model from `/v1/models` and falls back to the alias when
    that fails, so it cannot tell a model that is still loading from one
    that is ready.
- **Jobs on the served model.** A Tests job (`routers/benchmarks/tests.py`,
  `/status`, `/cancel`) runs against whatever is served. A Tune sweep
  (`routers/benchmarks/tune.py`, `/status`, `/stop`) starts its own
  candidate servers on the port. A pre-screen
  (`routers/benchmarks/prescreen.py`) runs `llama-bench` on the GPU.
- **The Serve page** (`/benchmarks/serve`) already takes `?profile=` to fill
  its form without starting anything (README, "Pages and URLs").

## Decisions (owner, 2026-12-18, recorded on #1240)

1. **Which models:** only local models that have a Workspace model entry are
   listed, so a chat on them uses the owner's system prompt and settings, as
   the cloud entries do.
2. **Who sees them:** admins only. Everyone else sees only what is being
   served.
3. **After Serve now:** the chat switches to the new model on its own once
   it has loaded.
4. **During a Tests or Tune run:** Serve now warns that the run will stop,
   and stops it if the owner confirms.
5. **Grouping:** OpenRouter models stay in the picker, in one list under
   **Cloud** and **Local** headings.
6. **During a pre-screen** (owner, 2026-12-19): as with Tests and Tune,
   Serve now warns that the pre-screen will stop, and stops it if the owner
   confirms.

Decided while planning (from the code and the standard, not asked):

- **What makes a model local:** a model whose id, or whose Workspace entry's
  `base_model_id`, equals a serving profile's current `alias`. That needs no
  connection URLs, and it holds when the local connection points somewhere
  else later.
- **What makes it served:** its alias is in the merged list, which means
  the local connection listed it.
- **Everything else is Cloud.**
- **The served model's bare alias** (a base model with no entry) keeps
  showing as it does today, under Local.
- **Switching is one server action.** It stops the current server and the
  jobs the owner confirmed, then starts the new profile. The frontend
  therefore never holds a half-done switch between two requests.
- **"Open the Server page"** opens `/benchmarks/serve?profile=<name>`, which
  fills the form and starts nothing. If the top-level `/server` page of
  [benchmark-chat-mode.md](benchmark-chat-mode.md) (Phase 4) lands first,
  it points there instead.

## Design

### Backend (Phase 1)

- **Annotate local models.** In the `/api/models` route (which also
  answers `/api/v1/models`), before access filtering, every model whose id
  or `base_model_id` matches a profile alias gets `local: {profile, alias,
  served}`. The aliases come from one query of the profiles' current
  versions on each request (a database error leaves the list unmarked). If
  two profiles share an alias, the default profile wins, else the first
  created. `get_all_models` is not changed: it publishes one list for
  every user to `app.state.MODELS`, from which chat requests resolve their
  model, so nothing per user may happen there.
- **Hide what others cannot serve.** In the same route, after
  `get_filtered_models`, a user who is not an admin loses every local model
  with `served: false` (decision 2). This also fixes the failing entry
  described above. It is a display filter, not access control: a chat
  request naming such a model still fails as it does today. Admins keep
  the model, annotated.
- **Readiness.** `GET /serve/check` gains `ready`, from `llama-server`'s
  `/health`: 503 while the model loads, 200 once it answers. The frontend
  polls this after a switch.
- **What a switch would stop.** A new `GET /serve/switch` takes `?profile=`
  and starts nothing. It returns:
  - `current`: the profile and model now served, or null;
  - `jobs`: the running jobs a switch would stop, any of `tests`, `tune`
    and `prescreen`;
  - `blocked`: a reason when a switch cannot happen at all, else null. It
    is only worked out when neither this backend's server nor a job of its
    own is running, since each of those holds the port or an open run row
    itself. Two cases block it then: something answers on the port, or a
    run row is still open (a server recorded by another process).
- **The switch.** A new `POST /serve/switch` takes `{profile,
  stop_jobs}`, where `stop_jobs` lists the jobs the owner confirmed (the
  ones the dialog named, from `GET /serve/switch`). Under the start lock it:
  1. refuses with 409 when a job is running that `stop_jobs` does not name,
     its detail naming them in words, so a job that started after the
     dialog asked is never stopped unconfirmed;
  2. otherwise stops them and waits for each, through the awaitable
     helpers the backend's shutdown already uses, each bounded by a
     timeout: `tests.shutdown()` for a Tests job, `tune.shutdown()` for a
     Tune sweep (closed as resumable, its candidate server stopped) and
     `prescreen.stop_sweep()` for a pre-screen. The routes `/tests/cancel`
     and `/tune/stop` return before the job has ended, so they are not used;
  3. stops the current server, if any. `ServeProcess.stop()` returns only
     after the recorder has exited, which closes the server's run row;
  4. checks again that no job has started meanwhile (Tune and Tests take no
     lock shared with Serve), and refuses with 409 if one has;
  5. starts the profile through the same path as `/serve/start`, with no
     overrides, so its 409s (an open run row, something on the port) still
     apply and are reported as they are.

  It returns as soon as `llama-server` has been spawned; loading is
  followed through `/serve/check`.
- **Admin only**, like every serving route.
- **Not touched:** the launcher's flags and the `config_id` fingerprint.
  The switch starts a profile exactly as Start does with an empty form.

### Frontend (Phase 2)

- **The picker** groups its list under **Cloud** and **Local** headings
  (decision 5). It shows no heading when only one group has models.
- **A local model that is not served** is listed in the Local group with
  its row dimmed. The words "Not being served" sit beside its name, so the
  dimming is never the only sign (COL-2, WRD rules). It stays selectable,
  because selecting it is how the dialog opens.
- **The dialog** (OVL-2, shared `Dialog`):
  - Title: "This model is not being served. Serve it now?"
  - The body names the model that would stop ("Serving <new> stops <current>
    and any reply it is writing."), or says nothing is being served.
  - When `jobs` is not empty, the body also names each run that will stop:
    "The Tests run on <current> will stop.", "The Tune sweep will stop; it
    can be resumed.", "The pre-screen will stop."
  - Buttons: **Serve now** (primary), **Open the Server page** (a link) and
    **Cancel**.
  - A blocked switch shows its reason in place of Serve now, and keeps Open
    the Server page.
- **Loading.** After Serve now the dialog stays open, with a spinner and
  the words "Loading <model>. A large model can take a few minutes."
  Meanwhile it polls `/serve/check` until `ready`. Then it fetches the
  model list again with `GET /api/models?refresh=true`, which also clears
  the connections' cached model lists, and updates the picker's queries
  (`['models']` and `['models-all']`) with it. It picks the entry for this
  chat (decision 3), says so in a toast, and closes.
  - **Loaded but not listed:** if the model is ready but the refreshed list
    still marks it not served (the local connection is off or points
    elsewhere), the dialog says so and names Admin > Settings > Connections,
    instead of switching.
  - **Closing the dialog while it loads** does not stop the load; the chat
    still switches when it finishes.
  - **A failed start or a load that ends without the model** shows the
    error in the dialog, with the details behind Details (FBK-4) and Try
    again.
- **The picker's states** (STA-1): its loading, empty and failed states
  stay as they are; a list with only unserved local models (an admin with
  no cloud connection and nothing served) shows them, dimmed, under Local.
- **The dialog's rules:** OVL-2 for its layout, NAV-4 for returning focus
  to the picker when it closes, ACT-4 for any icon button.
- **The standard.** A selectable but unavailable row is a pattern the
  standard does not have yet. It is added to ui-standard.md, to
  `standard.css` if it needs a token, and to `/ui`, in the same change.

## Phases

### Phase 1: the backend (#1271)

- **Build:** the annotation and filtering in the `/api/models` route
  (`main.py`), with their helpers in a new `utils/local_models.py`, the
  profile alias lookup, `ready` on `/serve/check`, and `GET` and `POST
  /serve/switch`.
- **Tests** (pytest):
  - local and served flags for an entry, a bare alias and a cloud model;
  - a non-admin loses unserved local models and keeps the served one;
  - `/serve/check` reports `ready` from `/health` while loading and once
    loaded;
  - the route marks models for an admin and drops unserved local models
    for a member, while `get_all_models`' shared list keeps them;
  - the switch refuses with `jobs` while a Tests job, a sweep or a
    pre-screen runs that `stop_jobs` does not name, and with them named
    stops each, then the server, then starts the profile;
  - a job started during the switch is refused, not raced;
  - `blocked` is null while this backend's own server is running, and set
    for a foreign server on the port or an open run row with no server of
    ours;
  - every new route refuses a user who is not an admin.
- **Docs:** AGENTS.md "Local inference" (the switch), llama-cpp.md
  (serving), features.md (the model list), and a decisions entry.
- **Reviewer:** on Opus, since this touches permissions and serving.

### Phase 2: the picker and the dialog (#1272)

- **Build:** the Cloud and Local groups, the dimmed rows, the dialog, the
  loading state and the automatic switch.
- **Tests:**
  - Vitest for the grouping, the dimmed row's words and the dialog's
    states;
  - Playwright for serving a model from the picker, with the backend
    mocked: the dialog, the warning when a Tests run is active, loading,
    the switch, and a failed load;
  - a non-admin sees no unserved local model.
- **Docs:** features.md, ui-standard.md and `/ui` for the new row pattern,
  and README "Pages and URLs" only if a URL changes.
- **Screenshots:** dark first, at 1440×810 and 390×693.

## Risks

- **A switch stops a chat mid-reply.** The dialog says so before Serve now.
  A reply cut off this way ends the same way it does when Stop is pressed
  on the Serve page today.
- **A long load.** The large MoE profiles take minutes on the laptop. The
  dialog can be closed while loading, and the Serve page's log still shows
  progress.
- **The real stack.** Serving loads a model on the owner's GPU. Playwright
  mocks the backend, so a real switch is checked on the owner's machine
  (workflow, section E). That check is recorded in Phase 2's PR body, or
  stated as not run.
- **Alias collisions.** A cloud model whose id equals a profile alias would
  be treated as local. No current alias looks like an OpenRouter id
  (`vendor/model`), and the annotation only matches exact ids.

## Docs that move with it

- `docs/decisions.md`: an entry for this plan, and one per phase.
- `docs/roadmap-timeline.mmd` and the copy in `docs/ROADMAP.md`.
- AGENTS.md "Local inference", llama-cpp.md and features.md in Phase 1.
- ui-standard.md and `/ui` in Phase 2.
