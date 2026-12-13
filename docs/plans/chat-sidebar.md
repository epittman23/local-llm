# One chat sidebar

Status: built (one PR), as approved by the owner on 2026-12-12.

## What the owner asked for

On 2026-12-12, after the chat-visibility features
([chat-visibility.md](chat-visibility.md)) shipped, the owner asked for one
generic sidebar button in place of the dedicated ones. It should open a right
sidebar that holds everything about the chat: its sub-agents, its files, its
plan, and so on.

## What exists today

- **Header buttons.** The chat header has up to three buttons on the right:
  - "N agents running", shown when the chat has sub-agents; it opens the
    Workspace panel on Agents;
  - "Files", shown when the chat has no sub-agents and code can run; it opens
    the Workspace panel on Files;
  - Controls (model parameters), with a dot when parameters are changed.
- **Side panel.** It holds one occupant at a time (CNV-2): the canvas while a
  document is open, otherwise Controls or the Workspace panel.
- **Plan.** A boxed strip ("Plan · 1 of 3 done" plus its items) is pinned
  above the message box (`components/chat/PlanList.tsx`).
- **Context meter.** It sits beside Send, and its breakdown is in a popover
  (`components/chat/ContextMeter.tsx`).

## Design

- **One button.** The header's right side has one sidebar button on every
  chat, in place of the Agents, Files and Controls buttons:
  - it carries a badge with the number of running sub-agents;
  - its tooltip and accessible name say "N agents running" when any are
    running, otherwise "Chat sidebar";
  - the changed-parameters dot moves onto it.
- **The sidebar.** It is the existing `WorkspacePanel`, renamed
  `ChatSidebar`, with five tabs in this order: **Plan, Agents, Files,
  Context, Controls**.
  - The sidebar remembers its last tab, per browser.
  - The first time, it opens on Agents if a sub-agent is running, else Plan.
  - The canvas still takes the side panel while a document is open, and
  "Back to files" returns to the sidebar on Files.
- **Plan tab.** The full plan: every item with its state. When there is no
  plan, it says so and explains that the model makes one for a task of
  several steps.
- **Agents tab.** As today (`AgentsList`). When the chat has no sub-agents,
  it says so.
- **Files tab.** As today, shown on every saved chat. A chat where code
  cannot run says that this chat has no workspace.
- **Context tab.** The breakdown that is in the meter's popover today: tokens
  used, the window, the parts, and the summary threshold. The meter beside
  Send stays as the glance; clicking it opens the sidebar on Context, and the
  popover goes.
- **Controls tab.** `ChatControls` as today. The Controls shortcut
  (`TOGGLE_CONTROLS`) opens the sidebar on Controls, or closes it when it is
  already open there.
- **Plan above the message box.** The pinned plan stays, restyled as plain
  grey step-style lines like the reply's steps:
  - no box and no header bar;
  - a muted first line ("Plan · 1 of 3 done") with the step icon;
  - the items as muted lines below it, and the current one in normal text;
  - it collapses after the reply ends, as today.
- **Phone.** The sidebar is the same sheet the Workspace panel uses today. The
  tab row scrolls sideways if five tabs do not fit; the page itself never
  scrolls sideways.

## Decisions

All settled by the owner on 2026-12-12.

1. **Contents.** Agents, Files, Plan, Controls and Context, as tabs of one
   sidebar. Controls folds in, and the context breakdown becomes a tab.
2. **Layout.** Tabs, one section at a time, with the last tab remembered.
3. **Plan.** It stays pinned above the message box, restyled as plain grey
   step-style lines with no box, and it is also a sidebar tab.
4. **Button.** Always shown, with a badge counting running sub-agents.

Decided here and not asked, from the interface standard:
- the tab order;
- the first tab;
- the meter click opening the Context tab;
- the dot moving onto the button;
- the empty states.

## Phase (one PR)

- `ChatSidebar.tsx` (from `WorkspacePanel.tsx`), with the Plan, Context and
  Controls tabs.
- `ChatPage.tsx`:
  - the one button replaces the three;
  - the side-panel state becomes one `sidebar` state with a tab;
  - the Controls shortcut and the `uiStore.controlsOpen` users move to it.
- `PlanList.tsx` restyled; `ContextMeter.tsx` split into the glance and a
  breakdown that the Context tab and `/ui` use.
- `/ui` demo updated.
- Tests: Vitest for the sidebar, its tabs and the button; Playwright updated
  for `chat-agents`, `chat-files`, `chat-plan`, `chat-context` and Controls.
- Docs: `features.md`, `ui-standard.md` (CNV-2 occupants), README if a URL
  changes, a `decisions.md` entry, the roadmap line, and MAP.md.

## Risks

- **Controls is used in many e2e specs** (through `aria-label="Controls"`):
  they move to the sidebar's Controls tab in the same PR.
- **Five tabs on a phone:** the tab row scrolls, and it is checked at 390×693.
