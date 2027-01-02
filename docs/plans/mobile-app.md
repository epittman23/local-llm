# Plan: a phone app

> **Status: phases 2 and 3 built 2026-12-29, phase 1 done and all three used
> on an iPhone 2026-12-30; phases 4 and 5 built 2026-12-30, not yet checked on
> an iPhone; phase 6 written, its comparison to come.** Written 2026-12-29 from the owner's answers
> of the same day (see "Decisions"). Tracked in #1309; phases 1 to 6 are
> #1310 to #1315. Since 2027-01-02 the installed web app is a step towards an
> iPhone app of our own, which is not planned in detail or started: see "Where
> this leads: one app".

## What the owner asked for

An app for iOS and Android (2026-12-29), used by the owner and their
household. The first version covers:

1. **Chat and past chats** from the phone.
2. **A notification when a reply is ready.**
3. **Camera, files and voice** as ways into a chat.
4. **Watching the server** while away from the computer.

It should cost nothing if possible, and the owner wants to explore React
Native. The devices at hand are an iPhone or iPad; no Android device and no
Mac were named.

Done means: a household member opens local-llm from their home screen, signs
in to their own account, asks a question, puts the phone away, and is told
when the answer is there.

## Approach: an installable web app first

The phone app is `apps/web` itself, added to the home screen (a progressive
web app, PWA). It opens full screen with its own icon and is the same pages
from the same server, so a feature is still written once, as with the
desktop app.

React Native cannot meet "free" and "for daily use" together on an iPhone:

| Route | Cost | Why it is not the daily app |
|---|---|---|
| Expo Go | none | Only runs a project in development, and supports one SDK version at a time. Expo's pages disagree on whether it still gets remote notifications on iOS |
| Expo's cloud builds | 99 USD a year | They work from Linux, but a build that runs on a real iPhone needs a paid Apple membership |
| Signing with a free Apple ID | none | Apps expire after 7 days, and free signing has no remote notifications |
| Installable web app | none | This is the one chosen. Notifications need iOS 16.4 or later and the app added to the home screen |

A native client would also be a second interface to maintain: `apps/web`'s
routes and components are about 90,000 lines. Phase 6 still builds a small
React Native prototype, so the owner can judge the difference in the hand.

Sources, read 2026-12-29:
[Apple memberships](https://developer.apple.com/support/compare-memberships),
[Expo on free and paid accounts](https://expo.dev/blog/apple-developer-program-explained-free-vs-paid),
[Expo builds](https://docs.expo.dev/develop/development-builds/create-a-build/),
[Expo Go and notifications](https://docs.expo.dev/push-notifications/faq/),
[web push on iOS](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados).

## Where this leads: one app

> **Direction, not a plan. Nothing in this section is built or scheduled.** Owner
> decision, 2027-01-02.

The owner wants everything in one app: chat and the other pages, the smart
home, talking to the assistant in the car through CarPlay, an Apple Watch app,
widgets, and above all automations that start on arriving or leaving. Talking
to the assistant matters most in the car; entering navigation was only an idea.

A web app can offer none of the last four, so they need an iPhone app of our
own. Its pages are still not rebuilt. It works as the desktop app does: it shows
the pages from the server and adds what only native code can do.

| Part | How |
|---|---|
| Chat, notes, calendar, settings, Home | `apps/web`, from the server, as in the browser |
| CarPlay, Apple Watch, widgets, location | Small native parts that call the server's API |
| Lights, thermostat, cameras | The server, through Home Assistant, whose own app nobody needs to open ([the proposal](../proposals/smart-home.md)) |

**Why the pages stay web pages.** `apps/web`'s routes, components and libraries
are about 119,000 lines without tests or the `/ui` demo; the shared frame that
most of the phone redesign changes is about 1,900. The computer needs the web
pages in any case, so native ones would mean building each feature twice, and
would not bring CarPlay, the Watch, widgets or location any closer. If one page
stays poor on a phone, that page alone can become native.

**The logic stays on the server:** voice, permissions, approvals and what an
arrival sets off. A native part only asks and shows.

**The bridge follows the desktop app's rule.** Native abilities are offered
only to pages of the configured server, over HTTPS
([desktop.md](../guides/desktop.md), "Security model").

### What is not known yet

| Question | What is known |
|---|---|
| Will Apple allow it in CarPlay? **The largest uncertainty** | Apple approves each app by category. iOS 26.4 added [one for voice assistants](https://www.macrumors.com/2026/02/18/ios-26-4-carplay-support/). Nothing found says whether a private household app qualifies. If not, [Home Assistant's app](https://companion.home-assistant.io/docs/carplay/assist), which has voice in CarPlay, is the fallback for the car alone |
| Could the assistant start navigation? | Developers have opened Apple Maps from CarPlay with a destination, and [report faults](https://developer.apple.com/forums/thread/787788). Asking Siri works today |
| How does it get onto the household's phones? | A free Apple account's installs expire after 7 days, so it probably needs the 99 USD a year membership. Which way of installing suits a household is open |
| How is it built without a Mac? | Expo's [cloud builds run on macOS](https://docs.expo.dev/build/introduction/); whether that suits a Watch app and CarPlay is untested |
| What shows the pages? | Probably a small app of our own. Capacitor's setting for loading pages from a server is [not meant for production](https://capacitorjs.com/docs/config) |
| Notifications | Web Push is for the installed web app. The iPhone app would probably need Apple's own push service, with the same rule: no chat content |

### The order

1. The phone review ([mobile-review.md](mobile-review.md)). Its pages become the
   app's pages.
2. The smart home proposal's phase 0 (safety), then its trial, with virtual
   devices, behind Home pages in `apps/web`.
3. The voice connection on the server, which the car, the Watch and home
   speakers all use. Full voice still waits for the inference server.
4. The iPhone app: the pages first, then location and widgets, then the Watch and
   CarPlay. Apple is asked about CarPlay early, since the answer may take weeks.

Each step gets its own plan and the owner's approval first. Until the iPhone app
exists, the installed web app is the phone app. On Android it stays
the phone app; whether Android ever gets more is not decided.

## What exists today

As it was before phase 2, on 2026-12-29:

| Area | Today | Where |
|---|---|---|
| Phone layout | A phone bar with a drawer, 44 px touch targets, and Playwright specs at phone width. No use of the iPhone's safe areas or the visual viewport | `components/layout/AppShell.tsx`, `apps/web/e2e/` |
| Manifest | The backend serves `/manifest.json`, but no page links to it. The dev server does not proxy it. Its `share_target` (Android only) sends a `shared` parameter, which `utils/asgi_middleware.py` turns into a chat | `main.py`, `layouts/Base.astro`, `astro.config.mjs` |
| Service worker | None | |
| Browser notifications | An open page shows them for channel messages and calendar alerts only. Settings offers them "for completed responses", but nothing sends one for a reply | `routes/channels/useChannels.ts`, `routes/calendar/useCalendarAlerts.ts`, `settings/personal/Notifications.tsx` |
| Notification targets | Webhooks only, and only while `ENABLE_USER_WEBHOOKS` is on (off by default) | `utils/notifications.py` |
| Events | `chat.finished` is published for saved chats, with the reply's text in its data. `chat.failed` is published only for an empty reply and a failed non-streaming one; the app streams, so most failures publish nothing. A reply that stops to ask the user something publishes nothing either | `events.py`, `utils/middleware.py` |
| "Away" | No activity for 3 minutes. An open page's heartbeat every 30 s counts as activity | `models/users.py`, `socket/main.py` |
| Files | One "Upload files" input. Images are refused when no chosen model has the vision capability, and HEIC (the iPhone's own photo format) always is. Images can be scaled down before upload, a setting that is off by default | `routes/chat/InputMenus.tsx`, `useAttachments.ts`, `lib/chat/attachments.ts` |
| Voice | No dictation: `transcribeAudio` exists in the API client and nothing calls it | `lib/apis/audio/index.ts` |
| Reaching the server | It listens on `127.0.0.1`. `LLLM_BACKEND_HOST=0.0.0.0` opens it to the LAN over plain HTTP, where a browser offers neither service workers nor the microphone | `Makefile` |
| Accounts | Sign-up creates a `pending` user by default, whom an admin approves. An admin can open other members' chats: `ENABLE_ADMIN_CHAT_ACCESS` is on by default | `config.py`, `env.py` |

## Design

### Reaching the server

Tailscale, which the roadmap already names. `tailscale serve` on the
machine that runs the backend publishes `http://127.0.0.1:4000` inside the
owner's private network at an `https://<machine>.<network>.ts.net` address
with a real certificate. The backend stays on loopback, no port opens on
the router, and `LLLM_BACKEND_HOST` is not changed.

- Tailscale's free plan allows six users. Each person runs its app on the
  phone, then signs in to their own local-llm account.
- **The chat socket accepts a page only when its `Origin` matches the
  request's `Host`** (`socket_cors_origins`). Whether `tailscale serve` keeps
  `Host` was unconfirmed when this was written, so phase 1 checked it first (it does;
  see Phase 1). If it does not, the
  address has to go in `CORS_ALLOW_ORIGIN`, which `make backend` sets itself
  today, so that would take a Makefile change (a gate file; see "PR gate").
  The check itself is not loosened.
- Certificate names are published in a public log, so the machine's name
  should say nothing private.
- Tailscale Funnel, which publishes to the open internet, is not used.
- The phone works only while the laptop is awake with the backend running.
  Moving to the dedicated server later changes the address, so each person
  adds the app to the home screen and turns notifications on again.

### Installable

- `Base.astro` links the manifest, whose name and colours an iPhone is
  expected to use for the icon's title and the status bar (to confirm on
  one). `manifest.json` gains `id`, `scope` and `theme_color`. The dev
  server proxies `/manifest.json`.
- The viewport uses `viewport-fit=cover`, and the shell, drawer, dialogs,
  toasts and message box keep clear of the notch and the home indicator
  through safe-area tokens in `standard.css`. This is a new rule in the
  interface standard, shown on `/ui`.
- The message box stays above the on-screen keyboard.
- Coming back to the app reconnects the socket at once, and an open chat
  whose reply finished meanwhile is loaded again. iOS freezes a page in the
  background, so that is common. Text missed from a reply that is still being
  written may stay missing until the chat is reloaded: to check on a phone.
- Settings explains how to add the app to the home screen, since iOS offers
  no install prompt. It is hidden once installed.
- **No offline mode.** The service worker (phase 3) handles notifications
  and never caches pages, so it cannot serve an old build.

### Notifications

Standard Web Push, separate from webhooks, and off until a person turns it
on for each device.

- **Subscriptions** are rows in a new `push_subscription` table: user,
  endpoint, the browser's two keys, a device label and times. One migration.
  A row goes when its push service answers 404 or 410, when the person
  removes the device or signs out on it, when the user's sessions are
  revoked (a password change or reset, so a lost phone goes quiet too), and
  when the user is deleted (`utils/user_purge.py`). A user who is pending or
  deactivated is sent nothing.
- **The server's signing key** (VAPID) is made on first use and kept in
  `DATA_DIR/push/`, readable by the backend's user only. It is never in
  settings, which other accounts can read parts of.
- **Encryption** follows RFC 8291 and RFC 8292 with `cryptography` and
  `PyJWT`, both already dependencies, and is tested against RFC 8291's
  published example. No new dependency. The signed contact Web Push asks for
  is the app's own address, not anyone's email. Sends run in the background
  with a timeout and follow no redirects.
- **What is sent:** "Your reply is ready", "Your reply failed" or "Your
  reply needs an answer from you", and the
  chat's id so a tap opens it. No title, prompt or reply text. The content
  is encrypted to the device, so Apple's or Google's service sees the
  device, the time and the size, not the words.
- **When:** decided for each device, on the server, because iOS expects
  every push it delivers to be shown. A device is skipped while its own
  app is on screen. All are skipped while the page that asked the question
  is on screen and was used in the last 3 minutes. So a window left open on
  the laptop does not silence a question asked from the phone. Today's
  "away" is not used: it waits 3 minutes, and a reply that takes one would
  announce nothing.
- **On screen** is told over the socket, when a page is shown or hidden and
  every few seconds while shown. It lapses by itself, since iOS can freeze a
  page before its "hidden" message leaves.
- **Which events:** a reply that finished, failed, or stopped to ask the
  user something (a tool approval or a question). Phase 3 first makes a
  failed streamed reply publish `chat.failed`, and adds an event for the
  third case.
- **The existing "for completed responses" switch** is either made to do
  that or reworded to what it does, in the same phase.
- **Endpoints are checked against the known push services** (Apple,
  Google, Mozilla, Microsoft) over HTTPS, so a client cannot make the
  server send requests to an address of its choosing.

### Camera, files and voice

- **Take photo** joins the Attach menu on touch devices, opening the
  camera directly. Upload files keeps offering the photo library and Files.
- A photo taken this way is scaled down before upload even when the Image
  Compression setting is off, to a default largest size, and saved as JPEG.
  The scaling behind that setting writes PNG, which is large for a photo, and
  has no size while the setting is off, so both are extended.
- **HEIC is converted to JPEG where the browser can read it** (Safari can),
  whatever its size, and named `.jpg`, instead of being refused. Elsewhere
  today's message stays.
- A photo still needs a model with vision. With a text-only model the app
  refuses it, as today, and says which models can read it.
- **Voice is the keyboard's own dictation key,** which types into the
  message box with no work here. In-app recording is left out: it would
  need a speech model on the server or a third party.

### Watching the server

The Server page is already planned as phase 10 of
[benchmarks.md](benchmarks.md) (#1246), after its mockup is approved
(#1253). This plan does not build a second one. It makes today's Serve and
Live pages usable at phone width: what is served, whether it has loaded,
switching profile with the existing confirmation, and the job in progress.
They stay admin-only. The needs found go to #1246.

### The React Native prototype

An experiment in `experiments/react-native-chat/`, not a product: sign in,
the chat list, and one chat that streams, in Expo Go against the same
backend. Its report compares it with the installed web app on start time,
scrolling, the keyboard and streaming, and estimates what full parity would
take. The owner then decides whether a native client is worth its cost.

## Decisions

The owner's answers, all 2026-12-29. D4 to D6 were put to the owner as
defaults, and accepted by the go-ahead to write this plan with them:

| # | Question | Answer |
|---|---|---|
| D1 | Who is it for? | The owner and their household. No store listing |
| D2 | What must the first version do? | Chat and past chats, reply notifications, camera, files and voice, and watching the server |
| D3 | Cost | Free if possible |
| D4 | React Native | Explore it. The default: the web app is the product, and the prototype comes last |
| D5 | Which machine is the server? | The laptop for now, the dedicated server later (default) |
| D6 | Are alerts through Apple's service acceptable? | Yes, generic and with no chat content (default) |
| D7 | How is it run? | Everything that can be done in a cloud session is done there, starting with this plan; the owner had only a phone at the time |
| D8 | One app or several? (2027-01-02) | One: an iPhone app of our own that shows the web pages and adds CarPlay, Watch, widgets and location, with Home Assistant behind the server. It probably ends D3's "free" for the iPhone |

Decided from the code, and open to change in review: the push key's place,
no new dependency for push, no offline mode, dictation through the keyboard,
and leaving the Server page to its own plan.

## Phases

Each phase is one pull request. Phase 1 needs the laptop, so phases 2 to 5
are built meanwhile; what only a real iPhone can show is listed as a check
that stays open until phase 1 is done.

### Phase 1: reach the server from the phone (needs the laptop)

- A guide, `docs/guides/phone.md`: Tailscale on the laptop and phones,
  `tailscale serve`, household accounts, undoing it.
- With the owner: sign in from the phone off the home Wi-Fi, stream a
  reply over the socket, check `Host`, and check that the address is
  unreachable without Tailscale.
- Check cookie settings for HTTPS, and ask the owner whether an admin
  should be able to open other members' chats (on today, above) before
  anyone joins.

As done (2026-12-30): `tailscale serve` keeps `Host`, so the chat socket
accepts the page and neither the Makefile nor `CORS_ALLOW_ORIGIN` changed.
Another site's `Origin` is still refused. The backend listens on loopback,
Serve only on the Tailscale interface, and the address has no public DNS
record. The owner added the app to an iPhone's home screen, signed in, had a
reply stream, got the test notification and one for a reply that finished
with the phone locked, and chatted over mobile data. Not reported on: turning
the phone, and coming back to a reply still being written. The cookies keep
their defaults (`lax`, not marked `Secure`): the same backend is used at
`http://127.0.0.1:4000`, and Serve publishes the address over HTTPS only.
An admin can still open other members' chats (owner decision); the guide says
to tell people before they join.

### Phase 2: installable

- The manifest, safe areas, keyboard, reconnecting, and the Settings
  instructions, as designed above.
- Tests: the manifest's fields and its link; Playwright at phone width with
  simulated insets; reconnecting on return.
- On the iPhone: install, sign in, rotate, type a long message, leave during
  a reply and come back.

### Phase 3: notifications

- The table, the key, sending, visibility over the socket, the API, the
  service worker, and a **This device** section in Settings >
  Notifications with a test button.
- Tests: the RFC 8291 example; a refused endpoint; an expired subscription
  removed, and all of a user's on revocation; the rules for when to send,
  the lost "hidden" message included; a failed streamed reply announced; no chat text in the
  payload; one user cannot see or remove another's devices.
- On the iPhone: a reply that finishes with the phone locked.
- Reviewed as a security change (`reviewer` on Opus).

As built: a page reports itself every 5 s while on screen, and a report
counts for 12 s. The new event is `chat.needs_answer`. The old switch was
reworded, not rewired: it is for channel messages and calendar events. A
person keeps up to 20 devices. An address of an open push service is refused
unless it is one of the four named above, so a browser with another service
cannot be told. The desktop app's window has no push service and says so.
If the laptop's connection drops and returns during a reply, the page that
asked is no longer recognised, so the phone may be told although the laptop
is in use.

### Phase 4: photos and files

- Take photo, scaling down, HEIC, and the clearer refusal for a text-only
  model.
- On the iPhone: a photographed math problem sent to a vision model.

As built: the default largest size is 2048 pixels on the longer side. HEIC
is scaled only by an Image Compression size, or when a side is over 4096
pixels, since iOS draws no larger square canvas. Image Compression now
keeps a JPEG a JPEG; any other format it scales still becomes a PNG. Max Upload
Size is compared with the converted photo, not the original.

### Phase 5: the server at phone width

- Serve and Live at 390 px, with the four data states of the interface
  standard. Skipped if #1246 is built first; its needs are then checked
  there.

As built: Live already worked at 390 px and is unchanged. On Serve, Stop was
three screens down; it is now beside the state at the top, with a new
**Switch profile** that uses the model picker's switch and its words. At
phone width the profile's details and the overrides are folded away, and
Start comes before the preview. The job in progress is the section's status
chip, as before. For #1246: keep the state, Stop and Switch profile on the
first screen.

### Phase 6: the React Native prototype

- The experiment and its report. The code can be written without the
  laptop; running it on the iPhone needs phase 1 and Expo Go.

Written 2026-12-30: [the prototype and its report](../../experiments/react-native-chat/report.md).
It has run in a browser only, and the comparison on the iPhone has not been
made. Since 2027-01-02 the decision no longer waits for it: the pages are not
rebuilt natively (see "Where this leads: one app").

## Risks and how they are handled

| Risk | Handling |
|---|---|
| The laptop sleeps, so the app is unreachable | Stated in the guide. An app already open shows its connection banner; one opened then shows only the browser's own error, since pages are not cached. The dedicated server is the fix |
| Several people share one local model, which serves one request at a time (`--parallel 1`) | Replies queue. The guide says so; a cloud model is unaffected, but costs OpenRouter credit |
| iOS behaves differently from the simulated phone | Each phase names its iPhone checks, and none is called verified before they are done |
| Android is untested | No device at hand. It is expected to work, being standard web features, and is described as untested |
| A lost phone stays signed in (sessions last 4 weeks) | The guide covers removing the device from Tailscale, and changing the password, which ends the sessions and their notifications |
| iOS drops a push subscription | The page checks its subscription when it opens and renews it |

## PR gate

No finding is expected in phases 2 to 5: no gate file, removed test or
suppression, and phase 3 adds one migration and edits none. Two are
possible, and the owner is asked if they come up: a Makefile change in
phase 1, if `tailscale serve` does not keep `Host`, and a `.gitignore` in
phase 6, which an Expo project usually brings.

## Docs that move with it

- `docs/guides/phone.md` (new), and AGENTS.md's "Deeper docs" and MAP.md.
- README.md, "Running it" (reaching it from a phone).
- `docs/guides/ui-standard.md` and `/ui` (safe areas).
- `docs/guides/testing.md`, if a phase adds a way of checking phones.
- `docs/decisions.md` and the roadmap, in each phase.
