# Plan: a full review of the app on a phone

> **Status: approved 2027-01-02, not built.** Written that day from the owner's
> answers (see "Decisions") and a pilot run. Tracked in #1376; phases 1 to 8 are
> #1377 to #1384.

## What the owner asked for

A full, in-depth review of the web app at phone size, to improve how it works
and how it looks (2027-01-02). Done means: every page has been judged on a
phone, the owner has chosen how the app is laid out and navigated there, the
fixes are merged, and a test keeps each measurable rule from slipping back.

The desktop layout does not change.

Later the same day the owner set where this leads: one app, an iPhone app of our
own that shows these pages and adds CarPlay, Apple Watch, widgets and location
([mobile-app.md](mobile-app.md), "Where this leads: one app"). The pages are not
rebuilt natively, so this review's work carries over to it.

## What exists today

The phone app is `apps/web` added to the home screen
([mobile-app.md](mobile-app.md), phases 1 to 5). The interface standard
already has phone rules (LAY-3, LAY-4, LAY-8, LAY-9, TYP-4), and the
UX review of 2026-11-14 (#1116) closed its findings, many of them about phones.

### The pilot

46 routes on a throwaway stack with invented data, at commit `5dfe2797`:
Chromium, 390×693, touch, dark. Eight tapped flows and three pages at
844×390 followed.

**What already holds.** No page scrolls sideways, no field is under 16 px (so
iOS will not zoom in on it), no page raised a script error, and nearly every
button is at least 44 px. Another hunt for overflow would find little.
What is left is design, and most of it sits in a few shared pieces.

| # | Found | Measured | Where |
|---|---|---|---|
| P1 | Menu rows are too small to tap, with Delete directly under Archive | 28 px in the chat's menu and the Notes filter; LAY-3 asks for 44 | `ui/dropdown-menu.tsx`; `ui/select.tsx` has the same padding |
| P2 | Headers take a third or more of the screen | Content starts at 213 px (Notes, Calendar), 271 (Workspace), 306 (Compare) of 693. On pages outside a section, the name shows twice | `AppShell`, `PageHeader`, `SectionTabs`; LAY-5 asks for it |
| P3 | Past chats sit at the bottom of the drawer | Admin with one channel and one folder: first chat at 670 px, none visible (2 on an 844 px screen). Ordinary user: first at 464, 3 visible (6 on an 844 px screen) | `Sidebar`; LAY-7 asks for it |
| P4 | The save bar stays when there is nothing to save | About 100 px on the settings tabs and editors that save on request | `ui/save-bar.tsx` |
| P5 | Layers follow no single pattern | **+** is a bottom sheet, the model picker a popover, the chat's menu a dropdown, Settings and New automation centred dialogs | `ui/`, `ComposerSheet` |
| P6 | Two styles of top bar | Round outlined buttons in a chat; a flat bar with a logo everywhere else | `AppShell` |
| P7 | Sideways, a phone gets the desktop layout | At 844×390 the sidebar is open, shows no chats, and takes 256 px. In Users the name and role overlap | the `md` breakpoint |
| P8 | The Notes List/Grid switch is cut off | #1073, closed 2026-11-16, reported the same | `NotesPage` |
| P9 | Small things | Search explains arrow keys and Enter; a prompt's page shows a raw id; a prompt row shows "P.." | several |

A new chat is also an empty screen with a greeting: no recent chats and, when
the model has none, no suggestions.

**Limits of the pilot.** It is a simulation in Chromium. It says nothing yet
about the on-screen keyboard, streaming, failures, offline, long chats,
enlarged text or the real iPhone.

## Approach

Find causes, not symptoms. The first pass follows **tasks** and **shared
pieces**; a second pass covers **every page and dialog** at full depth. One
root cause is one issue, listing every page it shows on.

### Areas

| # | Area | Main tasks |
|---|---|---|
| 1 | Sign-in, first run, drawer, search, home | Get in, find a chat from last week, move between pages |
| 2 | Reading a chat | Read math, code and tables one-handed; copy; jump to latest; follow a streaming reply |
| 3 | Writing in a chat | Long message, photo, file, model, tools, stop, retry, edit |
| 4 | Around a chat | Activity, canvas, files, tool approval and questions, sub-agents, sharing |
| 5 | Personal settings | Theme, notifications on this device, data |
| 6 | Notes, folders, channels | Jot something down, find it, reply to someone |
| 7 | Calendar, automations | See today, add an event, check what ran |
| 8 | Workspace | Edit a model, prompt, skill, tool, knowledge base |
| 9 | Admin: users, evaluations, analytics, functions | Add a household member |
| 10 | Admin settings | Find one setting and change it |
| 11 | Server, Playground, Benchmarks | See what is served, stop or switch it |

Benchmarks pages are being replaced (#1256, #1257 and #1266; the Run page
landed on 2027-01-02, after the pilot), so their findings go to those issues,
or to #1265 for Run, and are not fixed here.

### What each area is checked in

- **Sizes:** 390×693 (the screenshot size) in full; 390×844 for what a whole
  iPhone shows; 360 px wide and an 820×1180 tablet as spot checks. Sideways is
  not reviewed (see "Upright only").
- **Themes:** dark in full; black and light as spot checks.
- **States:** loading, empty, failed, full, very long content, offline and
  reconnecting, a streaming and a failed reply, a tool waiting for approval, a
  toast on screen, the keyboard up, text at 200%.
- **People:** an admin and an ordinary household user.
- **Earlier findings:** every closed phone issue is looked at again.

### Tools, and what each is for

| Tool | Job |
|---|---|
| Throwaway stack (own containers and ports), `seed.py` | Invented data, never the owner's. The evidence goes to a public repository |
| Playwright, touch and phone size | Screenshots, tapped flows, measurements on every route |
| Playwright's WebKit | Safari's engine, for layout that differs from Chromium |
| axe, `design:accessibility-review` | Names, contrast, focus, text at 200% |
| `design:design-critique` | Hierarchy, density, consistency, per area |
| `design:ux-copy` | Labels, empty states, errors, text too long for a phone |
| `ui-standard` skill | The rule each finding breaks, or the rule that is missing |
| `frontend-design:frontend-design` | The mockups |
| A checklist on the owner's iPhone | What no simulation shows |

Figma is not used: the mockups come from the app's own tokens, so a chosen one
is already close to the code.

### What a finding holds

What is wrong, who meets it, steps, a dark screenshot, the measurement if there
is one, the cause in the code, the rule (or "no rule: proposed"), a proposal,
and a severity:

- **High:** a main task cannot be done, or data can be lost by a slip.
- **Medium:** a main task is slow, confusing or needs several tries.
- **Low:** untidy, but nobody is held up.

The main session reproduces every High and Medium before filing it. Taste
without a reason is not a finding. An area is finished when its tasks, states
and pages are all marked in the coverage table, including what was not checked
and why.

## The new layout: three directions

Each is a clickable mockup at phone size with invented data, showing the same
six screens: a new chat, a chat, finding an old chat, Notes, a settings tab and
Workspace. They are private pages the owner opens on the iPhone.

| | Direction | The idea | Main risk |
|---|---|---|---|
| A | **Chats-first drawer** | The drawer stays, with search and chats at the top and pages folded into one compact block | Every page is still behind the menu button |
| B | **Bottom tab bar** | Chats, Notes, Calendar, More at the thumb; hidden inside an open chat | Takes height, and four fixed places suit some people less than others |
| C | **Chat list as the start** | The app opens on the chat list; a chat slides over it, with Back | One more tap to ask something new, unless the message box is on the list too |

Each direction also shows where three later things would go: a **Home** page
(rooms, devices, cameras), a request for **approval**, and a **talk** button.
They are places in the layout, drawn with invented data, so that it need not
change again when they are built. This review builds none of them.

All three share one header row, one pattern for menus and sheets, and a save
bar that appears only when something changed. They are compared on the same
measures: taps per main task, pixels of content on the first screen, reach with
one thumb, fit for an admin and for a household user, and cost to build. The
mockups come with a recommendation.

## Upright only

The owner wants the app held upright on a phone, so that no page needs a
sideways layout.

- **Android:** the manifest gains `"orientation": "portrait"`, which the
  installed app obeys. Untested, as no Android device is at hand. It applies to
  Android tablets too.
- **iPhone: a web app cannot lock the screen.** MDN's compatibility data
  (read 2027-01-02) lists neither the manifest's `orientation` nor
  `screen.orientation.lock()` as supported in Safari. Instead, a phone turned
  sideways shows one full screen: "Turn your phone upright". The page stays as
  it was underneath, so typed text, the scroll position and a streaming reply
  are all there on turning back.
- **Only phones:** it needs a touch screen, a sideways screen and a short one
  (under about 500 px tall). Tablets, computers and zoomed-in windows never see
  it. The screen's own orientation decides, not the window's shape, so an open
  keyboard cannot set it off.
- **What it costs:** wide code and tables cannot be read by turning the phone,
  so areas 2 and 4 check that scrolling and wrapping them is good enough. It
  also departs from WCAG 1.3.4, which asks that an app work both ways up, for
  someone whose phone is fixed in place. The owner's choice is recorded in the
  standard, and the sideways layout that exists today stays in the code, since
  A11Y-5 needs it for 200% zoom.

## Decisions

The owner's answers, all 2027-01-02:

| # | Question | Answer |
|---|---|---|
| D1 | May phone layout rules change (LAY-5, LAY-7)? | Yes, up to a different navigation model, with mockups of 2 or 3 directions first |
| D2 | Where does it end? | Review, mockups, then fixes |
| D3 | How deep? | Every page equally |
| D4 | The real iPhone? | A checklist the owner runs, plus Playwright's WebKit on the laptop (the download is approved) |
| D5 | Pace? | As fast as possible, prepared for usage limits |
| D6 | Attended? | Mostly unattended; the owner is told when the mockups are ready |
| D7 | Sideways? | Force upright where possible, so sideways needs no design |
| D8 | What should the layout leave room for? | Everything in one app later: a Home page, approvals and a talk button |

Decided here, and open to change in review:

- Fixes for rules that already exist, and the upright screen (phase 3), do not wait for the mockups,
  because no direction changes them.
- WebKit runs from the review's own scripts, not CI: adding it to
  `playwright.config.ts` would change a gate file.
- Findings live in `docs/audit/2027-01-mobile/`, as the desktop audit's do.

## Phases

Each phase is one pull request and one sub-issue, except phase 2, whose
mockups are not merged.

### Phase 1: the review

- The kit: seed, route sweep, tapped flows, WebKit. The sweep also counts menu
  and option rows, which the pilot's first version missed.
- The iPhone checklist, about 15 minutes, sent to the owner at the start so the
  answers arrive during the review. It includes what
  [mobile-app.md](mobile-app.md) still lists as unconfirmed: returning to a
  reply still being written, sending a photo, and the Server page. Turning the phone is checked
  in phase 8, once the upright screen exists.
- The 11 areas, then one pass across all of them for consistency, accessibility
  and words.
- **Ends with:** `FINDINGS.md` and `COVERAGE.md`, one `ux` issue per root cause
  under this plan's parent issue, and the list ordered by value.

### Phase 2: the mockups

- Directions A, B and C, each with places for Home, approvals and a talk button;
  the comparison and a recommendation.
- **Stops for the owner,** who picks one or mixes them. The choice is recorded
  here and in the decisions log.

### Phase 3: what today's rules already ask for

- P1 (44 px menu and select rows), P8, P9 and the review's other breaches of
  existing rules, plus the one new rule that no layout depends on: "Upright
  only", which settles P7. Runs while the mockups wait.
- **Built 2027-01-02:** P1, P8, P9 and P7. What the review found after that is in
  its own issues. Turning a real phone is not tested yet (phase 8).

### Phase 4: the frame

- The chosen navigation, one top bar, and the shorter page header. The
  standard's LAY-5, LAY-7 and LAY-9 and the `/ui` page change with it.

### Phase 5: layers and forms

- One pattern for menus, pickers and dialogs on a phone; the save bar.

### Phase 6: the everyday pages

- Chat, search, settings, notes, calendar, channels, home: what phases 3 to 5
  did not already fix.

### Phase 7: workspace, admin and the rest

- The same for areas 7 to 11, without Benchmarks.

### Phase 8: check it again

- The phase 1 sweep and tasks on the result, before and after, and the iPhone
  checklist once more. Whatever is not fixed stays an open issue with its
  reason.

The review may split or merge phases 5 to 7. Their sub-issues change with them.

## Tests

A new `e2e/phone-rules.spec.ts` goes over every route at phone size and fails on
sideways scrolling, a control or menu row whose touch area is under 44 px (its `::after`
layer counts, LAY-3), a field under 16 px, or a
control cut off at the edge. It also checks the upright screen: shown on a phone turned
sideways, gone with typed text intact on turning back, and never shown on a
tablet, a computer or with the keyboard open. Once phase 4 settles a number, it also fails when a
page's content starts too low. Each fix adds its rule there or in the page's own
spec.

## How it runs

- **As fast as the limits allow:** up to five Sonnet reviewers at once, each on
  one area with its own findings file. Reviewers only report; the main session
  checks, files issues and opens pull requests. Fixes run in parallel only on
  separate files.
- **Ready for the limits:** a fresh session, a hand-back file updated after
  every area, work pushed at every step, no new work above 85% of a limit, and
  a scheduled wake-up that resumes after each reset. On 2027-01-02 the weekly
  limit was at 58%, resetting 2027-01-04 at 09:00 UTC, so the review will
  probably pause at least once.
- **The owner is notified** when the mockups are ready, for a PR-gate trip, and
  when it is finished.

## Risks and how they are handled

| Risk | Handling |
|---|---|
| A flood of small issues | One per root cause; Low findings are grouped per area |
| A phone change alters the desktop | Shared pieces change only below `md` or on touch; the 1440 px screenshots must not change |
| The simulation misleads | Each finding says whether it was seen in Chromium, WebKit or on the iPhone. The keyboard is simulated as `phone-insets.spec.ts` does, since shrinking the window triggers a different layout |
| Private data in public evidence | Invented data only. The Server page prints paths from this computer, so those are masked |
| Clashes with the Benchmarks work | Those pages are left alone. Shared files are merged from `main` before each phase |
| Another session's throwaway stack | The review uses its own containers and never runs `down.sh` |

## PR gate

- Updating the `/ui` reference screenshots does not trip it (checked against
  `pr_gate.py`).
- Phase 4 may replace tests that describe today's drawer and header. A lower
  test count or a removed file trips the gate, so tests are rewritten in place,
  and any trip stops for the owner.
- No workflow, Makefile or `playwright.config.ts` change is planned.

## Docs that move with it

- `docs/guides/ui-standard.md`, its tokens and `/ui` (phases 3 to 5).
- `docs/decisions.md` and the roadmap, in each phase that decides something.
- `docs/guides/testing.md` (the new spec), `docs/guides/phone.md` and
  [mobile-app.md](mobile-app.md) (the iPhone results), README.md if an address
  changes, MAP.md for the audit folder.
