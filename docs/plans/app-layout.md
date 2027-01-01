# A new app layout: sidebar, message box, Activity and greys

Status: built (2026-12-31), all five phases. The owner approved the plan and its mockup on
2026-12-31, with changes the same day (decisions 5, 8, 9 and 10). Tracked by
#1328, with one sub-issue per phase (#1329 to #1333).

## What the owner asked for

On 2026-12-31 the owner shared three screenshots of the Claude desktop app and
asked for this app's layout to look similar: named rows at the top of the
sidebar, a new chat with a centred greeting and message box, a quiet row under
the box for the model, and one scrolling summary beside an open chat. When this
is done, the app is arranged that way in every chat, and each person chooses
which rows their sidebar shows and in what order.

## What existed before

As of 2026-12-31, before phase 1.

- **Sidebar** (`components/layout/Sidebar.tsx`). New chat and Search are at the
  top. The destinations (Home, Workspace, Notes, Automations, Calendar,
  Playground, Benchmarks, Admin) are icons without labels at the foot. The chat
  list between them has Pinned, Folders, and the other chats under time groups.
  Closed, it is a 48 px rail with New chat and Search.
- **Message box** (`routes/chat/ChatInput.tsx`). Always at the bottom. On a
  wide screen its toolbar holds +, Tools (whose menu has the feature switches), a
  button for each feature that is on, reasoning effort and the context meter. The model picker is at the top left of the page.
- **New chat** (`ChatPlaceholder.tsx`). The model's name and id, its
  description, and its suggested prompts, or the server's default ones when the
  model has none.
- **Activity** (`ChatSidebar.tsx`). Five tabs: Plan, Agents, Files, Context and
  Controls.
- **Dark theme** (`styles/standard.css`). Green-grey surfaces.

## Design

The mockup is the route `/layout-next` on the branch `mockup/app-layout`, which
stays on the owner's machine and is neither pushed nor merged. It uses the app's real components with invented data. It
stands for the arrangement; the rules below settle what it does not show.

### Greys

- The dark theme's surfaces, dividers and text become neutral. The starting
  values are the mockup's, taken from the screenshots: page `#1f1f1f`, sidebar
  `#242424`. The contrast test decides the final ones.
- The light theme, the font and the blue accent do not change. OLED's raised
  surfaces become neutral too; its page stays black.
- The message box keeps an edge of at least 3:1 (COL-4), so its outline is
  stronger than in the screenshots.
- Copies of the old page colour change with it: `lib/theme.ts`, `Base.astro`,
  `favicon.svg`, the desktop app (`src/main.ts`, `static/status.css` and
  `static/mark.svg` under `apps/desktop/`) and the
  web manifest (`main.py`). The implementer searches for others, the report
  figures' palette included.

### Sidebar

- **New chat** is always first and cannot be hidden or moved.
- **Rows** follow it: by default Search, Workspace, Notes, Automations and
  Benchmarks. **More** holds the rest (Home, Calendar, Playground, Admin) and
  **Customize sidebar**.
- **Customize sidebar** is a dialog. Each row has a switch and can be dragged,
  or moved with its up and down buttons from the keyboard or by touch
  (NAV-5). Reset restores the default. A hidden row moves to More; it never
  disappears.
- **Saved with the account**, in the `ui` settings (`useUserSettings`), so every
  device has the same order. It stores ids. A row the account may not use is
  skipped but kept; a destination added later, such as the planned Server page,
  appears in More for an account that has arranged its rows. Until the settings load, the last order this browser saw is
  shown, so the rows do not jump.
- **Lists.** Pinned, Folders and Recents, each collapsible, and remembered per
  browser. Recents is one list, newest first: the time groups go. Channels and
  pinned notes keep their sections. Each keeps its own loading, empty and
  failed states (STA-3, STA-4).
- **On touch and on a short screen** the rows scroll with the lists, so many
  tall rows cannot squeeze the chats out.
- **Closed**, the rail shows the same rows as icons, in the same order.
- **Phone:** the drawer has the same rows and lists.

### Message box and new chat

- **A new chat** centres "Welcome, <name>" with the message box under it. The
  model's suggested prompts show under the box when it has some, or else the
  defaults set in Admin > Settings > Models, which are empty unless someone
  fills them. Otherwise nothing shows there. The box moves to the bottom when the first message is sent. The
  model's description moves to its row in the picker.
- **It stays one mounted element** when it moves, so the text, the focus and a
  held send survive.
- **The box is one line:** + at the left, the text, Send at the right. It grows
  with the text, and the buttons stay at its foot. + opens one menu with files,
  web page, library, the feature switches and Tools.
- **The count on +** is how many of those switches and tools differ from the
  chat's default, on or off. With web search and code interpreter on by
  default, leaving them on shows no count and turning one off shows 1. The
  phone's + counts the same way.
- **Under the box**, at the right: the context meter, the model and the
  reasoning effort. An effort the model does not offer keeps its warning there
  (CNT-8). There is no folder choice: the screenshots' folder is for local
  agentic coding, which this app does not have yet.
- **The top bar** holds the chat's title and menu at the left, and Activity at
  the right. In a new chat it holds the temporary-chat button and Activity,
  which is how Controls is reached before the first message.
- **More than one model:** "Add another model" is in the model menu, and the
  row says "2 models".
- **A folder's page** keeps its contents above the message box, which stays at
  the bottom there, because the folder's chats need the space.
- **Phone:** the owner's phone layout of 2026-12-30 stays (LAY-9): the pill at
  the bottom, the sheet behind +, the model under the title. Only the greeting
  and the count change.

### Context use

- **100% is where compaction starts**, not the end of the model's window. With
  compaction off, 100% is the window. The
  ring's tick goes.
- The ring, the phone's circle, a sub-agent's row and Activity all use this one
  scale. A request past that point still reads 100%, in the warning colour,
  with "Past where earlier steps are summarized". A full window keeps its own
  danger state.
- Activity gives the tokens used of that size, and names the model's full
  window in its note.
- With no known window there is still no percentage.

### Activity

- **One scrolling panel** with sections in this order: Plan, Agents, Files,
  Context, Controls. A long list shows its first rows and Show all.
- **A section is hidden only when it is known to be empty.** One that is
  loading or failed still shows, with Try again. With nothing to show but
  Controls, the panel says what will appear there. STA-3 asks every empty view
  for that, so the standard records that a section inside a summary may hide.
- **Controls** is a row that opens the full form in the same panel, with a way
  back.
- **What opened a tab now opens a section** and moves to it: the context meter,
  the Controls shortcut, and Back to files.
- The Files section keeps its folders, downloads and refresh.
- **Files lists only when asked.** Listing starts a stopped sandbox, and nothing
  cheaper says whether there are files, so the section offers Show files
  (settled while building). The plan is always shown whole.

## Decisions

Settled by the owner on 2026-12-31:

1. **Sidebar:** named rows at the top with More, and each person picks which
   show and their order. New chat stays first and cannot be turned off.
2. **Message box:** as in the screenshots, centred in a new chat, with the
   model and effort under it.
3. **Activity:** one summary with sections, replacing the tabs chosen on
   2026-12-12.
4. **Look:** the layout and neutral greys; not the font.
5. **Tools:** behind +, with a count only of what differs from the default.
6. **New chat:** nothing under the message box but the model's own suggested
   prompts.
7. **Order of work:** a mockup first, then each part merges when its checks
   pass.
8. **No folder choice under the message box** until local agentic coding exists.
   Chat folders in the sidebar stay.
9. **Context use reads 100% where compaction starts**, instead of a mark on the
   ring.
10. **The message box is one line**, with + at the left and Send at the right.

Decided here, and shown to the owner with the mockup:

- Search can be hidden or moved, since only New chat is fixed; Ctrl+K still
  opens it.
- Recents drops the time groups.
- The light theme stays as it is.
- The Chat/Code switch in the screenshots is left out, because this app has no
  second mode.

## Phases

One pull request each, in this order.

1. **Neutral greys** (built 2026-12-31). The tokens, their copies, the contrast
   test, the `/ui` screenshots, and the standard's colour section and its
   paragraph on the visual identity, which called dark a green-grey blackboard.
2. **Context use** (built 2026-12-31). The scale, the ring without its tick,
   and Activity's numbers and note. CNT-7 and `/ui`.
3. **Sidebar** (built 2026-12-31). Rows, More, Customize sidebar, the lists and the rail. LAY-7
   and `/ui`.
4. **Message box and new chat** (built 2026-12-31). The centred new chat, the + menu, the row
   under the box and the top bar. CNT-7, CNT-8 and `/ui`.
5. **Activity** (built 2026-12-31). Sections in place of tabs, and everything that opens them.
   CNV-2, STA-3 and `/ui`.

Each phase has Vitest and Playwright tests, dark-first screenshots at 1440×810
and 390×693, a real-backend check where it crosses that seam (the saved order in
phase 3, sending in phase 4), and its own entries in `docs/decisions.md` and the
roadmap.

## Risks

- **Many tests find these controls by name.** They are ported in the same pull
  request, with no fewer tests than before.
- **The CI tripwire.** It counts test definitions and refuses deleted test
  files. Porting should not trip it; if it does, the pull request waits for the
  owner.
- **`/ui` comparison images change** in every phase. They are regenerated and
  looked at, not accepted blind.
- **Moving the message box** can lose a draft, an upload or a held send.
  Phase 4 tests each across the move.
- **The planned Benchmarks navigation** (#1254, #1246) adds a Server
  destination. It becomes one more row here.
