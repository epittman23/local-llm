# Features and the model harness

An overview of what a user can do in the app, how a chat message reaches
a model, and how the benchmark harness scores the assistant as deployed.
It is written from `main` at `3093ffb1` (2026-11-08). It summarises and
links; the details live in the guides it points to, and every page and URL
is listed in [README.md's Pages and URLs](../../README.md#pages-and-urls).

The diagrams are Mermaid. Each `.mmd` file beside this one is the canonical
source, and the fenced copy here is byte-identical to it, the same
arrangement as [ROADMAP.md](../ROADMAP.md) and `roadmap-timeline.mmd`. Edit
the `.mmd` file, then paste it here unchanged.

## Feature map

Canonical source: [`features-map.mmd`](features-map.mmd).

```mermaid
flowchart LR
  user(["Signed-in user"])
  admin(["Admin"])

  subgraph CHAT["Chat: / and /c/id and /folders/id"]
    direction TB
    chatPick["Model picker and @ mention: one Workspace model entry per task"]
    chatAttach["Attach files, knowledge bases, a URL or a YouTube video"]
    chatTools["Per-chat toggles: web search, image generation, code interpreter"]
    chatCanvas["Canvas: files and HTML the model provides are cards that open beside the chat"]
    chatOrg["Folders, pins, archive, temporary chat"]
    chatShare["Share links: read-only /s/share-id"]
  end

  subgraph WORK["Workspace: /workspace"]
    direction TB
    wsModels["Models: entry = base model + system prompt + params + tools + knowledge"]
    wsKnow["Knowledge: file trees on pgvector, hybrid search + reranker"]
    wsPrompts["Prompts: saved prompts with version history"]
    wsSkills["Skills: instructions a model can load"]
    wsTools["Tools: Python tool code (plugins on only)"]
  end

  subgraph PERSONAL["Productivity, each behind a feature flag"]
    direction TB
    notes["Notes /notes: TipTap editor, autosave"]
    cal["Calendar /calendar: month, week, day"]
    auto["Automations /automations: scheduled prompts and their runs"]
    chan["Channels /channels/id: live messages, threads, members"]
  end

  subgraph SETTINGS["Settings modal: ?settings=tab"]
    direction TB
    setUser["Personal: interface, audio, connections, personalization, data, account"]
  end

  subgraph ADMIN["Admin pages: /admin"]
    direction TB
    users["Users and groups, permissions"]
    setAdmin["Settings /admin/settings/tab: connections, models, documents, web, code execution, images, subagents"]
    evals["Evaluations: leaderboard and feedback"]
    funcs["Functions: filters and pipes (plugins on only)"]
    play["Playground: chat, completions, images"]
  end

  subgraph BENCH["Benchmarks: /benchmarks, admin + enable_benchmarks"]
    direction TB
    bOverview["Overview: what is running, leaders, recent"]
    bServe["Serve: start llama-server from a profile"]
    bLive["Live: GPU telemetry"]
    bTests["Tests: graded coding and math items, bare, or through the harness (API only)"]
    bCompare["Compare, Answers, Report"]
    bTune["Tune and Pre-screen: search serving flags"]
  end

  user --> CHAT
  user --> WORK
  user --> PERSONAL
  user --> SETTINGS
  admin --> ADMIN
  admin --> BENCH
  admin --> setAdmin

  wsModels -. "picked in" .-> chatPick
  wsKnow -. "attached with #" .-> chatAttach
  wsPrompts -. "inserted from the + menu" .-> chatPick
  wsSkills -. "picked with /" .-> chatPick
  wsSkills -. "set on an entry" .-> wsModels
  bServe -. "same OpenAI API on :8090" .-> setAdmin
  wsModels -. "harness_model" .-> bTests
```

### Chat

The page at `/` (a saved chat at `/c/<id>`, a new chat in a folder at
`/folders/<id>`).

- **Models.** The picker, or `@` in the input, chooses a Workspace model
  entry. Each entry wraps one connection model with its own system prompt
  and params; the entries in use are in
  [README.md's Model setup](../../README.md#model-setup). A model is
  local when its id, or its entry's base model, is a serving profile's
  alias; the list marks it `local: {profile, alias, served}`, served
  meaning the local connection lists it. Anyone but an admin is shown only
  the served local models (#1240). The picker lists Cloud and Local under
  their own headings when both are present. For an admin, a local model
  that is not served stays listed, dimmed, with "Not being served" under
  its name; choosing it opens a dialog that says what serving it would
  stop (the model being served and any reply it is writing, and any Tests
  run, Tune sweep or pre-screen) and offers Serve now, Open the Server page
  (`/benchmarks/serve?profile=<name>`) and Cancel. Serve now switches the
  server, waits for the model to load, refreshes the model list and changes
  the chat to it; closing the dialog meanwhile does not stop the load. `@`
  in the input offers only models that are served
  ([local-models-in-picker.md](../plans/local-models-in-picker.md)).
- **Context.** Upload files, attach a knowledge base with `#`, pick a
  skill for one message with `/`, insert a saved prompt from the `+`
  menu's Insert prompt, or open a chat with `?load-url=` or `?youtube=`.
- **Photos.** On a touch device the `+` menu has **Take photo**. The photo
  is attached as a JPEG of at most 2048 pixels on its longer side, or the
  size set under Image Compression. A HEIC image (an iPhone's own format)
  becomes a JPEG where the browser can read it, and is refused elsewhere.
  Other images go as they are unless Image Compression, or the server's
  limit, sets a size. A photo the browser cannot convert goes as it was
  taken. When no chosen model can read images, the image is
  refused and the message names models that can: those whose Vision
  capability is not switched off. Not yet checked on an iPhone.
- **Media from other sites.** An image, video, audio file, embedded page or
  diagram image from another site is not fetched until you press Load, here
  and in notes, shared chats and channels. The answer covers that exact
  address until the page is reloaded.
- **Tools.** Per-chat toggles for web search, image generation and the code
  interpreter, and the tools to offer. A saved chat keeps its own: a change
  is saved in the chat's record (`features`, `tool_ids`), so reopening the
  chat, after another chat, a reload or on another device, brings them back.
  A new chat, or one saved before 2026-12-10, starts from its model's
  defaults. With native function calling (the default) they are tools
  the model chooses to call; see
  [How a chat reaches a model](#how-a-chat-reaches-a-model).
- **Documents.** A file the model leaves in the sandbox's outputs, a page of
  HTML or SVG it writes (complete, or over 15 lines), a file you upload, and
  a long code block you open are cards in the reply. A file the model edits
  several times in one reply is one card, for its newest content (since
  2026-12-31; each edit added a card before); the canvas's file menu lists
  its earlier copies. A card opens the canvas
  beside the chat (a sheet below `md`), which previews the document, shows
  its source, copies or downloads it and, for HTML, runs it in a sandboxed
  frame that loads nothing from the network. The open document is in the
  URL (`?canvas=`), and Settings > Interface can stop the canvas opening by
  itself. A Markdown, text or code file (a sandbox output or an upload, up to
  256 KiB) can be edited there: Edit document, then Save document stores it
  as a new version of the file and keeps the original, with a "Version 2 of 2"
  menu to go back. The model sees an edit only
  when "Attach to next message" puts that version on the next message.
  Unsaved edits ask before anything leaves them. With two or more versions,
  a Changes view beside Preview and Source compares any two of them as a
  line diff (read-only, text only, within a size bound). A page of HTML the
  model wrote is edited with its preview beside the source (Update preview,
  or Ctrl or Cmd+Enter, runs the draft in the sandboxed frame; "Update as I
  type" is opt-in); an uploaded page is edited as source only, and a fenced
  `html` or `svg` block offers Try changes, a draft that is never saved. A CSV
  file is edited as a table (a field in every cell, rows and columns added and
  removed with named buttons, Edit as text for its source) when nothing in it
  would be cut: at most 500 rows and 50 columns, comma-separated; any other CSV
  is edited as text. Other fenced code blocks are not editable
  (docs/plans/canvas.md). A file the model wrote to its sandbox can be put
  back there from the canvas: Save to sandbox (the Copy menu, or the save's
  toast) writes the version shown over the sandbox file, owner only, and asks
  first when that file is not one the document held (the model's newer rewrite,
  say); the model sees it the next time it reads the file. A
  knowledge file a reply cites opens from the citation dialog's Open in canvas
  (`?canvas=file:<id>`): read-only, with the passages cited from it above its
  view, HTML as source only, and one Note when you can no longer read it.
- **The plan.** For work of three or more steps the model keeps a plan
  with the `create_tasks` and `update_task` tools (the Task list tools, on
  unless a model entry turns them off under Workspace > Models). It is
  stored on the chat and pinned above the message box as plain grey lines
  like a reply's steps (no box): a first line "Plan · 3 of 7 done", then
  each step with its state, the step in progress in the normal text colour
  and marked. The first line collapses it to one line naming the step in
  progress; that choice is kept per chat for the tab's session. It starts
  collapsed at phone width, and once every step is finished with no reply
  running, so a finished plan stays until the next one replaces it. With no
  reply running no step shows as in progress: one a Stop, a failure or a
  stopped sub-agent left so reads as to do (display only; the stored plan
  keeps it, so a reply that goes on shows it in progress again). The whole
  plan is also Activity's first section, which a chat
  without one does not have. In the reply the calls are one line
  each ("Made a plan of 7 steps", "Step 3 done"). A sub-agent keeps its own
  plan, with the same tools and note, in its own chat, never the parent's. The model is told when and how to plan by
  the tools' descriptions and a short system-message note sent only when
  the tools are offered (saved chats; not temporary chats or benchmark
  runs). docs/plans/chat-visibility.md, Phase 1.
- **Commands in a reply.** The sandbox's `bash` tool asks the model for a
  one-sentence description of each command, and the reply's step shows that
  sentence as its title ("Count the rows in the survey"), with the command
  itself inside the step. A call without one is titled by the command's
  first line, as code.
- **The sidebar.** New chat, then named rows for Search and the app's pages,
  then **More**, which holds the rest. **More > Customize sidebar** hides,
  shows and reorders the rows, by dragging or with buttons; the choice is
  saved with the account, so every device has it. Below them are Pinned,
  Folders and Recents (every other chat, newest first), each of which can be
  closed. Closed, the sidebar is a rail with the same rows as icons.
- **Organising.** Folders, pins, archive, temporary chats
  (`?temporary-chat=true`, nothing saved) and read-only share links at
  `/s/<share-id>`.
- **The message box.** One line: **+**, the text and Send. **+** holds the
  files, web pages, knowledge, notes, chats and saved prompts to add, the
  switches for web search, images and the code interpreter, and the tools. Its
  badge counts only what differs from what the chat started with: its model's
  defaults, or nothing on when it began with several models. Under
  the box are the context meter, the model (with Add another model and Make
  default in its list) and the reasoning effort. A new chat shows the box in
  the middle under a greeting, with the model's suggested prompts, if it has
  any, or else the ones in Admin > Settings > Models.
- **The chat on a phone.** The message box is one pill: **+**, the text and
  Send. **+** opens a sheet with Camera, Files, Web page and Library, the
  switches for web search, images and the code interpreter, the tools and the
  reasoning effort; its badge counts as the wide one does. The top bar
  holds the chat's title over its model (tap to change the model), the
  context circle and the chat's menu, where New chat and Activity are.
- **Reasoning effort.** The button after the model, under the message box (on a phone, a row behind **+**), sets how much the
  model thinks: Default, Off, or a level. It is the chat's own
  `reasoning_effort`, kept with the chat, and the same value as in
  Activity's Controls. Default leaves the chat without one, so your own
  default parameter in Settings applies, else the model's entry, else its
  server; the menu names the level when one of the first two sets it. For a local model the choices are what the served model
  supports, read from llama-server's `GET /props` (`GET
  /api/v1/models/model/reasoning`), so a model that only thinks or does not
  offers Default and Off, and one with no control shows no button. A cloud
  model is offered Off, Low, Medium and High, whether or not its provider
  honours them. With several models chosen, the menu holds the levels they
  share. A level the model does not offer (kept from another model,
  or your own default) stays visible, in the warning colour with an alert
  icon.
- **The context meter.** Under the message box, a ring and a percentage show how much
  context the reply's latest request used. 100% is where compaction starts
  summarizing earlier steps, which is always before the end of a known window,
  or the whole window when compaction is off (since 2026-12-31; it was a
  share of the window with a tick before). Before
  each request (the first and every one after tools or code) the reply
  sends its estimated size, and once the model server reports the measured
  size (llama-server's prompt plus cache, or a provider's `prompt_tokens`)
  that replaces it. The window is the served one (`GET /props`), else the
  model entry's Context window; with neither, the meter shows the tokens
  alone and no ring. On a phone it is a circle at the top right, with the
  percentage inside, beside the chat's menu. From 100% (from 90% with compaction off) it turns the warning colour and says
  so; at the window, the danger colour. Clicking it opens Activity
  at its Context section, which shows the numbers and the request's
  parts (system prompt, tool definitions, earlier messages, this reply's
  steps, the summary of earlier steps). The latest reading is
  stored on a reply that finishes, so a chat opened later shows it (a
  stopped, failed or paused reply keeps none); a sub-agent's chat
  shows its own.
- **Activity, the chat's side panel.** One button on the right of the chat header, on
  every chat, opens a side panel with everything about the chat as one
  scrolling summary: Plan, Agents, Files and Context, each left out when
  the chat is known to have nothing for it (Files stays on every saved chat
  where code can run), and a
  Controls row at the end (docs/plans/app-layout.md). Its badge counts the
  running sub-agents, and its name and tooltip then say so ("2 agents
  running"), else "Activity"; a dot on it says the chat's parameters differ
  from the defaults, and the Controls row says how many. It opens at the top.
  It shares the side panel with the canvas (CNV-2): opening a document closes
  it, and it closes on a chat switch. Controls is the chat's system prompt,
  files and parameters, with a way back to the summary; the Controls shortcut
  (Settings > Keyboard, unbound by default) opens Activity on Controls, or
  closes it when it is already there. On a phone it is a full-screen sheet.
- **Sub-agents.** Activity's Agents section lists
  the chat's sub-agents: the first four and every running one, and the rest
  on Show all. Each row is one
  sub-agent: its task, foreground or background, its state in words
  (running, done, failed, cancelled), when it started and for how long,
  its context meter (a glance; it opens nothing) and its last step. The list follows `chat:subagents` events and, while
  any runs, refreshes every 10 s (`GET /api/v1/chats/{id}/subagents`,
  owner only). A row opens the sub-agent's chat, which says whose
  sub-agent it is and links back, in a note just above its message box
  (above the plan). Its close button hides the note in that chat for the
  browser session (since 2026-12-14; before, it sat at the top of the
  chat and could not be closed). A running row has Stop, the same stop a
  chat's own reply has; a foreground delegation then returns to the
  parent as cancelled, and a background one posts its result as
  interrupted. Its own chat then ends as any stopped reply does: the
  Stopped marker with Regenerate, no error box (the "Sub-agent cancelled."
  error is written only when the stop came before its reply began).
  Stop on the parent's own reply ends that reply and starts nothing: a
  sub-agent result queued while it ran waits until the chat's next reply
  ends (your next message's) or until another of its sub-agents
  finishes. The parent's running sub-agents are not stopped with it; each
  stops from its own row.
- **Writing to a sub-agent.** While a sub-agent runs, its chat's message
  box sends to its inbox (`POST /api/v1/chats/{id}/subagent-messages`):
  it reads the message before its next request, as a message from you,
  and the message shows in its reply where it arrived. A message sent as
  it finishes is still answered: its reply goes on once more (unless
  that request fails, when the reply ends with the error). After it
  ends, its chat takes messages as any chat does, working in the parent
  chat's sandbox where its files are; the parent is not told about that
  later conversation.
- **The sandbox's files.** Activity's Files section, on every saved chat where
  the code interpreter or code execution is on, first offers Show files, since
  listing starts a stopped sandbox. Then it browses the chat's sandbox, its `/workspace` folder (a sub-agent's chat shows its parent's): one folder at a
  time, each opened on its first expand, with Refresh. A file opens read
  only in the canvas with Back to files; one over 10 MiB, a PDF, a link
  or a special file is offered as a download or not at all. Each file has
  Download and each folder, and the root, Download as zip. The app's own
  `/workspace/.lllm` folder (PDF previews, zip scratch) is not listed. A stopped
  sandbox is started for it; while a reply holds the sandbox the section says
  the agent is using the sandbox, with Try again. A chat that never had
  a sandbox shows an empty sandbox rather than starting one. Uploading, deleting and renaming
  are not built. (The chat calls this folder the sandbox, so "Workspace"
  means only the left sidebar's page; #1238.) The routes,
  scripts and caps are in sandbox.md, "Browsing the workspace".
- **Memory.** With memory on, saved memories are added to the system
  context. The background review that writes memories every tenth turn is
  configured but has not yet been seen working end to end
  ([assistant-tools.md](assistant-tools.md#memory-background-review)).

### Workspace (`/workspace`)

Each section needs its permission; an admin sees all of them.

| Section | What it holds |
|---|---|
| Models | Model entries: base model, system prompt, params, default tools, skills, knowledge, capabilities |
| Knowledge | Knowledge bases as file trees with uploads and folder sync, embedded with `BAAI/bge-m3` and searched hybrid (BM25 + vector) with a reranker ([assistant-tools.md](assistant-tools.md#knowledge-retrieval)) |
| Prompts | Saved prompts with version history, inserted from Insert prompt in the chat box's `+` menu |
| Skills | Instructions a model loads with `view_skill` when one fits the task: every enabled skill the user can read is offered unless its `SKILL.md` sets `disable-model-invocation: true`, plus the ones a model entry carries; `/` in the chat box picks one for a single message, in whole ([assistant-tools.md](assistant-tools.md#skills-view_skill)). A skill is a folder: `SKILL.md` plus other files (500 files, 10 MiB a file, 50 MiB a skill), listed in its editor and downloaded as a zip. Upload skill takes a `.zip`, a folder or a `.md` and asks Replace or Cancel for an id that exists |
| Tools | Python tool code; hidden when the backend has plugins off |

### Notes, calendar, automations, channels

Each is behind a feature flag (`enable_notes`, `enable_calendar`,
`enable_automations`, `enable_channels`) and, for a non-admin, a
permission.

| Page | What it does |
|---|---|
| `/notes` | A TipTap editor with autosave and a save status; math typeset with KaTeX and code highlighted, the Markdown kept as written; pinned notes lead the list and the sidebar; a new note left empty is dropped; a chat about a note sees the note |
| `/calendar` | Month, week and day views, events placed by their times; automation runs on the "Automations" calendar, one item per automation a day; event alerts come from the backend's scheduler |
| `/automations` | Prompts run on a schedule (an RRULE, spelled out, with its next runs), with each run listed, one at a time; a run can post into the same chat every time |
| `/channels`, `/channels/<id>` | Live messages, threads, reactions, pins and members; shown only while the server has more than one account |

The assistant can also reach these through its builtin tools (search
notes, create an automation, look up calendar events, and so on).

Notes and chat meet in three flows, all in the frontend over the existing
endpoints (#1135):

- **Ask in a new chat** (a note's menu, in the editor and on each list row)
  opens the new-chat page with `?note=<id>`, which attaches the note exactly as
  Attach notes does and then removes the parameter.
- **Save to note** (a reply's More actions menu) opens a dialog: a new note,
  titled after the chat and editable, or an existing note picked from a search.
  The reply's Markdown is written as it is, code blocks and math intact; an
  existing note gets it after a blank line, its HTML regenerated by
  `lib/editor/markdown.ts`. A toast says `Saved to "<title>"` with Open.
- **Explain in a new chat** (the editor's note menu, enabled while text is
  selected) opens a new chat with the note attached and the composer holding the
  selection quoted as Markdown (`> ` per line), a blank line and "Explain this."
  The quote travels in the navigation state, not the URL.

All three are hidden, or ignored in the URL's case, where notes are off.

### Settings

Personal settings are a modal, opened from any page with `?settings=<tab>`.
Personal tabs cover the interface, audio, notifications, connections,
integrations, personalization, data controls, archived chats and the
account. The server's settings, where the app is configured, are pages
under Admin, `/admin/settings/<tab>` (an admin also gets a "Server settings"
link in the modal, and old `?settings=admin:<tab>` links redirect there):
connections, models, documents (retrieval), web search, code execution,
images, audio, subagents and more; Analytics is its own Admin page,
`/admin/analytics`. The full tab list is in
[README.md](../../README.md#signed-in).

### Reply notifications

Settings > Notifications > **This device** turns on a notification for when
a reply finishes, fails, or stops to ask something (a question, or approval
for a tool), sent to that phone or browser with the app closed. An iPhone or
iPad needs iOS 16.4 or later and the app on its home screen (Settings >
General has the steps), and any browser needs an `https` address or
`localhost`. **Send a test** checks the whole way. Used on an
iPhone since 2026-12-30; setting one up is in [phone.md](phone.md).

- **What it says:** "Your reply is ready", "Your reply failed" or "Your
  reply needs an answer from you", never anything from the chat. It is
  encrypted to the device; the push service that carries it sees which
  device, when, how large, and this app's address (Web Push asks for a
  contact).
- **Who is told:** each device that is not showing the app. None are while
  the page that asked is on screen and was used in the last 3 minutes. Pages
  report this over the socket (`lib/push/presence.ts`,
  `utils/push_notifications.py`).
- **It ends** when the switch is turned off, the device is removed from
  another one, the person signs out there, their password changes or is
  reset (on every device, the one in hand included: turn it on again), or
  the push service no longer knows the device. A session that simply runs
  out does not end it.
- Temporary chats and sub-agents' own replies are never announced. With
  several models on one question, each reply is announced by itself.
- The server's signing key is `DATA_DIR/push/vapid.pem`, made on first use.
  Without it every device has to be turned on again.

Notification Targets, on the same tab, are webhooks and separate: they carry
the event's data, a finished reply's text included.

### Admin pages (`/admin`)

| Page | What it does |
|---|---|
| Users | Users and groups, their permissions, CSV import |
| Evaluations | The leaderboard built from chat ratings, and the feedback table with export |
| Functions | Filters and pipes that run inside the chat pipeline; plugins on only |
| Playground | Chat, text completion (`/openai/completions`, models on an OpenAI-compatible connection only) and image generation against any model, outside a saved chat; Images shows only while image generation is on |

### Benchmarks (`/benchmarks`)

Admin only, and only while `enable_benchmarks` is not `false`. It is where
local inference is evaluated; chat stays on OpenRouter until local
throughput is acceptable.

| Page | What it does |
|---|---|
| Overview | What is running, who leads each benchmark, and what ran lately; the section opens here |
| Serve | Starts `llama-server` from a serving profile on `:8090`, with GPU telemetry recording |
| Live | The run being recorded, refreshed every 5 s |
| Tests | Graded items from HumanEval+, MBPP+, DS-1000, MATH-500, MMLU statistics, DS-1000 SciPy/Sklearn and LiveCodeBench, sent bare or through the harness (below) |
| Compare, Answers, Report | Pass rate and passes per minute by configuration, the stored answers, and the statistical report |
| Tune, Pre-screen | Search serving flags: a served round-elimination sweep, and a llama-bench Optuna study |

Details: [benchmarks.md](benchmarks.md), [llama-cpp.md](llama-cpp.md),
[telemetry.md](telemetry.md).

### Desktop app

The Electron app loads the same pages from the server, so it has every
feature above and none of its own; it starts and stops the stack when
nothing is running. See [desktop.md](desktop.md).

## How a chat reaches a model

Canonical source: [`features-chat-pipeline.mmd`](features-chat-pipeline.mmd).

```mermaid
flowchart TB
  page["Browser or desktop app: chat page"]
  api["POST /api/chat/completions: main.py chat_completion"]
  entry["Workspace model entry: base model id, system prompt, params, tools, skills, knowledge"]

  subgraph PAYLOAD["utils/middleware.py process_chat_payload"]
    direction TB
    p1["Arena pick, params, system prompt, history compaction"]
    p2["Folder context, inlet filters (plugins)"]
    p3["Features: voice prompt, memory context, code interpreter prompt"]
    p4["Skills applied, mention tags stripped"]
    p5["Tools resolved: builtin + workspace tools + MCP + terminal"]
    p6["File and knowledge context (RAG) put into the messages"]
    p1 --> p2 --> p3 --> p4 --> p5 --> p6
  end

  gen["utils/chat.py generate_chat_completion"]

  subgraph CONN["OpenAI-compatible connection, set in Admin > Settings > Connections"]
    direction LR
    orr["OpenRouter: the default"]
    llama["llama-server on :8090: evaluation only"]
  end

  resp["process_chat_response: stream deltas to the page over the socket"]
  toolCall{"Structured tool call in the reply?"}

  subgraph TOOLS["Builtin tools, run on the server"]
    direction TB
    tCode["bash, view, write_file, str_replace: the chat's sandbox microVM"]
    tWeb["search_web, fetch_url: SearXNG"]
    tKnow["knowledge and chat-file search: pgvector + reranker"]
    tMem["memory, notes, chats, channels, calendar, automations"]
    tImg["generate_image, edit_image"]
  end

  done["Final message saved to the chat, citations and files attached"]

  page --> api
  entry --> api
  api --> PAYLOAD
  PAYLOAD --> gen
  gen --> CONN
  CONN --> resp
  resp --> toolCall
  toolCall -- "yes, up to the tool-round cap" --> TOOLS
  TOOLS -- "tool result appended, next round" --> gen
  toolCall -- "no" --> done
```

- **One path for every model.** A chat names a Workspace model entry; the
  backend merges the entry's system prompt and params into the request and
  sends it to whichever OpenAI-compatible connection serves the entry's
  base model. OpenRouter is that connection today. Pointing chat at local
  inference is a change to the connection's base URL and API key in Admin >
  Settings > Connections, nothing more.
- **Preparation** happens in `process_chat_payload`
  (`apps/server/local_llm/utils/middleware.py`): the system prompt, history
  compaction, inlet filters, memory context, skills, the tool list, and
  retrieved file and knowledge context.
- **Native function calling** is the default: web search, image generation,
  knowledge search and code execution are offered as builtin tools, and the
  model decides when to call them. The reply streams back to the page;
  each structured tool call runs on the server and its result goes back to
  the model for another round, up to `CHAT_RESPONSE_MAX_TOOL_CALL_ITERATIONS`
  (256 by default). Builtin tools are offered only to requests from the UI
  (they carry a socket session); a plain API caller gets only the tools it
  names.
- **A running reply survives leaving the chat.** While the model streams,
  the reply so far is kept in Redis (`save_response_stream`), and opening
  the chat again lays it over the stored one. That copy lapses after
  `REDIS_RESPONSE_STREAM_TTL` (an hour by default) unless it is renewed,
  which happens as the model writes and at each step below. Since
  2026-12-11 the reply's steps are also stored in the chat, still
  unfinished, before and after every round of tool calls (the calls of one
  round run one after another and are stored together when it ends) and
  every code block, without the tools' images, which the finished reply
  keeps. A reply that waits a long time on its tools, such as sub-agents,
  still shows its steps when opened again.
- **A long chat compacts its earlier messages.** With context compaction on
  (Admin > Settings > Tasks & prompts), a request past the threshold has the
  compaction model summarize the chat's older messages, and the summary is
  sent in their place. The cut is at a question of yours, keeping about the
  retention percentage of the messages, or fewer when those are past the
  threshold by themselves, such as one huge reply and the next question
  (since 2026-12-31; a chat that short was never compacted before). The size
  is the context meter's reading of the last reply plus an estimate of what
  came after it (since 2026-12-31; it was the reply's token usage, which for
  a reply that ran tools is the sum of all its requests). A reading counts
  only if its request started from the same summary as this one
  (`summary_at`). Otherwise the messages are estimated, without their
  thinking, plus the last reading's system prompt and tools. The summary is written from the replies'
  steps as well as their text, and the longest messages are cut to fit.
  Nothing is summarized when the part to summarize is under an eighth of the
  threshold. The new reply's status line says "Summarizing earlier
  messages". A failed summary leaves the chat as it was, and the next
  request past the threshold tries again.
- **`/compact` compacts the chat now** (since 2026-12-31), whatever its
  size. It is in the message box's `/` list, or is sent as the whole
  message. The last question and its answer stay; everything before them is
  summarized, and so are the answer's own tool steps when they hold over
  about 500 tokens (they stay on screen). The box says "Summarizing earlier
  messages…" meanwhile, and a message sent then, a regeneration,
  an edit or a deletion waits for the summary. The
  context meter then shows an estimate, until the next request is measured.
  It needs context compaction to be on, a saved chat and no reply running
  (`POST /api/v1/chats/{id}/compact`).
- **A summary is asked for without thinking** (since 2026-12-31), here and
  for a reply's steps. A thinking model could spend the whole answer on its
  thinking and write nothing, so nothing was compacted. The request sets
  `reasoning_effort` to `none`, or to the lowest level of a served model
  that has to think. If that is refused or gives no finished answer, the
  model is asked once more its usual way, with up to 16,384 tokens (a
  quarter of the window at most). Task model params set by the admin win
  over all of this. Thinking is never taken for a summary.
- **A long reply compacts its own steps** (since 2026-12-11; plan in
  docs/plans/in-reply-compaction.md). With context compaction on (Admin >
  Settings > Tasks & prompts), before each request that continues a reply after its
  tools or code, the backend sizes the request: the larger of an estimate
  (characters over four) and the tokens the provider reported for the last
  request. Past the threshold, it has the compaction model summarize the
  reply's older steps and sends that summary in their place, keeping the
  newest rounds (about the retention percentage, at least the latest
  round). It needs two finished rounds to summarize, or one beside an
  earlier summary, which the next summary takes in. The cut falls only
  where a round has ended, so a call is never parted from its result.
  Every step stays in the stored reply and on screen, with an "Earlier
  steps summarized" row at the cut that opens to show the summary; while
  it is written, the reply's status line says "Summarizing earlier steps".
  A summary that fails both times leaves the reply
  uncompacted, and the reply does not try again. Steps worth less than an
  eighth of the threshold are left until more pile up, so a request whose
  fixed part (system prompt, task, attached files, tool schemas) is near
  the threshold does not pay for a summary on every round. A sub-agent's
  reply compacts the same way, since it runs through the same loop. So
  does a reply resumed after an approval or an `ask_user` answer, or
  continued with Continue (since 2026-12-11, later): the stored steps are
  checked, and summarized if need be, before they go into the request
  that resumes it, and the summary is stored with the reply. A continued
  reply sends its stored steps once: before 2026-12-11 (later) they went
  out twice from its second round of tools on. A continued reply also
  drops the Stopped or cut-off marker it ended with, in the saved chat as
  well as on the page; before 2026-12-13 the saved chat kept it, so a
  reload showed it again on a reply that had since finished. The threshold, here and for a
  chat's history, is the configured one capped at the model's context
  window less the room kept for the answer (the chat's or the entry's
  `max_tokens`, else a quarter of the window, which also stands in for a
  `max_tokens` over half the window). The window is what the connection
  serves, read from llama-server's `GET /props` (cached for a minute; a
  connection that answers without one, like OpenRouter, is asked again
  after ten minutes, one that is down or loading after 15 s), else the
  entry's Context window, else none. Not compacted: a continued reply's
  first round of tools, between its resume and the next request (the
  resume itself is), and later rounds on the legacy code interpreter; a
  continued reply whose stored steps can no longer be told apart in its
  request, as when a filter changed the number of messages (it still
  sends them once); and the provider-held conversation of the
  stateful Responses API. A resumed or continued request runs the
  request filters once, after its stored output is in. A continued
  reply's stored size still counts toward compacting the chat's history,
  though its output joins the request after that.
- **A model that cannot take images gets a note instead** (since
  2026-12-12). When a request holds an image (one attached to a message,
  or one a tool returned, such as the `view` tool on a rendered page) and
  the model cannot take images, each image is replaced by a short note
  saying it was left out. The images a replay gathers from tool results
  into one user message become one note that tells the model to check
  those files another way. A model counts as unable when its entry has
  Vision turned off, or its llama-server was started without a multimodal
  projector (`/props` reports `modalities.vision: false`). Before, such a
  request was refused ("image input is not supported"), which ended the
  reply and every later request that sent the image again. Every chat and
  task request through an OpenAI-compatible connection is checked (chats,
  sub-agents, the task and summary models, the benchmark harness). Not
  checked: Ollama models, pipe models, and the direct routes
  `POST /openai/responses` and `POST /openai/completions`. The stored reply
  keeps its images.
- **Legacy function calling** (a per-model setting) instead runs web search
  and image generation up front, and lets a task model pick tool calls
  before the main request.
- **The code interpreter** runs in the chat's own sandbox microVM, which
  keeps `/workspace` between calls and holds the chat's uploaded files
  read-only. It is the only engine. [assistant-tools.md](assistant-tools.md)
  covers it briefly, with SearXNG and the retrieval models;
  [sandbox.md](sandbox.md) has the detail.

## The model harness

Canonical source: [`features-harness.mmd`](features-harness.mmd).

```mermaid
sequenceDiagram
  autonumber
  participant T as Tests run (API only)
  participant R as runner.py
  participant H as harness.py
  participant P as Chat pipeline
  participant G as upstream_trace guard
  participant L as llama-server :8090
  participant C as Code interpreter: sandbox
  participant DB as Postgres

  T->>R: tier run or one item, with harness_model
  alt no harness_model (bare mode)
    R->>L: item straight to /v1/chat/completions
    L-->>R: answer and llama.cpp timings
  else harness_model set
    R->>H: prepare(model entry, port)
    H->>C: sandbox manager ready and both image digests
    H-->>R: HarnessRefused if the entry is not served by this llama-server, streams off, legacy calling, max_completion_tokens, or the sandbox is not ready
    R->>H: ask(item prompt)
    H->>DB: empty the benchmark account, grant it the entry
    H->>P: process_chat_payload with the item's own temporary chat id and native calling
    P-->>H: a chat's tools, less the web and those that reach past the item
    H->>P: generate_chat_completion
    loop at most 8 tool rounds, driven by process_chat_response
      P->>G: upstream request
      G->>L: sent only if its host is 127.0.0.1 on the served port
      L-->>P: streamed reply, maybe a tool call
      P->>C: a code tool in the item's sandbox, or another tool in the app
      C-->>P: the tool's result
    end
    P-->>H: assistant message
    H->>C: release the item's ephemeral sandbox
    H->>DB: empty the benchmark account again
    H-->>R: text after the last code run, full output, harness_stats
    R->>R: spec read from the first upstream request, its sha is harness_sha
    R-->>T: run stops if the spec changes between items
  end
  R->>R: grade with the dataset's own tests
  R->>DB: benchmark_result and benchmark_answer, plus benchmark_harness for the sha
```

A Tests run measures either the bare model or the assistant as deployed.

- **Bare mode** (the default). Each item goes straight to `llama-server`'s
  `/v1/chat/completions`, optionally behind one of the system prompts in
  `benchmarks/data/prompts/`. It measures the model.
- **Harness mode.** With `harness_model` set to a Workspace model entry,
  `benchmarks/evaluation/harness.py` sends each item through the chat
  pipeline above: the entry's system prompt and params, native function
  calling, and the builtin tools, skills and sub-agents a chat offers, less the web,
  images and the tools that wait for a person or reach past the item. Each item gets
  its own `temporary:` chat id and an ephemeral sandbox released when the item
  ends, and runs as an account that owns nothing, emptied before and after it
  ([benchmarks guide](benchmarks.md#through-the-app-harness-mode)). It
  measures the assistant.

What keeps a harness result trustworthy:

- **It refuses before it starts** when the entry is not served by the
  `llama-server` being measured (with `target: cloud`, when it is), its base model is missing, it turns
  streaming off, uses legacy function calling or sets
  `max_completion_tokens`, or the sandbox is not ready: no manager, not
  ready, or an image with no known digest.
- **Every upstream request is checked** (`utils/upstream_trace.py`): one
  bound for anywhere but `127.0.0.1:<port>`, or the entry's own connection on
  a `cloud` target, is stopped before it is sent (a redirect is not followed),
  and nothing is recorded. A failure of a `cloud` target's provider stops the
  run and records nothing either.
- **The run is fingerprinted.** `harness_sha` is a sha of what every item
  shares, read back from the first request actually sent upstream (the
  entry, the system message, the tools, every param, the 8-round limit),
  plus the engine, the skills offered and both sandbox images' digests.
  It sits beside `system_sha` as a grouping key, and a run whose request
  changes between items stops. Like the system prompt, it is not part of
  `config_id`.
- **Only the final answer is graded**: the text after the last code run,
  graded by the dataset's own tests, as in bare mode. The whole output is
  kept in `benchmark_answer.output`, and `harness_stats` records the
  rounds, code runs and output tokens in place of llama.cpp's timings.

Where it stands:

- It is reachable through the API only (`POST /api/v1/benchmarks/tests/run`
  or `/item` with `harness_model`, and `target` for a cloud entry). The Tests
  page has no switch for it yet; the Run page of
  [the plan](../plans/benchmarks.md) (phase 11) will. Compare and Report show
  its results apart from bare ones, by entry, target and reasoning effort.
- It needs a model that makes structured tool calls. On 2026-10-24, on
  the Jupyter engine (since removed), `qwen25c` wrote its `execute_code`
  call as JSON text, so no code ran and a harness run on it measured the bare model plus the entry's
  prompt; `qwen38` made the structured call. `harness_stats.code_runs`
  tells the two apart.

The full rules and what each recorded field means are in
[benchmarks.md's harness section](benchmarks.md#through-the-app-harness-mode).
