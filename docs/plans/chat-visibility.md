# Chat visibility: the plan, context use, sub-agents and the workspace's files

> **Status: all four phases built: 1 (the plan), 2 (the context meter),
> 3 (the Agents tab) and 4 (the Files tab).** All
> decisions below were settled by the owner on 2026-12-12; none is open. Four phases, one pull request each, run
> unattended in the order given. The reference throughout is Claude Code's
> desktop app (its task list under the latest message, its context meter,
> its linked sessions, its side panes), used where it fits this app.

## What the owner asked for

On 2026-12-12 a `qwen4` chat ran for over an hour with six sub-agents. The
chat showed almost none of what was going on. The owner asked to see:

1. **The context window use of each agent**, the main reply and every
   sub-agent.
2. **The files in the sandbox VM**: a file tree, with viewing and
   downloading.
3. **How many sub-agents are running**, with a way to open each one's chat
   and talk to it directly when needed.
4. **A plan the model makes and follows**, with its steps shown at the
   bottom of the chat so progress can be tracked.

## What exists today

| Part | Where | Today |
|---|---|---|
| Task-list tools | `tools/builtin.py` `create_tasks`, `update_task`; `utils/tools.py` (category `tasks`, on unless a model's `builtinTools` turns it off) | The model can make and update a checklist. It is stored in `chat.tasks` (migration `a3dd5bedd151`) and sent as a `chat:message:tasks` event. **No frontend code handles that event or reads `chat.tasks`**, so the list is invisible. `qwen4` called `create_tasks` in the 2026-12-12 run. |
| Context sizes | `utils/context_compaction.py`: `context_window()` (llama-server's `GET /props`, else the entry's Context window), `steps_compaction_threshold()`, `estimate_request_tokens()`; `_StreamingReply.last_request_tokens` | The backend knows the window, the compaction threshold and each request's size, and llama-server reports each request's `prompt_n` + `cache_n`. Nothing reaches the UI except a finished reply's summed `usage` (`GenerationInfo.tsx`), which adds up every round and so says nothing about the window. |
| Sub-agents | `utils/subagents.py` (`delegate`, `_SubagentRun`) | Each sub-agent is an internal chat (`meta.internal`, `type: 'subagent'`, `parent_chat_id`, `parent_message_id`, `delegation_id`, `mode`), run as a task keyed by its chat id. Internal chats are left out of the chat list. The frontend has no view of them beyond Admin > Settings > Sub-agents. In the parent reply a delegation is a generic `delegate_task` tool step. |
| The workspace | `sandbox/` (manager, daemon, `outputs.py`), `routers/sandbox.py` | Each saved chat has a persistent 10 GiB ext4 volume at `/workspace`; sub-agents share their parent's (`_share_parent_sandbox`). The VM stops when idle. Files reach the UI only as outputs (`/workspace/outputs`, listed by a fixed `find` script after a `bash` call). The canvas can view those and write an edit back. |
| The side panel | `components/layout/SidePanel.tsx`, `routes/chat/ChatPage.tsx` | One right-hand panel (CNV-2) holds either the canvas or Controls; opening one closes the other. |

## The design

### The plan (Phase 1)

- **The checklist above the composer.** `ChatPage` reads `chat.tasks` when a
  chat loads and follows `chat:message:tasks` events. While a reply runs,
  or while any step is unfinished, it shows the list pinned above the
  composer, as Claude Code pins its task list under the latest message:
  - each step with its state (pending, in progress, done, cancelled), the
    one in progress marked;
  - a header with "3 of 7 done" and a collapse toggle (kept per chat);
  - at phone width, collapsed by default to its header line.
  A finished list stays visible but collapsed until the next one replaces
  it.
- **Steps in the reply.** `create_tasks` and `update_task` calls show in
  the reply's steps as one line each ("Made a plan of 7 steps", "Step 3
  done"), not as raw JSON.
- **The model is told to use it.** The tool descriptions and the builtin
  tools' prompt say: for work of three or more steps, make a plan first,
  mark each step in progress as you start it and done when it is, and
  replace the plan when it changes. The tools stay on by default, and the
  per-model toggle (Workspace > Models > Task list) still turns them off.
- **Sub-agents have their own.** A sub-agent's plan lives in its own chat
  and shows there (Phase 3 makes it reachable). The parent's list shows only
  the parent's plan.

### The context meter (Phase 2)

- **Per request, from the backend.** Before each model request, the reply
  sends a `chat:context` event:
  - `used`: the request's estimated size;
  - `window`: the served window, else the entry's Context window, else
    none;
  - `threshold`: where compaction starts, when it is on;
  - `breakdown`: system prompt, tool schemas, earlier messages, this reply's
    steps, step summaries.
  After the response, the event is sent again with llama-server's measured
  `prompt_n + cache_n` as `used` when the connection reports it. The latest
  value is stored on the message (`context` beside `usage`), so a chat
  opened later shows it.
- **One meter per agent.** A ring by the composer shows the current
  agent's `used / window` as a percentage, with the compaction threshold
  drawn as a tick on the ring. Clicking it opens a popover with the numbers
  and the breakdown as a stacked bar, as Claude Code's `/context` does. A
  sub-agent's chat shows its own meter, and the Agents tab (Phase 3) shows
  each sub-agent's beside its row.
- **Without a known window** (OpenRouter with no Context window set), the
  meter shows the tokens used and no ring.

### The workspace panel: the Agents tab (Phase 3)

- **A third occupant of the side panel.** The side panel now holds the
  canvas, Controls, or the Workspace panel, one at a time, as CNV-2 already
  does for two. The Workspace panel has two tabs, Agents (this phase) and
  Files (Phase 4). The chat header gets one button that shows the number of
  running sub-agents ("2 agents running") while any run and opens the panel
  on Agents.
- **The list.** `GET /api/v1/chats/{id}/subagents` returns the chat's
  sub-agent chats, newest first. Each has:
  - its task (title), mode (foreground, background) and state (running,
    done, failed, cancelled);
  - when it started and its duration;
  - its context meter (from Phase 2's stored value);
  - its last step.
  A `chat:subagents` event on the parent's channel updates the list when one
  starts, changes state or finishes. While any is running, the panel also
  refreshes every 10 s as a fallback.
- **Opening one.** A row opens the sub-agent's chat at `/c/{child id}`. The
  chat page shows a "Sub-agent of *parent title*" banner with a link back,
  and the chat's own plan, meter and steps. Internal chats stay out of the
  chat list.
- **Talking to one while it runs (steer).** The composer of a running
  sub-agent's chat sends the message to a per-chat queue in Redis
  (`subagent:inbox:{chat id}`). The sub-agent's reply drains the queue
  before each continuation and adds the messages to its request as user
  messages, marked as coming from the owner. They are stored in its chat as
  user messages too. Its result still returns to the parent as before.
- **Talking to one after it ends (continue).** A finished sub-agent's chat
  takes messages like any chat. The parent is not told about that later
  conversation, and the banner says so.
- **Stopping one.** A running row has Stop, which stops its task through
  the existing task-stop path. The parent sees the cancellation as the
  delegation's result, as it does today when a sub-agent is cancelled.

### The workspace panel: the Files tab (Phase 4)

- **Listing.** `GET /api/v1/sandbox/chats/{id}/tree?path=` lists one folder
  of the chat's `/workspace` (sub-agent chats resolve to their parent's
  workspace). It runs a fixed listing script through the existing exec path,
  as the outputs listing does:
  - `find -P` at depth 1, NUL-separated, no symlinks followed;
  - names, kinds, sizes and times;
  - capped at 2,000 entries and 64 KiB, with a "more not shown" marker.
  Folders expand on click, one call each.
- **Starting the VM.** A stopped sandbox is started for the listing, the
  same way a tool call starts it: the chat's lock and a slot, then the usual
  idle stop. The disk image is never read on the host: the guest controls
  that filesystem, so parsing it with host tools is out.
- **During a reply.** The reply's tool calls hold the chat's lock. A listing
  waits up to 10 s for it, and otherwise says "the agent is using the
  workspace" with Retry.
- **Viewing.** Clicking a file opens it read-only in the canvas, with the
  canvas's existing viewers (text, code, image, PDF, CSV, HTML through the
  same sandboxed frame), and Back to files. Files over 10 MiB offer a
  download instead.
- **Downloading.** Each file has Download
  (`GET .../file?path=`, read with `get_files`). Each folder, and the
  workspace root, has Download as zip (`GET .../zip?path=`). That runs a
  fixed `python3 -m zipfile -c` into the guest's `/tmp` (outside the
  workspace, so it never lands in the tree), streams the result, and deletes
  it. The zip is capped at 500 MiB.
- **Who may.** The chat's owner. An admin may too, as for running code in
  another user's chat (sandbox Q14). Paths are checked to stay under
  `/workspace` in the backend before anything runs.
- **What is out.** Uploading into the workspace, deleting and renaming are
  not built.

## Decisions

All settled by the owner on 2026-12-12.

1. **Layout.** *One side panel with tabs.* The sub-agents and the files are
   the Agents and Files tabs of a Workspace panel, the side panel's third
   occupant beside the canvas and Controls. The meter sits by the composer
   and the plan above it.
2. **A stopped VM.** *Start it to list.* Opening the file tree starts the
   chat's sandbox as a tool call would. Reading the disk image on the host
   was ruled out as unsafe.
3. **Talking to a sub-agent.** *Both.* Steer while it runs (messages reach
   it at its next step; its result still goes to the parent), and continue
   its chat like any chat after it finishes (the parent is not told).
4. **The plan tools.** *On by default.* They already are (the `tasks`
   category is on unless a model turns it off), so the change is the prompt
   that tells the model to use them, and the UI. The per-model toggle stays.
5. **The context display.** *Meter plus breakdown*, like Claude Code's
   `/context`.
6. **File actions.** *Download a file, and download a folder as a zip.*
   Not upload, delete or rename.
7. **Order.** *Plan, context, agents, files*, one PR each.
8. **Attendance.** *Unattended*, by workflow G: a hand-back file outside the
   repo, a session cron, and notifications only for a decision only the
   owner can make, a blocking failure, or the end of the run.
9. **PR gate.** *Fixture edits pre-approved.* Edits to golden or recorded
   fixtures that a new stream event or field needs (the streaming golden
   file `apps/server/tests/fixtures/streaming_response.json` in Phase 2, and
   any recorded fixture a later phase's new field needs) may be labelled by
   the run itself. This holds per PR, at the commit gated, with the reasoning
   under `## Gate changes`. Any other finding stops the run and notifies the
   owner.
10. **The sandbox image.** *Design around it.* No guest changes: listing and
    zipping are fixed commands in the current image. If that cannot work,
    the run stops and notifies the owner.
11. **Real-backend checks.** *OpenRouter `qwen3.8-flash`*, as the agent
    account. The local window (`/props`) part of the meter is checked on the
    throwaway stack's stub (`STUB_N_CTX`).
12. **The owner's checkout.** *Merge and restart at the end.* When all four
    PRs have merged, merge `main` into `~/local-llm` and restart the desktop
    app as on 2026-12-12 (SIGTERM to the app, relaunch, serve the same
    profile again), only if no reply is running.

## Phases and tasks

Each phase is one pull request, follows workflow A, and is checked against
the interface standard (`ui-standard`) in dark first. Screenshots are 16:9
at 1440×810 and 9:16 at 390×693. Each phase leaves the app working.

### Phase 1: the plan

- **V1.** `lib/chat/tasks.ts`: the task-list state (load from the chat, apply
  `chat:message:tasks`), with Vitest tests.
- **V2.** `components/chat/PlanList.tsx` above the composer: states, the
  in-progress marker, the count, collapse kept per chat, collapsed at phone
  width. It follows the standard's states (STA) and words (WRD) rules.
- **V3.** `create_tasks` and `update_task` as one-line steps in
  `ReplySteps`.
- **V4.** The prompt: the tools' docstrings and the builtin tools' prompt
  tell the model when and how to plan. Backend tests check the prompt and the
  event.
- **V5.** Playwright at 390 and 1440 px with a mocked event stream. A
  real-backend run with `qwen3.8-flash` asks for a multi-step task and
  checks the list fills and completes.
- **Docs.** `docs/guides/features.md` (the plan), `docs/guides/ui-standard.md`
  and `/ui` if the list needs a pattern the standard lacks, and this plan
  (landed in this PR).

### Phase 2: the context meter

- **V6.** Backend: the `chat:context` event before and after each request in
  `_StreamingReply` (the first request and every continuation, the legacy
  code path included), and the stored `context` on the message.
  `context_compaction.py` gains `request_breakdown()`. Tests cover a known
  window, no window, and llama-server's measured size replacing the
  estimate. The streaming golden file gains the event (pre-approved).
- **V7.** `components/chat/ContextMeter.tsx`: the ring, the threshold tick,
  the popover with the breakdown bar, and the no-window form. Vitest for the
  arithmetic; Playwright at both widths.
- **V8.** Real backend: an OpenRouter chat (no window) and the throwaway
  stack's stub with `STUB_N_CTX` (a window) both show the meter, and a long
  loop shows it fall after a step summary.
- **Docs.** features.md, the ui-standard and `/ui` (a meter pattern),
  llama-cpp.md (the meter reads `/props`).

### Phase 3: the Agents tab

- **V9.** Backend:
  - `GET /api/v1/chats/{id}/subagents`;
  - the `chat:subagents` event from `_SubagentRun` on start, state change
    and end;
  - the steer queue (`POST /api/v1/chats/{id}/subagent-messages`, owner
    only, accepted only while the sub-agent runs) and its drain before each
    continuation;
  - continuing a finished internal chat;
  - Stop through the task-stop path.
  Tests cover ownership, a steer message reaching the next request,
  messages after the end refused by the queue but accepted as a normal
  chat message, and Stop.
- **V10.** The Workspace panel shell (the side panel's third occupant, tabs),
  the header button with the running count, and the Agents tab. The
  sub-agent chat banner. Vitest and Playwright at both widths.
- **V11.** Real backend with `qwen3.8-flash`: a request that delegates two
  sub-agents. Check the count, open one, steer it, Stop the other, and
  continue the first after it ends.
- **Docs.** features.md, the ui-standard (CNV-2 gains a third occupant),
  `/ui`, README "Pages and URLs" if the sub-agent chat URL needs a note.

### Phase 4: the Files tab

- **V12.** Backend:
  - `GET /api/v1/sandbox/chats/{id}/tree`, `/file` and `/zip`;
  - the fixed listing and zip scripts in `sandbox/`, with the caps;
  - path checks;
  - the lock wait and the busy answer;
  - a sub-agent chat resolving to its parent's workspace.
  Tests use the fake sandbox the existing sandbox tests use. A real-VM check
  runs on the throwaway stack, since it starts sandboxes.
- **V13.** The Files tab: the lazy tree, file rows with size and Download,
  folder Download as zip, the busy and stopped states, and opening a file in
  the canvas read-only with Back to files. Vitest and Playwright at both
  widths.
- **V14.** Real backend on the throwaway stack with a running sandbox: list,
  view a text file and an image, download a file and a folder zip, and the
  busy answer during a long `bash` call.
- **Docs.** `docs/guides/sandbox.md` (a "Browsing the workspace" section:
  the scripts, caps and who may), features.md, the ui-standard and `/ui`.

### At the end

All four merged, then decision 12: merge `main` into `~/local-llm`, restart
the desktop app if no reply is running, serve the same profile again, and
report.

## Running it within the usage limits

The owner's plan is Pro. On 2026-12-12 at 10:40 CST the 5-hour window was
21% used and the weekly window 47% (it resets 2026-12-14 09:00 UTC). The
run will hit the 5-hour limit, probably more than once, and four phases may
also reach the weekly one. So the run is built to stop anywhere and pick up
where it left off:

- **A fresh session runs it**, not the long session that planned it, so it
  starts with a small context. Its brief is this plan plus the hand-back
  file.
- **The hand-back** (`~/.omc/handoffs/chat-visibility/RESUME.md`, outside
  the repo) names the phase, the task (V1 to V14), the branch and its last
  pushed commit, what is verified, and the next step. It is rewritten after
  every task and before any long step. Work is committed and pushed (on the
  phase's branch, as a draft until the phase is done) at each task, so a
  limit hit loses at most the task in hand.
- **Usage is read from the app** (`get_usage`, the same numbers as the
  usage card), since OMC's cache was five days stale. Above 85% of the
  5-hour window the run starts no new subagent and no new task. It finishes
  the step in hand, writes the hand-back and stops until the reset.
- **A session cron** fires about every 23 minutes at an off-minute. It
  reads the hand-back and continues, so the run resumes by itself after
  each reset with no one watching. If the weekly window is the one that is
  full, the cron keeps firing and does nothing until 2026-12-14 09:00 UTC.
- **Lean on tokens.** Build in the main session. Use Sonnet subagents only
  for the `reviewer` pass and for broad searches, never to re-derive the
  plan. Run the long checks (`make check`) in the background, and read only
  their summaries.
- **Notifications** go to the owner only for a decision only they can
  make, a blocking failure, a stop on the weekly limit (with when it
  resumes), and the end of the run.

## Risks and how the plan handles them

- **A steer message lands mid-round.** It waits in the queue until the round
  ends and goes into the next request, never into a request already sent.
  If the sub-agent ends first, the queue refuses the message and the
  composer says it finished, so the message can be sent to its chat as a new
  turn.
- **Listing contends with the agent for the sandbox.** The chat lock
  serializes them. A listing never holds the lock for more than one fixed
  command, and gives up after 10 s rather than queueing behind a long
  `bash` call.
- **A hostile workspace.** File names are free text (NUL-separated records,
  shown as text, never as HTML). `find -P` never follows symlinks.
  Downloads stream with `Content-Disposition: attachment` and a safe name.
  HTML is viewed only through the existing sandboxed frame.
- **Starting VMs costs slots.** Only an explicit open of the Files tab starts
  one, and it stops on the usual idle timeout.
- **The meter's estimate differs from the real count.** It shows the
  estimate before the request and llama-server's measured size after.
  OpenRouter returns its own `prompt_tokens`, which replaces the estimate
  there too.
- **A third side-panel occupant.** CNV-2's one-at-a-time rule extends to
  three, and the standard and `/ui` are updated in Phase 3.

## Documentation that moves with it

`docs/guides/features.md` (each phase), `docs/guides/ui-standard.md` and
`/ui` (the plan list, the meter, the third occupant), `docs/guides/sandbox.md`
(Phase 4), `docs/guides/llama-cpp.md` (Phase 2), `docs/decisions.md`,
`docs/roadmap-timeline.mmd` and `docs/ROADMAP.md` (an entry per phase),
`MAP.md` for new components, and README "Pages and URLs" if a URL changes.
