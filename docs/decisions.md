# Decisions log

Dated record of why the project is the way it is. Moved verbatim from `docs/CLAUDE.md` on 2026-10-10; entries are history and are never edited, so older ones cite paths and names that have since changed. New entries go at the top of the list, per the maintenance policy in [AGENTS.md](../AGENTS.md).

## Decisions log

- Keep a short, dated log here of model evaluation results and any changes to the
  model/provider choices above, so future sessions have that context without needing
  to re-derive it.
- **2027-01-02** (phone fixes): **A phone is used upright, and every menu row on
  touch is 44 px tall** (phase 3 of [the plan](plans/mobile-review.md)). The
  upright rule is LAY-11: the manifest asks for portrait, which Android's
  installed apps obey (tablets too, untested), and on an iPhone a phone turned
  sideways shows "Turn your phone upright" over the page, which keeps its text and
  what is open.
  It departs from WCAG 1.3.4 by the owner's choice. The other changes hold
  the app to rules it already had, and `e2e/phone-rules.spec.ts` now measures them
  on every main page except Benchmarks. The rows grow on any touch
  screen; the desktop's layout is unchanged.
- **2027-01-02** (one app): **Everything is to be in one app: an iPhone app of our
  own that shows the web pages and adds native parts for CarPlay, Apple Watch,
  widgets and location. Nothing is built
  ([the direction](plans/mobile-app.md#where-this-leads-one-app)).** The owner considered a full
  native rebuild. The pages stay web pages, because those four parts are
  native code either way, the computer needs the web pages, and a rebuild would
  redo about 119,000 lines and then every later feature twice. Home Assistant
  stays behind the server. In the car, talking to the assistant matters most, and navigation was
  only an idea. This supersedes the installed web app as the end point for the
  iPhone; it stays in use until then. It probably ends "free", since Apple's
  membership costs 99 USD a year, and whether Apple allows a private app in
  CarPlay is unknown. The phone review's mockups leave room for a Home page,
  approvals and a talk button.
- **2027-01-02** (phone review planned): **The whole app is to be reviewed at
  phone size, and how it is laid out and navigated there may change; nothing is
  built ([the plan](plans/mobile-review.md)).** Owner decisions: every page at equal
  depth, mockups of three directions before the layout changes, then the fixes,
  the desktop left as it is. A pilot found the basics sound (nothing scrolls
  sideways) and the trouble in shared pieces: 28 px menu rows, headers that
  take a third of the screen, past chats at the bottom of the drawer. A phone is
  to be used upright only: the manifest should lock Android (untested), and an
  iPhone, where a web app cannot, is to show a screen asking to turn it back.
- **2027-01-02** (the Run page): **Tests becomes the Run page, and a run answers
  as a chat unless the bare model is chosen** (phase 11 of
  [the plan](plans/benchmarks.md)). The owner uses models through the app's chats, so that is
  what a test should measure first; the bare model stays one choice away, and Tune
  and Pre-screen still use it. Through the API a run without `harness_model` is
  still bare. Where a chat runs follows from its model entry. The
  page never picks a cloud entry by itself and asks before a cloud tier run, because
  every answer is paid for and leaves this machine.
- **2027-01-02** (project board): **Agents keep the owner's GitHub Project in
  step with the issues.** On 2026-12-18 the board was left to the owner, since
  a session could reach only repository endpoints. The project's own auto-add
  missed 15 of the 20 issues open today. The owner
  gave the `gh` login the `project` scope, and the `workflow` skill (section
  I) now has an agent add each issue it opens, move it to In Progress when work
  starts, check that it reads Done after the merge, and archive what is
  dropped. A script beside the skill does it. It never sets Done on an open issue,
  because the project closes the issue of a card moved there. The board's columns and
  automations stay the owner's, and a cloud session, which cannot reach the
  board, reports the cards it could not change.
- **2027-01-01** (the Server page): **Serve and Live become one page, Server, in
  the sidebar** (phase 10 of [the plan](plans/benchmarks.md)). Serving a model is for chats as
  much as for benchmarks, so it is no longer a step inside Benchmarks, and the
  embedding server gets its controls beside the chat model's. The old addresses
  redirect. Stop now refuses to end a test run nobody confirmed ending, as Switch
  already did. The model's own memory is not shown, because only the whole
  card's is measured.
- **2027-01-01** (Benchmarks Overview): **The Benchmarks section opens on an
  Overview and has four tabs instead of eight** (phase 9 of
  [the plan](plans/benchmarks.md)). It answers what the owner opens the section for: what is
  running, which setup is best at each benchmark, and what ran lately. Leaders
  use Compare's own test, over the runs that have finished. The older pages keep their
  addresses under Run, Tune and Results until phases 10 to 13 replace them, and
  each of those phases redirects what it replaces.
- **2027-01-01** (statistics in code): **DS-1000's SciPy and scikit-learn
  problems join every benchmark tier, as a benchmark of their own** (phase 8 of
  [the plan](plans/benchmarks.md)). Widening `ds1000` would have changed its fingerprint and
  cut off every result recorded so far. 207 of 220 can be graded with the installed libraries. One
  problem is left out because it downloads its data while it is graded, and a
  result must not depend on the network. scikit-learn becomes a direct dependency.
  Each of the four uses this assistant is for now has a benchmark.
- **2027-01-01** (statistics questions): **MMLU's statistics and econometrics
  questions join every benchmark tier** (phase 7 of
  [the plan](plans/benchmarks.md)). Statistics is one of the four things this assistant is for, and
  nothing measured it. They are 330 multiple-choice questions, MIT-licensed and kept in the
  repository. Only a plain `Answer: X` is graded, so a reply that names no one choice counts as
  no answer. They test knowledge; statistics in code is phase 8. A whole-tier rate
  from before this date covers fewer benchmarks and does not compare with one after it.
- **2027-01-01** (served embedders): **A second, CPU-only `llama-server` can serve an
  embedding model, and the retrieval benchmark can measure it** (phase 6 of
  [the plan](plans/benchmarks.md)). Serving profiles have a kind, `chat` or `embedding`, and
  Qwen3-Embedding-0.6B is seeded in f16 and Q8_0. It has its own port, record and
  API instead of a second slot in Serve, because whatever asks what is being served means the
  chat model. It runs on the CPU, so it takes no GPU memory from that model. A run uses only
  that server's loopback address and sends no key, so a paid service stored for chats is
  never reached. What chats embed with does not change; phase 14's comparisons decide that.
- **2027-01-01** (smart home): **A smart home and voice assistant is proposed as
  local only, and its open questions are answered; nothing is built
  ([docs/proposals/smart-home.md](proposals/smart-home.md)).** Owner decisions:
  voice, home and camera data never goes to a cloud model. Admins may read
  children's voice chats but not other adults', which needs a rule the app does
  not have; `ENABLE_ADMIN_CHAT_ACCESS` stays on for other chats. Recognised
  adults may search the web by voice until private or home data is in the chat.
  Full-capability voice waits for the inference server. Tailscale stays. Voice
  chats are kept 30 days, the log of sensitive requests 90 and camera recordings
  7. Nothing is wired into the building while the owner may move. It stays on the
  roadmap's long-term horizon.
- **2027-01-01** (retrieval runner): **The app's document search can be scored on
  its own, on SciFact** (phase 5 of [the plan](plans/benchmarks.md)). Until now no
  measurement chose the embedding model, the reranker or the chunk sizes. A run
  goes through the code a chat uses, with models and a collection of its own, and fails where
  a chat would work around a failure. It asks a question of a chosen size, because embedding all 5,183
  abstracts takes hours on the laptop. Only models loaded in the backend are
  measured, so nothing is sent out or paid for; served embedders are phase 6. Nothing configured
  changes: which settings to use is decided once the comparisons are run.
- **2027-01-01** (vector search): **A search compares every chunk of its
  collection instead of using the approximate vector index** (the
  owner chose to fix it before the retrieval runner, whose preparation found it). The index is built on an empty
  table, covers all collections together and reads one list of 100. Once
  Postgres chose it, a 5,183-chunk collection got 13.5% of its true 10 nearest
  chunks; now it gets all of them, at about 0.14 s a search for 20,000 chunks.
  Setting `PGVECTOR_INDEX_METHOD` still chooses the index. It is kept and
  still built, unused by default; dropping it would touch every existing database for
  little gain. An index tuned for large collections was not pursued: this
  install holds few documents, and a missed passage costs more than the time.
- **2027-01-01** (retrieval defaults): **A fresh database starts on
  `BAAI/bge-m3`, and the query instruction follows the embedding model** (phase
  4 of [the plan](plans/benchmarks.md)). The code default was still
  all-MiniLM-L6-v2, which the app has not run since 2026-10-24. Qwen3-Embedding
  expects an instruction before each query, bge-m3 none. One fixed setting was planned;
  it would have gone on being sent to whichever model came next, so each model
  gets its own and `RAG_EMBEDDING_QUERY_PREFIX` overrides it. The configured
  models and their results do not change. Measured on the laptop's CPU,
  Qwen3-Embedding embeds at a quarter of bge-m3's speed as loaded (bfloat16) and at
  72% in float32, not at a similar speed as planned; whether it retrieves better is
  phase 5's question.
- **2027-01-01** (benchmark targets): **A benchmark can measure a cloud model
  entry, and results are kept apart by everything that answered them** (phase 3
  of [the plan](plans/benchmarks.md)). A run says `target: cloud`; it is never
  inferred, because it sends the entry's prompt, the public items and what the
  item's tools return to that provider, and is paid for. The items run as the
  account that owns nothing, so of the owner's own data only the entry's
  attachments and the skills they can read could be sent. Every request must stay on
  the entry's connection, and a redirect is not followed. Compare, Report and Tune group by harness, target,
  model entry and the reasoning effort used, and no longer leave app results
  out. Entries and efforts are compared with each other; bare and app answers,
  and local and cloud ones, are not. The harness's sha was planned as part of
  the question, but two entries never share one, so nothing would have been
  compared. A provider's failure, met by the item or by one of its
  sub-agents, stops the run instead of counting against the model. Tested against a stand-in, not a paid provider.
- **2027-01-01** (chat harness): **A benchmark item answered through the app is
  offered what a chat offers** (phase 2 of [the plan](plans/benchmarks.md)):
  every builtin tool but the web, image, `ask_user`, `timer`, `notify`,
  automation and calendar tools, plus skills, memory, sub-agents and both
  sandbox images. Until now it had the sandbox's four code tools on the `data`
  image. Items run as `lllm-benchmark`, an account that owns nothing and cannot
  sign in, so a result no longer depends on the notes and chats of whoever
  started it. What is shared with everyone is not shared with that account.
  Three things differ from the design. The first harness run
  creates the account, because a row added by a migration would be a fresh
  install's first user and take the admin role from the owner. `timer` is left
  out, because it would call the model after the item, outside the check on
  where requests go, and so are the image tools, whose engine may be a cloud
  one. And the account is emptied before and after every item, not
  once per run, because one item's notes or memories could answer the next.
  `delegate_task` was to be dropped if it failed under a `temporary:` chat; it
  works there, in the foreground, and stays. Harness results from before are
  kept under their own shas and are not comparable with new ones.
- **2027-01-01** (Benchmarks layout): **The layout of the Benchmarks section
  and the Server page is approved** (owner decision; phase 1 of
  [the plan](plans/benchmarks.md)), from a clickable mockup with invented data
  that is not merged. Overview, Run, Tune, Retrieval and Results replace the
  eight tabs, and Server is a sidebar row of its own. Four points were put to
  the owner as open beside the mockup, and the approval changed none of them:
  Server is in the sidebar by default, not under More; tests, retrieval runs
  and searches run one at a time, so none skews another's timings; a report may
  compare setups from different groups (local chat, local bare, OpenRouter) with
  a warning and without speed, though their results are never pooled; and starting a search asks to stop the served model, where a
  pre-screen is refused today. The pages are planned, not built.
- **2026-12-31** (`/compact`): **A chat can be compacted by hand** (owner
  request), with `/compact` in the message box. It keeps the last question
  and answer and summarizes the rest, the answer's tool steps included,
  because one long tool run is what fills a chat most often. The route
  existed without a button and kept only the last reply, steps and all. The
  `/` list, which held skills alone, now also holds the app's own commands.
- **2026-12-31** (compaction): **Summaries are asked for without thinking.**
  Compaction failed with a thinking model: on `qwen/qwen3.8-flash`
  through OpenRouter, a steps summary of about 43,000 prompt tokens spent all
  4,096 answer tokens on thinking and wrote nothing, and a history summary
  had 1,000. With `reasoning_effort: none` the same request finished in 7.6 s
  with 2,710 characters; with thinking and 16,384 tokens it took 90 s. So the
  first request turns thinking off, and only a failure is asked again with
  room to think. A chat's history had two more faults: one long reply and the
  next question were never compacted, and a reply with tools was sized by the
  sum of its requests. It is now sized by the context meter's reading, so a
  meter at 100% is when the next message tries to compact. When a history summary has no answer, the model's
  thinking is no longer stored in its place.
- **2026-12-31** (Activity): **Activity is one scrolling summary in place of
  five tabs** (owner decision; phase 5 of [the plan](plans/app-layout.md)).
  Plan, Agents, Files and Context are sections, and one the chat has nothing
  for is left out, an exception the standard now records under STA-3. Controls
  is a row that opens the parameters in the same panel. The panel no longer
  remembers a tab: it opens at the top. The files are listed only on Show
  files, because listing starts a stopped sandbox.
- **2026-12-31** (message box): **The message box is one line, and a new chat
  has it in the middle** (owner decision; phase 4 of
  [the plan](plans/app-layout.md)). **+** is one menu in place of Attach, Tools
  and the chips of switched-on features. Its count is only what differs from
  the chat's default, here and on a phone: with web search and the code
  interpreter on by default, nothing is counted until one is turned off. A
  chat begun with several models starts with nothing on, as before, and is
  counted against that. The model moved from the
  top bar to a quiet row under the box, with the context meter and the effort.
  A new chat greets the person, not the model, whose description is in the
  picker.
- **2026-12-31** (sidebar): **The sidebar has named rows that each person
  chooses** (owner decision; phase 3 of [the plan](plans/app-layout.md)). The
  pages were icons without names at its foot. They are now rows under New
  chat, which stays first: Search, Workspace, Notes, Automations and
  Benchmarks to start with, and the rest in More. Customize sidebar hides,
  shows and reorders them, saved with the account as `ui.sidebarRows`; a row
  added to the app later appears in More. The chats under time groups are now
  one list, Recents. New chat keeps its pencil icon, which it has everywhere
  else, where the mockup showed a plus. Settings are now saved one request at
  a time, since each request sends them all.
- **2026-12-31** (context use): **100% of the context meter is where
  compaction starts** (owner decision; phase 2 of
  [the plan](plans/app-layout.md)). The ring, the phone's circle, a
  sub-agent's row and Activity showed a share of the model's window, with a
  tick at the threshold. They now show a share of the threshold, and the tick
  is gone. With compaction off, 100% is the window. A request past the threshold still reads 100%, in the warning colour
  and in words. Activity names the model's full window.
- **2026-12-31** (greys): **The dark theme is neutral grey** (owner decision;
  phase 1 of [the plan](plans/app-layout.md)). Its surfaces, dividers and text
  were a green-grey "blackboard". The page is now `#1f1f1f` and panels
  `#242424`, as in the owner's screenshots; the message box and other controls
  keep an edge of at least 3:1, which is stronger than theirs. The black
  theme's raised surfaces are neutral too. The font, the blue, the status
  colours and the light theme are unchanged. The app's icons, the desktop
  app's windows and the report figures' dark palette follow. A report made
  before this keeps its old figures.
- **2026-12-31**: **A new app layout is planned, after the Claude desktop
  app's** (owner request; planned, not built). The sidebar gets named rows
  that each person can hide and reorder, with New chat fixed first; a new chat
  centres its message box, with the tools behind + and the model and effort
  under it; Activity becomes one summary in place of the five tabs chosen on
  2026-12-12; and the dark theme's green-grey becomes neutral grey. The font
  and the light theme stay. Context use will read 100% where compaction
  starts, instead of marking that point on the ring. The owner approved a
  clickable mockup first. Five phases in
  [the plan](plans/app-layout.md).
- **2026-12-30** (phone chat layout): **On a phone the message box is one pill,
  and the rest of its toolbar is behind +** (owner decision). Empty, the box
  was about 200 px tall at 390 px wide, because its toolbar wrapped to three
  rows; it is now about 54 px (LAY-9 of [the
  standard](guides/ui-standard.md)). Attachments, features, tools and
  reasoning effort are in a sheet from the bottom; the model picker is under
  the chat's title in the app bar; context use is a circle beside the chat's
  menu (CNT-7), and New chat and Activity are in that menu. It is the same
  app, chosen by width: a wide window is unchanged.
- **2026-12-30** (outside media): **Images, video, audio and embeds from
  other sites wait for a press** (owner decision). An image, video,
  audio file, embedded page or diagram image from another site was fetched as
  soon as it was shown, in chats, notes, shared chats and channels, so text
  injected through a web page or a file could have a reply send the chat away
  inside an image's address. Confirmed in a browser the same day; no such use
  was seen. Each now shows a box naming the site and the address until the
  person asks for it (CNT-9 of [the standard](guides/ui-standard.md)), chosen
  over blocking them outright. The answer covers one exact address and is
  forgotten on reload. In a note, typing fetched the picture as well, because
  the editor builds the note's HTML in the page on each edit; it is built in
  a document that loads nothing. Links are no longer looked up before they
  are pressed. Not covered: a script in an HTML page a reply wrote, which the
  canvas can open by itself when the reply ends, can still send data out by
  WebRTC or by navigating its frame, as sandbox outputs may (accepted
  2026-11-11); an HTML page stored on this server and shown in a frame; and
  profile pictures given as an address.
- **2026-12-30** (native prototype): **A React Native prototype is written,
  and not yet judged** (phase 6 of [the plan](plans/mobile-app.md)). It signs
  in, lists chats and streams a reply, for Expo Go, on the unchanged backend:
  [the report](../experiments/react-native-chat/report.md). It has run in a
  browser only, so its comparison with the installed web app is empty until
  it runs on the iPhone. The web app stays the product meanwhile.
- **2026-12-30** (server on a phone): **Serve can be used from a phone, and
  switches profile while one is running** (phase 5 of
  [the plan](plans/mobile-app.md)). Stop and a new **Switch profile** are at
  the top of the page, on every screen size; switching is the chat model
  picker's own switch (#1240) and names what it stops first. At phone width
  the profile's details and the overrides fold away. Live needed no change.
  Built on today's page because the Server page (#1246) still waits for its
  mockup. Checked in a simulated phone screen, not on an iPhone.
- **2026-12-30** (phone access): **The app is reached from a phone over
  Tailscale Serve, and has been used that way on an iPhone** (phase 1 of
  [the plan](plans/mobile-app.md); [the guide](guides/phone.md)). The backend
  still listens on loopback only, and Funnel, which would publish to the open
  internet, is not used. Serve keeps the `Host` header, the plan's open
  question, so the chat socket's origin check needed no change. Installing the
  app and reply notifications, built the day before, work on the iPhone,
  including with the phone locked. An admin can still open other members'
  chats (`ENABLE_ADMIN_CHAT_ACCESS` stays on, owner decision), and the guide
  says to tell people before they join. Android is untested.
- **2026-12-30**: **Photos can be taken into a chat from a phone** (phase 4
  of [the plan](plans/mobile-app.md)). **Take photo** is in the attach menu
  on touch devices, and the photo goes as a JPEG of at most 2048 pixels on
  its longer side, even with Image Compression off. HEIC, refused since
  #220, is converted to JPEG where the browser can read it, with no added
  dependency. Image Compression keeps a JPEG a JPEG, where every
  image it scaled became a PNG. An image no chosen model can read is still refused; the
  message now names models that can. Checked in Chromium, which cannot read
  HEIC, and not on an iPhone: that needs phase 1.
- **2026-12-29** (notifications): **A phone or browser can be told when a
  reply is ready, failed, or needs an answer** (phase 3 of
  [the plan](plans/mobile-app.md)), off until turned on for each device in
  Settings > Notifications. It is standard Web Push, encrypted and signed
  with libraries the backend already had. The message never holds a title, a
  prompt or a reply; Apple's, Google's, Mozilla's or Microsoft's service
  sees which device, when, how large and the app's address. The server decides whom to tell from
  what open pages report about being on screen, because iOS expects every
  push to be shown. Two things changed for webhooks, notification targets
  and event functions too: a streamed reply that fails now publishes
  `chat.failed`, where it published nothing or `chat.finished`, and a reply
  that stops to ask its user something publishes a new event,
  `chat.needs_answer`. Each reply is announced once. The old switches in
  that tab said they were for completed responses; they never were, and now
  say what they do. Checked against the real backend with a stand-in push
  service, not on an iPhone: that needs phase 1.
- **2026-12-29** (installable): **The web app can be added to a phone's home
  screen and opens there without the browser around it** (phase 2 of
  [the plan](plans/mobile-app.md)). Pages link the manifest. Content keeps
  clear of the notch, the home indicator and the keyboard, a new rule of the
  interface standard (LAY-8). A page that comes back from the background
  asks the server whether its connection still works and reconnects at
  once if not. Settings > General has the steps on a phone. The plan meant to
  drop the manifest's `share_target` as unused; it stays, because the server
  turns what an Android phone shares into a chat (`utils/asgi_middleware.py`).
  Checked in a simulated iPhone screen, not on an iPhone: that needs phase 1.
- **2026-12-29**: **A phone app is planned: the web app made installable, not
  a native client** (owner request; planned, not built). For the owner and
  their household, free of charge, reached over Tailscale. A React Native
  app cannot be both free and used daily on an iPhone: free signing expires
  after 7 days and has no remote notifications, and Expo Go only runs
  projects in development.
  It is still tried, as an experiment in the last phase. Reply notifications
  will carry no chat content. Six phases in
  [the plan](plans/mobile-app.md); the laptop is the server until the
  dedicated one exists.
- **2026-12-24** (Milvus): **An external knowledge source can no longer be a
  Milvus collection, and `pymilvus` is removed** (owner decision). It was the
  last package that needed orjson, so orjson leaves `uv.lock` too. Qdrant and
  pgvector stay. The default install has not had `pymilvus` since
  2026-10-09, so since then Milvus only worked after `uv sync --extra all`.
  A Milvus source saved earlier stays listed, but a search through it fails
  with "Unsupported external knowledge provider: milvus", and it can no
  longer be switched on or off, only deleted (Workspace > Knowledge).
- **2026-12-24** (orjson): **`orjson` and its `ENABLE_ORJSON` setting are
  removed** (owner decision). Every release from 3.10.6 to the latest,
  3.13.0, has a critical advisory with no fix, and the setting was off by default, so the
  backend already used Python's own `json`. A set `ENABLE_ORJSON` is now
  ignored. `pymilvus`, in the `all` extra that the default install leaves
  out, still depends on orjson, so it stays in `uv.lock`.
- **2026-12-24** (`ling3` micro-batch): **`ling3` serves with a micro-batch
  of 512 instead of 256** (profile version 5, owner decision). As served it
  reads prompts 11 to 18% faster, for about 100 MiB more VRAM; it loaded at
  its full 131072 context and answered. Runs from here have a new
  `config_id`. The owner also had the weights of the retired `qwen38` and
  `qwen25c` deleted, so restoring any retired profile now needs a download.
- **2026-12-24** (local models): **Local evaluation is down to `qwen4` and
  `ling3`; `qwen38`, `qwen36`, `qwen25c` and `qwen3c` are retired** (owner
  decision). They are archived in the app, not deleted, so their runs stay
  and any can be restored. The weights of `qwen36` and `qwen3c` were already
  gone from the laptop; those of `qwen38` and `qwen25c` are still on disk. The same day's
  pre-screens found no better setting for `qwen25c`
  or, beyond noise, for `qwen4`. `ling3` reads prompts 11 to 18% faster as
  served with a micro-batch of 512 instead of 256; its profile is unchanged
  until the owner decides. A pre-screen of `qwen38` that was running was cancelled.
- **2026-12-24** (interface checks): **The Playwright suite scans pages for
  accessibility and compares pictures of `/ui`,** the two checks the
  interface standard listed as planned. The scan is axe's WCAG 2.2 A and AA
  rules on `/ui`, a chat and eleven pages, in dark and light; it found
  nothing to fix, and one case is left out (initials drawn as a profile
  picture, which axe takes for a button's label). `/ui` is compared by
  section, at 1440 and 390 px, in dark only, so a failure names the part
  that changed. The 22 pictures are about 4.7 MB in the repository, and a
  meant change to a shared component now records new ones. Adds
  `@axe-core/playwright` (MPL-2.0) as a dev dependency.
- **2026-12-24** (`ling3` files): **`ling3` now gets attached files whole
  (#1262).** Its Workspace entry on the owner's install has the upload mode
  Entire document and a context window of 131072, the context its profile
  serves, set by the agent account at the owner's request. Nothing else in
  the entry changed. The reason is
  [the experiment](../experiments/ling3-files-and-tools/report.md): it
  answers far better from the whole file than from retrieved passages, and
  its prompt processing is fast enough to read one. A file that would not
  fit the window is searched instead. This completes
  [the per-model file context plan](plans/per-model-file-context.md); other
  models keep the account's setting.
- **2026-12-24** (effort): **The chat has a reasoning-effort menu in the
  message box, offering what the served model supports (#1264).** It edits the
  chat's existing `reasoning_effort`, which llama-server honours per request,
  so changing it needs no reload and changes no `config_id`. The levels come
  from llama-server's `GET /props`, asked afresh each time because another
  profile may have been served; a cloud model is offered every level, by the
  owner's decision, since its provider does not say. Two things were found on
  build 13085: `ling3` has no levels but can turn its thinking off, so its
  menu is Default and Off; and a template that only writes the level into its
  prompt, as gpt-oss's does, makes llama-server report all seven levels it
  probes, `none` included, although the model still thinks at `none`. Such a
  template is offered Low, Medium and High, without Off. The benchmark part
  of the issue (every run records its effort) stays with phase 3 of
  [benchmarks.md](plans/benchmarks.md).
- **2026-12-24** (updates): **The desktop app offers updates and applies them in
  place (phase 3, the last, of
  [desktop-start-options.md](plans/desktop-start-options.md)).** With
  Automatically Fetch Updates on, it compares what runs with the checkout and
  GitHub's `main`, and shows "Update available" at the top right of the page.
  The comparison is of file contents through git, not of commits, so it finds
  a manual `git pull` and ignores a commit of what already runs. A click
  applies the least that will do: a page reload, a new backend process, or a
  full restart. The served model stops only when `benchmarks/serving/` changed
  or everything restarts. The backend is replaced by uvicorn's own reloader,
  pointed at a folder with one file in it, because that needs no Makefile
  change and leaves the services up. This is the first capability on the
  page-to-app bridge: the page sends only the number of the offer it was
  shown. Unsaved work is never thrown away by an update that only reloads: the
  page then keeps it and offers Reload. The interface standard gains FBK-5 for the notice, since toasts and
  banners each mean something else. Of `infra/`, only what `make backend`
  reads counts, which narrows the plan.
- **2026-12-24** (latest): **A restarted backend takes back the model it was
  serving (phase 2 of
  [desktop-start-options.md](plans/desktop-start-options.md)).** The served
  `llama-server` already outlived a restart, but the new backend did not know
  it: Serve read "Stopped", and closing the app left it holding the GPU. The
  Serve page's server and its recorder are now started outside asyncio, whose
  subprocess kills a running child when its handle closes; the server writes
  its own log file; and a record names both by pid and start time. A file was
  chosen over a table because it describes processes of this machine, not
  results. Nothing passed to `llama-server` changed, so neither did any
  `config_id`. A refresh marker lets the desktop's backend stop everything
  but the model when it is only being replaced, `/api/version` gives each
  process an id, and `/api/running` says what a restart would end. The docs
  had said that a tune sweep outlives the backend; it never did since it
  became a task of the backend's process, and they now say so.
- **2026-12-24** (later): **The desktop app asks for start options before it
  starts anything (phase 1 of
  [desktop-start-options.md](plans/desktop-start-options.md)).** Start
  Options opens first, with verbose boot and "Don't ask again"; both are kept
  in `config.json` and in File > Settings. Verbose boot folds the progress
  steps so the log gets the room, since the window's fixed size is what makes
  tiling compositors float it. Restart now, Retry and a remote server skip
  the window. The updates option joins it when updates are built (phase 3).
- **2026-12-24**: **Start options and in-place updates planned for the
  desktop app ([docs/plans/desktop-start-options.md](plans/desktop-start-options.md));
  planned, nothing built.** The owner asked for a Start Options window that
  opens first, with "Automatically Fetch Updates", "Enable verbose boot" and
  "Don't ask again", all kept in File > Settings. The owner decided that an
  update covers the backend and the interface, comes from GitHub's `main`
  (fast-forward only) or from changes in the checkout, and never applies
  itself: an "Update available" notification waits for a click, and warns
  first when something is running. A served model keeps running unless the
  update changes how models are served or needs a full restart; chat
  replies, Tests, Tune sweeps and pre-screens stop, since they live in the
  backend process. That needs the backend to take back a `llama-server` an
  earlier process started, which it cannot do today. The page-to-app bridge
  gets its first native capability, limited to showing and applying an
  update.
- **2026-12-19** (latest): **The chat's model picker serves a local
  model (#1272, phase 2 of
  [local-models-in-picker.md](plans/local-models-in-picker.md)).** The
  picker groups models under Cloud and Local; a local model that is not
  served stays listed for admins, dimmed and labelled "Not being served",
  and choosing it opens a dialog that names what would stop before Serve
  now switches the server and, once the model has loaded, the chat. The
  standard gains the pattern of a choice that cannot be taken now but can
  be made ready: it stays choosable and says why in words. The picker also
  hides such a model from anyone but an admin, as the backend does, and
  `@` in the input offers only served models.
- **2026-12-19** (later): **The model list marks local models, and one
  action switches the served model (#1271, phase 1 of
  [local-models-in-picker.md](plans/local-models-in-picker.md)).**
  `/api/models` marks a model local when its id or its Workspace entry's
  base model is a serving profile's alias, and served when the local
  connection lists that alias; anyone but an admin no longer sees a local
  model that is not served, which also removes an entry that could only
  fail. The marking and the filter sit in the route, not in
  `get_all_models`, whose list is shared with every chat request.
  `/benchmarks/serve/switch` stops the confirmed benchmark jobs and the
  current server and starts another profile, and `/serve/check` reports
  `ready` from `llama-server`'s `/health`. The picker that uses them is
  phase 2 (#1272).
- **2026-12-19** (later): **New chat tools planned
  ([docs/plans/chat-tools.md](plans/chat-tools.md)); planned, nothing
  built.** The owner compared the app's builtin tools with a reference
  list of another assistant's session tools and asked for one plan for
  every gap. Most reference tools already had a counterpart here. The plan
  adds: tool search (most tools offered by name only and loaded on
  request, a per-Workspace-entry setting that stays off until measured);
  background sandbox jobs past the 300-second limit (an admin limit of 60
  minutes by default, one per chat, run as a second guest user so the
  kill-after-every-command guarantee is kept, and the chat resuming on its
  own when a job ends); paging for `fetch_url`; a builtin `preview_data`
  tool; `replace_all` on `str_replace` and PDF pages in `view`; and
  display widgets (a chart, a quiz, a comparison card and a sandboxed HTML
  widget). Widgets that fetch outside data (weather, sports, places,
  products) were left out, since each would send queries to a third party.
  The benchmark harness's spec will hash tool schemas as well as names, so
  a changed schema can no longer share a sha with the old one. Ten phases,
  under one parent issue; whether the work runs with the owner present or
  unattended is still to be decided, and until it is, the owner is
  present, phase by phase.
- **2026-12-19**: **Local models in the chat's model picker
  ([docs/plans/local-models-in-picker.md](plans/local-models-in-picker.md),
  #1240); planned, nothing built.** The picker lists only what the
  connections return, so while one local model is served the others are
  missing, and a Workspace entry on a local model that is not served shows
  anyway and fails. The owner decided on 2026-12-18: list the local models
  that have a Workspace entry; show them to admins only, everyone else
  seeing only what is served; group the picker under Cloud and Local;
  dim a model that is not served, and offer to serve it from a dialog; and
  switch the chat to it once it has loaded. On 2026-12-19 the owner
  approved the plan and decided that a running Tests job, Tune sweep or
  pre-screen is named in the dialog and stopped only when confirmed. Two
  phases: the backend (which models are local and served, and one switch
  action), then the picker and its dialog.
- **2026-12-19**: **The chat's side panel is "Activity", and a chat's code
  folder is its "sandbox" (#1238).** Two things read as "Workspace": the
  left sidebar's Workspace page (models, knowledge, prompts, tools, skills)
  and, inside a chat, the folder its code runs in, which the chat sidebar's
  Files tab, the canvas's Save to workspace and the deletion dialog called
  the chat's "workspace". The owner decided on 2026-12-18 that the chat
  sidebar is renamed **Activity** and that the chat calls that folder the
  **sandbox** everywhere, so "Workspace" means only the left sidebar's page.
  The panel's button, title, close and resize names, the Context meter's
  description, the Controls shortcut's name, the Files tab, the canvas's
  Save to sandbox and its dialogs, and the deletion dialog
  ("Sandboxes waiting for your answer") say so now. Unchanged: the
  sandbox's real path, `/workspace`, which file paths and the root zip
  (`workspace.zip`, named by the server) still show; code identifiers
  (`ChatSidebar`, `workspace` routes and types); server messages; and the
  admin settings, which speak to an administrator about the sandbox's
  workspaces.
- **2026-12-18** (last): **One plan for the Benchmarks section
  ([docs/plans/benchmarks.md](plans/benchmarks.md)); planned, nothing
  built.** Three benchmark plans of December (the rework, chat mode and
  retrieval) had never been checked against each other, and the owner asked
  for one. They reached into the same section: the rework's Run page held
  Serve, Live and Tests while chat mode moved serving out; chat mode and the
  rework would each have rebuilt the Tests form; and retrieval's page had no
  place in the rework's structure. The owner decided: fold in the rework's
  phases 3 to 7, chat mode, retrieval and math and statistics phases 3 and
  4; build the layout first (one approved mockup with a top-level Server
  page and a Retrieval page), then the back ends, then each page once inside
  it, then retrieval end to end; one parent tracking issue, with the
  still-valid phase issues moved under it and the four old parents closed as
  superseded (parent #1265, phases #1253, #1243, #1244, #1248 to #1250,
  #1259, #1260, #1254, #1246, #1255 to #1257, #1266 and #1251; #1242,
  #1245, #1247, #1252 and #1258 closed). The owner also chose to retire the old plan files; they stay
  at their paths, marked superseded, because applied migrations and older
  decisions entries cite them, and both are append-only. Every decision in
  them holds except where the new plan's conflicts table settles it.
- **2026-12-18** (latest): **Every feature is tracked on GitHub by a parent
  issue with a sub-issue per phase.** The owner had lost track of which
  features were in progress as more of them started, and wants to see that
  on GitHub without reading the plans. The `workflow` skill's intake now
  opens, with every plan, a parent issue labelled `tracking` (a new label)
  and one sub-issue per phase, and each phase PR closes its sub-issue.
  Parents were opened the same day for the plans with work left: benchmark
  chat mode (#1242), retrieval benchmarks (#1247), the Benchmarks rework
  (#1252) and the math and statistics benchmarks (#1258), plus #1261 (agent
  account phase 3) and #1262 (ling3's file-context setting), single-step
  items tracked without sub-issues. A GitHub
  Project board over them is set up by the owner, since a session can reach
  only repository endpoints.
- **2026-12-18** (later): **Retrieval is to be benchmarked on its own and
  end to end, and the embedding model is to become Qwen3-Embedding-0.6B;
  planned, nothing built
  ([docs/plans/retrieval-benchmarks.md](plans/retrieval-benchmarks.md)).**
  The owner wants the embedding models and the retrieval system tested, not
  only the chat models, as a plan of its own beside
  [benchmark-chat-mode.md](plans/benchmark-chat-mode.md). The owner decided:
  retrieval scored on its own first (recall, nDCG and MRR over a public set,
  SciFact the first candidate), then graded chat tests with attached
  documents; the owner's own documents later; sentence-transformers models
  and models served by `llama-server` both compared now, the latter on a
  second, CPU-only `llama-server` on port 8092 so the chat model keeps the
  GPU; and a Retrieval page in Benchmarks. The owner first chose to switch
  the embedding model to Qwen3-Embedding-0.6B, believing the app ran
  all-MiniLM-L6-v2 (only the code default); told the same day that it
  already runs `BAAI/bge-m3` with the bge-reranker-v2-m3 reranker, the owner
  chose to measure Qwen3-Embedding-0.6B and Qwen3-Reranker-0.6B against
  them first and switch to the winner, kept in-process so retrieval never
  depends on a running `llama-server`. Phase 2 then measures the reranker, the
  candidate count, chunking and hybrid search against that setup, prompted
  by the 2026-12-10 ling3 experiment, where every retrieved chunk was
  irrelevant. Knowledge holds nothing that matters yet, so the reindex is
  cheap. This replaces the
  roadmap's plan to tune the retrieval settings as an experiment.
- **2026-12-18**: **Benchmarks are to test the assistant as a temporary
  chat by default, and serving is to move to a Server page of its own;
  planned, nothing built
  ([docs/plans/benchmark-chat-mode.md](plans/benchmark-chat-mode.md)).**
  The owner wants a scored item answered the way a chat answers it, since
  what is being chosen is the model with its harness, tools and sandbox,
  not the bare model. The harness of 2026-10-24 already runs items as
  `temporary:` chats through the pipeline, but only through the API, and
  only with the sandbox's four code tools. The owner decided: chat mode
  becomes the Tests default, with the bare model kept as an option and Tune
  left bare; the model gets every tool a chat offers except web search
  (`fetch_url`, `ask_user`, the automation and calendar tools and `notify`
  are excluded with it, as a lookup or an act outside the item), running as an empty
  benchmark user that cannot sign in, so the tools cannot reach the owner's
  notes, chats or memories; runs may target OpenRouter entries, kept apart
  from local results everywhere, so the harness can be exercised before the
  inference server exists; and Serve and Live leave Benchmarks for a
  top-level Server page. It is a flag on the one chat pipeline, not a copy.
  This revises D3 and D4 of
  [benchmarks-through-the-app.md](plans/benchmarks-through-the-app.md),
  whose planned Tests switch (PR 2) is built here instead, and the Run page
  of [benchmarks-rework.md](plans/benchmarks-rework.md) (decided
  2026-12-10), which now holds Tests only.
  The owner also set the Arena's direction, to be planned later: the
  benchmarks make a short list, then blind side-by-side replies in ordinary
  chats over a week or two pick among it, and Results shows both.
- **2026-12-18**: **The PR gate allows a cloud session's PR-body footer.**
  A cloud session appends `_Generated by [Claude Code](https://claude.ai/code)_`
  to every PR body it opens or edits, and re-appends it after each edit, so
  every PR from a cloud session failed the gate's attribution check (#786
  had added the footer to it) until the owner deleted the line by hand. The
  owner decided that cloud sessions may carry it and local sessions, which
  `.claude/settings.json` configures to add no attribution, should not. The
  gate (`.github/scripts/pr_gate.py`) now removes that exact footer from the
  end of a PR body before checking, only when it stands alone on its line;
  the footer elsewhere in a body, with other text on its line, in a title or
  in a commit message, any other wording of it, and every other attribution
  still fail. The gate cannot tell a cloud session from a local one, so a
  local session writing the footer by hand would pass; AGENTS.md forbids it. A squash
  merge copies the PR body into the commit, so such commits on `main` carry
  the footer.
- **2026-12-17**: **No raw input is left but one accepted exception, and
  the interface standard's ratchet is at its floor (part 5 of 5).** Nine of
  the last ten counted uses were replaced: the chats search is a composite field like the lists' search,
  with a bare `Input`; the import URL and an external knowledge base's test
  query are the shared `Input`; a prompt variable's checkbox is the shared
  `Checkbox`; the prompt command's field is a bare `Input` in its composite
  box; and a comment that named a file input was reworded. A note's title
  and a knowledge file's inline rename are bare fields, which FRM-4 now
  names: a field that stands in for the text it edits has no edge, and shows
  the plain focus outline. The canvas demo's sample page holds a range input
  in the HTML it renders, which is not a control of the app; the owner
  accepted it on 2026-12-17 as the second exception, beside the custom
  message action's icon accepted on 2026-11-14. Of the 67 uses the ratchet
  counted at the start of this work (18 `text-opacity`, 14 `native-select`,
  35 `raw-input`), 66 are replaced and the canvas sample's input is
  accepted; the two exceptions are all that remain.
- **2026-12-17**: **Settings and admin forms use only shared fields;
  the shared `Input` gains a bare variant (part 4 of 5).** The text field
  inside a composite field (a box that draws the edge around a field and a
  button, as a secret's show button) is now `Input variant="bare"`, as the
  owner decided on 2026-12-17: it draws no edge, fill or focus of its own,
  which the box draws. The secret fields of the settings forms and of a
  plugin's settings use it. The fields that drew their own edge with a
  class (the floating actions and image size in Interface, the webhook
  dialog in Events, a sub-agent limit, the embedding model, and the Ollama
  and provider model fields) are the shared `Input` and `Textarea`, and
  their checkboxes the shared `Checkbox`; the embedding model and the
  Ollama and provider model fields, which were a compact 28 px, are now
  the standard field's height. The classes that
  imitated a field (`settingInputClass` and `settingTextareaClass` in the
  settings controls, and four local ones in the model management dialogs
  and Interface's dialogs) are removed, and with them the last faded
  disabled text. The
  ratchet counts 10 `raw-input` uses and no `text-opacity`, so 10 counted
  uses remain.
- **2026-12-17**: **A number on a scale and a colour have shared
  components (part 3 of 5).** The interface standard counted the three
  range inputs (the BM25 weight, a model parameter's slider and the UI
  scale) and the two colour inputs (a plugin's colour setting and the
  calendar dialog's custom colour) as raw inputs, but had nothing shared
  to put in their place. As the owner decided on 2026-12-17, `Slider`
  (`components/ui/slider.tsx`, on Radix Slider, in the standard's tokens)
  replaces the range inputs, and `ColourInput`
  (`components/ui/colour-input.tsx`) keeps the browser's own colour picker,
  which nothing replaces, inside a field's edge and focus ring. The
  `Slider` is disabled by a disabled fieldset around it, as a native range
  is, since the settings that save at once hold their fields that way
  while a save is pending. FRM-4 names both, and `/ui` demonstrates them.
  The ratchet counts 29 `raw-input` uses where it counted 35, and 33
  counted uses remain.
- **2026-12-17**: **No native select is left; the interface standard's
  styling and demo for one are removed (part 2 of 5).** `SettingSelect`
  (`components/settings/controls.tsx`), which 27 settings fields use, is
  now the shared Radix `Select`: it still takes `<option>` children, maps
  an empty-string option to a stand-in value as `SelectField` does, shows
  a disabled empty-string option as the placeholder while nothing is
  chosen, and leaves out a hidden one. A required one with nothing chosen
  (a new banner's type) still stops the save; since the browser cannot
  point at Radix's hidden form select, it takes focus and says 'Required.'
  under it. The six other native selects (a
  valve's choices, a notification target's delivery, a memory's type, a
  prompt variable's choices, a server-asked choice and the workspace to
  remove) use it too. With none left, the native-select rules in
  `standard.css` (edge, fill, radius and least height, the touch height and
  the 16 px touch type), the `/ui` 'Native select' demo and FRM-4's
  paragraph about native selects are removed, as the owner decided on
  2026-12-17; the `/ui` example keeps the compact shared Select. The
  ratchet counts no `native-select` use, and 39 counted uses remain.
- **2026-12-17**: **The interface standard's last 67 counted uses are
  being removed in five pull requests; the first replaces faded text.**
  The ratchet still counted 18 `text-opacity`, 14 `native-select` and 35
  `raw-input` uses. The owner settled the split and the treatments on
  2026-12-17: (1) `text-opacity`; (2) `native-select`, removing the `/ui`
  native-select demo, its styling in `standard.css` and FRM-4's paragraph
  once no native select is left; (3) a shared Slider and colour input for
  the three range and two colour inputs; (4) and (5) `raw-input`, with the
  shared `Input` gaining a bare variant for the field inside a composite
  box. Comments that only mention `<select>` or `<input>` are reworded; the
  range input in the `/ui` canvas demo's sample page, which the app did not
  write, is to be the one new accepted exception. Part one replaces 14 of
  the 18 `text-opacity` uses (the other 4 sit on raw inputs, so they go
  with parts 4 and 5): disabled text takes `--foreground-disabled`, an
  optional mark the muted foreground, and a state is said in words (a
  webhook's 'Off' badge, as the workspace lists do; 'Admin default' beside
  an inherited switch; 'Sending…' under an unconfirmed channel message).
  A list loading its next result stays at full contrast, `aria-busy`, and
  its count line reads 'Updating…' (DAT-2); a hovered chart dashes a
  series with no value at that point instead of fading it below 3:1
  (COL-8). The looping 'online' ping beside a user is removed, since
  MOT-1 lets nothing move on its own but a skeleton and a spinner; the
  still dot stays.
- **2026-12-14**: **A chat's offered skills are in the sandbox (skills
  plan, Phase 4).** Before each `bash` and `view` call the backend copies
  the skills a chat offers, `SKILL.md` and files, into a second read-only
  mount at `/workspace/skills/<id>/`, beside `/workspace/uploads`, so a
  skill's scripts run with `bash` and write only to the rest of
  `/workspace`. The copy is skipped when no skill or file changed, is
  dropped when the sandbox stops, and stops at the uploads' 200 MiB:
  the latest message's chips first, then the ids a sub-agent, timer or
  approval carries from its parent (so a sub-agent keeps its parent's
  order; the plan named only chips, entry and the rest), then the
  entry's skills, then the rest by name; a skill left out gets a note in `bash`'s stderr, and
  `view_skill` says it is not in the sandbox. `view_skill` names the
  folder again, only for a skill that was copied. Sub-agents share the
  parent's sandbox and its mount. Checked on this host with the Kata
  acceptance test (`tests/test_sandbox_skills_kata.py`, a module-level
  skip unless `LLLM_TEST_KATA=1`, like the uploads one): the mount is
  read-only virtiofs, a skill's script runs as UID 1000 and writes its
  result to `/workspace`. Two limits: that the host side of the share is
  read-only is assumed from the uploads mount, since it cannot be seen
  without root; and an admin in another user's chat may be told a skill
  is in the sandbox when the owner check left it out (the `bash` note is
  right). A sub-agent, which uses its parent's sandbox and copies
  nothing itself, is told to look in `/workspace/skills` rather than
  that a skill is there.
- **2026-12-14**: **Models see the available skills and load one on
  their own (skills plan, Phase 3).** With builtin tools on, a chat now
  offers the model every enabled skill the user owns or was granted,
  less any whose `SKILL.md` sets `disable-model-invocation: true`, plus
  the model entry's skills and the message's chips even if flagged (D3).
  The manifest lists id, name and a description cut to 300 characters,
  with one line telling the model to load a fitting skill with
  `view_skill` before starting. `view_skill(id, path)` refuses an id that
  was not offered, returns `SKILL.md` with the skill's file list, and
  reads one file by path (text up to 256 KiB). Sub-agents, timers and
  approvals carry the same set. Without builtin tools, only the entry's
  skills and the chips go in whole; `skill_ids` a request sends itself
  no longer go in whole then (the web app and the desktop app never send
  them), so an API caller without a session that sent them now gets
  none. A skill saved before Phase 2, whose `meta` has no flags, is read
  from its `SKILL.md` frontmatter instead. `view_skill` does not mention
  the sandbox until Phase 4 puts the files there. Three choices made
  while building: an admin is offered the skills they own or were
  granted, not every skill the `/` menu shows them, so one admin's chats
  never carry every user's library; a request that sends its own `tools`
  gets no manifest, since `view_skill` is not among them; and the
  benchmark harness opts out of the wide set, so a measured configuration
  never depends on whose skills exist. For an entry with skills, harness
  runs now get those skills in whole instead of a manifest whose
  `view_skill` the harness removed, which changes the system prompt's
  sha: runs either side of this change are not comparable for such an
  entry, and the spec sha keeps them apart. The chat goldens
  (`chat_payload.json`, `tool_loading.json`) were re-recorded for the
  manifest, as D8 pre-approved.
- **2026-12-14**: **A skill is a folder, and skills can be uploaded
  (skills plan, Phase 2).** A skill keeps its `SKILL.md` in
  `skill.content` and now holds other files in a new `skill_file` table
  (bytea in Postgres, so a skill lives and is backed up with the
  database). `SKILL.md` frontmatter is parsed on the server on every
  write: `disable-model-invocation` and `user-invocable` are stored in
  `meta` (Phase 3 reads the first; the `/` list already honours the
  second). Skills saved before this change carry no flags until they are
  saved again; there is no backfill. The skill editor lists a skill's files with Add, View,
  Download, Delete and Download as zip, and Workspace > Skills gains
  Upload skill for a `.zip`, a folder or a `.md`, previewing what it
  would create and asking Replace or Cancel for an existing id (D4, D5).
  Two choices were made while building. macOS Finder's `__MACOSX/` and
  `.DS_Store` (and Windows' `Thumbs.db`, `desktop.ini`) are ignored in an
  upload rather than refused as files outside a skill folder, since a zip
  made by Finder always holds them. And a whole upload is held to one
  skill's limits (500 files, 50 MiB), so a zip of many skills cannot make
  one request hold several times 50 MiB in memory; a larger set is
  uploaded in parts.
- **2026-12-14**: **`/` in the chat box offers skills; prompts move to
  the `+` menu (skills plan, Phase 1).** Typing `/` lists the enabled
  skills the user can read (less any whose `SKILL.md` will say
  `user-invocable: false`, which Phase 2 parses). A picked skill becomes a
  chip; on send the message carries one `</id|Name>` tag per chip in
  front, which the backend already read and strips before the model sees
  the text. Saved prompts are inserted from **Insert prompt** in the `+`
  menu, with their `{{variables}}` filled as before. The backend now reads
  skill tags from the latest user message only
  (`extract_skill_ids_from_messages`): a skill picked in an earlier turn
  had been put in whole again on every later one, and the owner chose
  "that message only" (D6). A sent message, and its edit box, show the
  skills as labels and never the tag. The labels are not links, a choice
  made while building: the skill may since have been deleted or unshared,
  and the label records what was used. The prompt pages' help text says
  the `+` menu instead of `/`.
- **2026-12-13**: **Skills plan: `/` for skills, folder skills with
  upload, models that load skills on their own.** The owner asked for
  four changes to skills and settled eight decisions (D1-D8 in
  [docs/plans/skills.md](plans/skills.md)): prompts leave `/` for the
  `+` menu; a skill's other files reach a model both through a read-only
  `/workspace/skills/<id>/` sandbox mount and through `view_skill` by
  path; a model sees every enabled skill the user can read unless its
  `SKILL.md` sets `disable-model-invocation: true`, and `view_skill`
  loads only what it was offered; upload takes a `.zip`, a folder or a
  `.md` (500 files, 10 MiB a file, 50 MiB a skill) and asks Replace or
  Cancel on a clash; a skill picked with `/` is for its own message; the
  owner is present for the run; and re-recording a chat golden changed by
  the manifest is pre-approved. Four phases, one PR each. The plan merged
  as #1214 without its own decisions entry and roadmap line, which the
  workflow (revised the same day) requires of a plan PR; this entry and
  its timeline line, added with Phase 1, make up for it.
- **2026-12-14**: **A sub-agent's note sits above its message box and
  can be closed.** The owner asked for it, after the chat-visibility plan
  (Phase 3) had put it at the top of a sub-agent's chat, where it sat
  between the header and the conversation and could not be dismissed.
  It now goes in the message box's top slot, above the plan, with a close
  button. Closing it holds in that chat for the browser session
  (`sessionStorage`, as the plan's collapse choice is kept), so a later
  session shows the link back to the parent again.
- **2026-12-13**: **Agent work leans on CI for the full suite, and every
  agent PR gets Auto-fix.** The owner found the workflow skill spent too
  much time and too many tokens on checks CI repeats. The owner does not
  read the code, so a review stays, but only for what CI cannot judge.
  Section A of the workflow skill changed:
  - Before pushing, an agent runs `make lint` and the tests its change
    touches, not the whole of `make check`. CI runs all of it on every PR,
    and auto-merge never merges a red one. The full local run stays for
    changes to the Makefile's check targets or a test runner's
    configuration.
  - The `reviewer` agent no longer re-checks the PR gate, lint, types,
    baselines, diff coverage or the UI ratchet. It checks correctness,
    whether the tests assert what was asked, the docs, the serving
    fingerprint and the project's principles. It runs on Sonnet, on Opus
    for authentication, sessions, tokens, permissions, the sandbox, the
    desktop bridge, migrations or the fingerprint. It is skipped for
    documentation that describes no code and no rule (a report, the
    decisions log, the roadmap); docs about how the code behaves or the
    repo's rules, and plans, still get it.
  - `make pr-gate PR=<n>` is no longer a step after opening a PR. The
    gate is predicted from the diff before pushing, and CI's check judges
    it.
  - A red PR neither merges nor tells anyone, so relying on CI needs a
    watcher. The owner required that a failed check never go unnoticed.
    The session opening a PR (always the main session, never a subagent)
    turns on the desktop app's Auto-fix and confirms it reads on for that
    PR. Without the app's PR tools, it falls back to a Monitor on
    `gh pr checks` and tells the owner. It no longer watches checks
    itself while Auto-fix is on. What it cannot fix goes to the owner as a
    push notification. An unattended run's cron also reads every open PR's
    status, so a failure that came in while the session was rate-limited
    is still caught. A session never archives itself or hands off while
    its PR is open without notifying the owner, and a subagent never
    opens a PR.
  - A feature's approved plan now always lands first, in its own docs PR
    with no code and with its own decisions entry, which merges before
    phase 1's PR opens. Until now it could ride in phase 1's PR.
- **2026-12-13**: **One chat sidebar replaces the Agents, Files and
  Controls buttons.** docs/plans/chat-sidebar.md, asked for and approved
  by the owner on 2026-12-12. One always-shown button in the chat header,
  with a badge counting running sub-agents and the changed-parameters
  dot, opens a sidebar with five tabs (Plan, Agents, Files, Context,
  Controls), remembering the last.
  - The context meter beside Send opens Context in place of its popover.
  - The Controls shortcut opens Controls.
  - The plan pinned above the message box became plain grey step-style
    lines with no box.
  - The owner chose tabs over stacked sections, and Controls and the
    context breakdown folded in. The plan also stays pinned, so it is
    seen without opening anything.
  - Decided in building: the sidebar closes when the chat changes
    (Controls used to stay open), and every tab shares one remembered
    width.
- **2026-12-13**: **Fixes from the chat-visibility real checks.** A
  check with OpenRouter `qwen/qwen3.8-flash` on the owner's stack, as the
  agent account, found three bugs. Four fixes, made together:
  - A sub-agent stopped from the Agents tab no longer has "Sub-agent
    cancelled." written over its stopped reply. That error box offered
    Retry for something the owner chose to end. The error stays only for
    a stop before the reply began.
  - A plan step that a stopped or failed reply left in progress shows as
    to do while no reply runs (display only; the stored plan is
    unchanged).
  - The Files tab leaves out the app's own `/workspace/.lllm`, and
    listing it is a 422, as the zip already did.
  - Stop on a parent reply no longer starts a new reply from sub-agent
    results queued while it ran. That new reply took a task id the Stop
    never saw, so the reply seemed to go on. The owner approved
    re-recording the four cancel cases in
    `tests/fixtures/chat_completion.json`, which recorded those calls.
    The owner chose that a parent's Stop leaves its running sub-agents
    running.
- **2026-12-12** (Phase 4): **A chat's workspace is browsed in a Files
  tab.** docs/plans/chat-visibility.md, Phase 4. The Workspace panel's
  Files tab lists the chat's `/workspace` a folder at a time, opens a file
  read only in the canvas, and downloads a file or a folder as a zip
  (`GET /api/v1/sandbox/chats/{id}/tree`, `/file`, `/zip`;
  `sandbox/browse.py`). The build settled what the plan left open:
  - the zip is built in `/workspace/.lllm/zip` and removed after, not in
    the guest's `/tmp`: the file reader reads only under `/workspace`,
    and `/tmp` is a 256 MiB tmpfs, below the 500 MiB cap;
  - it is made by a fixed Python script, not `python3 -m zipfile -c`,
    which follows symlinks and opens FIFOs; only the data image has
    Python, so a zip on the web image answers 503;
  - the listing is read in 16 KiB pages under one hold of the lock, since
    an exec's output is capped at 20,000 characters;
  - a chat that never had a sandbox is not started: its root lists empty,
    so opening the tab never creates a workspace against the owner's cap;
  - any symlink on a path is refused, and a single file downloads up to
    500 MiB, matching the zip; since each is held in memory, at most two
    such reads run at once across the server, and the canvas asks for at
    most its 10 MiB view limit;
  - a zip holds the chat's lock while it runs, up to 120 s, so a reply's
    tool calls wait behind it;
  - a sub-agent's chat shows its parent's workspace only when the parent
    is the user's own chat.
- **2026-12-12** (Phase 3): **A chat lists its sub-agents, and the owner
  can write to a running one.** docs/plans/chat-visibility.md, Phase 3.
  The parent chat's Workspace panel (the side panel's third occupant) has
  an Agents tab fed by `GET /api/v1/chats/{id}/subagents` and
  `chat:subagents` events; Stop reuses the chat task-stop path, since a
  sub-agent's task is registered under its chat id. Two choices the plan
  did not settle in detail: (1) a message to a running sub-agent is kept
  in its reply's output as an `open_webui:owner_message` item, turned
  into a user message for the model, rather than as a user message in the
  chat's message tree, which cannot take a new message in the middle of a
  reply; (2) the inbox is a Redis list that the run opens as it starts
  and a Lua step pushes to only while it is open, and the reply closes it
  before its last look, so a message is either answered or refused (409,
  after which the chat takes it as any chat does), never lost in between.
  A message in a finished sub-agent's chat uses the parent's sandbox,
  looked up at the request's first sandbox call rather than as it is
  saved, so an ordinary chat makes no extra query. The
  sub-agent delegation golden file was recorded again for the new event
  and meta field, under the owner's pre-approval for fixture edits a new
  event or field requires.
- **2026-12-12** (Phase 2): **The chat shows how full the context window
  is.** docs/plans/chat-visibility.md, Phase 2. Before each model request
  the reply sends `chat:context` with the request's estimated size by part
  (system prompt, tool schemas, earlier messages, the reply's steps, the
  summary of earlier steps), the window (served, else the entry's) and the
  compaction threshold, and again with the size the model server measured
  once the response reports it; the latest reading is stored on the
  message as `context`. A ring beside Send shows it (interface standard
  CNT-7). The plan left its colours open; the run made a request past the
  threshold the warning colour and only a full window the danger colour,
  because COL-3 keeps danger for failure and passing the threshold only
  means earlier steps are about to be summarized. The
  streaming golden file was recorded again for the new event, as the
  owner pre-approved for this phase.
- **2026-12-12** (later): **A model that cannot take images is sent a
  note in place of each image.** A `qwen4` reply ran 2 h 45 min, compiled
  its PDF, then opened two rendered pages with the `view` tool. llama-server
  serves every profile without a multimodal projector, so it refused the
  next request ("image input is not supported"), and Continue or any later
  message failed the same way, since each replay sends the stored images
  again. A request holding an image now has each one replaced by a note
  when the model's entry has Vision turned off or its connection's
  `GET /props` reports `modalities.vision: false`; the user message a replay
  builds from tool results' images ("Please analyze them") becomes one note
  telling the model to check those files another way. Unknown counts as
  able, so cloud connections are unchanged. Serving with `--mmproj`
  instead would need a projector file, and none is on disk for any
  profile; giving a model image input stays a serving change to make
  when wanted.
- **2026-12-12** (later): **A command's step is titled by the model's
  own one-sentence description of it.** Asked by the owner on 2026-12-12
  while Phase 1 of docs/plans/chat-visibility.md was built, to make a
  long reply easier to follow. The sandbox's `bash` tool gains a
  `description` argument ("one short sentence in plain words saying what
  the command does"); the reply shows it in place of the command's first
  line, and the command stays inside the step. By the owner's choice the
  schema the model sees marks it required, so models give it, while the
  function keeps a default, so a call without one still runs its command
  rather than failing. The tool's schema changes for every caller,
  benchmark harness runs through the chat pipeline included, by one
  required argument.
- **2026-12-12**: **The model's plan is shown above the composer, and
  the model is told to keep one.** docs/plans/chat-visibility.md, Phase 1
  of four approved by the owner on 2026-12-12 after a `qwen4` chat ran six
  sub-agents for an hour while showing almost nothing. The `create_tasks`
  and `update_task` tools already stored a checklist on the chat and sent
  `chat:message:tasks`, but nothing showed it. Now the chat page pins the
  plan above the message box (interface standard CNT-6), the calls are one
  line each in the reply, and the tools' descriptions plus a short
  system-message note, sent only when the tools are offered, say to plan
  work of three or more steps and mark each step as it starts and ends.
  The note is kept out of temporary chats and benchmark runs, so measured
  runs and `assistant.txt` are unchanged. Checked on 2026-12-12 against
  the running backend with OpenRouter `qwen3.8-flash`, which made a plan
  of six steps from a plain request but, without the note, never marked
  one done. Next: the context meter (Phase 2).
- **2026-12-11** (later): **A reply resumed after an approval or an
  answer compacts its steps too, and a continued reply sends its stored
  steps once.** The follow-up recorded in
  docs/plans/in-reply-compaction.md. The request that resumes a paused
  reply is built outside the reply's loop, so ask mode never compacted.
  Every continue of a reply with stored output now leaves that output to
  the resume's splice, which summarizes its older steps first when the
  request would pass the threshold, and stores the summary with the
  reply. A test also showed that a continued reply sent its stored steps
  twice from its second round of tools on; the reply now stops sending
  their replay once they are part of its own output.
- **2026-12-11**: **A reply that runs long on tools summarizes its own
  older steps, and compaction's threshold stays below the model's served
  context window.** docs/plans/in-reply-compaction.md, owner decisions of
  2026-12-11. A `qwen4` sub-agent reached 65,482 of the 65,536 tokens
  llama-server holds with compaction on, because compaction ran once per
  request, cut only between user messages, and used a 100,000-token
  threshold above the window. Now, before each continuation of a reply,
  a request past the threshold has its older tool rounds replaced by a
  summary from the compaction model (an `open_webui:steps_summary` output
  item that stands for every item before it), and every step stays stored
  and shown. The threshold is capped at the window less the answer's room,
  with the window read from llama-server's `GET /props`, else the entry's
  Context window. The same day, a reply's steps began to be stored before
  and after each round of tool calls, so a reply that waits on sub-agents
  past the Redis copy's hour still shows them when the chat is opened
  again.
- **2026-12-11** (later): **Agents get their tokens from a token
  service, one per session, and need not read the signing key.** Phase 2 of
  docs/plans/agent-account.md. `lllm-agent-tokens`, a systemd user unit
  (infra/agent/), is the one holder of `LLLM_SECRET_KEY` that agents ask.
  On a unix socket, for allowed uids only, it mints one-hour tokens for
  `lllm-test-agent`, records each session's token ids in Redis, and
  revokes them all on request. `scripts/agent-account/agent-token` writes
  the token to a private file in the runtime directory and prints only the
  path. Claude Code hooks export the session id at start, revoke the
  session's tokens at its end, and refuse minting, revoking and starting
  or stopping the backend to subagents. `lllm-backend`, `make backend` as
  a user unit, lets the main agent start the stack when `:4000` is down,
  once per session, without reading `infra/.env`. The real stack with
  this account is now the default for real-backend checks (workflow skill
  E). The throwaway stack stays for destructive, migration, fresh-database
  and sandbox-image work. The hooks bind Claude Code only, and the end of
  a session is not reliably reported (archive, quit, crash), so the
  one-hour life is the backstop. Phase 3, a separate Linux user for
  agents, remains the boundary for every harness.
- **2026-12-11**: **Agents get their own admin account on the real
  stack, and its tokens live an hour at most.** Owner decision: agents
  test against the owner's running stack as a second concurrent user,
  instead of only on the throwaway stack. Phase 1 of
  docs/plans/agent-account.md builds the server side. The account has the
  fixed id `lllm-test-agent`. The backend creates it at startup when
  `LLLM_AGENT_ACCOUNT=true`, never before the owner's own account, and
  never changes its role after creating it. A token for it is refused
  unless it expires within an hour of being issued (one minute of slack),
  and every path that issues one (sign-in, the benchmark harness,
  automations) gets an hour at most. It can neither create nor use an API
  key. That rule
  binds its own account only, and the account is an admin, so the server
  refuses it every write to settings and connections and every creation,
  update or deletion of a user, going by the user it resolved rather than
  by the headers. It also blanks secrets (keys, passwords, tokens, webhook
  URLs) in the settings it reads. Otherwise one call could create another admin
  with a 4-week token, reset a password or read the OpenRouter key. The
  account is never the primary admin. Open chat sockets now close once
  their token has expired or been revoked, for every user: at the next
  heartbeat or event, or within a minute by a sweep. The page then signs
  out. Before, the token was checked only when the socket connected. Phase 2, the token service that
  mints per-session tokens and the session hooks, is next. Phase 3 is a
  separate Linux user for agents, so that no harness can read the signing
  key or use Docker. It waits for the home server and is required before
  any home integration: until then an agent running as the owner can
  still read `infra/.env`, so phases 1 and 2 are guardrails, not a
  boundary.
- **2026-12-10** (last, cont. 2): **A file a model entry would send whole
  is sent by retrieval instead when it would not fit the entry's context
  window.** Phase 3 of docs/plans/per-model-file-context.md. A Workspace
  model entry gains Capabilities > "Context window" (`meta.contextLength`,
  in tokens). Before a reply, the backend counts the whole files (tiktoken,
  times 1.15) and the messages against the window less a reserve (the
  entry's `max_tokens`, else a quarter of the window), in attach order;
  each file that does not fit is searched instead, and the reply's status
  says so. An entry without a context window never falls back. This
  completes the per-model file context plan; setting `ling3` to whole
  files on the owner's install is what remains.
- **2026-12-10** (last, cont.): **Each Workspace model entry chooses
  whether attached files are sent whole or by retrieval, and it takes
  precedence over the account's Default Upload Mode.** Phase 2 of
  docs/plans/per-model-file-context.md. The mode is now resolved in the
  backend when a message is sent, for the model it goes to, instead of in
  the browser when the file is attached: a model switched after attaching
  gets its own mode, and each model of a multi-model chat gets its own.
  A file's own explicit mode (pasted long text, canvas files) still wins;
  a file without one follows the model, then the account, whichever client
  sent it, the API included.
  Files in chats saved before the change that were attached whole stay
  whole; the rest now follow the model's or the account's default. The
  fall-back to retrieval for a file too large for the context
  window remains planned.
- **2026-12-10** (last): **Each Workspace model entry chooses where
  retrieved text goes, the system or the user message; the upload mode and
  a fall-back for files too large to send whole are planned per model too.**
  The record in `experiments/ling3-files-and-tools/` showed `ling3` answers
  an attached paper far better with the whole file in context, and reads
  context more reliably in the system message, while `qwen4` and the
  OpenRouter models answer well as they are. So the owner asked for both
  settings per model rather than globally (docs/plans/per-model-file-context.md).
  - **Placement** (`meta.ragPlacement`, Capabilities > "Retrieved text goes
    in") is built. An entry left at "Server default" follows
    `RAG_SYSTEM_CONTEXT` as before. The owner chose a per-model setting
    over system placement for every model, which would cost the prompt
    cache on every retrieval turn (about 3 s per turn on `ling3`, an
    estimated ~40 s on `qwen4`).
  - **Planned, not built:** a default upload mode per entry that takes
    precedence over the account's, and a context-window field so a file
    too large to send whole falls back to retrieval.
- **2026-12-10** (later still): **Experiments live in `experiments/<name>/`,
  each with `report.md`, `scripts/` and `output/`.** The owner asked for
  one folder per experiment in the repository, so a record, the scripts
  that produced it and its results stay together; before, the record went
  in `docs/experiments/` (added the same day, #1193) and the scripts and
  results in the owner's private scripts repository.
  - **Raw output is not committed.** The repository is public, so chat
    exports, captured requests and anything holding a chat or a third
    party's text go in `output/raw/`, gitignored
    (`/experiments/*/output/raw/`); the owner chose committing derived
    results only over ignoring all output or committing everything.
  - **`docs/experiments/` is removed.** Its one record moved to
    `experiments/ling3-files-and-tools/report.md` with its scripts and
    results, and the links in AGENTS.md, MAP.md and llama-cpp.md follow.
- **2026-12-10** (latest): **Test answers may use the whole served context
  window, a run sets a time limit per item, and two outcomes say why an item
  got no complete answer: `timeout` and `context_limit`.** The owner asked for
  more granular failure reasons and for testing at the full context, as the
  first phase of a rework of the Benchmarks section
  (docs/plans/benchmarks-rework.md, approved the same day).
  - **No answer budget.** No test request carries `max_tokens`, so an answer
    stops only at the served window; results record the budget as `context`
    ("full context") and stay apart from the 8,192- and 2,048-token ones in
    Compare and Report. A run through the app refuses a model entry that
    sets `max_tokens` or `max_completion_tokens`, since either would cap the
    answer. `LLAMA_TEST_MAX_TOKENS` is no longer read. The owner chose this
    over a per-run budget with full context as its default.
  - **A time limit per item, set on the Tests form** (1 to 240 minutes, 15 by
    default; `LLAMA_TEST_TIMEOUT` stays the default for a run that sends
    none). An answer still coming when it runs out is `timeout` and the run
    goes on, while the server still answers `/health`; before, a timeout
    ended the whole run as if the server had gone. Closing the request frees
    llama-server's single slot within about a second (checked on build
    13085, 2026-12-10), so the next item does not queue behind it.
  - **Tune follows Tests**, by the owner's choice the same day: its sweeps
    also run at the full window, under `LLAMA_TEST_TIMEOUT`'s 15 minutes
    per item, so a slow candidate's item is now `timeout` where it used to
    end the visit. Sweeps get slower and don't compare on budget with
    earlier ones; keeping 8,192 tokens for Tune, or a shorter limit of its
    own, was the alternative.
  - **`context_limit`** is an answer cut off at the window
    (`finish_reason: "length"`) or a request too long for it (llama-server's
    HTTP 400 `exceed_context_size_error`); its reason says which. Before, a
    cut-off answer was graded as it stood and an oversized prompt was
    `fail_error`.
  - **Both are failures in every rate**, like `no_answer`; the owner chose
    that over leaving them out like `skipped`, which would let a slow or
    rambling model look better than it is. What arrived is kept for Answers
    on a run straight to llama-server.
    `fail_timeout` (the grader's limit on an answer's tests) now reads
    "tests timed out", so the model's time and the tests' time never share
    a word. Migration `b3e9c4f17a26` widens the outcome constraint; no
    `config_id` changes.
- **2026-12-10** (latest): **A chat keeps its own Tools switches, saved
  in its record.** The web search, image generation and code interpreter
  switches and the chosen tools were page state, re-set to the model's
  defaults whenever the model changed. Opening a chat with another model
  and coming back therefore turned the code interpreter off and web search
  on, and the next turn went out without the tools the owner had picked
  (seen in the desktop app, while comparing models on one paper). The
  owner chose to save them with the chat (`features` and `tool_ids` in the
  chat's JSON, beside `models` and `params`, so no migration) over keeping
  them only for the session: they survive a reload, a desktop restart and
  another device. A change saves at once (only by the chat's owner), a new
  chat saves the switches it was sent with once the server has created it,
  and opening a chat writes nothing. A chat with nothing saved, including every chat from before
  this change, starts from its model's defaults, as before.
- **2026-12-09** (latest): **Local serving runs under power caps: the GPU
  at about 100 W, held by a 1575 MHz SM clock ceiling, and CPU turbo off.**
  The owner asked for a global 100 W GPU limit and accepted the speed cost.
  - **The GPU cap is a clock ceiling.** This RTX 3060 Laptop GPU refuses
    `nvidia-smi -pl` ("not supported in current scope": `nvidia-powerd`'s
    Dynamic Boost owns the budget). `nvidia-smi -lgc` works, so the cap is
    a clock ceiling calibrated on `ling3` prompt processing, the heaviest
    load any profile produces: 1575 MHz peaked at 94.3 W against 136 W
    uncapped, with prompt processing about 9% slower. Turning Dynamic Boost
    off (a hard 80 W) and the laptop's platform power mode were the
    alternatives.
  - **CPU turbo goes off as well.** With the GPU cool, the CPU package
    still ran at 85-97 °C, because `llama-server`'s main thread busy-waits
    on CUDA at full turbo. Measured on `ling3` and `qwen4`, turbo off was
    the only setting that cooled both (to 61-63 °C), at 3% and 16%
    generation speed. A 3.5 GHz ceiling cooled only `ling3`. RAPL power
    limits did nothing, because the firmware overrides them. The owner chose
    turbo off over those, and over patching llama.cpp to stop the
    busy-wait.
  - **How it is applied.** A root systemd unit (`infra/power-cap/`) applies
    both caps at boot, and a system-sleep hook after every resume. The app
    cannot set them, since it runs unprivileged. The owner chose always-on
    over caps that only hold while the app serves. It does not reach
    Windows on the same machine. The resume path is untested so far.
  - **How runs are kept apart.** Each cap in force adds a line to the
    `config_id` fingerprint (`gpu clock cap: 1575 MHz`, `cpu turbo: off`),
    with schema notes, so capped and uncapped runs never share an id;
    Compare lists them as configurations that differ in those flags.
    Uncapped ids are unchanged. Pre-screen and Tune sweeps record both caps,
    and a Tune sweep cannot resume under other caps. That refusal covers
    the `ling3` sweep interrupted for the calibration.
  - Details are in llama-cpp.md, "Power caps", and the plan is
    `docs/plans/gpu-power-cap.md`.
- **2026-12-09** (latest): **`ling3` and `qwen4` get Tune grids, and
  `ling3`'s speculation is n-gram, not MTP.** The owner's first Tune sweep of
  `ling3` was refused with "no search space": #1182 seeded both profiles
  with Pre-screen grids but no Tune grids, and Tune needs
  `benchmarks/data/tuning/<profile>.toml`. Both now have one, and a test
  checks that every seeded profile does. `ling3`'s file has no MTP block,
  so `draft-mtp` cannot run on it; `--spec-type ngram-mod` roughly doubled
  generation on one code-copying prompt and cost about 3% on one math
  prompt (by hand, build 13085, details in llama-cpp.md), so its grid tries
  `ngram-mod`, `ngram-simple` and off. `qwen4`'s grid walks `--n-cpu-moe`
  40 down to 36 and tries MTP draft depths 2 and 3, which nothing has run
  yet. All values are chosen, not measured.
- **2026-12-09** (latest): **The desktop app is packaged as a `.deb`, and
  `.rpm`, Arch, Windows and macOS packages can be built, untested.** The
  owner's machine moved to Ubuntu 26.04 on 2026-12-07, which cannot install
  the `.rpm` that `bun run package` made (decided 2026-10-23, when it was
  Fedora); a `.deb` had already been built by hand and installed there on
  2026-12-07. `bun run package` now writes the `.deb`. The owner also asked
  for `.rpm`, Arch, Windows and macOS packages, with the note that they are
  untested: they are `package:rpm`, `package:arch` (pacman), `package:win`
  (an unsigned NSIS installer that asks this user or all users) and `package:mac` (a `.dmg` and a
  `.zip`, unsigned, built on a Mac only). None has been built or run.
  - The `.deb` built from this change has the same files and dependencies
    as the one installed on 2026-12-07, which apt configured without error,
    including the AppArmor profile Ubuntu needs for Chromium's sandbox.
  - The app's local-stack management (`make backend` in a login shell,
    process groups, `/proc`) is Linux-only, so on Windows and macOS it can
    at most load a server on another machine. Porting it is not planned.
  - The Fedora build instructions (`rpm-build`, `libxcrypt-compat`, `dnf`)
    move from the install steps to the `.rpm` row of desktop.md's "Other
    packages".
- **2026-12-09** (latest): **Screenshots are 16:9.** The owner asked that
  screenshots be taken in 16:9. A UI change is still checked at 1440 px and
  390 px wide; its screenshots are now the viewport at 1440×810 (16:9) and,
  chosen by the owner for the phone width, 390×693 (9:16, the same ratio on
  its side, since a 390 px-wide 16:9 shot would be 219 px tall). Full-page
  captures are out: what lies below the fold gets another viewport shot.
  The rule is in docs/guides/ui-standard.md's "Verifying a change" and the
  `ui-standard` and `workflow` skills, and the planned `/ui` screenshot
  comparison is to use the same sizes. The viewports the Playwright tests
  set (1440×900, 390×844) are layout checks nobody reviews as images, so
  they are unchanged, and so are earlier evidence screenshots.
- **2026-12-09** (latest): **Agents load the `workflow` skill before every
  change and every pull request.** A skill is loaded at the agent's
  discretion, from its one-line description, so `workflow` could be skipped
  for work that did not look like "a feature" (a Dependabot fix, a docs
  change) or forgotten after a long session was compacted. The owner chose
  a rule in AGENTS.md's "Agent tooling" over a `UserPromptSubmit` hook that
  would inject a reminder into every prompt: the rule is always loaded and
  costs nothing per turn, and a hook can still be added if the rule is
  seen to be skipped. Small fixes and dependency PRs are included, and the
  skill is loaded again after a compaction while work is in progress.
- **2026-12-08** (latest): **MATH-500 joins the benchmarks, graded by
  Math-Verify, with two new outcomes (math and statistics Phase 2).** The
  Tests page now measures math: MATH-500, the 500 MATH test problems
  "Let's Verify Step by Step" held out, vendored from openai/prm800k at
  commit `7ecc7947` (MIT; the Hugging Face copy states no licence, so it is
  not the source). It is in every tier, smoke included (smoke is now 32
  items without a window), as the owner decided.
  - **The answer is the last `\boxed{}` of the final message, compared
    with the dataset's by Math-Verify** (Apache-2.0, a new dependency, owner
    decision), which asks SymPy whether two answers are equal, so `1/2`
    and `\frac{1}{2}` agree. The comparison runs in a subprocess with a
    timeout and a memory limit, because SymPy can hang on hostile LaTeX and
    Math-Verify's own timeout needs signals that grading's worker threads
    cannot use. No model code runs.
  - **Two outcomes, `fail_answer` ("wrong answer") and `no_answer` ("no
    answer"),** added by revision `7d2b9e4a1c58`, because "assert failed"
    and "no code" would describe a math answer falsely. Both count as
    failures everywhere.
  - **A verifier upgrade cannot change verdicts silently.** The adapter
    pins math-verify, sympy and the ANTLR runtime, which puts them in
    `adapter_sha`; a test fails when the backend's versions differ, and the
    grading interpreter reports its versions with every verdict, stopping
    the run on a difference. Dependabot's grouped bumps merge themselves,
    and neither the adapter fingerprint nor the calibration covered these
    packages before.
  - **Known limits, written down rather than patched:** Math-Verify
    accepts `x=5` for `5`, ignores degree signs and open versus closed
    interval ends, and does not check the order of a list; benchmarks.md
    lists what was measured. Calibration passes 500 of 500, which shows the
    grader reads every answer the dataset gives, not that it never accepts
    a wrong one.
- **2026-12-08** (latest): **The laptop runs Ubuntu 26.04, llama.cpp is
  rebuilt at build 13085 with CUDA 13.5, and two profiles are added:
  `qwen4` (Qwen4 35B-A3B) and `ling3` (Ling 3.0 Tiny).** The machine was
  reinstalled with Ubuntu 26.04.1 LTS on 2026-12-07, replacing Fedora 44,
  which took the CUDA 13.4 toolkit and both llama.cpp builds (11875 and the
  10597 kept beside it) with it.
  - **CUDA** is 13.5.1 from NVIDIA's `ubuntu2604` repository, chosen by the
    owner over Ubuntu's own `nvidia-cuda-toolkit` (12.4). The driver stays
    Ubuntu's (`nvidia-driver-620-open`, 620.73.04): NVIDIA's keyring gives
    its repository priority 600, so a pin file
    (`/etc/apt/preferences.d/00-nvidia-cuda-pin`) puts NVIDIA's driver
    packages at -1 and the rest of that repository at 100, and a dry run
    confirmed the toolkit install touched no driver package. Ubuntu's GCC
    15.2 is within what CUDA 13.5 accepts.
  - **llama.cpp** is build 13085 (`aa16847d7`, tag `b13085`, commit dated
    2026-12-07), the newest tag at the time, built with the same CMake
    options as before. 11875 already supported both new architectures
    (`qwen4exp`, `bailingmoe3`), so the newer build is for currency, not
    need. No older build is kept; reproducing a 10597 or 11875 run means
    building that commit into another directory and pointing `LLAMA_BIN`
    at it. The Fedora build instructions and the `~/llama.cpp/build-b10597`
    notes are deleted from llama-cpp.md and AGENTS.md, since neither
    exists any more.
  - **`qwen4`** (unsloth's `UD-Q4_K_XL`, 33.75 GiB in two split files): the
    owner asked for it; it is the same size class as `qwen36`. Seeded at `-ngl 99 --n-cpu-moe 40`, every main layer's experts in
    system RAM, with 65536 context; it loaded with 3,883 of 6,144 MiB in
    use, so a lower `--n-cpu-moe` probably fits, and its Pre-screen grid
    (`data/prescreen/qwen4.toml`) walks 40 down to 36 to find out. Its GGUF
    carries an MTP block, untried.
  - **`ling3`** (inclusionAI's own `Q4_K_M`, 4.49 GiB): added because the
    owner was curious about it. Small enough to run fully on the GPU,
    experts included, and its compressed, sparse KV cache lets the full
    131072 context load with 677 MiB of VRAM free. Its grid sweeps batch
    sizes and threads, like `qwen25c`'s.
  - Both are seeded by migration `7a9807e21ba6` (data only; no `config_id`
    changes, so no `benchmark_schema_note`), are thinking models, and are
    unmeasured. Making either part of anything beyond evaluation would
    need a Pre-screen run and then Tests runs against the existing
    profiles.
  - **Still Fedora-shaped:** the desktop app is packaged as an `.rpm`
    (docs/guides/desktop.md, README.md), which Ubuntu does not install,
    and docs/guides/sandbox.md describes the sandbox host as Fedora 44
    (its kernel, `/`'s mode, where `udisks2` comes from) although Kata
    4.3.1 and `kata-clh` were set up again on Ubuntu. Neither is updated
    here.
- **2026-12-08** (latest): **Math and statistics benchmarks are planned,
  and the answer budget moves from 2,048 to 8,192 tokens (Phase 1).** The
  Tests page measured coding and data analysis only, although AGENTS.md
  names math and statistics among the assistant's four primary uses. The
  owner chose to close that gap next and settled the plan's questions the
  same day ([docs/plans/math-stats-benchmarks.md](plans/math-stats-benchmarks.md)):
  MATH-500 graded with Math-Verify; statistics measured twice, by MMLU's
  `high_school_statistics` and `econometrics` questions (multiple choice,
  one benchmark) and by DS-1000's SciPy and Sklearn problems (a new
  benchmark over the vendored DS-1000 file, the existing Pandas/Numpy one
  untouched); all three in every tier, smoke included, though Tune's
  sweeps get slower; one global answer budget of 8,192 tokens; the item
  timeout left at 900 s. Four PRs, one per phase.
  - **This first phase moves the budget only.** `LLAMA_TEST_MAX_TOKENS`
    now defaults to 8,192 in the runner and harness mode (Tune follows,
    since it asks through the runner); the variable still overrides it.
    Thinking models spend most of 2,048 tokens reasoning, so a MATH-500
    answer would often be cut off before it is stated. In a bare run,
    8,192 plus the longest prompt in the suite (DS-1000's, about 4,700
    characters) fits the 16,384-token profiles; in harness mode the
    budget caps each round, so a later round carrying a long first answer
    and tool output can still overflow 16,384 (benchmarks.md says so).
  - **Results at different budgets are never averaged.** The budget was
    recorded in each result's `params` but was in neither Compare's
    grouping key nor Report's design, so a 2,048 run and an 8,192 run of
    the same configuration would have been pooled. It is now part of
    Compare's block and one of Report's design factors; a result without a
    recorded budget is its own level (`?`). Every earlier result stays
    readable, in blocks of its own.
  - **Kept as it was:** the 900 s item timeout (owner decision). At the
    historical 7-8 tokens/s of `qwen36`, 8,192 tokens take longer than
    that, so a slow profile can time out on a long answer, which counts as
    a failure; `LLAMA_TEST_TIMEOUT` raises it.
- **2026-11-26** (latest): **How work is done is written down as the
  `workflow` skill, with a throwaway stack for real-backend checks.** The
  owner settled these points after the 2026-11-25 unattended run
  (`.claude/skills/workflow/SKILL.md`, `scripts/throwaway-stack/`).
  - **A new idea starts with intake.** The owner only explains the idea;
    the agent explores the code first, asks every foreseeable question up
    front as options with a recommendation, writes a plan in `docs/plans/`
    with the answers recorded, and builds nothing until the plan is
    approved.
  - **One focused PR per issue or plan phase, one open at a time.** A
    failure then has one suspect and the squash merges stay readable. Later
    items may be built meanwhile on stacked branches; after each squash
    merge, main is merged into the next branch (never rebased), with
    conflicts resolved to the branch side because main holds the squash of
    the same commits.
  - **A gate finding that was not pre-approved stops the work.** The agent
    writes `## Gate changes`, notifies the owner and waits; it never adds
    the label, rewords or restructures to slip past a pattern. The patterns
    are textual and match inside strings (a `def fit(x)` fixture tripped
    "focused tests" in #1165), so new fixtures avoid those spellings.
  - **Subagents default to Sonnet,** with effort chosen by the task, and
    every brief names its branch, files, decisions, checkpoints and gate
    cautions; the orchestrator reviews before it commits or pushes. This
    keeps cost down without letting an agent's own "done" stand.
  - **A change across the frontend/backend seam, or touching the sandbox,
    needs a real-backend run** on the throwaway stack, never the owner's
    ports, data or containers, because Playwright mocks the backend. The
    scripts moved from a private kit into the repo so every session has them.
  - **Unattended runs pace themselves and stay quiet.** Above about 85% of
    the 5-hour usage window no new subagents start; push notifications are
    for a decision only the owner can make, a blocking failure, or run
    complete. No quality gate is self-certified.
- **2026-11-26** (latest): **Canvas Phase 4 (d) built: writing an edit back
  into the sandbox workspace.** A saved version of a file the model wrote to
  its workspace can be put back there from the canvas, as a separate action
  (Save to workspace) and never as a side effect of saving
  (`docs/plans/canvas.md`, CNV-6, `docs/guides/sandbox.md` "Writing an edit
  back"). The orchestrating session settled these points on 2026-11-26.
  - **Owner only.** The route is `POST /api/v1/sandbox/outputs/{id}/write-back`
    and answers 404 to anyone but the file's owner, an admin and a grantee
    included. Writing into a workspace is not reading a file: an admin would
    be changing another person's sandbox, and the manager's admin access
    (Q14) is for tool calls the owner started.
  - **The server chooses the path and the bytes.** The path is the original's
    recorded `meta.sandbox_path` (a normalised path under
    `/workspace/outputs`) and the bytes are the stored version; the body is
    only `{force}`. No client-supplied path or content exists to abuse. The
    write is the model's own hardened one (`workspace.write`: confined,
    resolved in the guest without symlinks, atomic, UID 1000), not
    `put_files`.
  - **The precondition is the document's own history.** The workspace file
    must hash to the original or to one of its saved versions; anything else
    (a newer rewrite by the model, even one a later `bash` call attached) is
    a 409 `changed` that the person confirms (Replace, or Create when the file
    is gone) and that repeats with `force`. An earlier draft compared with the
    path's last stored content, which let a person overwrite the model's
    newer attached work without being asked. The check reads the database,
    so it holds after a restart.
  - **It may start a stopped sandbox.** The press is the person's explicit
    action; the wait is bounded at 20 s and the manager's admission, cap and
    slot rules apply. A sandbox held by a running command answers 409 `busy`.
  - **The next listing does not attach the file again.** The written version's
    row records `sandbox_path` and `written_back_ns`, and the sandbox's
    memory holds its hash. If recording the row fails, one duplicate attach
    after a restart is the accepted worst case.
  - **No prompt change.** Nothing is added to `assistant.txt` (a gate trip and
    a break in benchmark comparability); the model sees the edit when it
    reads the file, and the toast says so. No migration.
- **2026-11-26** (latest): **Canvas Phase 4 (b) built: editing a CSV as a
  table.** A CSV file in the canvas is edited as a table, a field in every
  cell, and saved as a new version like any text (`docs/plans/canvas.md`,
  CNV-4, CNV-6, DAT-1). The orchestrating session settled these points on
  2026-11-26.
  - **The table is offered only when it is faithful.** The viewer cuts at 200
    rows, 50 columns and 1,000 characters a cell, so saving what it shows
    would silently destroy data. The table is offered only for a file with at
    most 500 rows, 50 columns and 1,000 characters a cell, one line ending,
    comma separators, and whose rows read the same after being written back
    (`parseCsvTable`). Anything else is edited as text, in Source, with a Note
    saying which limit it is; a CSV over 256 KiB, cut at the fetch, has no
    edit at all. 500 x 50 is at most 25,000 fields in plain DOM with each row
    memoised and no virtual list; the limit drops if that proves slow.
  - **Writing does not use `csvCell`.** `csvCell` prefixes a quote to a cell
    starting with `=`, `+`, `-` or `@`, which is right for a report an admin
    opens in a spreadsheet and wrong here: `=SUM(A1:A3)` would be saved as
    `'=SUM(A1:A3)`. `stringifyCsvTable` quotes by RFC 4180 only (a comma,
    quote, CR, LF, or a leading or trailing space), and a test pins that a
    formula-like cell and `-5` come back unchanged. The formula-injection risk
    is that of the original file: the app stores and returns text and never
    evaluates a cell.
  - **Comma only.** A semicolon or tab file is edited as text; guessing a
    delimiter would rewrite the file on the first save.
  - **The draft stays text.** The table writes every change to the draft, so
    Save, the unsaved-changes guard, the version route and Attach are Phase
    3's, unforked. "Dirty" compares canonical text (the table as it would be
    written), so a file written differently from the table's quoting is not
    changed until a cell is. The first save normalises quoting and pads short
    rows, and says so.
  - **Keys.** Tab moves cell to cell (no grid role), Enter down, Shift+Enter
    up, Alt+Enter a line break in the cell, Ctrl or Cmd+S saves. Rows and
    columns are added and removed with named buttons; nothing asks first, as
    the draft is not saved until Save and Discard changes undoes it.
  - **A byte order mark survives an edit.** The canvas's text fetch used to
    drop a leading BOM, so a file edited in Source lost it on save; it now
    decodes with `ignoreBOM`, and the table and Source editors both save it
    back. A pytest case pins that the version route stores it byte for byte.
    No migration.
- **2026-11-26** (latest): **Canvas Phase 4 (e) built: a cited knowledge file
  in the canvas.** The citation dialog's Open in canvas shows a knowledge
  file a reply cited, read-only, beside the passages cited from it
  (`docs/plans/canvas.md`, CNV-1, CNV-4, CNV-7). The orchestrating session
  settled these points on 2026-11-26.
  - **It is addressed as `?canvas=file:<uuid>` and is not a chat document.**
    `chatDocuments`, the file list and the auto-open are untouched, so a
    reply with thirty citations adds no menu items and never opens the canvas
    by itself. A synthetic read-only document (`source.type` `knowledge`) is
    made on demand, and only when a message on the branch cites that id;
    any other `file:` id is "no longer in the chat" and is never fetched.
    A cited id that is already an upload or an output of the chat opens that
    document instead of a second one.
  - **Access is the file route's, unchanged.** No backend route and no change
    to `has_access_to_file`: the client's check is a convenience, and every
    fetch is answered by `GET /files/{id}/content`, so a file removed or one
    the viewer may not read shows the one Note "You can't open this file"
    and no data. A pytest (`tests/test_file_content_access.py`) pins that
    route's decision: a reader gets the file, a stranger a 404.
  - **Only files are offered.** A note's or a chat's retrieval metadata has a
    `file_id` that is theirs and no `source`, and a web page's `source` is a
    URL, so `knowledgeFileId` accepts a UUID `file_id` with a non-URL
    `source` only.
  - **Never framed.** HTML is source only; an SVG is an image; a PDF is a
    download with Open at page N, as a knowledge file has no page images.
    Passages are React text nodes. No migration.
- **2026-11-26** (latest): **Canvas Phase 4 (a) built: editing HTML with
  its preview beside the source.** A page the model wrote (a sandbox output
  up to 256 KiB) is edited in the canvas with a sandboxed preview of the draft
  beside the source (`docs/plans/canvas.md`, CNV-5, CNV-6). The orchestrating
  session settled these points on 2026-11-26.
  - **The preview updates on request, not per keystroke.** Update preview, or
    Ctrl or Cmd+Enter in the editor, sends the draft to the frame; "Out of
    date" shows until it does. "Update as I type" exists but is off by
    default and waits 800 ms after typing stops. Why: a script typed half
    way, such as `while(true){}`, is run again on every key, and a sandboxed
    frame is not guaranteed a process of its own, so it can freeze the tab.
  - **The draft reaches the frame only as `srcDoc = withHtmlPolicy(draft)`**
    in the existing `SandboxedHtmlFrame` (`allow-scripts` alone, no `src`, no
    `blob:`, no new window), and is never put in the app's DOM. It goes to the
    server only on Save. A saved version of an output is shown through the
    existing `GET /sandbox/outputs/{id}/html` route (a pytest case checks that
    a version of an HTML output is served by it, policy first). An uploaded
    page is never framed, so it is edited as source only.
  - **A fenced block is tried, not saved.** An `html` or `svg` block has no
    file to version, and saving it as an upload would make a page the preview
    never serves. It gets "Try changes": the same split editor, no versions,
    the note "Changes to a code block are not saved. Copy or download them.",
    and Copy and Download acting on the draft.
  - **A consequence worth knowing.** An HTML output's text is now fetched from
    the file route (as `fetch`, never displayed) so it can be edited, so
    `e2e/sandbox-outputs.spec.ts` asserts that route is only ever read as a
    fetch instead of never read. No backend change and no migration.
- **2026-11-26** (latest): **Canvas Phase 4 (c) built: a comparison of two
  versions.** A Markdown, text or code file with more than one saved version
  gets a third header segment, Changes, beside Preview and Source
  (`docs/plans/canvas.md`, CNV-9). The orchestrating session settled these
  points on 2026-11-26.
  - **An own line diff, not a dependency.** `lib/utils/lineDiff.ts` is a small
    Myers diff, pure and unit-tested, with the common start and end trimmed
    first. Neither `diff` nor `@codemirror/merge` is installed, and a line
    diff of two text files is too small a need to add one.
  - **Bounded, because the input is a file anyone can upload.** More than
    5,000 lines on a side is "too long to compare here", and more than 2,000
    changed lines is "differ too much to compare line by line"; both point
    to Source. A version cut at the 256 KiB cap is not compared at all, since
    a partial diff would mislead.
  - **Unified only, no diff of the unsaved draft.** A canvas column is too
    narrow for side by side. Comparing the draft with its baseline (a
    "Review changes" before Save) is the obvious follow-up and is not built.
  - **Read-only, and as text.** Edit document is hidden in Changes, switching
    to it with unsaved edits asks first, every line is a React text node (a
    diff of an HTML file never renders it), and a row's meaning is its `+` or
    `-` glyph, with the tint only reinforcing it. No backend change and no
    migration.
- **2026-11-26** (latest): **Canvas Phase 3 built: the editor.** A Markdown,
  text or code file can be edited in the canvas and saved as a new version
  (`docs/plans/canvas.md`; decision 2 of 2026-11-14 applies as written). The
  orchestrating session settled these points on 2026-11-26.
  - **Versions are not in `message.files`.** `pathFiles()` sends every
    non-image file of every user message to the model each turn, so a
    version there would reach the model beside the original without a click.
    A version is its own `File` row (`meta.version_of`, `meta.version`,
    `meta.edited_by`), found with `GET /api/v1/files/{id}/versions`; the
    document keeps the original's id, and the version viewed is local state,
    not in the URL. The model sees an edit only through "Attach to next
    message", which sends it whole (`context: 'full'`) and refuses a version
    the server could not prepare. No migration.
  - **Whose version.** The original's owner owns a version whoever saves it
    (an admin or a write grantee), so it is visible wherever the original is;
    `meta.edited_by` records the editor. A stranger or a read-only grantee
    gets 404. Deleting the original deletes its versions.
  - **What is editable.** Markdown, text and code files that are sandbox
    outputs or uploads, up to 256 KiB, fetched whole and UTF-8, in a saved
    chat. A fenced code block is not editable (it is message text, not a
    file; editing a reply is the message's own Edit); a "save as a file"
    action is Phase 4 with HTML and CSV editing. An empty text cannot be
    saved (storage cannot write an empty file).
  - **Code colours.** The chat's code blocks no longer import the
    `github-dark` highlight.js stylesheet; Source, the editor and the chat
    are one theme built from the series tokens, each at least 4.5:1 on
    `--surface-1` in dark, black and light, held by the contrast test. That
    closes #1064 (a 1.92:1 token in light).
  - **Escape in the editor** is taken on the textarea natively
    (`data-escape-kept`), because the panel's own Escape listener runs
    before React's root handler and the sheet's before the textarea's.
  - **Known limit.** A router keeps one blocker, and the Settings dialog
    registers its own while open: opening Settings over a canvas with unsaved
    edits swaps the guard, so leaving then does not ask. A reload still does.
    A shared guard registry is the fix and is not built.
  - **Not decided here.** Two concurrent saves of one original can get the
    same version number (no unique constraint on a JSON field; accepted); the
    list orders by version, `created_at` and id.
- **2026-11-25** (latest): **Canvas Phase 2 built: the viewer beside the chat.**
  A file or a page of HTML a model provides is a card in the reply that opens
  in the canvas (`docs/plans/canvas.md`; the owner's decisions 1, 3, 4 and 5
  of 2026-11-14 apply as written).
  - **Documents.** Sandbox outputs, uploads, fenced `html` and `svg` blocks
    that are complete or over 15 lines, and (opened from a button) any other
    fenced block of over 15 lines are documents. The open one is in the URL
    as `?canvas=<file-id>` or `?canvas=block:<message>:<n>`. `ArtifactPanel`
    and `SandboxOutputs` are gone, with the Preview button.
  - **One frame.** Every HTML preview is a frame with `allow-scripts` and
    nothing else, so a form submission, `alert`, `confirm` and `prompt` stop
    working. A fenced block's page now also runs under the same
    content-security policy as a sandbox output, prepended in the browser, so
    a preview loads nothing from the network: a page that takes a script,
    style or font from a CDN renders without it. The orchestrating session
    chose this on 2026-11-25 for safety; relaxing it is a possible follow-up.
  - **Settings.** The five unported Artifacts settings (`detectArtifacts` and
    the four `iframeSandboxAllow*`) are removed; one `canvasAutoOpen` setting
    in Settings > Interface replaces them.
  - **The prompt.** The system prompt gains one line saying previews run
    scripts but do not submit forms or show dialogs. The benchmark's copy,
    `benchmarks/data/prompts/assistant.txt`, changed with it, so runs made
    after this date carry a new system-prompt sha and are not comparable with
    earlier ones. The owner adds the same line to each Workspace > Models
    entry's system prompt in the app; that is not a repo change.
  - **Next.** Phase 3, the text editor.
- **2026-11-25** (latest): **Notes and chat now connect in three ways (#1135).**
  Chat could attach a note as context, but a note had no way into a chat and a
  reply had no way into a note; this was the follow-up the owner chose for #1039
  (S6-D5, 2026-11-16).
  - **Ask in a new chat** (a note's menu) opens a new chat with the note
    attached, through a `?note=<id>` parameter on the new-chat page.
  - **Save to note** (a reply's More actions menu) writes the reply as Markdown
    into a new note or at the end of an existing one the user can write to.
  - **Explain in a new chat** (the editor's note menu, with text selected)
    opens a chat with the note attached and the selection quoted in the
    composer.
  - **Why:** they are frontend work over the existing endpoints, and keep
    notes and the assistant's context one step apart.
- **2026-11-20** (latest): **The first pre-screen ran on the GPU (`qwen38`), and
  the profile stays as it is.** The owner ran it from Benchmarks > Pre-screen
  on the RTX 3060 Laptop with llama.cpp build 11875.
  - **Run:** `data/prescreen/qwen38.toml` as a 40-point grid, objective `tg`,
    `-p 512 -n 128 -r 5`. All 43 llama-bench points completed (40 searched, 3
    re-measured), plus 3 load checks.
  - **Result:** the leaders generate at 2.6 to 3.1 tokens/s, within noise of
    one another. The profile's own settings (`-ngl 20 -t 12 -b 512 -ub 512`)
    are the only leader that loads at the profile's context, with 559 MiB
    free; both `-ngl 24` leaders run out of memory creating the context.
  - **Docs:** the "nothing has been pre-screened yet" lines in AGENTS.md,
    llama-cpp.md and benchmarks.md are replaced. The numbers, with their
    configuration, are in llama-cpp.md.
- **2026-11-16** (latest, 4): **Benchmarks: the owner's decisions for the UX
  review's section 7 (#1116).**
  - **Tests opens on `smoke` (#918, B-D1 A),** the tiers listed by cost
    (smoke, standard, full), and Run names its tier.
  - **`/benchmarks` opens on Serve, with a status chip (#1053, B-D2 A).** The
    tabs follow the workflow in three groups (Pre-screen, Tune | Serve, Live,
    Tests | Compare, Answers, Report), and a chip at the strip's end reads
    `serve/check`, `live/` and the sweep lists to say what is running and
    link to it. It cannot show a Tests run's progress: no read exposes it.
  - **Report figures follow the page's theme (#973, B-D3 A):** POST
    `/benchmarks/report/` takes `theme` (`light` or `dark`, default `light`);
    the server draws the dark figures from the standard's tokens, and older
    reports keep their light PNGs.
  - **A report says why it has no figures, and saved reports reopen (#1056,
    B-D4 B):** the report's answer carries `figures_skipped`, and a new
    `GET /benchmarks/report/` lists saved reports, newest first, which the
    Report page reopens (`?report=<dir>`).
  - **Serve checks overrides and previews the launch (#1051, B-D5 B):** the
    page and the server range-check the overrides (`ngl` ≥ 0; `ctx`,
    `threads`, `parallel` ≥ 1; otherwise a 422), and a new read-only
    `GET /benchmarks/serve/preview` returns the `llama-server` command and
    the `config_id` a Start would record, computed through the launcher's
    own argument builder and `serving/fingerprint.py`. No serving flag and
    no fingerprint changed, so there is no `benchmark_schema_note`.
  - **Live draws sparklines from the samples seen while open (#1049, B-D6
    A),** with no API change; the standard's COL-8 gained the terms on which
    a sparkline may go without a legend and axis.
  - **Answers' run list carries `config_id` (#1111, B-D7 A),** an additive
    field of `GET /answers/runs`.
  - **Enumerations are selects, and results become profile versions (#1052,
    #1055, #1113, B-D8 A):** Tune's and Pre-screen's results link to Serve
    with their overrides (never starting it) and to Create profile version,
    which opens the profile's Edit form prefilled
    (`/benchmarks/serve?edit=<profile>&def.<field>=…`), saved only on Save
    through the existing API. Tune's adoption note says so, in place of the
    retired `scripts/llama-env.sh`.
  - **Compare's failures open in Answers (B-D9):** each failure row carries
    its `suite_run_id` (additive), and a row links to Answers
    `?run=&benchmark=&item=`.
  - **Each new report stores `report.json` beside `report.md` (B-D10):** its
    filters, theme, windows, figures and `figures_skipped`, for the saved
    report list; reports made before have none and are still listed.
  - **Tests holds Run until Serve or Live sees a server (B-D11):** a
    `llama-server` started outside the app, which neither sees, keeps Run
    disabled; start it from Serve.
  - No migration and no stored data changed beyond the new `report.json`
    files.
- **2026-11-16** (latest, 3): **Notes, Calendar, Automations, Channels and
  the Playground: the owner's decisions for the UX review's section 6 (#1116).**
  - **A note opened is never re-saved (#1132),** fixed in its own pull request
    (#1134) ahead of this section. A note no editor has saved now loads from
    its Markdown, not its stored HTML, so imported notes keep their ticks.
  - **Channels are a multi-account feature (#1035, S6-D1 A),** hidden (the
    sidebar section, `/channels`, `/channels/<id>`) while the server has one
    account, by the rule Admin follows (S5-D2). While they are hidden an
    automation's "Post to" offers no channel; one already posting to a
    channel still names it, and its runs say the channel can't be opened
    instead of linking to Not found.
  - **Channel names are stored as typed (#1109, S6-D2 A):** trimmed, at most
    60 characters, no longer lower-cased (on create as on rename) or
    hyphenated. The limit is enforced by the client only, not the server; it
    applies to new and changed names, and a longer name saved before it keeps
    saving until it is changed.
  - **Pinned notes get a sidebar group (#963, S6-D3 A),** above the pinned
    chats, and lead the Notes list.
  - **New note starts as "Untitled" with the title selected (#1037, S6-D4
    B).** A note New note just made is deleted on leaving it, on that visit
    (for another page or another note), when it is still untitled and empty
    and was not pinned, shared or its link copied; the server's copy is read
    again first, and a note saved since (another tab) is kept. A note only
    opened is never deleted.
  - **Notes and chat (#1039, S6-D5 A)** is a follow-up issue; "Attach notes"
    in the chat already covers part of it.
  - **The Playground's Completions calls a real text completion (#1108, S6-D6
    B):** a new `POST /openai/completions` forwards to the connection's
    OpenAI-compatible `/completions`, streamed, with the chat completion's
    checks; a workspace model's base model and parameters apply, not its
    system prompt; the request's own parameters win over the workspace
    model's, as in a chat. A Responses-API or Azure connection is a 400, and
    so is a model on no OpenAI-compatible connection (Ollama, a function, an
    arena), which the Completions tab does not list.
  - **The Playground's Images tab is hidden while image generation is off
    (#970, S6-D7 A);** a direct link says so, says where to turn it on, and
    disables Run.
  - **A Playground reply shows its time to the first token, and its tokens
    and tokens per second when the provider reports usage (#934, S6-D8 A),**
    with no change to the request. Tokens per second is shown only when the
    generation took at least 100 ms: a reply that arrives at once would
    otherwise show a meaningless rate.
  - **Calendars can be hidden, and are shown by default (#936, S6-D9 A);**
    which are hidden is remembered in this browser (localStorage
    `calendar.hidden`). Each automation's runs on a day are one item with a
    count.
  - **The server's virtual calendar of automation runs is named
    "Automations" (S6-D10 A),** with no stored colour; the client draws it in
    `--series-6`. Its id is unchanged.
  - **Below 768 px the calendar opens in Day view (#965, S6-D11 A);** the
    month shows dots and a count, with the chosen day's agenda below.
  - **The first day of the week, day names and times come from the browser's
    locale through Intl (#1107, S6-D12 A),** with no setting.
  - **An automation run shows a status badge, its time, the whole error with
    Run again, and Open chat (#1034, S6-D13 C),** and a chat destination may
    post every run into the chat the last run used ("Same chat every time").
    It is stored as `data.target.same_chat` in the existing JSON, with no
    migration. The model is sent only the run's prompt, not the earlier
    runs; a deleted or archived chat starts a new one. An automation runs
    once at a time, in this backend process: Run now during a run is a 409,
    and a scheduled run that comes due during one is skipped, not queued, so
    two runs never share or both create the same chat.
  - **A new event starts at the next :00 or :30, for one hour (#1105, S6-D14
    A).**
  - **Behaviour changes without a decision.** Note math is a KaTeX decoration
    over the stored source, not TipTap math nodes, so saved notes render
    without conversion and nothing is re-saved on open; the mathematics
    extension was not added (its katex peer stops at 0.18). New web
    dependencies: `@tiptap/extension-code-block-lowlight` and `lowlight`
    (note code blocks) and `rrule` (schedules are spelled out and preview
    their next runs; custom rules are checked in the browser). `/channels` is
    a new index page. The Playground keeps each tab's work for the session,
    until sign-out.
    A page header may show its count as a badge (Automations).
- **2026-11-16** (latest): **Admin: the owner's decisions for the UX review's section 5
  (#1116), and server settings that are pages.**
  - **The server's settings are pages under Admin (#932, S5-D1 A).**
    `/admin/settings/<tab>` shows one tab beside the list of tabs, with its
    own search; below 768 px `/admin/settings` is the list, and from 768 px
    it opens the first tab. Analytics is its own Admin tab,
    `/admin/analytics`, shown while admin analytics is on. The Settings
    dialog keeps the personal tabs plus a "Server settings" link for admins.
    Old `?settings=admin:<tab>` links, and anything that opened a server tab
    in the dialog, now go to the page.
  - **One account hides the multi-user parts of Admin (#1022, S5-D2 A),**
    by the workspace's rule: while there is one account and sign-ups are
    off (`useAdminSingleUser`), Users hides Groups, Default permissions and
    its sub-tabs; Authentication hides Default role, Default group and
    Pending accounts; General hides Channels, User webhooks, User status,
    Response watermark and Banners; Analytics hides its Users column, User
    activity, group filter and user count; the tool server, terminal,
    knowledge source and arena model dialogs hide Access control. OAuth
    folds to one line. Users
    stays. Everything returns with a second account or with sign-ups on.
  - **Ollama stays on (#1019, S5-D3 C).** No default, migration or stored
    value changes; only the words do ("OpenAI-compatible connections", no
    troubleshooting link).
  - **Pipelines is a tab only while a pipelines server is connected (#1024,
    S5-D4 A);** its address goes back to the list otherwise.
  - **The SQLite download is removed (#961, S5-D5 A).** `GET
    /api/v1/utils/db/download`, which served only a SQLite database (this
    install runs on Postgres), and its client are gone; Database shows the `pg_dump` command to back up with.
    The removed route answers like any unknown `/api` GET, the app's page
    with a 200 (#1131, a follow-up).
  - **Web Search with no engine stored preselects the bundled SearXNG
    (#1025, S5-D6 B)** with `http://127.0.0.1:8080/search?q=<query>` and the
    language `all`. Nothing is stored until Save, so that tab opens with
    unsaved changes and leaving it asks "Discard changes?".
  - **Task prompts show their defaults (#1101, S5-D7 A).** New `GET
    /api/v1/tasks/config/defaults` (admin, read-only) returns the built-in
    templates keyed like `GET /api/v1/tasks/config`; Admin > Settings >
    Tasks & prompts (the Interface tab, renamed; its id is unchanged) offers
    Show default, Start from default and Reset to default. The Context
    Compaction and Code Interpreter prompts are not in it.
  - **Add user shows the password rule (#1103, S5-D8 A).** `/api/config`'s
    features gain `enable_password_validation` and `password_validation_hint`
    (additive); the hint shows only while validation is on, with Generate
    and Copy.
  - **Admin > Models lists two groups (#1030, S5-D9 A):** "From connections"
    and "Workspace models", whose rows link to the Workspace editor.
  - **A failed connection test says why (#1018, S5-D10 A).**
    `/openai/verify`'s `detail` names the cause (not a web address, a
    timeout, a host not found, a refused connection, a lost connection, or
    an HTTP status with what to check), giving the host and port, never the
    whole URL. Status codes are unchanged. The dialog itself says when a 200
    is not a model list. The OpenAPI tool server and terminal tests
    (`/configs/{tool,terminal}_servers/verify`) say the same of a refused,
    timed-out or unknown host, still with a 400; an MCP tool server's test
    still says only that it failed.
  - **The Shift quick buttons are removed (S5-D11 A):** the buttons Admin >
    Models' rows showed while Shift was held (hide or show, set as default,
    pin by default) are gone; the row menu does the same things.
  - **"Pin by default" is hidden while there is one account (S5-D12,
    2026-11-16),** with its Pinned badge and "Pinned by default" view; it
    returns with a second account or sign-ups. Stored pins are untouched.
  - **Admin > Models reorders within a group (S5-D13, 2026-11-16).**
  - **Behaviour changes without a decision.** Every Admin settings tab
    either shows a SaveBar and asks "Discard changes?" before a tab switch or
    navigation loses changes, or saves each change at once (Database has
    nothing to save; Pipelines' valves have the SaveBar): Connections and
    Integrations save at once, one toast per change, hold their controls
    ("Saving…") until each save answers, and put the old value back when a
    save fails. Admin's form dialogs (connections, tool servers,
    terminals, users, groups, arena models) ask "Discard changes?" before
    Escape, the scrim, × or Cancel drops a change. Arena model edits join
    Evaluations' Save. A
    destructive confirmation names what is lost (deleting uploads, resetting
    vector storage, which deletes every knowledge base, clearing interface
    defaults, a banner, a webhook, a connection, a group). Connection dialogs
    test a URL in place and show errors under the field. A group's
    permissions are checkboxes in six folding groups with a filter; folded
    settings groups are one disclosure row. A member removed from a group is
    said in the group dialog with Undo, not in a toast. The leaderboard ranks
    only rated models, and a model id with a slash opens its history
    (`/leaderboard/{model_id:path}/history`, same URL and response).
- **2026-11-16** (latest): **local-llm has its own mark: the ll of the name
  and a block cursor**, replacing lucide's Sigma, which decision D1
  (2026-11-14, #924) had made the mark only until a real one existed. The
  owner chose it from four rounds of concepts (a roof over the ll, an
  A-frame, hardware and chat symbols, and circular avatars).
  - **What it is.** The two l's, each with the tail Atkinson Hyperlegible
    gives a lowercase l so it cannot be read as I or 1 (TYP-1), in
    `--foreground-strong`, then a block cursor in `--brand`: a model writing
    its answer. The tile is a squircle (one cubic per quadrant, within 0.06
    units of an n=5 superellipse) in place of the 7-unit rounded square.
  - **Why it is drawn this way.** Strokes are 2 units on whole-unit centres
    and every gap is 2 units, so at 16 and 32 px each edge lands on a pixel
    and the favicon has no grey fringe. In the dark theme the letters are
    15.5:1 and the cursor 9.7:1 on the tile; in light the cursor is 6.1:1
    on the page (COL-4 asks 3:1).
  - **Where it changed.** `AppMark` (`MARK_PATHS`, `MARK_CURSOR`), the boot
    splash in `layouts/Base.astro`, `public/favicon.svg`, `favicon.ico`
    (16 and 32 px frames, each rendered at its size), `apple-touch-icon.png`
    (180 px, full bleed on `#121916`, since iOS rounds the corners itself),
    `icon-512.png` (also the desktop window's, the rpm's, the PWA manifest's
    and the webhook fallback's image) and `apps/desktop/static/mark.svg`,
    whose `.mark` no longer rounds its corners because the squircle is its
    own shape. `app-mark.test.tsx` now checks every copy, the desktop one
    included, against `AppMark`'s shapes.
- **2026-11-15** (latest): **The workspace: the owner's decisions for the UX
  review's section 4 (#1116), and editors that guard unsaved work.**
  - **Multi-user chrome is hidden while the install has one account (#1013,
    S4-D1 A).** The owner on each row, the 'View: All / Created by you /
    Shared with you' filter (Models, Knowledge, Prompts, Skills, Tools and
    Admin > Functions), the Access control in the editors and Knowledge's
    create dialog, and knowledge files' "By <owner>" are hidden while there
    is one account (`useSingleUser` in `routes/workspace/workspaceAccess.ts`,
    counted by `GET /users/search`'s total). A view stored from before is
    ignored. Everything returns once a second account exists. Stored access
    grants, data and API are untouched.
  - **What a new model starts with (#1008, S4-D2).** The owner asked for
    memory, web search and the code interpreter on, the rest at discretion: a
    new workspace model starts with Memory, Web search, Code interpreter,
    File upload, File context, Citations, Status updates, Usage and Builtin
    tools on, and Vision, Image generation and Terminal off
    (`NEW_MODEL_CAPABILITIES` in `modelEditorLogic.ts`). It stores no
    picture (null, so its initials show), and a custom parameter row starts
    blank, and an unnamed one is left out. Admin wins: Admin Settings >
    Models defaults, once saved, apply on top of a new model's starting
    capabilities (saving that panel stores the full set, Vision, Image
    generation and Terminal included). `DEFAULT_CAPABILITIES`, which Admin >
    Models reads, is unchanged, and existing models are untouched.
  - **Features switched off stay listed, disabled (#1008, S4-D3 B).** In the
    model editor a capability, default feature or builtin tool whose feature
    is off in `/api/config` is shown disabled with where to turn it on
    ('Image generation is off in Admin Settings > Images.'). Stored values
    are kept.
  - **Only code from elsewhere is acknowledged (#1098, S4-D4 A).** A tool or
    function written in the editor saves without the acknowledgement. A
    clone, a link import or a JSON file import asks once, in one sentence
    naming its source: 'Create tool?' / 'Create function?' on the create
    page, and 'Import tools?' / 'Import functions?' on the list, whose button
    repeats the action. The warning line under the editor stays. The
    `source` travels in the `sessionStorage` hand-off and never reaches the
    server. Frontend only.
  - **Shift-click delete is removed (#1012, S4-D5 A).** On Models, Prompts,
    Skills, Tools and Admin > Functions every delete confirms, naming the
    thing and what is lost, with a danger button that repeats the action.
    Admin > Models keeps its Shift shortcut for now (the admin section).
  - **Removing a file from a knowledge base asks first (#906, S4-D6 A):**
    'Remove "<file>"? Its extracted text and embeddings are deleted.', with
    "Remove file" in the danger colour. Frontend only.
  - **A failed knowledge upload stays for the visit (#907, S4-D7 A)** in the
    list with its reason, Retry and Dismiss; it is gone after a reload. The
    server still discards the failed record. Frontend only.
  - **The owner kept deleting a folder's files by default.** Deleting a
    knowledge-base folder still deletes the files inside unless "Also delete
    the files inside" is unticked, which moves them up a level; the
    confirmation now says which happens.
  - **Editors guard unsaved work (#905, FRM-3).** The model, skill, tool and
    function editors ask 'Discard changes?' before Back,
    a workspace tab, the browser's Back or Forward, or a change of `?id=`
    would lose changes, and the browser asks before a reload or tab close
    (not in the desktop app): `lib/ui/useUnsavedChanges.ts`. In Admin >
    Models, where the model editor opens in place, its Back asks too
    (`confirmLeave`). Settings' identical question now has a danger button
    too.
  - **A long name shows whole (#958).** A skill's, tool's or function's name
    is one line that wraps and grows to as many lines as the name takes
    (`LineTextarea`, FRM-4), with no three-line cap; Enter still submits.
  - **Behaviour changes without a decision.** A knowledge base's name and
    description no longer save themselves a second after typing; they save
    from an "Edit name and description" dialog. A knowledge file opens on
    its rendered text, and editing the extracted text is behind "Edit text".
    A new custom parameter row stays in the form until it is named, in the
    model editor, Admin > Models defaults, Admin > Interface and the
    Playground alike, so none of them stores an unnamed parameter. A tool's
    or function's setting is shown masked by the words in its name
    (`api_key`, `github_token`), no longer by letters inside a word
    (`keywords`, `tokenizer`, `sort_key` now show). A tool's and a
    function's description are optional, as the API already allowed, so a
    tool can be created without one. Importing a tool or function from a
    link no longer toasts that it was imported before anything is created.
    An untouched create page's save bar reads "Nothing to save yet". On a
    phone the function editor hides the Admin header and tabs, as the
    workspace editors hide theirs, and the editors' save bar stays in view.
    The Models row's second line is the base model and tags; the model's
    description is no longer shown on the row. Knowledge's description is
    optional. On Tools and Admin > Functions a tool's or function's "Valves"
    are its "Settings". Code Black
    cannot parse is not sent, and the editor marks the line. Below 640 px an
    editor does not repeat the workspace header and tabs. The lists' failed
    delete, export, import and clone toasts keep the server's words behind
    Details.
- **2026-11-15** (later): **The chat: the owner's decisions for the UX review's
  section 3 (#1116), and canvas Phase 1, the side panel.**
  - **The Arena model is off (#990, S3-D1 A).** `ENABLE_EVALUATION_ARENA_MODELS`
    defaults to false, and revision `c17c2aeb2577` deletes a stored
    `evaluation.arena.enable` that is true, so it reseeds from the environment
    or the new false default. A deliberate "on" cannot be told apart and is
    turned off too; Admin > Evaluations turns it back on. While on, the picker
    reads "Answers with a random model".
  - **Message rating is off by default (#995, S3-D2 B).** `ENABLE_MESSAGE_RATING`
    defaults to false, and the same revision deletes a stored
    `ui.enable_message_rating` that is true, so it reseeds off unless the
    environment sets it. Admin Settings > Interface turns it back on. Stored
    ratings are untouched.
  - **A thumb is one click (#995, S3-D2).** A thumb under a reply saves the
    rating at once and reads 'Rated good' / 'Rated bad'; 'Add a note' opens a
    comment box only. The 1-10 score and the canned reasons are no longer
    asked; stored ratings keep what they hold, and Admin > Evaluations still
    shows stored reasons. The thumbs show only while message rating is on
    (Admin Settings > Interface).
  - **Pressing the given thumb again removes the rating (#995, S3-D2b).** It
    deletes that reply's feedback entry through the existing
    `DELETE /api/v1/evaluations/feedback/{id}`, and the reply loses the rating,
    note and tags it carried; an entry already deleted from Admin >
    Evaluations counts as removed. The other thumb switches the rating. A
    change to stored data the owner approved; no API or schema change.
  - **Ollama-only parameters follow the Ollama connection (#996, S3-D3 A).**
    The ten Ollama-only parameters (the eight "(Ollama)" rows plus use_mmap and
    use_mlock) sit in a closed "Ollama only" group. It shows only while the
    Ollama connection is on, read from the admin-only `/ollama/config`; where
    that cannot be read, the group shows closed. No API change.
  - **A stopped or cut-off reply says so (#1081, S3-D4 A).** A reply that was
    cancelled is saved with `stopped: true`, and a streamed reply keeps the
    `finish_reason` its provider gave (or the Responses API's incomplete
    reason). Cancelled means Stop, a send that interrupts the reply while the
    queue is off, or a backend shutdown that cancels a running reply. Such a
    reply ends with 'Stopped' or 'Reached the token limit' and labelled
    Continue and Regenerate. Continuing it clears both marks. Both are extra
    fields in the chat's JSON; nothing is migrated.
  - **A follow-up fills the message box (#1087, S3-D5 A).** Clicking a
    suggested follow-up puts it in the message box, focused, by default
    (`insertFollowUpPrompt` now defaults to true, in Settings > Interface
    too). Anyone who set it explicitly keeps their choice; stored settings are
    not rewritten.
  - **Run without the sandbox explains itself, frontend only (#993, S3-D6 A).**
    Run on a host without the sandbox says "The code sandbox isn't set up on
    this machine", what it needs, and links `docs/guides/sandbox.md`; Run is
    then disabled for the session with that reason. No API change.
  - **Generation info shows what the reply holds, frontend only (#994, S3-D7
    A).** Tokens in words; speed and times when llama-server reported them,
    and "Speed not reported by this provider" otherwise. Nothing new is
    recorded.
  - **Behaviour changes.**
    - Controls and the code-block preview share one side panel
      (`components/layout/SidePanel.tsx`, canvas Phase 1): a resizable column
      with its width remembered per occupant, or a full-screen sheet where
      there is no room, always on phones.
    - On a phone the chat's header buttons sit in the app bar and the model
      picker in the message box, so there is one header row.
    - The header shows the chat's title, with Rename, Pin and Tags; Download
      offers Markdown first, and the JSON file is named `chat-<title>.json`.
    - A temporary chat keeps a "not saved" chip after its first message, and
      reloading it asks first.
    - Enter is a newline on touch; the unsent text of the message box is kept
      per chat in `sessionStorage` (attachments are not), also through a
      sign-in after the session ran out, whose sign-out now keeps the drafts.
    - "Set as default" became "Make default" inside the model picker; the
      model parameters are named in words and grouped.
    - Code blocks offer Collapse only above 25 lines; Wrap lines is one
      setting for every block, remembered (`codeWrap` in localStorage);
      Copy table writes tab-separated values.

- **2026-11-15**: **The app shell, sidebar, Settings and public pages:
  the owner's decisions for the UX review's section 2 (#1116), and organising
  a chat no longer changes its date.**
  - **The sidebar starts open (#930, S2-D1).** From 768 px a browser that has
    never chosen starts with the sidebar open (an Open WebUI default had it
    closed, hiding the chat list, New chat and Search), and the choice is
    remembered per browser once changed. Closed, it is a 48 px rail with Open
    sidebar, New chat, Search and the account menu. Phones keep the drawer.
  - **Share links ask first (#1006, S2-D2).** Before a link exists, the Share
    dialog asks "Anyone with the link" or "Only me (signed in)"; nothing is
    preselected and nothing is created until one is chosen. Then it shows the
    link with Copy, Update snapshot and Stop sharing. "Anyone" is the existing
    `anyone:*` read grant; "only me" is no grant. Users and groups are listed
    only when more than one account exists (`GET /users/search`'s total). No
    API or schema change.
  - **A missing share link says so to anyone (#953, S2-D7).** `GET
    /chats/share/{id}` answers 404 with the NOT_FOUND detail when no such
    share exists (it answered 401, as for a private share), so the /s/ page
    tells an anonymous visitor "This shared link is no longer available."
    instead of sending them to sign in. A share that exists but is not open
    to the caller still answers 401. An API change the owner approved; no
    schema change.
  - **A share's owner can open the original or stop sharing from the shared
    page (#1005, S2-D8).** The same route's response gains
    `original_chat_id`, set only when the caller owns the chat the share was
    made from and null for anyone else, so nobody else learns which chat it
    came from. The page offers that owner Open original and Stop sharing,
    which asks first, naming the chat (ACT-3). An API change the owner
    approved; no schema change.
  - **Bio, Gender and Birth date stay (#1088, S2-D3).** All three remain on
    the Account tab, optional, in the standard's fields, and each one's help
    names the prompt variable it fills: `{{USER_BIO}}`, `{{USER_GENDER}}`,
    `{{USER_BIRTH_DATE}}` and `{{USER_AGE}}`. Stored values are untouched.
  - **The theme is saved with the account (#1089, S2-D4)**, as `theme` in the
    existing user settings JSON, so the desktop app, a phone and a second
    browser start on it. localStorage stays the cache read before the first
    paint. Settings > General and the user menu choose it from the same four
    named segments (System, Dark, Black, Light; #988). No API or schema
    change, and nothing stored is rewritten.
  - **Settings > Integrations is hidden (#1090, S2-D5)** until chats use
    personal tool and terminal servers; it said chats never use them. Saved
    servers are kept, Admin > Integrations, where tool servers do work, is
    unchanged, and `?settings=tools` opens General.
  - **/home is a start page (#1093, S2-D6).** It was an unlinked stub left
    over from the Svelte app; it now shows pinned and recent chats, today's
    calendar and quick actions, and the sidebar links to it as Home.
  - **A two-pane dialog is 64 rem (OVL-1).** Settings, a tab list beside a
    40 rem form, is 64 rem wide: at the standard's 48 rem the form column was
    446 px and clipped Admin > Analytics. The owner accepted the fourth width.
  - **Organising a chat no longer changes its date (#949).** Pinning,
    archiving and moving a chat into or out of a folder used to set its
    `updated_at` to now (and pinning also marked it read), so the sidebar,
    which groups chats by that date, moved an old chat to Today. The three
    model functions no longer write those columns. No migration, no rewritten
    rows, no response change; dates already bumped stay as they are. It also
    changes ordering: Archived chats (sorted by `updated_at`), a folder's list
    (`unread_updated_at`: unread first, then by `updated_at`, 10 per page) and
    the pinned chats (by `updated_at`) now keep a chat at its old date instead
    of moving it to the top when it is archived, filed or pinned.

- **2026-11-14** (latest, 5): **The product's mark, fallback pictures,
  default colours, new-chat suggestions and three more ratchet patterns**,
  settled by the owner for the UX review's cross-cutting section (#1116).
  - **Mark (#924).** Until a real mark exists, local-llm's mark is lucide's
    Sigma glyph in the dark theme's brand colour on its page colour:
    `apps/web/public/favicon.svg`, rendered to `favicon.ico`, a 180 px
    `apple-touch-icon.png` and `icon-512.png`, which is also the desktop
    window's, the rpm's and the PWA manifest's icon. Astro's favicon and Open
    WebUI's "OI" logo, favicon and grey silhouette are removed.
  - **Fallback pictures (#924).** A model or user without a picture of its own
    shows its initials on `--surface-3` in `--foreground-strong`, drawn by the
    shared `ProfileAvatar`. For this the owner approved an API change:
    `/api/v1/models/model/profile/image` and `/api/v1/users/{id}/profile/image`
    answer 404 when there is no usable picture (a stored default such as
    `/user.png`, `/favicon.png` or `/static/favicon.png` included), instead of
    serving Open WebUI's images. Stored rows are left as they are. The webhook
    picture endpoint keeps its 200 and serves the mark.
  - **Default colours (#989).** New ones come from the tokens; stored ones are
    untouched. A new user's generated picture is drawn in the current theme's
    `--surface-3` and `--foreground-strong`, not white on orange; the
    new-calendar presets are the six `--series` tokens, starting on
    `--series-1`; a new Personal calendar is stored with no colour (the column
    is nullable), so it is drawn in the current theme's `--series-1`.
  - **New-chat suggestions (#1065).** None by default: Open WebUI's stock list
    ("Help me study vocabulary...") misstated what the assistant is for.
    Revision `52b5a00a0e74` removes it from existing installs only where it is
    still the stock list unchanged. Suggestions set on a model, or in Admin
    Settings, still show.
  - **Desktop name (#979).** Only visible text says local-llm; the desktop
    app's `productName` stays "Local LLM", because it names the config folder.
  - **Ratchet.** `standard.ratchet.test.ts` also counts `text-opacity`
    (COL-2), `native-select` and `raw-input` (FRM-4). The owner accepted their
    starting counts at the end of the section (43, 51 and 126). The baseline
    lists the patterns it has counted, so a new pattern's counts are recorded
    once and then only fall.

- **2026-11-14** (latest, 4): **The instance name defaults to `local-llm`.**
  `LLLM_NAME`'s default (and its fallbacks, the OpenAPI title and the
  manifest) changed from "Local LLM" to "local-llm", so the tab, the sign-in
  page and the installable app name the product as WRD-3 writes it. The
  manifest's description drops Open WebUI's tagline. An `LLLM_NAME` set in
  `infra/.env` still overrides it.

- **2026-11-14** (latest, 3): **What bypassed the interface standard is
  replaced: 962 of the 963 uses the ratchet counted, in about 150 files, and
  the one that stays is an exception the owner accepted.** Hand-styled
  buttons became the shared `Button`, palette colours and `dark:` one-offs
  became tokens, one-off text sizes became the seven steps, and removed focus
  outlines were restored.
  - Eleven uses had a reason not to take the standard's replacement and were
    put to the owner, who decided each. Four additions to the standard came
    of it: `RowButton` for a whole row that opens something (ACT-7), which
    also replaced the places a `Button` had been stretched into a row;
    `ImageButton` for a picture you press (ACT-8), with `--on-scrim` for its
    overlay; `--canvas`, white in every theme, for the inside of a frame
    showing a page the app did not write, now framed with an edge (#941);
    and `--important` for the Important callout in a rendered answer.
  - The exception: a custom message action's icon is someone else's image,
    so `dark:invert` stays to keep a black icon visible in dark. It is
    recorded with its reason in `ui-standard-baseline.json`.
  - Button and field sizes moved from the theme's stylesheet into the shared
    components, so a caller's own height wins.
  - About 60 unit-test files were added for components that had none, so the
    changed lines are covered (91%).
- **2026-11-14** (latest, 2): **The interface standard is the app's theme on
  every page, dark is the default, and a ratchet counts what still bypasses
  it.** The owner approved the direction shown on `/ui` and asked that every
  bypass be replaced with the standard, or be put to them with a
  justification.
  - The scope that kept the standard's values to `/ui` is gone: its tokens
    are the global theme (`apps/web/src/styles/standard.css`), and Geist and
    the shadcn neutral values are removed. Whatever was built from the shared
    components and token names changed at once; nothing else did.
  - `standard.ratchet.test.ts` counts six forbidden patterns per file against
    `apps/web/ui-standard-baseline.json`: 963 uses on the day it was recorded
    (375 hand-styled buttons, 188 palette colours, 135 one-off text sizes,
    110 removed focus outlines, 98 dimmed text colours, 57 `dark:` one-offs).
    A count may only fall, and a use that stays is an exception only the
    owner accepts, recorded with its reason.
  - A browser that never chose a theme now gets dark instead of following
    the operating system ("System" is still offered), and the desktop app's
    own windows are always dark, in the standard's colours.
- **2026-11-14** (latest): **A canvas beside the chat is planned: what a
  model provides (a file, a page of HTML) will be a card in the reply and a
  document in a right-hand panel, which is also a text editor.** The owner
  asked for it, pointing at the side panel other assistants have. Today
  sandbox output files are rendered inline on the reply (`SandboxOutputs`)
  and HTML is previewed only from a code block's Preview button, in a
  white-framed panel (`ArtifactPanel`, #941).
  - Nothing is built. [docs/plans/canvas.md](plans/canvas.md) is the plan:
    a shared side-panel shell first (which also fixes Controls squeezing the
    chat on a phone, #901), then the viewer, then the editor. The frame that
    runs model-written HTML and the route that serves it are kept as they
    are; no new way to render such HTML is added.
  - The interface is decided and shown on `/ui`, and the standard gained
    rules CNV-1 to CNV-8 for it.
  - The owner settled four choices the same day, taking the plan's defaults:
    a complete HTML document or a block over 15 lines goes to the canvas and
    shorter snippets stay inline; saving an edit makes a new version in the
    app and can be attached to the next message; the canvas opens by itself
    for a single new document on a wide screen, with a setting; an image
    keeps a thumbnail on its card; every previewed page runs in one frame
    with scripts only, so form submission and `alert`/`confirm`/`prompt` stop
    working in previews, and the system prompt will gain a line saying so
    when that ships. The owner also required the text editor to look
    identical to the source view, highlighted as the chat's code blocks are;
    `/ui` shows it as one code surface with a transparent textarea over the
    highlighted text.
- **2026-11-14** (later still): **The interface has a written standard,
  shown on `/ui`; it is not the app's default look yet.** A UX/UI review of
  the whole app the same day filed 215 issues (#901 to #1115, indexed in
  #1116). Most were the same few mistakes repeated across pages: text and
  edges too faint to see in dark, which is how the app is mostly used; three
  ways of doing one thing; controls reachable only by hover; failures shown
  as empty lists. Fixing them page by page without a reference would repeat
  them, so the owner asked for a standard to verify those fixes and every
  later UI change against, and a page showing it.
  - [docs/guides/ui-standard.md](guides/ui-standard.md) holds the rules, each
    with an identifier (`COL-2`, `FRM-3`) to cite in issues and pull requests.
  - `apps/web/src/styles/standard.css` holds the tokens: a dark-first
    "blackboard" palette (green-grey slate, chalk text, one chalk blue) with a
    "whiteboard" light counterpart, seven type sizes, and Atkinson
    Hyperlegible Next and Mono, self-hosted, chosen because 0/O and 1/l/I
    cannot be confused in a tool full of identifiers and figures. Geist, the
    shadcn neutral theme and Open WebUI's marks are what it will replace.
  - `standard.contrast.test.ts` asserts every contrast ratio the standard
    promises, in dark, black and light, from the token file itself.
  - `/ui` (public, static) shows the rules on the shared components. The
    standard's values apply only there, through a `data-ui="standard"` scope,
    so the owner can judge the direction before it changes every page. Moving
    those values into the global tokens is the next step and is not done.
- **2026-11-14** (later): **The backend pytest suite runs across four
  pytest-xdist workers.** CI's "Backend (pytest)" job took 6 to 9.5 minutes,
  almost all of it pytest on one process; the owner asked for 5 or less.
  `pytest -n 4` (`PYTEST_WORKERS` in `ci.yml` and the Makefile) now runs it in
  CI and `make test-backend`.
  - Measured on 2026-11-14 with coverage, on a fresh Postgres and pinned to
    4 cores like the `ubuntu-latest` runner: 435 s serially, 213 s at
    `-n 4`, 224 s at `-n 6`. Half the serial wall time was spent waiting
    (subprocess timeouts, sleeps), which is why it scales past 2x.
  - Coverage holds: 40,965 lines covered in parallel against 40,948 serially,
    of 61,509, so diff-cover's 80% bar on changed lines is unaffected.
  - Tests must now hold in parallel: the same collected ids in every worker,
    nothing mutable shared, no race a loaded machine loses (docs/guides/
    testing.md). Two parametrize ids generated at collection time and one
    sampler race were fixed to get there.
- **2026-11-14**: **Jupyter and Pyodide are removed; the per-chat
  microVM sandbox is the only code interpreter (step 3 of
  [the sandbox proposal](history/sandbox-code-interpreter.md), PR #889,
  after steps 1 and 2 merged as #886, #884 and #888).** This entry adds
  what the 2026-11-12 entry, written before steps 2 and 3, could not say.
  The task-by-task record is the ledger in
  [docs/plans/sandbox-implementation.md](plans/sandbox-implementation.md).

  **Step 2: the benchmark harness on the sandbox.** Harness runs use the
  sandbox's four tools, with these differences from the plan: the `data`
  image is pinned for all four tools, not only `bash` (a `bash` call naming
  `web` is told so); an item whose calls ran in more than one sandbox
  (evicted or reaped between calls) is refused rather than scored; an
  unknown `data` image digest refuses the item; and schema note
  `2c8cdc04929d` records that harness specs now carry the engine and image,
  so sandbox runs get a new spec sha and never mix with Jupyter-era runs.
  The owner narrowed the baseline (2026-11-13): a `smoke`-tier run on
  `qwen38` instead of a full HumanEval+ run, which is not needed to show the
  harness works, plus a one-item Jupyter-engine run that recorded the
  Jupyter-era spec sha it is compared with. Its numbers, with their
  context, are in [benchmarks.md](guides/benchmarks.md).

  **Step 3: what is gone.** The Jupyter code interpreter
  (`utils/code_interpreter.py`), the `execute_code` tool the sandbox's
  `bash`, `view`, `write_file` and `str_replace` replace, the `jupyter`
  Compose service with its network, volume and generated `JUPYTER_TOKEN`,
  every Jupyter setting, `CODE_INTERPRETER_BLOCKED_MODULES` (an import hook
  a shell bypasses), and Pyodide everywhere: its branches, prompt,
  `ENABLE_PYODIDE_FILE_PERSISTENCE` and the public config flag (Pyodide had
  never run in this frontend). Admin Settings > Code Execution has no
  engine choice any more. The legacy `<code_interpreter>` prompt now says
  the code runs in the chat's sandbox, not the browser, and no longer
  offers API calls, since the sandbox has no internet.

  **`sandbox` is the only engine value.** `code_interpreter.engine` and
  `code_execution.engine` stay as settings and default to `sandbox`. The
  admin form and the config import refuse any other value (422), the
  import drops any old `*.jupyter.*` setting it is given, and an
  environment variable naming a removed engine is ignored with a warning.
  A stored value naming one leaves the code interpreter off everywhere (no
  prompt, no tool, no `<code_interpreter>` parsing, no sub-agent
  interpreter, and the Run endpoint answering 400) rather than reaching a
  removed path. Revision `807e3e98e4af` sets stored `jupyter` and `pyodide`
  engine rows to `sandbox` and deletes the `code_interpreter.jupyter.*` and
  `code_execution.jupyter.*` rows, the Jupyter token included; its
  `downgrade()` sets the engines back to `jupyter` but cannot restore the
  deleted rows. The harness refuses every engine but `sandbox`. Stored
  Jupyter-era harness runs stay in the database under their own spec sha
  (Compare and Report leave every harness row out until they group by
  `harness_sha`), and one cannot be resumed.

  **Left for the owner on existing machines.** Nothing removes the
  `local-llm_jupyter-work` volume, a `local-llm-jupyter` container still
  running from before (a Compose orphan, which makes the desktop app refuse
  to start its stack), or a `JUPYTER_TOKEN=` line in `infra/.env`; the
  sandbox guide's "Operations" says how. The proposal moved to
  `docs/history/` now that it is built.
- **2026-11-13**: **A pull request no longer has to be up to date with
  `main` to merge.** The owner turned off the main ruleset's "require
  branches to be up to date" setting (`strict_required_status_checks_policy`,
  now `false`), reversing the 2026-10-24 choice to keep it. A PR merges once
  its required checks (`CI passed`, `PR gate`, CodeQL) pass, even if `main`
  has moved since they ran.
  - The cost is the one the 2026-10-24 entry named: two PRs that pass alone
    and break together are caught only after both merge, by the next CI run
    on `main` (every push to it, and the daily schedule).
  - `update-branches.yml` is unchanged: it still turns auto-merge on and
    still merges `main` into auto-merge PRs that fall behind, so their CI
    keeps running against current `main`; a merge no longer waits for it.
    Such an update still removes the approval label from a gated PR.
- **2026-11-12**: **The per-chat microVM sandbox is built as a third code
  interpreter engine, `sandbox`, beside Jupyter and Pyodide; step 1 of
  [docs/proposals/sandbox-code-interpreter.md](proposals/sandbox-code-interpreter.md)
  (PR #884, `feat/sandbox-code-interpreter`).** It is used only where an
  admin sets the Code Interpreter or Code Execution engine to `sandbox`;
  Jupyter stays the default until the harness has a baseline on the sandbox
  (step 2) and Jupyter and Pyodide are removed (step 3). This entry records
  how the build differs from the 2026-11-10 proposal entry; the task-by-task
  record, with every check's evidence, is the ledger in
  [docs/plans/sandbox-implementation.md](plans/sandbox-implementation.md),
  and how it runs is [docs/guides/sandbox.md](guides/sandbox.md).

  **Host and runtime.** Kata Containers 4.3.1 with runtime-rs from upstream
  under `/opt/kata`, registered as `kata-clh` with Cloud Hypervisor chosen by
  the `ConfigPath` runtime option: Fedora 44's package is QEMU-only, and
  4.3's runtime-rs rejects a non-default `KATA_CONF_FILE`. Three root steps
  the proposal lacked: guest seccomp on (Docker's default profile inside the
  VM, as defense in depth); a polkit rule letting the backend attach each
  workspace as a fixed-size 10 GiB ext4 image on a loop device through
  udisks2 (Docker's volume driver cannot loop-mount, and the proposal had no
  disk bound); and a udev rule that removes IPv6 from the sandbox bridge.

  **Isolation, as found on the laptop (2026-11-10 and 11).**
  `--pids-limit` is not enforced under Kata 4.3.1, so the process cap is
  `--ulimit nproc=512:512`. No container name resolves inside a Kata guest,
  so the package mirror has a fixed address passed as `extra_hosts`. An
  `internal: true` network does not fence the host by itself: its bridge
  keeps an address a sandbox can reach host listeners through, so the
  network also sets `inhibit_ipv4`, IPv6 is off in each guest and on the
  bridge, and the backend refuses a network without these. The sandbox's
  first process runs as `nobody` and commands as UID 1000; after every call
  every UID 1000 process is killed, judged by a separate exec so a
  surviving process cannot fake its own death, so nothing runs between
  calls. Commands run as `/usr/bin/timeout --kill-after=5 <t> /bin/bash -lc
  -- <command>`, and a command with a NUL byte or over 100,000 bytes is
  refused. Uploads are a read-only bind mount, not files in the volume.

  **Packages.** The wheelhouse allowlist is polars, duckdb, pingouin and
  lifelines beside the images' own packages, served by `sandbox-mirror`
  (nginx, no egress) from wheels whose hashes are checked against
  `requirements.lock`; `pip install` reaches nothing else.

  **Outputs.** Collected by comparing listings of `/workspace/outputs`
  before and after each call (a call by any path: `bash`, a
  `<code_interpreter>` block, the Run button, a sub-agent), with caps the
  proposal lacked: 20 files and 200 MiB per call, previews included, PDF
  previews for 3 PDFs of 10 pages cropped to 1600 px, 1 GiB per chat over
  all calls, and a file whose bytes did not change not stored again. They
  are stored as File rows linked to the message, and served as attachments
  with `nosniff`, `Content-Security-Policy: default-src 'none'; sandbox`
  and `application/octet-stream` outside images, PDF, audio and video;
  `/content/html` refuses them. HTML outputs render only in a frame with
  `sandbox="allow-scripts"` and an injected policy that also sets
  `base-uri 'none'`. That policy is not "no network": it does not stop a
  frame navigating itself (denied in the desktop app only, which now denies
  any srcdoc or blank sub-frame navigation the app's page did not start),
  or WebRTC, which no CSP covers; a script in an HTML output can leak what
  the model wrote, what the user types into it and the user's IP, which the
  owner accepted on 2026-11-11 over rendering static first.

  **Call sites.** A `<code_interpreter>` block (models without native tool
  calling) and the Run button write the code to `/workspace/.runs/<n>.py`
  and run it in the chat's sandbox; the Run button exists for the first
  time, shown only under the `sandbox` engine, and its outputs are shown
  under the block, not saved with the message. A sub-agent works in its
  parent chat's sandbox and never syncs its uploads. A chat with an Open
  Terminal server selected and the code interpreter on the sandbox engine
  is refused, since both offer a `write_file` acting on different machines
  (owner decision, 2026-11-12). The admin rule for using another user's
  chat is one helper, `admin_reaches_other_chats`, shared by the chat
  endpoints and the sandbox.

  **Package telemetry.** To decide what the images and the wheelhouse
  should carry, each call records the packages a chat imports (Python and
  R, from hooks in the data image), installs from the mirror (its access
  log, attributed by the sandbox's address) or misses (an uncaught
  `ModuleNotFoundError`, pip's "No matching distribution", "command not
  found", a missing LaTeX file) in the table `sandbox_package_events`; an
  admin reads them at `GET /api/v1/sandbox/packages`, benchmark-harness
  rows left out unless asked for. It records package names and versions
  only, never code or data, and a failure in it never changes a tool's
  result.

  **Other owner decisions on the way** (all in the ledger's "Owner
  questions"): an unsaved chat's sandbox is per chat and user; a full
  server evicts an idle sandbox, with a 2-minute deadline; only the chat's
  owner, or an admin while `ENABLE_ADMIN_CHAT_ACCESS` is on, runs code in
  it; the Run button also needs the code interpreter switched on and its
  permission; and each
  user keeps at most 20 workspaces, none deleted for the cap or
  for the 7-day expiry without the user's answer in a dialog.
- **2026-11-10**: **The Jupyter and Pyodide code interpreters are to be
  replaced by a per-chat microVM shell sandbox; proposed, nothing built
  ([docs/proposals/sandbox-code-interpreter.md](proposals/sandbox-code-interpreter.md)).**
  The Jupyter engine gives each code block a fresh kernel and directory and
  deletes both afterwards, so nothing a model computes or writes survives to
  its next call; it runs only Python; and every chat's code shares one
  container. Pyodide cannot run at all, since the Astro frontend has no
  Pyodide executor. The owner decided, on 2026-11-09 and 2026-11-10, every
  question the proposal raised.

  **What.** One disposable microVM per chat, driven by four tools (`bash`,
  `view`, `write_file`, `str_replace`) over a `/workspace` volume that
  persists for the chat (removed 7 days after last use; the VM itself after
  30 minutes idle), with read-only uploads and an outputs directory the chat
  displays. The isolation is Kata Containers with Cloud Hypervisor under the
  existing Docker Engine, chosen over gVisor so the boundary already fits a
  future home server running many sessions in parallel; raw Firecracker is
  built only if measured Kata start latency or per-sandbox memory is too
  poor. Sandboxes have no internet route; Python packages beyond the image
  come only from a static, hash-pinned wheelhouse on an internal network
  (over devpi), with package telemetry. Two images, `sandbox-data` (the
  current scipy-notebook image plus R and TeX Live; the default) and
  `sandbox-web` (Node.js, TypeScript, Playwright), are chosen per chat by
  the model. Model-written HTML and SVG render only in opaque-origin frames
  or `<img>`. At most 4 microVMs run at once on the laptop, each with the
  Jupyter service's 4 GB and 512 PIDs.
  - **Not changed yet:** the Jupyter engine stays the code interpreter, and
    the 2026-10-24 (night) entry still describes what runs. The
    implementation is one large pull request, opened as a draft when the
    work starts so it cannot auto-merge half built, and taken in three steps
    (add the sandbox engine, move the harness and re-run its baseline,
    remove Jupyter and Pyodide). It is marked ready only after every
    acceptance test in the proposal has passed, and adds its own entry here.
    It is built from [docs/plans/sandbox-implementation.md](plans/sandbox-implementation.md),
    whose committed ledger is how sessions on the laptop
    ([sandbox-sessions-local.md](plans/sandbox-sessions-local.md)) and in
    the cloud ([sandbox-sessions-cloud.md](plans/sandbox-sessions-cloud.md))
    resume the work.

- **2026-11-09**: **Attached chat files are merged by rank when a file's
  search fell back, and by score otherwise (#503).** `query_chat_files`
  searches each attached file on its own and, since #177, sorts every
  file's chunks together by score before keeping `count`. That holds only
  while the scores share a scale. When hybrid search fails for a file, it
  is answered by vector search, and when the reranker fails, embedding
  similarity (or, if that fails too, the fusion's own order) scores it
  instead; either file's scores then sorted beside the other files'
  reranker or hybrid scores, which are on another scale. #735 had already
  made `distance` mean the same thing for every source; this was the part
  left open. The owner chose "rank only on fallback" over keeping the score
  sort (#177's choice) or always merging by rank (#477's choice for
  knowledge files).

  **What.** A search that fell back now says so: the query result, and the
  source `get_sources_from_items` makes from it, carry `fallback`, set to
  `vector` by `query_collection` when hybrid search raised, or to
  `embedding` or `fused` by `RerankCompressor` when a configured reranker
  failed. A search that did not fall back carries no such key, so nothing
  changes in the common case. `query_chat_files` collects each searched
  file's `fallback` (none for most): with one value, every file's scores
  are on one scale and they are sorted together as before; with more than
  one, the files take turns by rank, best hit first, as `_take_turns` does
  for knowledge files. A file attached in full stays first, in attachment
  order, either way. Files that all fell back the same way are still sorted
  by score.
  - **Not changed:** the middleware's RAG path, which keeps each source's
    chunks in its own order and never sorts across files by score. Within
    one search of several collections (a knowledge base's files, several
    queries), `merge_and_sort_query_results` still sorts by score, and
    marks the merged result when any part of it fell back.

- **2026-11-08** (later): **A backend that holds the port without answering is no
  longer taken for nothing running, and `make backend` brings down only the
  services it started (#422).** The desktop app chose between attaching and
  starting its own stack from one 1.5 s `/health` probe, so a terminal
  `make backend` still in `compose up`, `uv sync` or its lifespan startup,
  restarting under `--reload`, or too busy to answer, read as nothing. The
  app then ran a second `make backend` in the same checkout; one of the two
  uvicorns lost the bind, and its Makefile EXIT trap ran `docker compose
  down` on the shared `local-llm` project, under the other backend.

  **What.** When `/health` does not answer, the app now connects to the port
  on `127.0.0.1`: only a refused connection means nothing is there. If it is
  refused, it asks Compose whether any of the services run
  (`docker compose ps -q`). With the port held or the services up, it starts
  nothing and says what it found (wait for it and Retry, or stop it first;
  for the services, the `docker compose ... down` that stops them). The
  owner chose refusing (question 1, option b) over waiting and attaching,
  which would attach to whatever else held the port. A `make backend`
  process is not looked for directly (scanning processes was judged not
  cheap enough for this change), so one that has not started a container
  yet, still pulling images on a first run or after an update, is not seen:
  there both recipes find nothing running, and either one's exit brings the
  services down under the other, as before. Compose that cannot be asked
  does not block a start. Separately (question 2, yes), the Makefile's
  `backend` trap records which services already ran before its `compose up`
  and brings down only the ones it started: `docker compose down` as before
  when none ran, `docker compose rm -s -f` of its own when some did, and
  nothing when all did. Its `==> ` markers are unchanged. The attach, adopt
  and own rules of 2026-10-23 otherwise stand.

- **2026-11-08**: **A group channel saved as Public is public (#331).**
  The channel dialog offered "Visible to all users" for a group channel and
  the server stored `is_private`, but nothing read it, so a public group
  channel was as closed as a private one. The owner chose to implement the
  setting rather than remove it.

  **Who sees one.** Everyone who may use channels (channels enabled, and the
  `channels` permission, as for every channel route) finds a group channel
  saved with `is_private` false in their channel list, marked as not
  joined. They may read its history, threads, pins, members and attached
  files without joining. Joining is an explicit `POST
  /api/v1/channels/{id}/join`, which the channel page sends when a
  non-member opens one; reading never joins, so a link from another site
  cannot join anyone. The join publishes the usual member event
  (`CHANNEL_MEMBER_ADDED`, or `CHANNEL_MEMBER_ACTIVE_UPDATED` when it
  reactivates an inactive membership). Posting, reacting and pinning need
  membership.
  - **Who may make one.** `sharing.public_channels`, registered like every
    other `public_*` sharing key: off by default
    (`USER_PERMISSIONS_CHANNELS_ALLOW_PUBLIC_SHARING`), granted per group in
    the admin permissions, always allowed to admins. Without it, create and
    update save the channel private, as a disallowed public grant is dropped
    from a note or a model. The dialog disables Public for such users, and
    asks before turning a private channel public, since its whole history
    becomes readable.
  - **Unchanged:** private group channels and DMs stay members-only. So do
    group channels saved before this entry: the column was added nullable
    and unset, so only an explicit false is public and a null stays private.
  - **Live events go to members only.** A socket enters a public channel's
    room when its user joins, not before, so channels a user never joined
    raise no unread badge or notification. The assistant's channel tools
    and the Automations destination list likewise cover joined channels
    only.
  - **No bans.** Removing a member deletes the membership, so a removed
    member can rejoin a public channel. Making a channel private keeps
    everyone who joined it.

  **Why.** The dialog already promised it, and the owner preferred making
  the promise true to removing the option. Exposing a channel's history to
  every user is sharing, so it takes the sharing permission other public
  resources take. Membership stays the line for writing. Private stays the
  dialog's default.

- **2026-11-08**: **Native hybrid search's keyword half matches any
  English-stemmed query word (#347).** With pgvector, the keyword half of
  hybrid search used `plainto_tsquery('simple', query)`, which ANDs every
  word, so a natural-language question rarely matched a chunk and hybrid
  search was in effect vector-only (at BM25 weight 1.0 it returned
  nothing until the vector fallback of #566). A plain OR over the `simple`
  config was checked on Postgres 16 and rejected: with no stop words,
  "the", "how" and "do" match almost every chunk, and `ts_rank_cd` put a
  long chunk of common words above the relevant one.

  **What.** The query's lexemes under the `english` config (stop words
  dropped, words stemmed, as `plainto_tsquery('english', ...)` makes them)
  are joined with OR and matched against `to_tsvector('english', text)`,
  ranked with `ts_rank_cd` as before. A question of only stop words
  matches nothing, and the #566 fallback answers it with vector search.
  - **Trade-off:** Snowball English stemming and the English stop-word
    list apply to all text, while `bge-m3` was chosen as multilingual.
    Non-English words still match, since chunks and questions go through
    the same rules, but they are stemmed by English rules, and any that
    spell an English stop word are dropped.
    A custom config (the `simple` dictionary plus English stop words, no
    stemming) was the alternative; it is DDL and would need a migration.
  - **Index:** a second GIN index, `idx_document_chunk_text_search_english`,
    is ensured at startup like the first (`_ensure_text_search_index`;
    `document_chunk` is created at runtime, not by Alembic). The first
    start after this change builds it over every existing chunk. The
    `simple` index, `idx_document_chunk_text_search`, is still created but
    nothing reads it any more.

- **2026-11-08**: **Saving an access list filters only the grants it
  changes (#523, #335).** Editors send the whole grant list on every save,
  and the server filtered all of it against the saver's sharing
  permissions, so a write-collaborator without `sharing.public_notes`
  silently made a public note private, and one without `sharing.notes`
  wiped its named shares; models, prompts and skills lost admin-set grants
  the same way. Now, against the grants stored: a grant the saver adds
  still needs the sharing permission it always did; a collaborator cannot
  remove a stored grant they could not have added (asked as question 1b on
  #523, answered no), so a routine save no longer undoes an admin's
  sharing; the resource's owner may remove any grant on their own
  resource, as before, so an admin cannot pin a share on someone's own
  note or model that its owner cannot take back. Admins are unaffected.
  The rule lives in `filter_allowed_access_grants`, which every update
  route now passes the stored grants and the owner. Known limit: a
  collaborator's save that overlaps an admin's removal can restore the
  removed grant from the copy read before the write.

- **2026-11-08**: **After a forced stop, the desktop app offers to stop only
  the `llama-server` its own stack served.** It offered, and then stopped,
  every `llama-server` the user ran (`pgrep -x llama-server`), against the
  2026-10-23 decision that the app stops only what it started (#434).

  **What.** While it owns the stack, the app asks the backend's `/check` for
  the served model's port, finds the process listening there, and records its
  pid and start time in `owned.json`. A forced stop offers that process, and
  "Stop llama-server" signals it, only while it is still the same process.
  With nothing recorded, or the record stale, there is no offer. **Why this
  way:** the owner chose the app recording it over the backend reporting it
  (no API change, nothing touching `routers/benchmarks/serve.py`) and over
  matching by port and command line (which still matches a user's own server
  on 8090). The cost: `/check` is admin-only, so the app reads the signed-in
  admin's cookie from its own window; with nobody signed in, nothing is
  recorded and nothing is offered.

- **2026-11-08**: **OAuth provider configuration is environment-only.**
  Admin Settings > Authentication offered the provider's name, discovery URL,
  client ID and secret, redirect URI, scopes, timeouts, code-challenge and
  token-endpoint methods and logout address, and saved them to the database
  (#286). Nothing read them back: `load_oauth_providers()` builds the
  providers once at import from the environment, and only sign-out read two
  of the stored values. A saved change therefore did nothing until the
  environment matched it, and the form implied otherwise.

  **What.** Those eleven fields are gone from the page, which now says the
  provider is configured through environment variables, and from
  `/auths/admin/config/oauth`, which neither returns nor saves them (an old
  client that still sends them is ignored). Sign-out reads
  `OPENID_PROVIDER_URL` and `OPENID_END_SESSION_ENDPOINT` from the
  environment. The environment-driven registration is untouched, so OAuth
  configured that way works as before.
  [docs/guides/oauth.md](guides/oauth.md) lists the variables.
  - **Kept:** the settings the backend does read for each sign-in (claims,
    allowed domains, role and group mapping, account merging, profile
    updates, signup, the master switch), editable while
    `ENABLE_OAUTH_PERSISTENT_CONFIG` is on.
  - **Not done:** no migration and no deleted rows; values the form saved stay
    in the `config` table and are simply never offered or read.
  - **Why not runtime-editable.** That would rebuild and re-register the
    authlib clients after every save. OAuth is unused today, and the owner
    wants it available later without a second configuration path.

- **2026-11-08**: **Personal direct connections stay unwired in chat (deliberate
  gap).** Settings > Connections still saves a user's own OpenAI-compatible
  endpoints, but their models (`direct: true`) are now left out of every model
  list (`useModels`). Chat to one made the backend send `request:chat:completion`
  over the socket and wait for a browser-side handler that was never ported
  from the SvelteKit app (`useChatSession` drops the event), so every send
  timed out ("Event call timed out"). The tab says so, as Integrations does
  for personal tool and terminal servers. Making them work (a handler in the
  app shell that calls the provider from the browser, which also needs the
  provider to allow cross-origin requests) is a separate feature, not
  started. A chat saved with such a model reports "Model not selected" (or
  "Model not found" for a regenerate) instead of timing out. Issue #764.

- **2026-11-08**: **The desktop app manages only `http://127.0.0.1` and
  `http://localhost`; every other address is connect-only.** The app decided
  "local" by hostname alone, so `http://[::1]:P` and `https://127.0.0.1:P`
  made it start `make backend`, which listens on plain http at `127.0.0.1`.
  The backend never answered there, and the start waited forever (#420,
  #797).

  **What.** Managed mode (the app starts the stack and stops it on close)
  needs `http:` and hostname `127.0.0.1` or `localhost`. Any other form, even
  on this machine, is connect-only: the app probes it, opens it, and never
  runs `make backend` for it. Settings does not refuse such an address, so a
  server you run yourself behind a local TLS proxy still works. The
  preload-bridge origin check (`https:` or loopback) is unchanged. A started
  backend that shows no progress (its log not growing) for 5 minutes, or an
  attached one not ready within 5 minutes, now fails with a message; the
  start's own wait is not flat, as a first start's image pulls and `uv sync`
  can take longer. The alternative, passing a host to `make backend` and
  serving TLS so those forms stay managed, would change the Makefile and was
  not chosen.
- **2026-11-06**: **The e2e suite runs against the built app, at four
  workers.** It ran against `astro dev` at two. On four cores (CI's
  runners have four vCPUs) the full suite took 4.9 min that way and 2.0 min
  against the build. With retries off, the same single test failed both
  ways: `notes.spec.ts`'s autosave test, which already flakes in CI. One
  more, an Azure connection assertion that raced its own toast, flaked once
  at four workers and was fixed. The dev server was the
  bottleneck: a fresh browser context fetches its unbundled modules one by
  one on every page load, so four workers against it barely helped.

  **What.** `playwright.config.ts`'s `webServer` builds into
  `.astro/e2e-dist/` and serves it with `e2e/static-server.ts`. That server
  mirrors `main.py`'s `SPAStaticFiles` (the app shell for any other path, a
  404 for a missing `.js`) and answers the backend's paths with the 502 the
  dev proxy gave. Both runs reached the server with the same unmocked
  requests (`/api/models`, `/static/favicon.png`), each answered 502.
  - **Coverage moved:** the smoke spec's deep-link check now exercises the
    stand-in, so `tests/boot_smoke.py` checks the real fallback (`GET
    /notes`, and a 404 for a missing script). `src/middleware.ts`, which
    gives only `astro dev` that fallback, keeps a check of its own: the
    `dev-server` project runs `astro dev` on `:5175` for two plain requests
    (`e2e/dev-server.spec.ts`), about 10 s more per run. With the rewrite
    removed, its deep-link test fails.
  - **Removed:** CI's dev-server log step. That dev server's log now reaches
    the run's output through `astro dev logs --follow`.
- **2026-11-03**: **Admin banners are shown again (#243).** The banners
  set in Admin Settings > General were saved but displayed nowhere. The
  2026-09-27 Phase 8 entry left the stores the Svelte tabs refreshed
  (banners among them) to Phase 10's chat, and Phase 10 did not port the
  display or record it as a gap.

  **What.** `routes/chat/ChatBanners.tsx` shows them above a new chat, as
  the original's chat navbar did, and not inside an existing chat.
  - **Closing:** a dismissible banner stays dismissed in this browser
    (`localStorage` `dismissedBannerIds`, the original's key, pruned to
    banners that still exist). Any other banner stays closed until the page
    is reloaded, across new chats, as in the original.
  - **Safety:** content goes through `SafeMarkdown`.
  - **Refresh:** saving General refreshes the list, so an admin sees the
    saved banners at once.
  - **Not ported:**
    - the "Learn More" link: the backend's `BannerModel` has no URL and
      the editor has no field for one;
    - the license-trial and seat banners: there is no license system here.
- **2026-10-28**: **A llama-bench pre-screen added: Benchmarks > Pre-screen.**
  This is PR 3 of `docs/plans/benchmark-upgrade.md`, its last.

  **Why.** Tune serves every candidate and checks its answers, which costs
  a model load and a run of items per configuration. Many offload and batch
  settings can be ruled out much more cheaply: either they do not fit in
  6 GB, or llama-bench alone shows them slower. The pre-screen finds the few
  worth a Tests run. Its numbers are raw llama-bench throughput at a
  test-sized context, not serving measurements. They are kept in tables of
  their own and never shown on Compare or Report.

  **How it works:**
  - **One llama-bench process per point.** An OOM, a load error, a signal, a
    timeout and unparseable output are recorded apart.
  - **Every pre-screen is an Optuna study**, as the owner decided on
    2026-10-19 over the plan's grid-only recommendation (D9).
    - The plan argued that a full grid with pruning needs no new
      dependency, and these grids are small.
    - The owner preferred one path for any grid size, a Bayesian sampler
      for larger grids, and optuna-dashboard's plots (history, Pareto front,
      parameter importance).
    - Trial 0 is the profile's own configuration. Up to 120 points, every
      point runs; above that, a seeded multivariate TPE runs a trial budget.
  - **Monotone pruning.** Once a point runs out of memory, every point that
    needs at least as much VRAM is recorded as pruned without running.
  - **An OOM teaches the sampler.** An OOM or pruned point completes with
    throughput 0 and a violated constraint, so TPE learns where memory runs
    out.
  - **The top three are measured again** in fresh processes, and candidates
    rank on the mean of both measurements.
  - **The leaders are load-checked.** The top N (3 by default) are loaded
    in `llama-server` at the profile's own context, to catch an OOM that
    llama-bench's small test context cannot show.
  - **Storage:**
    - `benchmark_prescreen_sweep` and `benchmark_prescreen_point` (migration
      `c8e1f5a2d907`, with a schema note) are the record. A sweep's row
      carries its model file, build, GPU, driver, RAM, kernel and grid sha.
    - Optuna's copy of each study lives in the `optuna` Postgres schema
      (D13), which Optuna creates and migrates itself.
  - **The dashboard.** optuna-dashboard runs as its own process, started
    from the page. It is bound to `127.0.0.1:8091` whatever the backend
    listens on, because it has no authentication.

  **Deliberate differences from the plan:**
  - **The schema goes in the URL** (`options=-csearch_path=optuna`), not in
    `engine_kwargs`. `RDBStorage.upgrade()` hands Alembic the bare URL
    (optuna 5.0.0), so a search path in `engine_kwargs` is lost exactly when
    Optuna migrates its tables. Tried on a throwaway database with an older
    Optuna revision stamped: the upgrade read `public.alembic_version` and
    found the app's head. A test now forces that upgrade and checks that
    `public` is untouched.
  - **GridSampler is not used.** It visits its grid in a seeded shuffle,
    which defeats pruning. Every grid point is enqueued with its parameters
    fixed, in pruning order.
  - **Constraints use `Trial.set_constraint`**, since optuna 5.0.0
    deprecates `constraints_func`.
  - **A failure that says nothing about memory** (a crash, a timeout, a load
    error, unparseable output) is an Optuna FAIL, not infeasible.
  - **TPE repeats are not re-run.** A proposal TPE repeats is recorded as a
    `repeat` and told the earlier result.
  - **Pruning compares only points equal in everything that sizes VRAM**
    except `-ngl` and `--n-cpu-moe`: batch, ubatch, cache types, flash
    attention and `-ot`. Threads are ignored, since they allocate nothing
    on the card. The plan's "at a given batch and ubatch" would have let an
    f16 cache's OOM prune a q4_0 point.
  - **`-ot` is converted to llama-bench's separator.** llama-bench separates
    overrides with `;` and reads `,` as another value to sweep, so
    `qwen38`'s two pins, passed verbatim as the guide's old preflight
    command passed them, ran as two tests with one pin each.
  - **The grids leave out the cache type.** At llama-bench's test-sized
    context the KV cache is a few MiB whatever its type. The load check is
    what can see its effect.
  - **A pre-screen stops at every backend shutdown**, not only with
    `LLLM_STOP_JOBS_ON_SHUTDOWN`. Its orchestrator runs in the backend, so
    without it llama-bench would hold the GPU with nothing recording the
    result.
    - **The page's live stream ends every 30 s and reconnects.** uvicorn
      waits for open responses before the lifespan shutdown runs, so one
      held open for a whole sweep would hold up the stop with it.
    - **A sweep left open by a backend that died** is closed as stale when
      the next backend starts, so Serve, Tune and Tests cannot start beside
      its orphan. The orphans are stopped by their recorded process group,
      but only when `/proc` still names llama-bench or llama-server and the
      process started after the sweep did.
    - **The dashboard follows llama-server's lifecycle** instead, with a
      pid file so a restarted backend can stop it.
  - **The JSONL test fixture is still synthetic.** llama.cpp build 11875 is
    on the machine now (the plan said none was), but this change ran no
    inference. The fixture follows llama-bench's field list at `f0fb5984b`.
  - **Not yet run on the GPU.** The PR carries the plan's checklist for the
    laptop.
- **2026-10-25** (evening): **LiveCodeBench added, with a per-run
  release-date window.** This is PR 2 of `docs/plans/benchmark-upgrade.md`.

  **Why.** HumanEval+ and MBPP+ are in every training set. LiveCodeBench
  dates each problem by its contest, so a run can be limited to problems
  published after a model's data was collected.
  - The newest problem in the newest release is from 2025-04-06, so for a
    2026 model no window is guaranteed unseen.
  - The owner chose to build it anyway: its problems have surely been seen
    far less often than the common benchmarks'.

  **How it works:**
  - **Fetching.** The six release files (4.5 GB) are pinned in
    `livecodebench.toml` by dataset commit and per-file SHA-256. The user
    ticks the increments to fetch. Each one is streamed to disk, verified,
    and decoded once into problems plus gzipped private tests.
  - **Unpickling.** The private tests are pickled upstream. An unpickler that
    refuses every global runs at fetch time only.
  - **The window and its column.** `benchmark_result.item_window` (migration
    `b7d2c4e6f813`, with a schema note) records the window on every
    LiveCodeBench result. Compare and Report already keyed blocks by it.
  - **Coverage.** A window needs every increment whose dates it touches,
    because the ranges overlap.

  **Deliberate differences from the plan:**
  - **Without a window, a tier leaves LiveCodeBench out** and says so; it is
    not an error. Tune's sweeps and CI never send a window. Asking for it by
    name without one is refused.
  - **Stdin problems run one subprocess per test**, as the plan says, rather
    than as LiveCodeBench's commit `28fef95e` does, in one process with
    stdin mocked. That mock fails two common correct idioms: its
    `sys.stdin.buffer.readline` returns the first line on every call, and
    moving the script into a function breaks a helper's `global`.
    - The grading rules follow LiveCodeBench: the import header and
      recursion limit, `SystemExit` ignored after the output, the
      stripped-line and `Decimal` comparison, `OMP_NUM_THREADS=1`, 6 s per
      test, and (6 + 1) x tests + 5 s per problem. So do the window's edges:
      its last day is taken at midnight, as LiveCodeBench's loader takes it.
    - Some isolation differs: each stdin test also gets 1 s for the
      interpreter to start; `reliability_guard`'s disabling of `os` and
      `shutil` functions is not ported (the grader's own isolation stands in
      for it); and a functional problem's tests file is deleted before the
      answer loads.
  - **A 4 GiB address-space limit** applies, which LiveCodeBench does not
    set.
  - **The prompt** is LiveCodeBench's own, in its OpenAIReasonPreview style:
    the system message heads the user turn, so the system slot stays free
    for the system-prompt ablation.
  - **No calibration.** There are no reference solutions, so selfcheck
    reports "not calibratable". The harness was instead checked by hand
    against test6's real tests: correct answers in three stdin idioms and
    two functional problems passed, and wrong, crashing, looping and
    unfenced answers failed as each should.
  - **Resume.** The plan had `latest_suite_run` match on the window and the
    system prompt. Instead it is unchanged, and a check after it refuses a
    run whose LiveCodeBench results were drawn under a different window. A
    run started without a window can be resumed with one, since it has no
    LiveCodeBench pool to contradict. The system prompt stays out of the
    match, as it was before this change.
  - **`/tests/options`** carries a `windows` map (each windowed benchmark's
    pinned increments, which are fetched, and the dates they cover) in place
    of the plan's per-benchmark `windowed` flag, so `benchmarks` keeps its
    shape.
- **2026-10-25** (later): **HumanEval+ and MBPP+ replace HumanEval and MBPP,
  graded as EvalPlus grades them, and all three datasets are vendored.**
  This is PR 1 of `docs/plans/benchmark-upgrade.md`.

  **Why the swap.** Each original problem shipped three or so asserts, so an
  answer that broke on an edge case could pass. EvalPlus keeps the problems
  and adds far more inputs: a median of 973 per HumanEval+ task and 105 per
  MBPP+ task. The expected outputs come from running the canonical solution,
  so a candidate passes only if it matches on every base and plus input.

  **How it is graded.** The `evalplus` package was not added as a
  dependency. Its 0.3.1 release pulls in openai, anthropic, transformers and
  datasets, and it runs candidates in multiprocessing children of the
  caller. Instead, the comparison, special oracles, MBPP+ input rules and
  time limits were ported, with attribution, into
  `grading/evalplus_runtime.py`. That file is embedded in each grading
  program and runs under the existing driver: a subprocess with `-I -S`, the
  nonce verdict, and the process group killed on exit.

  Answers are sanitized as EvalPlus sanitizes them, to their imports and
  the definitions the entry point reaches, so a model's own test code never
  runs.

  **What is checked.** Every EvalPlus canonical solution was graded as an
  answer:
  - HumanEval+ passes 163 of 164. HumanEval/32's own reference fails
    EvalPlus's `find_zero` tolerance on one input (|p(x)| = 0.0023 against an
    `atol` of 1e-4).
  - MBPP+ passes 377 of 378. Mbpp/630's reference uses a generator helper,
    which EvalPlus's sanitizer drops because it has no `return`.

  Calibration excludes both items.

  **Deliberate differences from the plan:**
  - The benchmark ids are new (`humanevalplus`, `mbppplus`) because the task
    ids are not, and resume skips by benchmark and item id.
  - The pinned SHA-256 is that of each file's decompressed rows. The
    EvalPlus files are upstream's release assets, so their own hashes still
    match the releases.
  - The 120 s item cap includes the reference's run, which happens in the
    same process rather than being cached. The subprocess gets the cap plus
    5 s, fixed in advance; the plan's `min(cap, sum of limits) + 5` cannot
    be, because the limits come from the reference's times in the run. So
    an answer that swallows its alarms can hold a grader for 125 s, where
    EvalPlus allows each input set `min(60, sum) + 1`.

  **Deliberate differences from EvalPlus**, each in favour of grading the
  answer rather than reproducing an accident:
  - HumanEval/32 (`find_zero`): in EvalPlus 0.3.1 the oracle's `continue`
    skips the progress counter, so every answer fails, its own reference
    included. Here a root within `atol` passes. Calibration excludes the
    item anyway, so `full` has 163 HumanEval+ items where a published
    pass@1 divides by 164 with one guaranteed failure.
  - A HumanEval+ answer that is only a function body gets the stub
    prepended. EvalPlus's chat path grades the reply alone.
  - The answer is called on deep copies of its inputs, so a mutating answer
    cannot change what the oracles see. EvalPlus passes them uncopied.
  - The code sanitized is the block `extract_code()` chose, not the longest
    parseable run of the whole reply. A reply over 300 lines that does not
    parse whole, or one that takes over 10 s to sanitize, is graded as
    written.
  - EvalPlus's `reliability_guard`, which disables `os` and `shutil`
    functions, is not ported: the grader's own isolation (a subprocess,
    `-I -S`, an empty environment, the group killed) stands in for it.

  **Vendoring reverses the fetched-not-vendored choice** that
  `evaluation/datasets.py` and the benchmarks guide had documented since the
  benchmarks arrived (2026-08-30).
  - The fetch read branch heads, which resolve to different content over
    time, and a fresh `DATA_DIR` had nothing to run until someone pressed
    Fetch.
  - A vendored file is the same bytes everywhere and is hash-checked on every
    read. The licenses that argued against vendoring are honoured in NOTICE
    and `LICENSE_EVALPLUS`.
  - DS-1000's file is the pinned revision's `test.jsonl`, whose 1000 rows are
    identical to the fetched copy. Its results keep recording the revision
    the fetch recorded (`4416080ac5cb…`, pinned in the adapter as
    `revision`), so DS-1000 rows from before and after stay in one Compare
    block. Existing DS-1000 calibrations read as stale (a new content hash,
    and harness version 3); re-running selfcheck gave the same 55
    ungradeable items.
  - Resume refuses a suite run that recorded a benchmark no longer in the
    repository, `humaneval` or `mbpp`: topping it up would mix the old
    benchmarks and their replacements under one suite run id.
  - The `github_raw` and `hf_rows` fetchers were removed. The fetch
    mechanism stays, for LiveCodeBench (PR 2).

  Harness version 3: a per-input timeout raised inside the program is
  `fail_timeout`.
- **2026-10-25**: **llama.cpp upgraded from build 10597 to build 11875
  (`f0fb5984b`).** Build 10597 was compiled on 2026-10-23, but its commit
  dates from 2026-08-23. It could not load K2 Horizon 7B, and it lacked
  fixes to the Qwen3-Coder tool-call parser, the MTP draft's CUDA graph
  and the Nemotron 3 pre-tokenizer. Those models are on the shortlist in
  `docs/plans/local-model-recommendations.md`.

  The risk was a reported repetition loop on the CPU backend for Qwen3.8
  (llama.cpp issue #30906). A one-prompt check of `qwen38`, with the
  launcher's exact argv, did not show it on 11875: the answer was correct,
  the `execute_code` call was structured, and generation speed matched
  10597's. The `smoke` tier has not been run yet.

  The old binaries stay in `~/llama.cpp/build-b10597/bin`, so the
  recorded runs can be reproduced. Every recorded measurement used 10597
  or older, and each one carries its build.
- **2026-10-24** (towards midnight): **Tests can answer items through the app's chat
  pipeline (harness mode), the first step of the approved plan in
  `docs/plans/benchmarks-through-the-app.md`.** Until now every benchmark
  measured the bare model, straight from `llama-server`. Harness mode
  measures the assistant as deployed: a Workspace model entry, its system
  prompt, and the Jupyter code interpreter.

  The pipeline was built for a browser, which shaped the design. It returns
  nothing when code runs, it turns errors into events, it offers a dozen
  tools, and it never says which connection answered. So the harness:

  - runs the pipeline's four steps by hand, with a capturing event emitter;
  - offers only `execute_code`;
  - observes every upstream request, and records nothing unless all of
    them went to the measured `llama-server`.

  Results group under a new `harness_sha`, beside `system_sha`, read back
  from the request actually sent. `config_id` is unchanged. Compare and
  Report leave harness rows out until they can label them.
- **2026-10-24** (late night): **Knowledge retrieval moved to bge-m3 with
  a bge-reranker-v2-m3 reranker and hybrid search, and the assistant's
  tools were switched on.** `all-MiniLM-L6-v2` (384 dimensions, English
  only) with no reranker was the inherited default. bge-m3 is
  multilingual, reads up to 8,192 tokens, and with the cross-encoder and
  BM25 beside it, it ranked the right passage first in each of three
  paraphrased test queries, by a margin of 0.8 or more. The switch cost no
  re-embedding, because the database held no knowledge, files or memories
  yet. A later change of embedding model will cost one.

  In the same settings change, the code interpreter and code execution
  moved to the Jupyter engine, web search was turned on with SearXNG, and
  memory background review was turned on. These are settings in the app's
  database, not repo files. `docs/guides/assistant-tools.md` records the
  values and the measurements.
- **2026-10-24** (night): **`make backend` also runs a Jupyter server and
  SearXNG.** The inherited code interpreter ran Python in the browser
  (Pyodide), so it could not run without a page open, could not use
  packages Pyodide lacks, and could not be measured from a benchmark. The
  Jupyter engine runs it on the server instead. SearXNG gives web search
  without an API key or an account.
  - Both are Compose services on loopback, started and stopped with
    Postgres and Redis. `make backend` generates their secrets
    (`JUPYTER_TOKEN`, `SEARXNG_SECRET`) in `infra/.env` when missing, so an
    existing `infra/.env` keeps working.
  - Jupyter runs model-written code, so it has its own network (it cannot
    reach Postgres or Redis, whose revocation list a wipe would undo), no
    capabilities, `no-new-privileges`, and memory and process caps. It
    keeps internet access for `pip install`; one Compose line removes it.
  - SearXNG still sends each query to upstream search engines from this
    machine's IP. That is less exposure than a search API tied to an
    account, not none.

  Pointing the app at them is a settings change in Admin Settings, which
  stays in the database. Details: `docs/guides/assistant-tools.md`.
- **2026-10-24** (evening): **Pull requests from this repository's
  branches merge themselves once green, and are kept up to date with
  `main`.** Until now only Dependabot's PRs had auto-merge, and the owner
  merged everything else by hand. The main ruleset requires a branch to be
  up to date, so auto-merge alone would leave a PR waiting whenever `main`
  moved.
  - `auto-merge.yml` asks for auto-merge when a non-draft PR from a branch
    of this repo is opened, reopened or marked ready. Drafts, forks and
    Dependabot are excluded. A draft, or auto-merge turned off by hand,
    holds a PR back.
  - `update-branches.yml` turns auto-merge on, and merges the base into
    auto-merge PRs that are behind: on every push to `main`, every 30
    minutes, and on demand.

  Both act with the owner's fine-grained token (`AUTOMERGE_TOKEN`), because
  GitHub starts no workflow for anything done with `GITHUB_TOKEN`. An
  update pushed with that token would get no CI, and a merge would start
  no CI on `main`. The token only appears in `update-branches.yml`, which
  runs main's copy on every trigger. `auto-merge.yml` runs the PR's copy,
  so it holds no secret and only names the PR.

  A merge queue would do both jobs natively, but GitHub offers it only to
  organization-owned repositories. Dropping the up-to-date rule would need
  no token, but two PRs that pass alone and break together would then be
  caught only after they merged; the owner chose to keep the rule.

  What CI checks is unchanged; the owner's manual merge step is what goes.
  A gated PR still waits for `gate-change-approved`, and an update removes
  that label like any other push. Details: `docs/guides/testing.md`,
  "Merging".
- **2026-10-24** (later): **Agent tooling is tracked in the repo:
  four project skills, a reviewer subagent and one project MCP server.**
  - `.claude/skills/`: `docs-sync`, `pr-gate`, `new-migration` and
    `serving-change`. Each one is a procedure for a rule AGENTS.md already
    states, and points at that rule rather than copying it, so the rules
    keep one source.
  - `.claude/agents/reviewer.md`: a pre-PR reviewer, instructed not to
    edit. Nobody
    reviews PRs here before they merge, so CI was the only check; the
    reviewer adds a reading of what CI cannot judge (docs in step,
    fingerprint safety, gate findings) before a PR is opened.
  - `.mcp.json` registers codebase-memory-mcp v0.12.1 (MIT), a local
    Tree-sitter code graph for structural questions ("what calls X?") over
    an inherited codebase too large to read whole. It was chosen over
    Graft, which writes its own instruction files and hooks into the repo,
    where they would compete with AGENTS.md and MAP.md. Its README
    says it makes no network requests of its own (not measured here), and
    its index lives outside the repo. Its binary is
    installed by hand from the v0.12.1 release with a checksum check
    (`.mcp.json` runs whatever version is on `PATH`),
    rather than with its `curl | bash` installer, which also rewrites
    agent configs.

  `.claude/` was untracked local state until now. Its local files
  (`settings.local.json`, `worktrees/`) stay out of git, and both are
  now gitignored: `settings.local.json` holds personal permission
  allowlists, and nothing stopped it being committed by mistake. Details:
  `docs/guides/agent-tooling.md`.
- **2026-10-24**: **ruff now selects bug-finding rules, every finding
  fixed and none exempted.** Added rules:
  - bugbear B005, B006, B007, B008, B023, B034 and B905;
  - S113 (`requests` calls without a timeout);
  - RUF006 (dangling asyncio tasks);
  - every stable flake8-async rule except ASYNC110.

  FastAPI's `Depends`, `Query` and similar declarative defaults are
  configured as immutable calls for B008, rather than exempted.

  The fixes include real bugs:
  - `.lstrip('data:')` stripped characters rather than the prefix, so
    `data:application/pdf` reached image providers as `pplication/pdf`;
  - the tune cut's sign test paired ratios from different items after the
    first gap;
  - all 30 `requests` calls could hang a worker forever. They now get
    `(connect, read)` timeouts sized for search APIs, slow generation and
    document processing;
  - ten fire-and-forget tasks could be garbage-collected mid-run. They now
    go through `utils/background.py`.

  ASYNC110 stays off. Its one remaining finding polls Redis for tasks that
  may run on another instance, and it can go once task cleanup publishes a
  "chat idle" message. The basedpyright baseline shrank from 2,247 to
  2,239.
- **2026-10-23** (closing): **The backend is type-checked, and `apps/web`
  is linted, each against a baseline that only shrinks.**
  - basedpyright runs in standard mode over the backend, in a new
    `Backend types` job (`make test-types`). It reported 2,247 findings in
    inherited code, including 32 possibly-unbound variables worth a real
    look.
  - Biome's linter now runs on `apps/web`, not just its formatter. It
    reported 754 findings.

  Fixing either set first would have kept both checks off indefinitely.
  Instead, each tool's findings are counted per file and rule in a
  committed baseline (`.github/scripts/lint_ratchet.py`). Any increase
  fails, so new code meets the full rule set. A fix shrinks the baseline
  with `make baselines`. The PR gate allows a baseline to shrink and trips
  on one that grows; `schema_drift.json` now follows the same rule.

  This replaces the 2026-10-09 plan to keep Biome format-only until all of
  `apps/web`'s findings were fixed. basedpyright's version is pinned
  outside Dependabot, because a new version can change what it reports.
- **2026-10-23** (final): **New code must come with tests: 80% coverage of
  the changed lines.** The backend and web jobs now measure coverage
  (pytest-cov; Vitest's v8 provider) and run diff-cover against each pull
  request's base. At least 80% of the lines a PR changes must be covered by
  the unit tests.

  Nothing gates the overall figure (backend about 42%, web about 45%). The
  bar applies to what a PR touches, so old code gains tests as it changes.

  80% was chosen from recent PRs: #367, #374, #371 and #375 scored 81 to
  100%. #368 scored 56%, because its call sites in hooks run only under
  Playwright; it would have needed unit tests for those hooks. The desktop
  app is not measured, since Vitest can't run its Electron glue.

  Coverage-ignore comments (`v8 ignore`, `istanbul ignore`, `pragma: no
  branch`) now trip the PR gate, as `pragma: no cover` already did.
- **2026-10-23** (last): **The frontend's API calls are checked against
  the backend's routes.** Playwright's mocks follow the frontend's API
  client, so a backend route that is renamed, removed or given another
  method left every suite green.

  `test_frontend_contract.py` reads all 437 statically resolvable `fetch()`
  calls in `apps/web/src` and checks each against the app's route table, by
  method and path. Renaming one route by hand made it fail at the call
  site. All current calls match. The 38 it cannot resolve (terminal
  servers, direct OpenAI connections, URLs held in variables) are capped
  at that count.

  It checks paths and methods only. Request and response shapes are still
  covered only by a real run.
- **2026-10-23** (late night): **CI boots the real backend, and checks the
  models against the migrations.** Before this, nothing in CI started the
  app: pytest imports it and Playwright mocks it.

  A new `Boot (real stack)` job (`make test-boot`) starts it as
  `make backend` does, with Postgres, Redis, migrations on an empty
  database and the built frontend, and a stub in place of OpenRouter. It
  then signs up the admin, gets a chat completion and sweeps all 149
  parameter-free GET routes for server errors, and checks that SIGINT shuts
  it down cleanly.

  A new `test_schema_drift.py` compares every model against a freshly
  migrated database. It found 108 inherited differences, all cosmetic or
  legacy: unique flags on primary keys, indexes the migrations create but
  the models don't declare, nullability, and three legacy tables. Fixing
  them first would have held up the check, so they are recorded as a
  baseline that may only shrink, and any new difference fails.

  The first boot found one route, `/ollama/api/version`, that answers 500
  when no Ollama server runs. The install doesn't use Ollama. The route is
  left out of the sweep, with that reason, until it is fixed.
- **2026-10-23** (night): **A CI tripwire guards the gates themselves.**
  The owner relies on CI alone, without reviewing pull requests. That makes
  the gates the weak point: the agent writing a change could make CI pass by
  editing a workflow, skipping a test or adding a suppression.

  A new `PR gate` check (`.github/workflows/pr-gate.yml`) fails any pull
  request that does one of these, until the owner approves it:
  - changes a gate file or the lint/test settings in `pyproject.toml` or a
    `package.json`;
  - adds skips or suppressions;
  - deletes tests or reduces their number;
  - edits golden files, applied migrations, benchmark prompts or existing
    decisions entries.

  Approval takes two things: the `gate-change-approved` label, and a
  `## Gate changes` section in the PR body explaining each finding. A push
  removes the label.

  The check runs under `pull_request_target` from main's copy, so a PR
  cannot rewrite its own judge. It never checks out or runs PR code. The
  same check enforces the conventional PR title (the squash commit's
  subject) and the no-attribution rule.

  The owner set the rule, stated in AGENTS.md and in the check's own output:
  **no agent may ever bypass the tripwire without explicitly asking for
  permission and giving explicit reasoning for the bypass.**

  Dry runs against past PRs behaved as intended. The tripwire caught the
  migration edits in #79, the golden-recording skips in #86 and the CI
  changes in #377, and passed the Dependabot and docs-only PRs.
- **2026-10-23** (evening): **CI scans commits for secrets, and lints the
  workflows and the Dependabot configuration.** Nobody reviews pull requests
  before they merge, so CI is the only check, and a 2026-10-23 review of it
  found a gate that did nothing: the gitleaks pre-commit hook scans staged
  changes only, so under CI's `pre-commit run --all-files` it reported
  "0 commits scanned" even with keys planted in a commit. A new
  `Secrets (gitleaks)` job (`make secrets`) scans a pull request's own
  commits and, on main, the whole history; the one historical finding, a
  placeholder key in the audit's repro instructions, is in
  `.gitleaksignore`. The workflows are now linted by actionlint and zizmor
  through pre-commit. zizmor's findings were fixed rather than suppressed:
  two template expansions in `run:` blocks moved into `env:`, and every
  Dependabot ecosystem got a 7-day cooldown, because its version updates
  merge themselves on green and a compromised release would otherwise land
  the day it ships (security updates skip the cooldown). The ruff hook moved
  to v0.17.0, the version `uv.lock` pins. A pre-commit hook now checks that
  `docs/ROADMAP.md`'s mermaid block matches `docs/roadmap-timeline.mmd`.
- **2026-10-23** (latest): **llama.cpp is built on the Fedora machine**:
  build 10597 (`95b8e33e1`, the build behind the recorded measurements),
  with CUDA 13.4.3 and GCC 16.2.1. The toolkit comes from NVIDIA's Fedora 44
  repository, with that repository's driver packages excluded so they never
  touch RPM Fusion's driver (615.71, which runs CUDA up to 13.4). It is
  installed by its versioned name, `cuda-toolkit-13-4`, so an update can't
  outrun the driver. CUDA 13.4's `host_config.h` accepts GCC 16, so no older
  compiler was needed. The build sees the RTX 3060 (`--list-devices`) and
  accepts `-fit off`, which the 2026-10-19 entry could only check in the
  source. Nothing has been served or measured on native Linux yet; the
  WSL2-era numbers stay historical.
- **2026-10-23** (later): **A desktop app**, `apps/desktop` (Electron,
  Linux, packaged as an `.rpm`), so the assistant can be used without a
  terminal. It loads the backend's own URL rather than carrying a copy of
  `apps/web`. The desktop app and the browser then run the same pages from
  the same origin (the token in `localStorage`, the socket's own-origin
  rule), and no frontend change was needed. A UI or backend change never
  needs a desktop rebuild either. On a loopback server it manages the stack
  through the Makefile's own `make backend`, rather than a second copy of
  that lifecycle:
  - it starts the stack when nothing answers, building `apps/web` first if
    any source is newer than `dist/`;
  - it **attaches** to a stack started from a terminal and leaves it
    running, because the owner wanted a terminal start never restarted;
  - it **stops only what it started**: one SIGINT to `make`'s process group,
    then a wait until the group is gone, with a 90 s budget before it
    forces;
  - it adopts its own stack after a crash, identifying it by pid and start
    time;
  - it loads `make frontend`'s dev server when one is up.

  A progress dialog follows the stack's `==> ` markers, so startup and
  shutdown are visible step by step. With any other server address, the
  future remote server, it only connects; moving there is one setting.
  The only seam for desktop-only features is the preload bridge, which
  exposes `window.lllmDesktop`. The planned local coding-agent tools must
  check the sender's origin there, and refuse anything but https or
  loopback. `rpm-build` alone was not enough: electron-builder's bundled
  `fpm` needs `libxcrypt-compat`, which was not installed, so the `.rpm` has
  not been built on this machine yet. The unpacked package built, and the
  app's start, stop, attach, crash recovery and cancel were all run against
  a real stack.
- **2026-10-23**: A backend can be told to **stop everything it started when
  it exits**: `LLLM_STOP_JOBS_ON_SHUTDOWN=true` makes the lifespan teardown
  stop a running Tests job, a tune sweep (which stops its own candidate
  server) and then the served `llama-server`, each bounded by a timeout.
  The default is unchanged: all three outlive the backend, so a `--reload`
  restart keeps the model up. `make backend` gains `LLLM_UVICORN_FLAGS`
  (default `--reload`), because a teardown only runs if uvicorn's shutdown
  ends. Without `--timeout-graceful-shutdown`, uvicorn 0.54 waits on every
  open request first, and the Serve page's log stream never finishes one.
  A second SIGINT is no escape either: it sets uvicorn's `force_exit`, which
  skips the teardown. The Makefile and the teardown also print stable `==> `
  stage markers that a supervising program can follow. All of this is for
  the planned desktop app, which starts and stops the local stack itself.
  It was checked against a real `make backend`: one SIGINT with a request
  held open was cancelled at 10 s, the teardown ran, and compose down
  finished at 14 s. Stopping a real `llama-server` this way is covered only
  by the test stub, since llama.cpp is not built on this machine yet.
- **2026-10-19**: The serving fingerprint covers **the model file, the
  profile's extra arguments and offload fitting** (#127), and the launcher
  passes `-fit off` (the benchmark plan's D10, landed with this change so
  every `config_id` changes once, not twice). Before, a new profile version
  with another quant under the same alias, or any `extra` argument, kept the
  old id, so different launches were filed as one configuration. The model is
  fingerprinted by its file's basename: two quants under one alias differ,
  while moving the weights directory does not. llama.cpp's automatic fitting
  backs off today because every profile sets `-ngl`, but it was one llama.cpp
  change or one profile without `-ngl` away from rewriting the offload unseen.
  **Every config_id changed**; a `benchmark_schema_note` row says so, and the
  database held no benchmark results. The shell's captured fingerprints stay
  the record of the six-line form; `fingerprints-v2.json` pins the nine-line
  one. `extra` is rendered shell-quoted, so differently split arguments do
  not share an id, and a profile's own `-fit` is refused. `-fit off` was
  checked in llama.cpp's source at build `95b8e33e1` but not yet run here,
  since no build is on this machine.
- **2026-10-19**: The Tests page fetches datasets, runs the graders'
  selfcheck and runs one item, as the guide said it did (#141); all three were
  lost in the move from the CLI to the app. Choices made with them:
  **a one-item run is not recorded** (it would land in every comparison that
  spans tiers; it is a diagnostic, and says when a suite here would leave the
  item out); **one Tests job at a time, and none alongside a tune sweep**, nor
  a sweep alongside one (a fetch would change the datasets under a run, and
  any of them competes for the server and CPU a sweep measures); a refetch
  replaces items and then the manifest only once both are written, keeping
  the calibration file; and selfcheck grades several references at once
  (half the CPUs, at most eight). The dataset code raises an ordinary
  `DatasetError` instead of the CLI's `SystemExit`, which, raised in a worker
  thread, would have reached the event loop and stopped the server. Datasets
  were fetched and calibrated on this machine the same day: HumanEval 164/164,
  MBPP 427/427, DS-1000 456/511 reference solutions pass (the guide has the
  environment), each with the same verdict under the grader before and after
  that day's verdict change.
- **2026-10-19**: A graded answer passes when its program **ran to the
  end**, not when it exited 0 (#126). The grader runs each program through a
  driver that prints a random per-run nonce after the model's code and the
  dataset's tests finish, and `pass` requires that nonce. It runs the program
  as module `__graded__`, so a model's `__main__` block no longer runs, and
  gives it `/dev/null` on stdin. Before, an answer that called `sys.exit(0)`
  or `unittest.main()` ahead of the tests passed, and a correct answer whose
  `__main__` block read stdin failed. **Pass rates recorded before this are
  not comparable with later ones**; the database held no benchmark results on
  this date, and stored answers are not re-graded (owner decision, the
  audit's fix plan). Each grade now also runs in its own session whose
  process group is killed when it ends (#142), and grading and suite
  preparation run off the event loop (#140). Calibrations carry a harness
  version, so one made by the old grader reads as stale: re-run selfcheck
  once datasets are fetched.
- **2026-10-19**: The frontend makes its UUIDs with `uuid()`
  (`apps/web/src/lib/utils/uuid.ts`) instead of calling
  `crypto.randomUUID()`, reversing the 2026-09 choice to use it directly
  (#241). Browsers offer `crypto.randomUUID` only in secure contexts, HTTPS
  or a loopback host, so a page opened over plain HTTP from another machine,
  the documented `LLLM_BACKEND_HOST=0.0.0.0` mode, threw on sending a chat
  message, among 14 other places. `uuid()` uses `crypto.randomUUID` when it
  exists and otherwise builds the same version 4 UUID from
  `crypto.getRandomValues`, which every context has. A Vitest test fails on
  any direct `crypto.randomUUID()` call in `src/`; the one left in the build
  is mermaid's bundled `uuid` package, which checks for it first.
- **2026-10-19**: The 34 security findings of the 2026-10-19 audit (batch B0,
  kept as private draft advisories) are fixed in one public pull request, at
  the owner's choice, before any other batch. Each commit names the
  advisories it fixes; most fix one, but the two OAuth claim findings share
  a commit, as do the three SCIM findings. Four of them needed the owner's
  decision:
  - **Chat shares are snapshots.** A share's grant covers the snapshot and
    the files in it, never the live chat; it used to expose messages sent
    after sharing.
  - **The Yjs collaborative-editing socket handlers are removed**, with
    `pycrdt`. The React frontend never used them, and they let any user
    cancel another user's generation. Notes save through the REST API.
  - **Redis is required.** Session revocation lives there, and without it
    sign-out and password changes revoked nothing. `infra/docker-compose.yml`
    runs it (loopback, append-only persistence), `make backend` sets
    `REDIS_URL`, and the backend refuses to start without it. Chosen over a
    database-backed revocation store.
  - **Profile image forwarding is off by default**
    (`ENABLE_PROFILE_IMAGE_URL_FORWARDING=false`): an external avatar URL
    shows the default image instead of redirecting every viewer.
  - Other defaults that changed: `CORS_ALLOW_ORIGIN` grants no origin unless
    set (and never credentials to `*`); `llama-server` binds `127.0.0.1`
    unless `LLAMA_HOST` says otherwise; graded model code runs with no stdin
    and a minimal environment; deleting a user deletes their private data and
    reassigns what others rely on to an administrator
    (`utils/user_purge.py` states the policy).
- **2026-10-19**: Compare and Report now put error bars on every pass rate
  and compare configurations statistically, following Evan Miller's "Adding
  Error Bars to Evals" (arXiv:2411.00640). This is PR 4 of
  `docs/plans/benchmark-upgrade.md`. The database held no benchmark rows,
  so nothing was recomputed.
  - **Blocks.** Rates are compared only inside a block: one tier,
    benchmark, adapter, system prompt, release-date window and dataset
    revision. Before this, Compare ranked rows from different tiers against
    each other (#132).
  - **Per-problem first.** A problem asked in several suite runs is
    averaged before anything else, so it counts once.
  - **Intervals.** Wilson, at the design-effect sample size
    n_eff = p(1-p)/SE^2 when samples repeat or problems cluster, and plain
    Wilson otherwise. Chosen over the normal interval because that one
    collapses at 0% and 100%, where a good configuration on an easy
    benchmark sits.
  - **Clusters.** Standard errors are cluster-robust (CR1) when a result
    row carries a cluster, a new `benchmark_result.cluster` column written
    from the adapter. DS-1000 clusters by library and
    `perturbation_origin_id`, the question a problem was perturbed from:
    195 clusters in the Pandas/Numpy slice. The task proposed clustering by
    library, which gives two, too few for a cluster-robust error to mean
    anything.
  - **Pairs.** Configurations are compared as paired differences on shared
    problems. The test is exact McNemar for single-sample, unclustered
    pass/fail data, and a paired t test with the matching standard error
    otherwise, with Holm across each block. Configurations that do not
    differ share a letter (a compact letter display) instead of being
    ranked.
  - **Passes per minute** gets a delta-method interval, clustered the same
    way and formed on the log scale. Delta method over bootstrap: it is
    deterministic, cheap and consistent with the clustered errors. A
    bootstrap is the test oracle.
  - **Power.** Report gives every pair its minimum detectable difference,
    (z_{1-a/2} + z_{0.80}) x SE, at alpha 0.05 and at the Holm worst case.
    Its system-prompt power section now uses each block's own n at alpha/m
    rather than a pooled count no test runs on (#133). The headline is
    derived from the tests rather than fixed text (#128).
  - **Libraries.** statsmodels (new dependency) for cluster-robust errors,
    Wilson, McNemar and Holm; scipy for the distributions. Each estimator
    is tested against values worked by hand.
  - **Fixed in the same PR:** the Compare page's serving view crash (#129),
    the empty by-benchmark table (#130), and the fa flag missing from the
    multi-flag warning (#131).
- **2026-10-17**: Every function above the complexity limit has been
  refactored, and the temporary C901 list in `pyproject.toml` is gone.
  `max-complexity = 25` now applies to all of `local_llm` and `tests`, with
  no per-file exemptions.
  - **Of the original 35:** two were deleted with their features (the S3
    Vectors store and LDAP sign-in). The other 33 were refactored in
    PRs #86 to #124, one module group at a time.
  - **Behaviour was pinned first.** Each refactor added characterization
    tests and a golden file recorded from the untouched code. The refactor
    had to pass them unchanged.
  - **Bugs fixed separately.** Where the tests exposed a bug, it was fixed
    in its own PR on top of the refactor, so the refactor itself changes no
    behaviour.
- **2026-10-17**: LDAP sign-in is removed. It was never enabled: on this
  date the app's Postgres had no tables and no saved settings existed
  anywhere, and the environment default was off. Local accounts cover a
  household install, and the owner chose deleting unused features over
  refactoring them. `ldap_auth` was one of the 35 functions above the
  complexity limit, so `routers/auths.py` leaves the temporary C901 list.
  - **Backend:** the `/api/v1/auths/ldap` sign-in route, the four admin
    LDAP settings endpoints, the DN-parsing helpers, `LdapForm`, the
    `ldap.*` defaults and `LDAP_*` settings in `config.py`, the
    `enable_ldap` flag in `/api/config`, and the `ldap3` dependency.
  - **Frontend:** the LDAP section of Admin Settings > Authentication, the
    sign-in page's LDAP mode and "Continue with LDAP" switch, the API
    client calls, and the tests for them.
  - **Verified on a real backend** (a throwaway pgvector container and data
    directory, not the owner's database):
    - first-run sign-up and email sign-in work;
    - Authentication settings load and save without LDAP;
    - no request fails;
    - the old route no longer exists.
  - **Left alone:** stored `ldap.*` rows, of which there are none, and the
    i18n `translation.json`. That file is an inherited key dump (3,094 keys)
    that the React app does not read through `t()`, so pruning only the
    LDAP keys would mean nothing on its own.
- **2026-10-17**: pgvector is the only vector store. The inherited code
  supported twelve others: Chroma, Milvus (and a multi-tenant variant),
  Qdrant (likewise), Pinecone, Weaviate, Elasticsearch, OpenSearch,
  Oracle 23ai, MariaDB, openGauss, S3 Vectors and Valkey. None was
  configured here: `VECTOR_DB` was never set, and the Makefile pins
  pgvector, which runs in the app's own Postgres and moves to self-hosted
  hardware unchanged. Several of the others would send document text to a
  third-party cloud.
  - **Removed:** their 14 client files, their roughly 90 settings in
    `config.py`, three filter helpers in `vector/utils.py` that only they
    used, and the dependencies only they needed (`opensearch-py`, the
    `mariadb` extra, and `elasticsearch`, `weaviate-client`, `pinecone` and
    `oracledb` from `all`).
  - **Startup now fails on any other `VECTOR_DB`** with a message naming
    pgvector, instead of trying to load a store that is gone.
  - **Prompted by the ruff complexity work.** `s3vector.py` held one of the
    35 functions above the limit. Deleting it, rather than refactoring it,
    was the owner's call for features this install doesn't use.
  - **Kept:** external knowledge connections, which query someone else's
    Qdrant or Milvus as a knowledge source (`retrieval/external.py`, with
    `qdrant-client` and `pymilvus` still in `all`). That is a separate
    feature from this install's own store.
- **2026-10-17**: Generated code is excluded from linting and formatting
  (owner's rule). A repo-wide search found no files with generator stamps,
  so each generator was checked for what it writes:
  - Alembic revisions under `migrations/versions/` are excluded from ruff,
    both check and format, with `force-exclude`. This replaces the same
    day's ruff-check-only ignore.
  - shadcn/ui's `src/components/ui/` is excluded from Biome, except
    `sonner.tsx`. All 21 were regenerated with the pinned CLI (4.21.4) and
    diffed against the repo with both copies put through the same Biome
    pass. Twenty differ only in a `'use client'` line, which the CLI
    settles itself and which has drifted both ways between registry
    versions. `sonner.tsx` was rewritten by hand to follow the app's own
    theme class instead of `next-themes`, so it is ours and stays linted.
  - `components.json` (`shadcn init`) and `.vscode/launch.json` (Astro's
    scaffold) are excluded from Biome, since neither was edited after it was
    generated. `package.json`, `tsconfig.json` and `.vscode/extensions.json`
    were edited by hand and stay linted.
  - `uv.lock` is excluded from `check-toml`, since `uv lock --check`
    validates it.
  - Checked and left as they are: `migrations/env.py` (hand-customized),
    `src/env.d.ts` (hand-written declarations), the i18n `translation.json`
    (no extractor configured), and `bun.lock` (Biome processes none of it),
    the swagger-ui bundle and the serving-baseline JSON, which no linter
    covers.
  - Security hooks still scan everything.
- **2026-10-17**: ruff-check now gates the whole backend
  (`^apps/server/(local_llm|tests)/`), not just `benchmarks/` and `tests/`.
  The ungated code had drifted: the `local_llm` rename alone left 166
  import blocks unsorted.
  - **Fixed, not exempted.** #79 sorted 166 import blocks. #80 fixed the
    other 323 findings, one commit per rule. Raising max-complexity from 10
    to 25 cleared about 193 more without any edit. SQLAlchemy comparisons use `== true()` / `.is_(None)`,
    since ruff's own fix (`is True`, `is None`) silently breaks a query, and
    the compiled SQL is identical. Long strings were split into adjacent
    literals with identical ASTs. Text a model reads (default task prompts,
    tool docstrings) keeps its bytes behind a `noqa`.
  - **Complexity.** `max-complexity` is 25, as decided on 2026-10-09. The
    owner's rule: generated code is excluded, everything else is
    refactored. None of the 37 functions above 25 is generated. The two in
    applied migrations can't be edited (the schema is append-only), so
    `migrations/versions/` is excluded from linting. The other 35 are being
    refactored behind characterization tests. Until each one is done, its
    file is on a temporary C901-only list in `pyproject.toml`, so new
    complexity is blocked everywhere else in the meantime.
- **2026-10-11**: Old plugin source is aliased, not rewritten. The
  2026-10-10 entry's rewrite of `open_webui.*` imports only reached
  `from`/`import` lines, and not the chat-time tool loader at all, so a
  qualified use (`import open_webui.x` then `open_webui.x.f()`),
  `importlib.import_module('open_webui.x')`, or any stored tool enabled in a
  chat still failed. `utils/plugin.py` now registers an import-time alias
  that makes `open_webui` and `open_webui.*` the same module objects as
  `local_llm` and `local_llm.*`, and stored source is left as written. The
  names old source imports from `open_webui.env` and `open_webui.config`
  that the restructure renamed or removed (`WEBUI_*` now `LLLM_*`,
  `BASE_DIR`, `OPEN_WEBUI_DIR`, the license and update-check settings,
  `CUSTOM_NAME`, `ENABLE_COMMUNITY_SHARING`) resolve through a module
  `__getattr__`: renamed ones to their new values, removed features to inert
  ones. Found by a cloud review of the restructure.
- **2026-10-10**: Restructured the repository into one project, **Local
  LLM**, in a series of PRs starting at #54 (the plan, every PR and each
  phase's verification are in `docs/history/restructure-plan.md`). Nothing
  in the app's behaviour was meant to change except where listed under
  "Removed".
  - **Docs.** One `README.md` (running it, pages and URLs) and one
    `AGENTS.md` at the root (`CLAUDE.md` is a symlink to it). Long
    operational material moved to `docs/guides/`. This log moved here,
    verbatim, from `docs/CLAUDE.md`. Completed records moved to
    `docs/history/`, the server proposal to `docs/proposals/`. The per-app
    READMEs and agent files are gone.
  - **Layout.** `apps/server/backend/` was flattened into `apps/server/`. The
    package `open_webui` is `local_llm` (distribution `local-llm`; the
    rename commit is in `.git-blame-ignore-revs`). Benchmark models are
    under `models/benchmarks/`. The benchmark code is grouped into
    `serving/`, `evaluation/`, `analysis/` and `tuning/`, with one
    `benchmarks/paths.py` for its `data/`. `LICENSE`, `LICENSE_HISTORY` and
    `CONTRIBUTOR_LICENSE_AGREEMENT` moved to the root, text unchanged; the
    two notice files merged into a root `NOTICE`.
  - **Runtime identifiers.**
    - Env vars `WEBUI_*` are `LLLM_*` (`infra/.env` needs `LLLM_SECRET_KEY`).
    - The Compose project is `local-llm` (volume `local-llm_postgres-data`),
      and the Postgres role and database are `local_llm`.
    - The session cookie is `lllm-session`, and the JWT issuer, forwarded
      headers, User-Agents and Redis/OTEL/vector-store defaults use
      `local-llm`/`LLLM`.
    - `make backend` pins `DATA_DIR` to `apps/server/data`, because its
      package-relative default moved with the flatten.
    - The display name is "Local LLM". The branding change rests on clause
      4(i) of the Open WebUI License (no more than fifty end users), recorded
      once in `NOTICE`. The copyright and license lines stay in Settings >
      About.
  - **Removed.**
    - Upstream community files and start scripts.
    - The 1.2 MB upstream changelog and `GET /api/changelog`.
    - The unused pip-install CLI, including a code path that copied
      `DATA_DIR` and then deleted it.
    - 63 of 64 locales and the language picker; no page translates anything.
    - The openwebui.com community hub (share, import, discover, the
      community-sharing setting and the stats-export endpoints it gated).
    - The GitHub update check, the license server and `CUSTOM_NAME`.
    - The OpenRouter attribution headers.
  - **Added.** `make lint`, `make test` and `make check`, mirroring CI job for
    job, so a green `make check` predicts `CI passed`. Stored or pasted
    plugin code that imports `open_webui.*` is rewritten to `local_llm` on
    load and save (no migration).
  - **Deviations the owner approved.**
    - The import lines (only) of three applied migrations were edited for the
      rename. The schema is proven unchanged: the `pg_dump --schema-only` of
      a migrated scratch database and the SQLAlchemy metadata were identical
      to the pre-restructure baseline after every backend phase.
    - The Compose volume is fresh rather than pinned to the old name.
    - The planned removal of unused retrieval integrations was dropped.
  - **Data lost.** No dump of the old Postgres database existed when the
    2026-10-09 machine move left it behind, so its contents are gone for
    good: accounts, chats, benchmark history and profile edits. The new
    volume starts empty. Measurements already written into `docs/guides/`
    stay as documentation but cannot be recomputed. README now says how to
    back the database up.
  - **Worth knowing next time.** GitHub keys CodeQL dismissals by path, so
    moving or rewriting a file resurfaces already-dismissed alerts and the
    ruleset blocks the merge. They were re-dismissed with each original's
    reason, only where an exact dismissed twin existed. Separately, a
    rewrite script that matched `benchmarks/<name>/` also rewrote API URL
    segments; CI's e2e caught it before merge.
- **2026-10-09**: Cleared every open Dependabot alert (29). PyJWT 2.13 to
  2.15.1 (14 advisories). `datasets` (only reached through the `all`
  extra's colbert-ai) constrained to >= 5.0.1. Three dependencies with
  advisories that **no release fixes** were removed instead:
  `RestrictedPython` and `nltk` (neither imported anywhere) and `chromadb`
  (critical pre-auth code injection in every release). Removing chromadb
  changed the default `VECTOR_DB` from upstream's `chroma` to `pgvector`,
  which surfaced a design flaw. `retrieval/vector/factory.py` built the
  vector client on import, and `config.py` validated the pgvector URL on
  import, so importing any retrieval router connected to the vector store;
  that was only invisible while the default was an embedded Chroma. The
  client is now created on first use (`LazyVectorDBClient`), the URL check
  moved into `PgvectorClient`, and `main.py`'s lifespan resolves the client,
  so a misconfigured store still fails startup. `test_the_app_imports`
  needs `TEST_DATABASE_URL` (a throwaway pgvector Postgres; CI's backend job
  runs one as a service) and skips locally without it.
- **2026-10-09**: Linting and formatting now run through the root
  `.pre-commit-config.yaml` only: CI's `pre-commit` job runs the same file
  with `--all-files`, so the checks are defined once. `apps/web` gained
  Biome 2.5.15, pinned exactly in `package.json`, with the hook running that
  copy. Its config is `biome.jsonc`: tabs, single quotes, semicolons, no
  trailing commas and 120 columns. That matches the existing code and the
  backend's ruff, and was the smallest of the formatting diffs tried.
  - **Formatting covers everything now.** Biome formatted all of `apps/web`
    (377 files), and ruff-format covers the whole backend.
  - **Linting is staged, not scoped.** The owner treats inherited Open WebUI
    code as their own.
    - ruff-check still covers only `benchmarks/` and `tests/` until the rest
      of the backend's ~2.8k findings are fixed.
    - Biome only formats until `apps/web`'s ~800 findings are fixed. The
      hook then becomes `biome check --write --error-on-warnings`.
    - Owner's decisions:
      - zero Biome findings before the lint gate turns on;
      - ruff's `max-complexity` raised to 25, with the 37 functions above it
        refactored after characterization tests.
  - **Biome's formatter is not always idempotent.** `ChatInput.tsx` needed
    a second pass to settle. After a bulk format, run it until it reports
    "No fixes applied".
- **2026-10-09**: The backend's dependencies now live only in
  `apps/server/pyproject.toml` + `uv.lock`; `backend/requirements.txt` and
  `requirements-min.txt` are deleted. Before this, four files disagreed:
  `make backend` and CI installed `requirements.txt`, `uv.lock` was stale
  (its transitive pins were up to months behind the venv) and installed by
  nothing, and Dependabot's security PRs often edited only the lock, so a
  "fixed" alert could merge without the running venv changing. Now
  `make backend` and CI both run `uv sync --frozen`, and CI fails if the
  lock doesn't match `pyproject.toml`. Decided with the owner at the same
  time: **torch is the CPU build** (only sentence-transformers' embeddings
  and reranking use it; venv 8 GB → 2.9 GB, no VRAM contention with
  llama-server), and **unused optional backends** (Milvus, Qdrant,
  Pinecone, Weaviate, Elasticsearch, Oracle, MongoDB, ColBERT, Azure
  Search, Playwright, unstructured) moved to the opt-in `all` extra; all
  are imported lazily, so nothing breaks without them, though `.rst`/`.xml`
  RAG uploads now report `unstructured` missing. `requires-python` dropped
  3.11, which the pinned scipy 1.18 had already ruled out. The lock was
  re-resolved with `--upgrade` so no package moved backwards from the
  working venv. Verified: 246 backend tests, a scratch boot answering
  `/health`, and a CPU embedding with the default model.
- **2026-10-09**: Moved the project from WSL2 to native Linux (Fedora 44
  KDE, same laptop and RTX 3060). The docs now describe Docker Engine with
  the user in the `docker` group, not Docker Desktop with WSL integration.
  Set up on the new machine: Python 3.12.14 via `uv python install 3.12`
  (Fedora 44 ships only 3.14), the backend venv, `apps/web`'s `bun install`
  and build, and `cmake` from linuxbrew. **Not yet done**: `infra/.env`
  (needs the OpenRouter key), the CUDA toolkit (needs sudo), and the
  llama.cpp build at `~/llama.cpp`. Recommended build: 10597 (`95b8e33e1`),
  the one the recorded measurements used. The Postgres volume did not come
  across, so the database starts empty unless restored from a `pg_dump`.
  Of the weights, only `qwen38` is on disk; `qwen3c`'s earlier "weights are
  on disk" is no longer true. Every recorded benchmark number was measured
  under WSL2 and is historical until re-measured on native Linux.
- **2026-09-28**: Reviewed the whole React frontend and fixed what the
  review found (`docs/code-review.md`; its "Status" section maps each
  finding to its fix and test). Decisions worth keeping:

  **Other users' text never renders as live HTML.** Channel messages and
  shared chats go through the chat `Markdown` component, which shows raw
  HTML as text, as the Svelte app did; `SafeMarkdown` (descriptions) uses
  `SAFE_MARKDOWN_PURIFY`, which also forbids `style`, `class` and `id`. Do
  not render another user's Markdown with marked + default DOMPurify: it
  keeps `<style>`, forms and fixed overlays.

  **Settings only offer what the app does.** A row in
  `components/settings/interfaceSettingDefs.ts` whose feature is not ported
  carries `unported: <reason>` and is not shown; porting the feature means
  deleting that marker. `interfaceSettingDefs.test.ts` fails when an offered
  row has no reader outside `components/settings/`. Chat reads its
  settings through `lib/chat/prefs.ts`.

  **Vendored upstream code changed.** `utils/channels.py` gained
  `replace_all_mentions`, used by `routers/channels.py` for model prompts,
  so a `<#C:id|label>` channel mention reaches the model as `#label`. Keep it
  when rebasing on upstream.

  **The dev backend binds loopback.** `make backend` listens on
  `LLLM_BACKEND_HOST` (default `127.0.0.1`), since its admin API can start
  processes on this machine.

  Verified: see `docs/code-review.md`. The full backend suite was not run
  (no backend virtualenv in that session); the new backend test was.
- **2026-09-27** (sixth): Fixed the findings of
  `docs/bug-review-2026-09-27.md` (its "Status" section maps each one to
  its fix and test). Three decisions worth keeping:

  **Vendored upstream code changed.** `routers/notes.py`
  `update_note_by_id` assigned `form_data.access_grants` unconditionally;
  in Pydantic v2 that marks the field as sent, so the model's
  `exclude_unset` dump saw `access_grants: None` and deleted every grant on
  a plain content save. It now filters only when the client sent the field
  (`model_fields_set`), and `models/notes.py` treats `None` as "not sent"
  (an explicit `[]` still clears). Keep this when rebasing on upstream: the
  React note editor omits `access_grants` on autosave and relies on it.

  **Personal tool and terminal servers stay unwired (deliberate gap).**
  Settings > Integrations saves them, but chat sends no `tool_servers`/
  `terminal_id`: direct servers need a browser-side executor (the Svelte
  layout's `execute:tool` socket handler) that was never ported. The tab
  now says so rather than silently doing nothing. "Allow User Location"
  *is* wired now (`{{USER_LOCATION}}`).

  **Serving cleanup has one owner.** `ServeProcess.stop()` is idempotent
  and now always runs: from `/stop`, from the Serve drain task when
  llama-server exits on its own, and from `tune_probe.Server.stop()` even
  after a clean SIGINT exit. The server-log tee is unbuffered and flushed
  before the recorder is told to stop. Runs now record
  `benchmark_run.profile_version_id`. Profile names are validated
  (`[a-z0-9][a-z0-9_-]{0,63}`, not `default`) since they are also tuning
  grid filenames.

  Verified: 553 Vitest, 327 Playwright, 242 backend pytest, `astro check`
  0 errors. Serving fixes are tested against stub processes only; not
  exercised against a real llama-server.
- **2026-09-27** (fifth): Closed out Phase 11, the last phase of the
  migration (`docs/migration-plan.md`, now complete and kept only as a
  record). The backend serves `apps/web/dist` at `/` (`FRONTEND_BUILD_DIR`),
  `/next` is gone, the SvelteKit frontend is deleted (last present at
  `d863707`), and the fork is `apps/server/`. `make frontend` is now the
  Astro dev server (`make astro` an alias). Provenance comments in
  `apps/web` read `d863707:apps/openwebui/...`, git's `<commit>:<path>`
  form, so `git show` still opens the Svelte original.

  **Decisions.** The version moved from the Svelte `package.json` to
  `pyproject.toml` before that file was deleted, with a test pinning it
  (deleting it first would have made the backend report `0.0.0`). The
  upstream Dockerfile, eleven compose variants, CI workflows, the fork's
  docker-only Makefile and the hatch hook that ran `npm run build` on every
  wheel build were deleted rather than repointed: this repo runs through the
  root `Makefile` and `infra/`, and none of them could build the new app.
  `docs/START.md` was deleted as its own rule required; its URL tables are
  the README's new "Pages and URLs" section. `migration-plan.md` was *not*
  deleted despite `MAP.md`'s old note saying it would be: code comments cite
  its numbered decisions and phases, so it stays as a frozen record.

  **Licensing.** Dropping the Open WebUI branding rests on clause 4(i) of
  its license (at most fifty end users in any rolling thirty days), which
  this single-user deployment meets; the README says so and what would
  change it. `apps/server/LICENSE*` are untouched, and `apps/web/LICENSE_NOTICE`
  names the derived parts and reproduces the copyright notice.

  **Two more bugs** turned up on the production build after 11a's six:
  the backend's own origin was missing from `CORS_ALLOW_ORIGIN` (every
  socket refused on `:4000`), and reloaded chats labelled replies with the
  raw model id. The rename kept the gitignored `backend/.venv` working when
  moved: the Makefile runs it as `.venv/bin/python -m ...`, which does not
  depend on the absolute paths in its console-script shebangs.
- **2026-09-27** (fourth): Phase 11a of the migration: the first run of
  `apps/web/` against a real backend and database, driven in headless
  Chromium. Every surface loaded; the write paths were exercised with small
  prompts to a cheap OpenRouter model (send, stream, stop, regenerate,
  temporary chat, title, search, share, download, archive, delete, file and
  knowledge retrieval, `/` prompts, notes autosave, calendar, automations
  with a run, playground, channels with a live socket message, and admin
  and personal settings saves), then every test record was deleted.

  **Six bugs, all fixed:** the dev server on Bun died when a websocket
  closed (`astro dev` now runs on Node); the backend's CORS list lacked
  `:5174`, so every socket handshake was refused; `APP_VERSION` was undefined
  outside a package script; admin Settings > General could not save (a 422:
  `benchmarks.enable` was never seeded, a fork bug the Svelte app had too);
  deep links to gated pages bounced home because the config was never
  refetched after the session was restored; and the shared-chat page asked
  before the token was restored. Mocked e2e could not have caught any of
  these: each one is in the seam between the frontend and the real server.

  **Not exercised:** starting a model from Benchmarks > Serve (it loads a
  model onto the GPU; left for the owner), OAuth, and multi-user sharing.
- **2026-09-27** (third): Closed out Phase 10 of the migration
  (`docs/migration-plan.md`): the chat surface, the largest in the plan
  (141 Svelte components, ~46k lines), built in `apps/web/` in seven
  commits: the Markdown pipeline, the chat core, the sidebar chat list,
  message actions, attachments and commands, the personal Settings tabs,
  and the controls panel, artifact preview and chat header menu. As with
  every phase since 5, it was tested against mocked `/api/v1/**` and a fake
  Socket.IO server only; **nothing here has met a real backend**, and that
  first real run is the next step, ahead of the Phase 11 cutover.

  **Structure decisions.** `/`, `/c/<id>` and `/folders/<id>` are one
  react-router layout route, so a new chat keeps what is on screen when the
  server assigns its id and the URL is replaced. The logic is pure and
  unit-tested in `src/lib/chat/` (the message tree, `applyChatEvent` for
  socket deltas, the request body, sources, attachments, chat import);
  `useChatSession` holds the state. Chat Markdown uses its own `new Marked()`
  instance, so its extensions never leak into the global `marked` other
  pages use, and the token renderer builds React elements and never injects
  raw HTML. The personal Settings tabs register in the modal Phase 8 built;
  the admin tabs follow them under their own heading, and Settings is now in
  every user's menu. `?settings=admin:<tab>` still opens nothing for a
  non-admin.

  **Security choices over the original.** The artifact preview renders a
  model's HTML in an iframe sandboxed with scripts allowed but *without*
  `allow-same-origin`, so it runs in an opaque origin and cannot read this
  app's token or storage. The About tab keeps Open WebUI's license,
  copyright and attribution lines as the license requires.

  **Bugs found by testing.** Two crash classes recurred. A list endpoint
  answering with a non-array (an error body, a paged object) crashed the
  page at `.map`: tools, prompts, models and knowledge were guarded during
  the phase, and folders only at the end, when an admin-settings test that
  opened the sidebar hit it; the Automations page shared the same
  `['folders']` cache and is guarded too. And a zustand selector returning
  a fresh `{}` (`?? {}`) caused an infinite render loop in read-aloud.

  **Deliberate gaps.** The composer is a textarea, not the TipTap rich
  editor. Not ported: Pyodide and running code in the browser, voice input
  and call mode, the in-browser Kokoro TTS engine, PDF export, dragging chats
  into folders in the sidebar,
  function valves in the controls panel, and the artifacts panel's merging
  of separate css/js blocks and its version list. Still no
  `useTranslation`. With this phase no path is Svelte-only: the fallback's
  list is empty and an unknown path is a 404.

  Verified: `astro check` 0 errors, 550 Vitest tests, 324 Playwright tests.
- **2026-09-27** (second): Closed out Phase 9 of the migration
  (`docs/migration-plan.md`): the secondary surfaces -- Notes, Calendar,
  Automations, Playground and Channels, plus the small `/home` and
  `/folders/<id>` routes -- built in `apps/web/`. As before, everything is
  tested against mocked `/api/v1/**`; nothing has met a real backend.

  **Channels is the first live surface.** It follows `events:channel` over
  Socket.IO for new, edited and deleted messages, reactions, thread replies
  and typing, and an app-wide listener (mounted in `AppShell`) keeps the
  sidebar's unread badges current and toasts messages from channels you are
  not looking at. One hook, `useMessageFeed`, drives both a channel and a
  thread (the Svelte `Messages`/`Thread` pair duplicated that logic). The
  e2e suite gained `e2e/fake-socket.ts`, a minimal Socket.IO server over
  `page.routeWebSocket`, so live events are tested, not only REST.

  **Deliberate gaps and differences.** The channel composer is a plain text
  box with `@`/`#` mention suggestions and attachments, not the chat's rich
  editor: no formatting toolbar, `/` commands, `:` emoji completion, prompt
  variables, voice or screen capture (Phase 10 pieces), and images upload
  without the optional client-side compression. Reactions render native
  emoji characters rather than the backend's SVG set, and the picker has no
  "recently used" row. No swipe-to-reply, profile hover card, or
  structured-output rendering for model replies (that renderer is Phase
  10's). The thread panel is a fixed width. `/home` in the Svelte app was an
  unlinked stub whose two tabs pointed at pages that do not exist; here it
  links to Notes and Calendar. A folder's page validates the folder and
  names it; chatting in it, and the sidebar's folder tree, are part of the
  chat list and move with Phase 10.

  **A permission bug fixed.** `lib/access/features.ts` required an explicit
  `channels` permission for non-admins; the Svelte sidebar reads
  `permissions.features.channels ?? true` and the backend's default is
  True, so channels are now allowed unless denied, like notes.

  Verified: `astro check` 0 errors, 469 Vitest tests, 287 Playwright tests.
- **2026-09-27**: Closed out Phase 8 of the migration
  (`docs/migration-plan.md`): the Admin surface -- Users and Groups,
  Evaluations, Functions, and all sixteen admin Settings tabs -- built in
  `apps/web/`, about 23k lines of Svelte across 63 components. As in Phases
  5-7, every section was tested against mocked `/api/v1/**` only; nothing
  here has met a real backend.

  **The plan was wrong about the shape.** `/admin/settings[/<tab>]` and
  `/admin/analytics` are not pages in this fork: they redirect to
  `/?settings=admin:<tab>`, a modal. So about 15k of the phase's lines were
  modal content, and the modal host (`components/settings/SettingsModal`,
  mounted once in `AppShell`) became a Phase 8 deliverable; Phase 10's
  personal tabs register in the same list. A tab is listed only once its
  component exists, which let tabs land one at a time without dead ends.

  **Structure decisions.** The Svelte tabs repeat markup at scale, so the
  port is table-driven where it repeats: the 66 group permission switches
  (`permissionRows.ts`, from 1,194 lines), the ~55 interface preferences
  (`interfaceSettingDefs.ts`, from 1,921), the 30 web-search engines. Each
  tab's rules sit in a `*.ts` beside it with a unit test. Modals Phase 10
  reuses in "direct" mode (`AddConnectionModal`, `AddToolServerModal`,
  `AddTerminalServerModal`, `InterfaceSettings`) live in
  `components/settings/` with pure models. chart.js is loaded only by the
  Leaderboard dialog; Analytics' chart is hand-rolled SVG.

  **Security fixes over the original.** The feedback CSV export (and later
  the users export) neutralizes spreadsheet formulas (CSV injection; the
  Svelte exporter has the hole). Credentials in every Settings tab are masked
  until revealed (the Svelte tabs pass `type="text"`). Functions imported
  from a link, a clone or a community-site message are reduced to their
  editable fields, and messages from other origins are ignored. A tool-server
  export no longer writes the API key into the file, and imports never carry
  access grants.

  **Bugs found by testing.** `SettingsForm` saved a second time when a dialog
  inside a tab submitted (React bubbles portal events through the component
  tree); it now ignores submits that are not its own. The shared
  `AccessControl` crashed the whole page on a non-array groups response;
  workspace tests never saw it because they always mocked `/groups` with an
  array. An external knowledge source with no `enabled` flag could never be
  switched off in the Svelte app (`!undefined` is `true`); fixed here.

  **Deliberate gaps.** Still no `useTranslation`. App-wide stores the Svelte
  tabs refresh after a save (banners, terminal servers, tools) are left to
  Phase 10's chat, which is the only consumer; the TanStack Query keys are
  the hook. Banners reorder with buttons, not drag (not keyboard-reachable,
  and there's no drag library). No "See what's new" link (the changelog
  modal is Phase 10).

  Verified: `astro check` 0 errors, 388 Vitest tests, 250 Playwright tests.
- **2026-09-19** (second): Closed out Phase 7 of the migration
  (`docs/migration-plan.md`): the Workspace surface -- Models, Knowledge,
  Prompts, Skills, Tools, and the `functions/create` redirect -- built in
  `apps/web/`, roughly 14k lines of Svelte across 48 components. Built
  section by section, each with its own Playwright coverage against mocked
  `/api/v1/**` responses (nothing here has met a real backend, the same
  posture as Phases 5-6).

  **Structure decisions.** The Svelte app repeats itself heavily -- five
  near-identical list pages, five near-identical "pick from a searchable list"
  selectors, ~30 hand-written advanced-parameter controls -- so the port
  extracts what repeats instead of transcribing it: `ListChrome` (search bar,
  sortable header, empty state), one `ItemPicker` and one `CheckboxGrid`, and
  `AdvancedParams` driven by a table of parameter definitions. Logic that
  is easy to get subtly wrong was separated from rendering and unit-tested:
  the access-grant rewrite rules, the model editor's state-in/object-out flow,
  the knowledge upload/sync path arithmetic and diff bookkeeping, the
  workspace permission rules. CodeMirror (the tool editor) is lazy-loaded so
  only that page pays for it.

  **A bug of my own, found late.** The workspace Create button never
  appeared: the layout cleared the registered actions in an effect on section
  change, and React runs a child's effects before its parent's, so the clear
  ran after each section had registered. The section tests navigated straight
  to `/create` routes and never looked for the button. Sections now clear
  their own actions on unmount, and a test asserts the button. A green suite
  that never touches a feature's entry point says nothing about it.

  **A dev-tooling crash, found by a test that ran long enough.** With no
  backend on `:4000`, the app's Socket.IO websocket goes through the dev
  server's `/ws` proxy, which fails and calls `socket.destroySoon()` -- absent
  from Bun's socket. The TypeError kills `astro dev` ~30s in. Phases 5-6's
  suites finished first. Every spec now imports `test` from `e2e/test.ts`,
  which stubs `/ws`. Not fixed at the source: `make astro` also runs under
  Bun, so a backend restart under `--reload` could hit the same thing.

  **Security hardening beyond the port, all the same rule.** Data from outside
  the app -- a message from the community site, an imported file, a link
  import -- never gets to choose who a prompt, skill, tool or model is
  shared with, because tools are code that runs on the server. Incoming
  objects are reduced to their own fields with bounded lengths
  (`sanitizeExternalDraft`, `parseSkillImport`, `parseToolImport`,
  `sanitizeIncomingModel`, ...); grants are always empty (a same-origin clone
  of something the user could already see keeps its well-formed grants).
  "Share to Community" posts to `https://openwebui.com` only, with only the
  item's own fields (the Svelte version posts the whole record -- author
  email, grants -- to `*`), and unregisters its listener. A tool manifest's
  `funding_url` is only linked when http(s) (the Svelte version puts it in an
  `href`, so a plugin could plant a `javascript:` link); valve descriptions
  and every other plugin-authored markdown go through DOMPurify;
  `parseFrontmatter`/`extractFrontmatter` return prototype-less objects. A
  post-commit security review of Prompts found three of these; the rest were
  applied to Skills/Tools/Models as they were built rather than after.

  **Deliberate gaps, stated plainly.** No page calls `useTranslation` yet
  (Phases 5-7 render English literals; keys are the English strings, so the
  pass is mechanical but unscheduled). The knowledge base's *Upload directory*
  and *Sync directory* use the browser's folder pickers, which Playwright
  cannot drive: their logic is unit-tested, the picker plumbing is not. Not
  ported: speech-to-text language on file upload and the voice button in "Add
  text content" (no settings store / recorder until Phase 10); Pyodide
  formatting of tool code for non-admins (admins format through the backend;
  others save unformatted, as the Svelte app does when formatting fails); the
  Valves `map` input (marked experimental in the original); the chat-side
  `skills`/`tools`/`models` stores those pages refresh after a change (the
  equivalent here is the TanStack Query keys, ready for Phase 10 to consume).

  Verified: `astro check` 0 errors, 94 Vitest tests, 84 Playwright tests,
  `bun run build`, and screenshots of each section's main views.
- **2026-09-19**: Closed out Phase 6 of the migration
  (`docs/migration-plan.md`): the four routes outside SvelteKit's `(app)`
  group — `/auth`, `/error`, `/watch`, `/s/:id` — built in `apps/web/`.
  They are top-level siblings of the gated `AppShell` route rather than its
  children, because `useAuthGate` must not wrap pages an anonymous visitor
  is meant to reach. `useAuthGate` itself changed: it now navigates to our
  own `/auth` with react-router, where Phase 4 used a full page load
  because `/auth` was still Svelte's.

  **A Phase 4 bug this phase surfaced.** `initAuth()` fetched
  `/api/config` only after a successful session restore. Harmless while the
  only reader was the Benchmarks gate (for an already signed-in admin), but
  a sign-in page needs config *before* any session exists: `main.py`'s own
  `/api/config` labels `auth`, `enable_login_form`, `enable_ldap`,
  `enable_signup`, `oauth` and `onboarding` "Public: required by
  login/signup page pre-auth", and `+layout.svelte` fetches it
  unconditionally, first. Now the same.

  **A second, subtler one in the new page itself.** `AuthPage`'s once-only
  mount logic (onboarding, auto-redirect to a single SSO provider,
  trusted-header sign-in) ran while config was still null and, guarded to
  run once, never ran again — so all three silently never fired, and the
  LDAP-first default was wrong for the same reason (found from a
  screenshot, not a test). It now waits for `initAuth` to settle, and
  settling with no config goes to `/error`, as `+layout.svelte` does.

  **Deliberate simplifications.** Onboarding is a plain card instead of
  `OnBoarding.svelte`'s autoplaying video (Open WebUI's own footage);
  OAuth provider buttons carry no brand SVGs; errors are an inline banner
  because there is still no toast system. `/s/:id` is a read-only
  transcript through the Phase 5 marked + DOMPurify pipeline — not a port
  of `chat/Messages.svelte` (Phase 10) — and its Clone Chat button leaves
  the SPA for `/c/:id`, which is not a React route yet. The helpers these
  pages need from the SvelteKit app's `utils/index.ts` went into a new
  `lib/utils/auth-helpers.ts` (same scoping as `api-helpers.ts`);
  `crypto.randomUUID()` replaces the `uuid` package for the one call site.

  **What could not be verified.** The backend's real OAuth redirect lands
  on `/auth` at the site root — still SvelteKit's until the Phase 11
  cutover — not on this app's `/next/auth`. The callback code is covered by
  an e2e test that simulates the `token` cookie, but a real IdP round trip
  through this app's `/auth` can't happen until `/next` becomes `/`.
  Sign-in was likewise exercised only against mocked backend responses.

  Verified: `astro check` 0 errors, 6 Vitest tests, 25 Playwright tests
  (10 new in `e2e/public.spec.ts`), `bun run build`, a screenshot of the
  sign-in page. `MAP.md` and `apps/web/README.md` were also brought up to
  date — both still called `App.tsx` a placeholder after Phases 4 and 5.
- **2026-09-18** (fifth): Closed out Phase 5 of the migration
  (`docs/migration-plan.md`): the Benchmarks surface, all seven pages
  (Serve, Live, Tests, Compare, Answers, Report, Tune) plus the admin/
  feature-flag gate, built on top of Phase 4's shared foundation in one
  session. Each page is a faithful port of its Svelte source, verified with
  its own Playwright coverage against a real dev server (mocked backend
  responses, since this environment has no running backend).

  **Two deviations from a straight port, both deliberate.** First,
  "download weights" (part of Serve's own line in the Phase 5 checklist)
  is not built: `routers/benchmarks/*.py` has no HTTP endpoint for it
  (`weights.py`/`FetchProcess` exist per Phase 2a, but nothing mounts
  them at a route — grepped directly, found nothing). Building a frontend
  control with no backend to call would be exactly the kind of aspiration
  this project's maintenance policy rules out documenting as fact;
  `docs/model-downloads.md` stays the documented interim path. Second, the
  Profiles CRUD panel (list, create, clone, edit-as-new-version,
  set-display-name, set-default, archive/unarchive, version history) is
  genuinely new UI, not a port: decision 11 (2026-09-14) locked "full CRUD
  from the Serve page," and the backend router has carried 20 passing
  HTTP-layer tests since Phase 2a, but `Serve.svelte` itself only ever
  built a read-only profile picker. Built directly against that
  already-tested backend contract rather than a Svelte reference that
  doesn't exist.

  **Two real findings from testing, not from reading the code.** An early
  Profiles-panel test mocked one URL pattern for both the profiles *list*
  endpoint (an array) and a single profile's own GET (used by Edit, one
  object) — exactly the mock imprecision that would have hidden a real
  crash (`ProfilesPanel` destructuring an array's `.version`, undefined)
  had a screenshot not been taken before calling it done; fixed, and kept
  as permanent regression coverage rather than only fixed in passing.
  Separately, `@tanstack/react-table`'s default install resolved 9.2.4, a
  breaking major version with a renamed API (`useReactTable` →
  `ReactTable`, `getCoreRowModel` → `createCoreRowModel`); pinned to the
  stable, widely-documented 8.21.3 instead. While building the Compare
  page's sort on that stable API, found that TanStack Table defaults a
  numeric column's first click to descending (highest first) — a real,
  useful difference from `Compare.svelte`'s own hand-rolled sort, which
  always started ascending regardless of column type — kept rather than
  fought, and both directions are asserted in the test.

  **One security hardening added beyond the port.** Both Report and Tune
  render backend-generated markdown via `marked` + Svelte's own
  unsanitized `{@html}`. The React port runs both through DOMPurify before
  `dangerouslySetInnerHTML` instead — not because this content is expected
  to be adversarial (a statistical report from recorded benchmark data, on
  an admin-gated page), but because a security-review hook flagged the raw
  injection while writing it, and sanitizing costs nothing. Verified
  directly: a `<script>` tag embedded in a mocked report response is
  stripped from the rendered output and never executes.

  Verified per page: `astro check` 0 errors, `bun run build`, and a
  dedicated Playwright test exercising that page's real interaction (SSE
  streaming for Tests/Tune, an `AlertDialog` confirmation for Live's Kill
  and Tune's Stop, TanStack Table sorting for Compare, the full CRUD flow
  for Profiles) — 12 new tests in `e2e/benchmarks.spec.ts`.
- **2026-09-18** (fourth): Closed out Phase 4 of the migration
  (`docs/migration-plan.md`): the shared foundation `apps/web/`'s later
  surfaces (Phases 5-10) build on. All 30 `src/lib/apis/**` modules ported
  verbatim; `lib/auth/session.ts` + `AuthProvider` (token bootstrap, expiry
  timer, a global 401-detecting fetch guard); Zustand (`authStore`,
  `uiStore`) + a TanStack Query provider; `react-i18next` over the same 65
  locale files; a Socket.IO provider; a working `AppShell`/`Sidebar` on
  shadcn primitives; and a `react-router` data router mounted from a new
  Astro catch-all page.

  **Two real bugs found via automated tests, not code review.** First: the
  collapsed sidebar's nav content was only visually clipped
  (`w-0 overflow-hidden` on its parent), not actually removed — a flex
  child's default `min-width: auto` let its links keep their full,
  clickable layout box several layers down, so a "hidden" nav link was
  still a real click target. A Playwright test failing to click it caught
  this; fixed by unmounting the sidebar's content when closed rather than
  only collapsing its container. Second: the routing shell's own Astro
  catch-all page (`src/pages/[...path].astro`) does **not**, on its own,
  give `astro dev` a working fallback for a direct load or refresh on a
  deep link — `output: 'static'` enumerates dev-server routes from
  `getStaticPaths` exactly like `astro build` does, so an unmatched path
  still 404s regardless of the catch-all's existence. Closed with
  `src/middleware.ts`, which rewrites a 404 response back to the root
  route (Astro middleware runs on every request regardless of whether
  routing found a match, confirmed directly) — dev now behaves like
  production's `SPAStaticFiles` mount in `main.py` already did.

  **The routing shell's fallback policy** (`src/routes/LegacyFallback.tsx`,
  rendered for any path outside the four routes this phase owns):
  unconditional bounce to the SvelteKit app at the same path via
  `window.location.assign`, not react-router. Checked rather than assumed
  that this can't loop — `apps/openwebui/src/routes/+error.svelte` renders
  its 404 in place instead of redirecting, and nothing in the fork
  references `/next` except `main.py`'s own mount (grepped directly). This
  is a deliberately temporary policy: it's correct only because almost
  every real path is still Svelte-owned right now, and should be revisited
  once that balance flips (Phase 8+ or so), not carried forward unexamined.

  **The route gate** (`lib/auth/useAuthGate.ts`) ports
  `(app)/+layout.svelte`'s own `gotoAuth()` — same trigger (no session),
  same redirect shape (`/auth?redirect=<path>`). It had to be wired so it
  covers only the four real React routes, not `LegacyFallback`: an early
  version nested `LegacyFallback` under the same gated layout, which meant
  an anonymous user hitting *any* Svelte-owned path got bounced to `/auth`
  by this app's own gate before ever reaching Svelte's own gate for that
  page — happened to land on the same URL today, by coincidence, and would
  stop being equivalent the moment `LegacyFallback` ever bounces to
  something public on the Svelte side (Phase 6's share links). Fixed by
  moving `LegacyFallback` to a router-level sibling of the gated route
  tree instead of a child of it.

  **A real test-infrastructure gap, unrelated to any of the above but
  found while testing it.** `vitest.config.ts` never set
  `test.globals: true`, so `@testing-library/react`'s automatic per-test
  `cleanup()` — which only self-registers when it finds a *global*
  `afterEach` — silently never ran in this project. Any test file with
  more than one test that renders a component was exposed to this; it
  only surfaced now because two tests in the same new file share reactive
  state (the Zustand auth store), and a component left mounted from an
  earlier test kept reacting to a later test's state change, turning into
  a "called once" assertion seeing two identical calls. Fixed once in
  `vitest.setup.ts`.

  Ten of the fork's `common/` components ported to shadcn primitives are
  recorded in a new `src/components/COMMON_MAPPING.md` (not built —
  Phase 4 owns the layout shell, not the shared component kit); the
  lucide-react icon mapping (`lib/icons/MAPPING.md`) is seeded with what
  the layout shell actually uses. Both are explicitly partial, extended by
  whichever later phase's surface needs the rest.

  Verified per commit throughout: `astro check` 0 errors, the full Vitest
  suite, both Playwright e2e tests against a real dev server (one of them
  exercising real client-side navigation through the shell), and
  `bun run build`.
- **2026-09-18** (third): Closed out Phase 3 of the migration
  (`docs/migration-plan.md`): `apps/web/` scaffolded — Astro, `@astrojs/react`,
  Tailwind v4 via `@tailwindcss/vite`, shadcn/ui, dark mode + `--app-text-scale`,
  the dev-server proxy, `make astro`, a `/next` preview mount in the fork's
  `main.py`, and Vitest + Playwright each with one smoke test.

  **Two deviations from the plan as written, both because the tooling moved,
  not by choice made here first.** The plan locked shadcn's style as
  "new-york" with CSS variables and `tw-animate-css`, and called for porting
  `apps/openwebui/src/tailwind.css`'s `@theme` tokens onto shadcn's token
  names. The installed shadcn CLI (v4.21.0) has replaced named styles with
  bundled presets (Nova, Vega, Maia, Lyra, Mira, Luma, Sera, Rhea, or
  Custom) that combine colors, icons and fonts into one choice — "new-york"
  is not selectable any more, in any form. Asked directly, the owner chose
  to accept the CLI's own current default (Nova: Lucide icons, Geist
  Variable font, neutral base color) over hand-picking a "Custom" preset
  that approximates new-york's old density, or pinning an older major CLI
  version that still has the classic flag. `tw-animate-css` and CSS
  variables both survived regardless — those weren't part of what changed.
  Consequence: `apps/web/src/styles/global.css`'s color tokens are shadcn's
  own oklch-based Nova palette, not a port of Open WebUI's gray scale; the
  blue-600 accent and default-Tailwind-red destructive color Open WebUI
  uses today have no counterpart there yet, and won't unless a future
  phase deliberately reintroduces them.

  **The second deviation is Astro's `dev` command itself, not a decision at
  all.** This installed version (astro 7.3.3) always daemonizes: even a
  bare `astro dev` with no `--background` flag spawns the real server as a
  detached background process and the CLI wrapper exits almost immediately
  once it's up, `astro dev status` describing it as "(background)"
  regardless. There is no plain "runs in the foreground, dies on Ctrl-C"
  mode any more. This broke two things that assumed one: `make astro`
  (fixed by starting it explicitly backgrounded and blocking on `astro dev
  logs --follow` instead, with a trap running `astro dev stop` on exit —
  see the Makefile's own comment) and Playwright's `webServer` (same fix,
  plus a `globalTeardown` that force-stops the daemon afterward regardless,
  since a clean run was observed leaving it running even after Playwright's
  own teardown reported success — the signal-based path alone isn't trusted
  here). Verified through repeated runs from a confirmed-clean state, not
  assumed from the first pass, since the first two attempts each looked
  like they worked before turning out to have reused an orphaned daemon
  from an earlier failed attempt.

  **One more real bug found and fixed, unrelated to either of the above.**
  `defineConfig`'s function form (`({ command }) => ({ ... })`), used to
  make `base` differ between dev and build, reproducibly broke
  `@import 'tailwindcss'` resolution in this exact astro/vite/
  `@tailwindcss/vite` combination (`ENOENT ... open '.../tailwindcss'`),
  isolated by bisecting an otherwise-identical config between the function
  and plain-object forms three times. Not chased further than confirming
  the plain object form doesn't hit whatever internal Vite code path that
  was; `astro.config.mjs` now reads `process.argv.includes('build')`
  instead, plain object literal throughout.

  **Verified, not assumed**: a real `bun run build` with `base: '/next'`
  producing `/next/`-prefixed asset paths; a real backend boot (Postgres +
  `make backend`'s own venv/DATABASE_URL path) with `/next/` returning 200,
  a `/next/_astro/*` asset returning 200, and a deep link returning 200 via
  the reused `SPAStaticFiles` 404→index.html fallback, all while the
  existing (pre-existing, unrelated) SvelteKit 404 was unchanged; the
  Vitest and Playwright smoke tests both passing from a confirmed-clean
  process state, twice each.
- **2026-09-18** (second): The GPU-touching half of Phase 2c's exit criteria
  the entry below left open — got explicit sign-off in-session and was run.
  **Serve, real hardware:** `serving/profiles.py`'s `resolve()` and
  `serving/launcher.py`'s `ServeProcess`, invoked directly (no HTTP/auth
  layer — this session has no admin credentials, and reading the `user`
  table to mint one was refused by the auto-mode PII classifier; direct
  invocation exercises the identical code the router calls, just not the
  auth dependency around it) against the `qwen25c` profile: the real
  4.36 GiB GGUF loaded, `/v1/models` answered with the model's real
  metadata (7.6B params, Q4_K Medium), the telemetry recorder started and
  recorded run 103 under `config_id 71bc58dd` — **the exact golden
  fingerprint this profile has carried since the 2026-09-04 entry below**,
  now reproduced by a real load rather than only by the golden-value tests.
  `ServeProcess.stop()` then stopped the server, closed the recorder run
  (`ended_reason='clean'`), released the GPU (confirmed via `nvidia-smi`,
  0 MiB after), and left the pinned `open-web-ui_postgres-data` volume
  otherwise untouched (37+1 configs now, volume identity unchanged).
  **Tune, real hardware:** `tune_probe.Server` (the exact class `tune.py`'s
  Sweep drives per visit) launched one real candidate — `qwen25c` with a
  `LLAMA_THREADS=4` override — via `config_id_of()` (predicted `f04d84af`)
  then `.start()`/`.wait()`: ready in 3.0s, served correctly, recorded under
  the *same* `f04d84af` its own prediction named, closing the loop the
  2026-09-17 `tune_schedule.py` entry above documents but had not yet
  watched happen against real hardware.
  **A finding chased down and cleared, not a bug.** Run 104's row was left
  with `ended_at IS NULL` after this stop path, which first looked like a
  gap in `tune_probe.Server.stop()`'s SIGINT-first path (it never calls
  `self.cmd.stop()` when the server exits inside the 20s grace window,
  which is the common case, so `ServeProcess.stop()`'s own
  telemetry-shutdown sequence never runs — that part is real). But two
  follow-up runs the same session isolated the actual cause: it was this
  verification's own cleanup, not the code. `close_run()` only fires from
  `telemetry_recorder.py`'s `finish()`, itself called from the sample
  loop's `finally:` block, which only reaches it once the recorder's own
  `MISS_LIMIT`-based port-death detection notices the server is gone — a
  real ~3-5s window (3 misses at ~1s each, confirmed directly: a clean
  re-run with Postgres left alone closed a fresh run in exactly 4s). The
  first attempt tore Postgres down with `docker compose down` only a few
  seconds after `stop()` returned, inside that window, and a forced repro
  confirms it exactly: `set_load_info()` raised
  `psycopg.errors.AdminShutdown: terminating connection due to
  administrator command` mid-`finish()`, before `close_run()` got to run,
  crashing the recorder with a traceback instead of a clean close.
  `tune_probe.Server.stop()`'s fast path is exactly as designed — it
  deliberately leaves telemetry shutdown to the recorder's own dead-port
  detection rather than reaching into a second process group — and that
  detection works correctly given a database that is still there to write
  to. Left alone (as any real caller including the Serve/Tune pages would
  leave it), a Tune candidate's run closes clean every time.
  No schema change, no `benchmark_schema_note`: nothing here changed what a
  stored row means, only that two of them now exist that did not before.
  GPU idle and no stray processes confirmed after both runs; Postgres
  brought back down afterward the same way `make backend` would have.
  `docs/migration-plan.md`'s Phase 2c exit criteria and status board
  updated to close out the "still open" language above.
- **2026-09-18**: Closed out Phase 2c of the migration (`docs/migration-plan.md`):
  deleted `scripts/` entirely (`shell/main.sh`, `shell/vram-log.sh`,
  `llama_console.py`) along with the root `requirements.txt` and `.venv`,
  added a root `Makefile` (`make backend`, `make frontend`, `make help`) as
  the replacement entry point, and removed the `source
  ".../scripts/shell/main.sh"` line from the repo owner's own `~/.bashrc`
  (outside this repo, done with the owner's explicit permission — a repo
  cannot edit dotfiles on its own, which is why this line had sat there
  unremoved since Phase 2a/2b made it dead weight).

  **What the Makefile does and does not own.** Only process lifecycle —
  the same job `lllm-backend`/`lllm-frontend` had. Serving configuration
  itself (the profile table, argv assembly, the `config_id` fingerprint)
  was already Python by this point (Phases 2a-2b, 2026-09-14 to
  2026-09-17), so there was nothing serving-related left for a Makefile to
  own. `make backend` ports the venv-bootstrap logic verbatim as a Make
  recipe instead of a shell function — interpreter chosen by version
  (`python3.12` → `python3.11` → `python3` if in range, `LLAMA_OPENWEBUI_PYTHON`
  to override), a `.lllm-bootstrap-complete` stamp written only after a
  successful install, a failed install removed rather than kept — the exact
  three fixes from the 2026-09-14 entry below, ported rather than
  re-derived.

  **One real design decision, not just a port: how `make backend` builds
  `DATABASE_URL`.** Rather than a second `jq -rn ... | @uri` percent-encoding
  site (the exact class of bug the 2026-08-23 entries describe — an
  unescaped `/` or `+` in a generated password broke the telemetry
  recorder's stricter conninfo parser once already), the recipe shells out
  to `serving/launcher.py`'s existing `build_database_url()`, whose own
  docstring already named this Makefile as its intended caller: "the one
  caller that legitimately has no `DATABASE_URL` yet ... whatever ports
  `lllm-backend` itself in Phase 2c." One `PYTHONPATH`-qualified `python -c`
  call inside the recipe, not a new implementation.

  **What was accepted as a gap, per already-locked decisions, not decided
  here.** `lllm-check`/`lllm-vram`/`lllm-profiles` (`llama_console.py`) have
  no shell replacement and were not given one — decision 7 in the
  migration plan puts shell diagnostics in the Astro UI's Serve page, which
  does not exist until Phase 3+, but the same information has been
  reachable from the fork's own (SvelteKit) Benchmarks section's Serve/Live
  pages since Phase 2a/2b, so nothing actually regressed. `lllm-fetch`
  (download weights) has no HTTP endpoint yet either — that is Phase 5's
  "Serve (+ ... download weights)" line, not this phase's — so
  `docs/model-downloads.md` is the interim replacement; it previously
  documented only two of the four profiles (`qwen25c`, `qwen3c`), so the
  other two (`qwen36`, `qwen38`) were filled in from
  `docs/serving-baseline/profiles.json`, checked against it rather than
  retyped from memory. `lllm-sweep-threads`/`lllm-sweep-ngl` are deleted
  outright per the migration plan's own assumptions section (superseded by
  Tune); their raw `llama-bench` invocations are preserved in `README.md`'s
  new "Preflight sweeps" section, per that same assumption.

  **Verified this session, and what was not.** `make backend` end to end,
  twice: Postgres up against the real, already-pinned
  `open-web-ui_postgres-data` volume (confirmed still the volume in use
  afterward, not a fresh empty one); the existing backend venv reused
  without a rebuild; `DATABASE_URL` built through the shared helper; uvicorn
  serving, `/health` returning 200, and `/api/v1/benchmarks/profiles/`
  returning 401 (not 500 — confirms the DB connection and auth dependency
  both work under the Makefile-built URL, not just under the shell's);
  SIGTERM (simulating Ctrl-C) triggering the `EXIT` trap, which stopped
  uvicorn, then stopped and removed the Postgres container, leaving the
  volume intact. `make frontend` separately: `vite` serving on `:5173`,
  reachable. **Not verified at the time this entry was first written**: no
  server was actually started from the Serve page against the real GPU
  yet, and Tune had not been exercised against a real candidate — see the
  entry above, from later the same session, for that run.

  `README.md`, `MAP.md` and `docs/model-downloads.md` were rewritten in the
  same change (dozens of now-dead `lllm-*`/`scripts/shell/*` references
  either replaced with their current equivalent or left as explicitly
  past-tense history), per the maintenance policy above.
- **2026-09-14**: Merged the Open WebUI fork into this repo as a monorepo,
  reversing the submodule decision in the 2026-09-07 (second) entry below.

  **Why the earlier reasoning no longer applies.** That entry chose a
  submodule over vendoring for one stated reason: "the fork is ~420MB with a
  large, unrelated commit history that has no business inside `local-llm`'s
  own `.git` — the submodule stores one commit SHA, not that history." That
  objection was about *history*, not about the tree, and a squash import
  answers it directly. The fork's 18,400 commits (18,391 upstream plus 9 of
  this project's own) were not imported; one commit carrying the tree was.
  Measured: `.git` went from 45 MB to 72 MB, not to ~420 MB. The fork's full
  history still exists at `https://github.com/epittman23/open-webui.git` and
  is kept as a read-only archive — do not delete that repository.

  **What the submodule was costing.** Clones needed `--recursive` or the
  directory came up empty; every change that touched both the glue and the
  app spanned two repositories and two commit graphs; and the Conventions
  rule "application code lives in the fork, never here" drew a boundary
  through what is one system, which is why the benchmark suite's shell-out to
  `main.sh` looked reasonable for as long as it did.

  **Hard fork, explicitly.** There is no upstream sync path any more. The
  2026-09-07 posture of "pinned, never merged, updated by a deliberate
  `git checkout <tag>`" is retired along with the submodule; the vendored
  tree is owned code and may be restructured and hand-edited. This is a
  one-way door: every future Open WebUI security fix and feature is now this
  project's own work. It is taken deliberately, because the frontend is being
  replaced outright (see the Astro/shadcn migration this entry opens), which
  would have ended upstream mergeability regardless.

  **Layout.** `open-web-ui/openwebui/` → `apps/openwebui/`, and
  `open-web-ui/docker-compose.yml` → `infra/docker-compose.yml`, with `.env`
  moving beside it because Compose resolves `.env` relative to the compose
  file. The fork is deliberately kept whole for now, backend and SvelteKit
  frontend together, rather than split into `apps/server` and `apps/web`:
  `pyproject.toml`, the `Dockerfile` and the build hooks all still tie them
  together, and splitting them while the Svelte frontend is still alive would
  be churn. When that frontend is deleted, what remains is the server and the
  rename becomes mechanical.

  **The pin that prevents silent data loss.** Compose derives its project
  name from the compose file's parent directory, and the volume name from the
  project name. Moving the file out of `open-web-ui/` would therefore have
  renamed `open-web-ui_postgres-data` and brought the backend up against an
  empty database — which looks like a working app, not like an error. The
  project name is now pinned with a top-level `name: open-web-ui` in the
  compose file, verified before the move to resolve to the same volume from
  both the old and new directory. Do not change that value.

  **Two `.gitignore` reversals.** The fork's own ignore file is kept nested
  rather than folded into the root one — the root file is Python-only and has
  no `node_modules` or `.svelte-kit` entries, so without the nested file the
  build output would become untracked chaos. But two of its entries are now
  wrong for owned code: `bun.lock` is un-ignored, because bun is this repo's
  documented package manager and its lockfile is the only reproducible record
  of the frontend dependency tree (upstream ignored it because upstream
  builds with npm); and `CLAUDE.md` is un-ignored, so a per-app contributor
  guide can be a tracked file. Two files also needed `git add -f` during the
  import: `backend/data/readme.txt` and `backend/open_webui/data/readme.txt`,
  which that same ignore file covers but upstream force-tracks. A plain
  `git add` would have dropped them silently.

  **A baseline captured first.** `docs/serving-baseline/` holds 24 `config-id`
  fingerprints, the four profiles' resolved settings, and the verbatim
  rationale comments from `main.sh`, captured before any of this moved. They
  exist for the shell-to-Python port that follows, where a one-character drift
  in the fingerprint would silently file the same serving configuration under
  a new id and make historical measurements uncomparable with new ones. They
  already earned their keep once: re-running the capture after the path
  changes above proved all 24 unchanged.

- **2026-09-08**: Migrated the entire `lllm-test`/`lllm-compare`/`lllm-report`/
  `lllm-tune`/`lllm-web` suite into the Open WebUI fork itself, closing out
  the "deferred, not done in this change" merge the 2026-09-07 entry below
  named. The CLI and the standalone dashboard are retired outright, not kept
  alongside the new UI: `scripts/llama_db.py`, `llama_record.py`,
  `llama_stats.py`, `llama_test.py`, `llama_tests.py`, `llama_compare.py`,
  `llama_report.py`, `llama_results.py`, `llama_proc.py`, `llama_fetch.py`,
  `llama_tune*.py`, `llama_web*.py` and `llama_web_static/` are deleted, and
  so are the `lllm-test`/`lllm-tune`/`lllm-web`/`lllm-report`/`lllm-db` shell
  functions in `scripts/shell/main.sh` (their usage lines and the dispatch
  case they wired into removed too). `llama_console.py` stays — it backs
  `lllm-profiles`/`lllm-check`/`lllm-vram`, which have nothing to do with
  benchmarking and were never part of what moved.
  Everything the deleted modules did now lives in
  `open-web-ui/openwebui/backend/open_webui/benchmarks/` (a new fork-owned
  package, on the fork's `customizations` branch): `stats.py`, `proc.py`
  (an async `Command`, replacing the sync subprocess wrapper), `adapters.py`/
  `suites.py`/`datasets.py`/`grading/` (adapter and suite loading, dataset
  fetch, the HumanEval/MBPP/DS-1000 grading harnesses — the code-execution
  trust model is unchanged: still host-side, still this machine, still a
  single-admin deployment), `runner.py` (the run/grade/record loop),
  `compare.py`, `report.py`+`report_figures.py` (the design-audited
  statistical report, unchanged statistics, markdown+PNG output preserved
  exactly rather than growing a second, less-audited JSON path),
  `tune.py`+`tune_schedule.py`+`tune_probe.py` (the round-elimination
  search — ported with strictly sequential per-round candidate execution
  preserved, since this is a one-GPU machine and concurrent candidates would
  OOM it), and `telemetry_recorder.py`. New FastAPI routers under
  `routers/benchmarks/` (`serve`, `live`, `tests`, `compare`, `answers`,
  `report`, `tune`) are mounted at `/api/v1/benchmarks/...` in `main.py`,
  admin-gated (`get_admin_user`), with a `benchmarks.enable` dynamic config
  flag (`ADMIN_CONFIG_KEYS` in `routers/auths.py`, surfaced as
  `enable_benchmarks` in `get_app_config`). New SvelteKit pages under
  `src/routes/(app)/benchmarks/` (backed by `src/lib/components/benchmarks/`
  and `src/lib/apis/benchmarks/index.ts`) give it its own admin-only sidebar
  entry, modeled on Playground (`isMenuItemVisible`/`getMenuItemMeta`/
  `menuItemPathPrefixes` in `Sidebar.svelte`, a matching pin-menu block in
  `Sidebar/UserMenu.svelte`) rather than a Settings-modal tab like Analytics,
  since this is a seven-page interactive surface, not a small settings
  panel. Storage moved from `logs/llama.db` (sqlite) to this app's own
  Postgres, as fifteen new `benchmark_`-prefixed tables (a schema-preserving
  1:1 port — `config`→`benchmark_config`, `result`→`benchmark_result`, etc.
  — added by migration `b3f8a1d94e70_add_benchmark_tables.py`), and the
  historical rows were carried over by a one-time
  `benchmarks/scripts/backfill_from_sqlite.py` run (guarded by a sentinel
  `benchmark_schema_note` row against an accidental second run); `logs/`
  keeps the old file as `llama.db.retired-2026-09-08` rather than deleting
  it outright. Derived aggregates that were SQL views in sqlite (pass rate
  excluding `skipped`, per-run GPU stats, per-config latest run, tune
  throughput joins) became plain async query methods on the new
  `models/benchmark_*.py` Table-wrapper classes instead of database views —
  matching this fork's own convention (no view is used anywhere else in its
  schema) and letting the same computation be unit-tested directly rather
  than only through a live-Postgres round trip.
  The GPU telemetry recorder's **"must stay stdlib-only" rule is reversed**:
  that rule existed only because the store was sqlite (stdlib) and the
  recorder ran under bare `python3` for the life of every server; now that
  the store is Postgres, a driver is unavoidable either way, so the recorder
  runs under the fork's own backend venv and writes with `psycopg` directly
  (no SQLAlchemy, no event loop — still a single ~5-second poll loop, still
  genuinely simple to reason about as a child process). It still runs as a
  **separate subprocess**, not an asyncio task inside the fork's backend,
  and that part of the design is unchanged on purpose: the whole reason it
  was ever a subprocess was so a recording survives a crash or restart of
  whatever started it, and folding it into the backend's own event loop
  would trade that guarantee away for no benefit. `scripts/shell/vram-log.sh`
  was updated accordingly — it still computes the config fingerprint in
  shell (unchanged, still the one source of truth `benchmarks/stats.py`
  parses back out of), but now execs
  `open_webui.benchmarks.telemetry_recorder` under the fork's backend venv
  (`_lllm_openwebui_python`, resolved the same way `lllm-backend` resolves
  it) with `DATABASE_URL` loaded from `open-web-ui/.env`, instead of execing
  the now-deleted `llama_record.py` under bare `python3`.
  The adapter/suite TOMLs and system-prompt text files moved with their
  code, into `benchmarks/data/{adapters,suites,tuning,prompts}/` in the
  fork; `tests/adapters/`, `tests/suites/`, `tests/tuning/` and
  `prompts/system/` are deleted from this repo (the gitignored, fetched-not-
  vendored `tests/data/` cache is left in place, orphaned but harmless — the
  fork fetches its own copy under its own `DATA_DIR` on first use).
  `requirements-extra.txt` is deleted (its scipy/scikit-learn/matplotlib/
  fastapi/uvicorn contents are now `open-web-ui/openwebui/backend/
  requirements.txt`'s concern, plus a new `pyyaml` pin there for DS-1000
  items that round-trip through YAML); `requirements.txt` now carries only
  `rich`, for the three shell commands `llama_console.py` still backs.
- **2026-09-07** (second): Reversed the 2026-09-06 decision below rejecting a
  fork of Open WebUI, and reorganized the shell tooling in the same change.
  What changed: digging into what forking actually costs found that
  authentication (local accounts, OAuth/OIDC, LDAP, SAML, SCIM, RBAC),
  the Functions/Pipelines/Tools plugin system, and the license all carry over
  unchanged at the moment of forking — none of it is gated separately. The
  real cost is upstream drift, and a fork that is **pinned and never
  merged** sidesteps that by policy rather than by luck: `open-web-ui/openwebui`
  is a git submodule of `https://github.com/epittman23/open-webui` (a real
  GitHub fork of `open-webui/open-webui`), checked out at tag `v0.11.3` in
  detached HEAD. There is no tracking branch and `git submodule update
  --remote` is deliberately never run; every future update is an explicit
  `git checkout <new-tag>` inside the submodule, evaluated on its own
  merits. A submodule rather than a vendored copy specifically because the
  fork is ~420MB with a large, unrelated commit history that has no business
  inside `local-llm`'s own `.git` — the submodule stores one commit SHA, not
  that history.
  Two more decisions followed directly from the fork itself. First, storage:
  SQLite never fit a real multi-request deployment, and Postgres is free
  with no licensing catch (PostgreSQL License, permissive, no tiers); the
  fork's backend now runs against a fresh `pgvector/pgvector:pg16` container
  (`open-web-ui/docker-compose.yml`) with `VECTOR_DB=pgvector`, which
  consolidates the relational data and the RAG vector store into one
  database with one migration path for the eventual R730 server move,
  instead of a SQLite file plus a separate Chroma store under `DATA_DIR`.
  Started fresh rather than migrated: the pre-fork SQLite data (the
  `open-web-ui_open-webui` Docker volume, chat history back to 2026-07-21) is
  left on disk untouched but unreferenced, by explicit choice rather than
  oversight. Second, runtime: wanting the fork to eventually absorb
  `lllm-web`'s dashboard directly (deferred, not done in this change — see
  below) means Open WebUI itself has to run as a **host process**, the same
  way `lllm-serve`/`lllm-web` already do, because a container cannot do that
  kind of integration (starting/stopping `llama-server`, reading GPU
  telemetry) without bind-mounting the whole repo and passing the GPU device
  through, which the 2026-09-06 entry below already rejected once for a
  Function/Pipe/Action plugin. Concretely: `lllm-backend` (uvicorn, port
  `4000`, `--reload`) and `lllm-frontend` (the fork's own `vite` dev server,
  port `5173`, matching Open WebUI's own documented dev workflow rather than
  a build-once-and-serve bundle, since active development on the fork is the
  point of forking it) are both new functions in `scripts/shell/main.sh`.
  `lllm-backend` owns Postgres's lifecycle directly — brings it up before
  uvicorn, tears it down via a `trap ... EXIT` when uvicorn stops — running
  as a subshell (`(...)`, not a plain function body) specifically so that
  trap is scoped to the one invocation rather than the caller's interactive
  shell. `WEBUI_BACKEND_URL` (read by the fork's `vite.config.ts`) points the
  frontend's dev-server proxy at `:4000` rather than its own default `:8080`,
  which is already claimed on this host (`LLAMA_PORT`'s own comment:
  "8080 is reserved for work tooling"). Package manager is Bun, not npm —
  nothing in the fork requires npm specifically, but this is genuinely
  untested upstream (Open WebUI's own dev docs and `package.json`'s
  `engines` field reference only Node.js/npm); `npm ci && npm run dev` is
  the documented fallback if the Bun-based build ever misbehaves
  unexplainably.
  Caddy (`open-web-ui/Caddyfile`) is deleted: its two jobs — publish `4000`,
  route `/ops` to `lllm-web` — are both gone now that the backend binds
  `4000` directly and `lllm-web` is reached on its own port (`8095`) with no
  proxy in front of it. `open-web-ui/dashboard-link.user.js` now matches
  `http://localhost:5173/*` (the frontend dev server, not the old Caddy
  origin) and links directly to `http://localhost:8095/ops` instead of a
  Caddy-relative `/ops`.
  **What's still deferred, on purpose**: actually merging `lllm-web`'s seven
  pages into the fork's own UI and backend. That's real feature work
  spanning both codebases and needs its own plan once the fork is verified
  running standalone; `lllm-web` keeps running exactly as it did before,
  independently, on its own port.
  **Shell tooling reorganized in the same change**: `scripts/llama-env.sh`
  and `scripts/llama-vram-log.sh` moved to `scripts/shell/main.sh` and
  `scripts/shell/vram-log.sh` respectively (the `llama_*.py` modules did not
  move — only the shell layer was in scope), and every public function
  re-prefixed `llama-` → `lllm-` (`lllm-serve`, `lllm-test`, `lllm-tune`,
  `lllm-web`, `lllm-db`, `lllm-report`, `lllm-check`, `lllm-vram`,
  `lllm-profiles`, `lllm-profile-names`, `lllm-profile-json`,
  `lllm-config-id`, `lllm-fetch`, `lllm-sweep-threads`, `lllm-sweep-ngl`,
  `lllm-vram-log`), plus internal helpers (`_llama_profile`→`_lllm_profile`,
  `_llama_python`→`_lllm_python`). `LLAMA_*` environment variables and the
  bare dispatch subcommands (`serve`, `test`, `web`, ...) were deliberately
  left alone — the ask was to re-prefix callable functions/aliases, not the
  variable surface. `llama-qwen`, already documented as a "backwards-compatible
  alias" for an older `.bashrc` function, was dropped rather than carried
  forward under a new name. The move required two real path fixes, not just
  renaming: `main.sh`'s own `LLAMA_REPO` self-location needed a second `..`
  (it now lives two directories below the repo root, not one), and the GPU
  telemetry log directory inside `lllm-serve` — previously `$here/../logs`,
  where `$here` was the script's own directory — now reads `$LLAMA_REPO/logs`
  directly, since the old relative form would have silently pointed at
  `scripts/logs` after the move. Verified: `bash -n` on both new files, and
  `lllm-config-id qwen38` exercised end to end (the one path that has
  `main.sh` and `vram-log.sh` source each other, guarded against infinite
  recursion by a `BASH_SOURCE` depth check) — it printed a fingerprint
  matching the pre-move logic exactly.
  Not a concern raised by any of this, but worth recording once: Open
  WebUI's post-April-2025 license requires preserving its name/branding in a
  fork only for deployments of 51+ users in a rolling 30-day window; this
  one is nowhere near that, so nothing about branding needed changing here.
- **2026-09-07**: Fixed `qwen3c` (`unsloth/Qwen3-Coder-30B-A3B-Instruct-GGUF`,
  `Q4_1`, 17.87 GiB, alias `qwen3-coder-30b-a3b`), which the 2026-09-05
  (`feat: add llama-tune`) commit added to `_llama_profile` in
  `scripts/llama-env.sh` but left out of `LLAMA_PROFILE_NAMES` and out of
  every doc — a violation of this file's own maintenance policy, caught
  rather than repeated. Left out of the array, it was unreachable from
  `llama-profiles`, `llama-profile-names`, and the `llama-web` picker (all of
  which read that array, per the 2026-09-04 entry making it the single source
  other tools defer to), even though `_llama_profile qwen3c` itself worked —
  the profile ran, it just could not be discovered. Added to the array (now
  `qwen38 qwen36 qwen25c qwen3c`) and documented in "Models in use" and
  "Local inference" above and in the profile table in `README.md`. Also fixed
  a stray four-space over-indent on the `qwen3c|...)` case pattern that made
  it visually inconsistent with the other profile cases (cosmetic only —
  bash's `case` does not care about indentation, so this changed no
  behavior). The weights are already on disk (verified: 19192503456 bytes);
  nothing about the profile is measured, and it copies the `qwen36` MoE shape
  (`-ngl 99`, `--n-cpu-moe 34`, q8_0 KV cache, 65536 context, 6 threads)
  unverified rather than independently tuned — stated as still true, not
  newly true, since none of that changed here. `model-downloads.md`, added
  this session, already had the correct `hf download` command for this model
  (repo, `Q4_1` pattern, and `~/models/qwen3-coder-30b-a3b` local-dir all
  match the profile), so it needed no change.
- **2026-09-06**: Replaced the Textual dashboard (`llama-ui`,
  `scripts/llama_ui.py` + `llama_ui_app.py` + `llama_ui.tcss` +
  `llama_ui_check.py`, all deleted) with a browser dashboard, `llama-web`
  (`scripts/llama_web.py` + `llama_web_routes.py` + `llama_web_static/` +
  `llama_web_check.py`), reachable at the same port as Open WebUI. The
  motivation was wanting everything -- chat and the serving/testing/tuning
  tooling -- usable from one browser tab rather than a mix of a terminal UI
  and a separate chat app.
  **What moved and what didn't.** `Command` (the process-group `Popen`
  wrapper `llama-tune` also depends on for launching sweep candidates) moved
  out of `llama_ui.py` into a new stdlib-only `scripts/llama_proc.py`, so
  deleting the TUI file did not break `llama-tune`; `llama_tune.py`'s import
  and one comment referencing `llama_ui_app`'s override-diffing transform were
  updated to point at the new home. `llama_test.py`'s `cmd_suite` had its
  setup half (adapter/suite loading, `--slice`, missing-library exclusion,
  calibration warnings, `--resume` diffing) extracted into a new
  `prepare_suite(args, con) -> (ctx, todo, skipped)`, a pure, behavior-
  preserving split -- `cmd_suite` is now two lines calling it plus the
  unchanged `try/except KeyboardInterrupt/ServerGone` around `run_items`. The
  dashboard's Tests page calls `prepare_suite` + `run_items` **in-process**
  rather than shelling out to `llama-test --suite` the way the TUI's Tests
  screen did, using `run_items`'s existing `on_record`/`should_stop`
  parameters (added for `llama-tune`, per the 2026-08-30 entry below) to
  stream one structured SSE event per item and to cancel via a
  `threading.Event` instead of an OS signal -- per-item autocommit in
  `run_item` makes the two cancellation paths equally resumable. `llama-test
  ui` is gone (`cmd_ui` deleted, `"ui"` dropped from the subcommand set).
  **The seven pages.** Serve, Live, Tests, Compare and Answers port the TUI's
  five screens as thin HTTP routes over the same functions those screens
  called (`llama_console.profile_names`/`profile_json`, `llama_compare`'s
  group/row builders, `llama_db`'s readers, `llama_test._answer_document`) --
  none of them reimplemented. Report and Tune are new pages with no TUI
  precedent. Report renders `llama_report.build()`'s own markdown and PNGs
  unmodified rather than adding a JSON return path through it, deliberately:
  that module is the one this log documents as having been carefully
  re-audited for subtle figure bugs (the 2026-09-05, second, entry below), and
  a second output path through its statistics is a second way for that class
  of bug to return, for a benefit markdown-plus-images already delivers. Tune
  shells out to `llama-tune run`/`resume` through the same `Command` class
  Serve uses, rather than driving `Sweep.execute()` in-process like Tests
  drives `run_items` -- a sweep is a long-lived (possibly overnight),
  checkpointed process with its own port-guarding and cooldown logic that has
  no business running inside a web request's thread pool, and its status is
  fully pollable from `llama_db`'s `sweep()`/`sweep_rounds()`/`sweep_visits()`/
  `sweep_candidates()` without touching the process at all.
  **Same port as Open WebUI, without touching Open WebUI.** A Caddy reverse
  proxy (`open-web-ui/Caddyfile`, `open-web-ui/docker-compose.yml`, replacing
  the deleted `openWebUI-docker` script) is the only thing now bound to a host
  port (4000, moved from 3000 so it can coexist with other work on this
  machine); Open WebUI's own container publishes nothing directly. `/ops/*`
  routes to `host.docker.internal:${LLAMA_WEB_PORT:-8095}` (`llama-web`, a
  *host* process -- it manages real process groups against the actual GPU, so
  containerizing it would mean bind-mounting the repo and passing through the
  GPU device for nothing) with the path forwarded unchanged, since
  `llama_web.py` already mounts its app under `/ops`; everything else routes
  to the `open-webui` container, left completely path-unaware since its own
  asset references are root-relative. This was chosen over the two
  alternatives considered and rejected: **forking Open WebUI** for full
  control over its UI, which would mean maintaining a permanent diff against
  an actively-developed upstream forever -- exactly the maintenance burden the
  2026-07-21 entry below walked away from on purpose, for the sake of one nav
  link; and **an Open WebUI Function/Pipe/Action plugin**
  (`open-web-ui/plugins/`, explored but abandoned in this change), which would
  mean running the benchmark harness *inside* Open WebUI's own container,
  contradicting the "nothing in this repo sits between Open WebUI and a
  model" principle in the Conventions section far more directly than a proxy
  in front of the browser does. Chat -> dashboard navigation is a small
  client-side-only userscript (`open-web-ui/dashboard-link.user.js`,
  Tampermonkey/Violentmonkey), not a fork and not a server-side rewrite of
  Open WebUI's HTML: it adds a fixed-position "Dashboard" link rather than
  inserting into Open WebUI's own sidebar markup, because that markup is not
  something this repo controls or pins a version of, and a selector aimed at
  it would be exactly as fragile as the server-side rewrite this design
  rejected, just failing in the browser instead of on the proxy. It is
  optional and per-browser; the dashboard's own header carries a "<- Chat"
  link back to `/` regardless.
  `requirements.txt` dropped `textual`; `rich` stays, still used by
  `llama_console.py`'s callers (`llama_test.py`, `llama_compare.py`,
  `llama_tune.py`, now also `llama_web.py`/`llama_web_routes.py`).
  `requirements-extra.txt` gained `fastapi`/`uvicorn` as hard requirements --
  there is no plain-text fallback for a browser page, so a missing install is
  a startup message, the same stance `llama-report` takes on scipy.
  `uvicorn.run(..., workers=1)` is not a default left alone: the job registry
  tracking a started `llama-server` or test suite lives in that process's
  memory, and a second worker would have its own empty copy of it.
  No schema change, no migration, no `schema_note`: nothing here changes what
  a stored row means or how it is written: `llama-web`'s routes read through
  the same `llama_db` functions the CLI already used, and Serve/Tune write
  exactly the way `llama-serve`/`llama-tune` always have, through the same
  `llama-env.sh` shell surface.
  **Verified, and what remains unverified, stated plainly.** The FastAPI app
  was exercised with `fastapi.testclient.TestClient` and, separately, as a
  real `uvicorn` subprocess hit with `curl`, against the actual production
  `logs/llama.db` (not a fixture) for every read route -- Serve/profiles,
  Live, Compare (`config`/`serving`/`failures`), Answers/runs, Tune/status all
  returned real, correct data. The Tests page's full pipeline was exercised
  end to end against a dead server on purpose: `prepare_suite` resolved a real
  `smoke` slice from the real datasets, `run_items` hit the connection-refused
  path, `ServerGone` was caught and turned into a structured SSE `error`
  event, and the database was confirmed to hold zero stray rows for that
  run -- the same "nothing written before a verdict exists" guarantee
  `llama_test.py` has always made. A real bug was caught this way: `Figures
  .written` holds filename strings, not `Path` objects, and the Report route's
  first draft crashed formatting the figure URLs; fixed and re-verified
  against the real store, which produced a complete, correct report
  byte-for-byte in the shape the 2026-09-05 entries below describe. The
  frontend (`scripts/llama_web_static/app.js`) was driven headlessly through
  `jsdom` with mocked `fetch` responses shaped like the real API's, and every
  one of the seven routes mounted its page and populated its DOM without
  throwing. The Caddyfile was validated with `caddy validate` and the compose
  file with `docker compose config`, both against the real image. **Not
  verified**: no Open WebUI container was ever started in this session (none
  existed beforehand either), so the Caddy<->Open WebUI hop, the
  Caddy<->host.docker.internal<->llama-web hop end-to-end through an actual
  proxy, and the userscript's actual appearance on a real Open WebUI page are
  unverified by this change -- the CLI/proxy tooling was checked in isolation
  (Caddyfile syntax, compose resolution) but not as a running stack. Starting
  a real `llama-server`/`llama-tune` sweep from the dashboard against the GPU
  was also not exercised, since doing so has real hardware side effects this
  session did not have standing authorization to trigger; the Serve/Tune
  routes are a direct, unmodified port of the `Command`/shell-surface pattern
  `llama_ui_app.py` already used for exactly this, which is the basis for
  trusting them short of that run.
- **2026-09-05** (second): Reviewed the first document `llama-report` produced
  and rewrote its figures, because three of them contradicted the prose beside
  them. The prose in that first report is careful -- it refuses contrasts the
  design cannot support and prints counts beside every rate -- and **the figures
  did not hold that line**, which matters more than a tidiness complaint: the
  PNGs are what a future reader skims to decide what to run next.
  **Two defects could have produced a wrong conclusion.** First, `fig4-mde`
  omitted its own subject. `detectable_effect` returns `None` when nothing is
  reachable at 80% power -- which is exactly this experiment at n = 32,
  psi = 0.144 -- and the marker was drawn inside an `if here is not None` guard,
  so the figure silently dropped the "this experiment" rule in the one case the
  section exists to report. A reader saw a smooth curve from 64 items down and
  no indication that their own design sits off the left edge of it. It now draws
  the rule unconditionally and says in words: *no effect is reachable at 80%
  power -- even 14.4 pp is found only 58% of the time*, with the psi ceiling
  drawn as a horizontal asymptote so `impossible` in the section-5 table has a
  picture. Second, `fig3` was a bar chart of marginal pass rates, **the picture
  of the unpaired comparison this command was written to refuse**. Six near-equal
  bars over eight items invite exactly the ranking the surrounding paragraph
  says the design cannot support. It is replaced by `fig3-discordance-*`: one
  row per level showing the items lost and gained against the baseline -- the
  `b` and `c` of the McNemar tables printed above it -- with `n disc` labelled.
  The marginal rates stay in the table, where an interval sits beside them.
  The rest were legibility, and are listed because each one hid something.
  Two titles ran off the canvas entirely on the 2-level humaneval block, since
  figure width scaled with the level count and the title did not (fixed with a
  width floor plus wrapping); five throttle-regime labels in `fig1` were all
  annotated at the same y and overprinted into an unreadable pile (now one
  legend entry, with the cliff annotated at `03:05:59Z, median 49.4 -> 6.1 t/s`
  and the system-prompt boundaries ruled, so the confound is visible rather
  than described); `fig2` gave the 46 constant cells the saturated fill and let
  the 2 varying ones -- the entire effective sample -- recede (emphasis now
  follows information); level labels were cut at 16 characters, mid-sha, though
  the sha is the identity the report groups by; and `fig4`'s log axis left the
  default minor-tick formatter on, so `6x10^1` overprinted the explicit `64`.
  Item ids sorted lexically, putting mbpp `74` between `641` and `750` in both
  the figure and the markdown table above it; they now sort naturally, from one
  shared `Block.items()` so the two cannot disagree.
  Three text defects went with them, in the same commit because they are the
  same defect class -- the document saying something its own data contradicts.
  "the six marginal totals" and "no difference among the six" were hardcoded,
  and rendered verbatim over a two-row table on the humaneval block; both now
  take `k`. And a block where **no item varies** printed the full Cochran's Q
  apparatus and a verdict without ever saying that there is no within-item
  comparison to make -- Q is 0 by construction there, which is the same output
  a broken harness would produce, and the two are told apart by the section-6
  manipulation check rather than by that table. It now says so before the table.
  A figure with nothing to draw is suppressed and replaced by one sentence
  naming why, rather than rendering an empty grid.
  No schema change, no migration, no `schema_note`: nothing here changes what a
  stored row means, and the module is still `mode=ro`. Verified: every
  regenerated PNG read against the tables it accompanies (the ds1000 and mbpp
  discordance plots reproduce their McNemar `b`/`c` exactly); `--no-figures`,
  `--stdout` and a matplotlib-blocked run each producing a complete 1181-line
  document, with the new discordance fallback rendering as a `lost`/`gained`/
  `n disc` text table rather than as bars, since a paired difference has no bar
  form; and `logs/llama.db` md5-identical (`e6b20a50...`) with integrity,
  foreign keys and all row counts (4 runs, 1 config, 298 results, 298 answers,
  297 requests, 1941 GPU samples, 15488 scrapes) unchanged.
- **2026-09-05**: Added `llama-report` (`scripts/llama_report.py`), a
  statistical report over `logs/llama.db`, and used it to analyse the
  system-prompt ablation the 2026-09-04 (third) entry set up and left unmeasured.
  It was measured on 2026-09-05 02:59-03:33. **The answer is null, and the more
  useful finding is that this experiment could not have found anything.** The
  reason for a second command rather than more columns in `compare` is that
  `compare` ranks and has no way to say whether a difference it shows is real:
  at `smoke` two adjacent rows differ by one item, and the repo's own
  never-a-bare-percentage rule exists because that reads as 4pp.
  **The tests are paired, and not ANOVA.** The tiers are seeded so every
  configuration draws the same items, which makes this a repeated-measures
  design; a one-way test across levels discards the pairing, which is the only
  thing that makes 8 items informative. So: Cochran's Q with an exact
  permutation p, exact McNemar against the no-prompt baseline with Holm, Wilson
  intervals. Over the two complete blocks (mbpp x `9b503170` and ds1000 x
  `107a9a47`, each 8 items x 6 levels, 48/48 cells, no holes) the pooled result
  is **Q = 0.9259 on 5 df, permutation p = 1.000 over all 10800 arrangements**.
  Twelve of the sixteen items are constant across all six prompts, so the whole
  comparison rests on four. Pooling is keyed on the *set* of levels rather than
  the sequence, which was a real bug caught in testing: columns are ordered by
  when each level was first measured, the two blocks ran the same six prompts in
  a different order, and keying on the ordered tuple silently refused to pool
  the two blocks the analysis exists for.
  **What the null is worth is the actionable part.** Discordance -- the share of
  item comparisons changing verdict, and what a paired binary test's power
  actually depends on -- is 15/104 = 14.4%. At the 32 items entering a baseline
  comparison, even a 14.4 pp difference (the largest that *can* exist under that
  discordance rate) would be detected 58% of the time. There is no effect size
  this experiment had an 80% chance of finding. Detecting 5 pp needs 451 items;
  15 and 20 pp are reported as `impossible` rather than as a number, since in a
  paired design the pass-rate difference cannot exceed the discordance rate. **No
  claim is made or should be made about which system prompt is better**, and
  `assistant.txt` stays what Open WebUI serves.
  **A throughput trap was found and is refused rather than reported.** Levels ran
  sequentially, one suite per level. Partway through run 4 generation fell from a
  39.6-50.8 t/s band (40 requests, median 49.4) to 6.06-6.12 t/s at
  2026-09-05T03:05:59Z and never recovered -- not one of the following 72
  requests exceeded 20 t/s. Mean board power was 27.2 W after against 51.2 W
  before, and after the cliff every non-idle GPU sample carries throttle word
  `36` (`SwPowerCap | SwThermalSlowdown`), the rest being `GpuIdle` between
  requests. In the mbpp block the cap is therefore confounded with the level: a
  naive one-way ANOVA of generation t/s by system prompt there returns
  **F = 419.268, p < 0.001** and is measuring the power cap. The report computes
  that test and prints it labelled as the wrong answer beside the refusal,
  because it is what a reader would otherwise have run; four throughput contrasts
  are refused outright, naming the ordering and the power state. Stratifying by
  regime collapses most strata to one level. `predicted_n` and `prompt_n` are
  analysed as the defensible responses, being counts the model produced rather
  than divisions by a wall clock. **Any throughput number from run 4 after
  03:05:59Z is a measurement of a thermally capped GPU**, not of a serving
  configuration, and should not be compared with the figures in `README.md`.
  **A pre-existing belief was corrected by writing the query.** The reliability
  floor was expected to come from 24 cells measured more than once, 6 of which
  flipped. It does not: under the strict cell key (model, config, tier,
  benchmark, item, system prompt, adapter) **no cell in this store was measured
  twice**, so there is no run-to-run estimate at all. The 24 repeat on a looser
  key that ignores the model -- a different model answering the same question is
  a different condition, and counting it would put a between-model effect on the
  noise floor and then use that floor to dismiss between-model effects. The
  report says so in those words. Consequence: **re-running one existing
  condition unchanged is the cheapest and highest-value next run**, ahead of any
  new condition.
  Two design decisions worth recording. scipy is a hard requirement and the
  command exits 2 with the install line rather than degrading, because a
  statistics report with the statistics removed is not a smaller version of
  itself; matplotlib is optional and every figure falls back to a unicode block
  plot in a fenced block, naming the reason, since a missing wheel should cost
  the picture and not the analysis printed beside it. And the store is opened
  `mode=ro`, deliberately **not** through `llama_db.connect()`, which applies
  migrations and sweeps stale runs -- a reporting command must not be able to
  change what it is reporting on. No migration and no `schema_note`: nothing
  here changes what a stored row means.
  Verified: the hand-written statistics (Cochran's Q, its exact permutation p,
  exact McNemar, Wilson, Holm, the power/MDE search) cross-checked against
  statsmodels and scipy on 40 random matrices plus the real ones, with the
  permutation p also checked by brute-force enumeration and the sample-size
  formula checked by simulating the exact test at the n it claims; `--stdout`,
  `--no-figures` and a matplotlib-blocked run each producing a complete
  document; and `logs/llama.db` byte-identical by md5 with integrity, foreign
  keys and all row counts (4 runs, 1 config, 298 results, 298 answers, 297
  requests, 1941 GPU samples, 15488 scrapes) unchanged after every run.
- **2026-09-04** (sixth): Fixed five defects found by a review of the
  `feat/config-comparison` branch before it merged. Two of them mattered.
  **`llama-test compare --by benchmark` could not run at all.** `benchmark_rows`
  built a four-label header and emitted five leading cells -- it added the
  `adapter` cell that the sibling `COLUMNS` list already names and gave it no
  column -- so every row was one cell wider than its header and the command
  raised `IndexError` on every output path: markdown, plain, Rich, and the
  `llama-ui` Compare tab. The header gained the column rather than the row
  losing the cell, because `adapter_sha` is part of the grouping key: two rows
  differing only by adapter are two different measurements, and a table that
  does not name the difference reads as a contradiction.
  **The multi-flag warning was under-reporting.** `FLAG_KEYS` named four flags
  by their llama-server spelling -- `context`, `n-cpu-moe`, `cache-type-k`,
  `cache-type-v` -- and `_vramlog_config` records them as `ctx`, `moe` and one
  combined `cache: k=... v=...` line, so `config_value` returned None and
  `flags_of` dropped them silently. A comparison whose two configurations
  differed in context size, `--n-cpu-moe` or KV cache type reported neither.
  That warning exists because this project lost a measurement to exactly that
  failure (the 2026-08-23 `--parallel` entry), so a check that cannot see three
  of the flags most likely to change between runs is worse than none: it reads
  as an all-clear. Against the current database the warning went from 5 flags
  to 9. The list now carries a comment saying these are recorded keys and not
  CLI spellings, which is the trap that produced the bug.
  Three smaller ones. `llama_stats.render_table` padded short rows and indexed
  past the end of long ones, which is why a caller's column-count mistake
  surfaced as `IndexError` rather than a visibly odd table; it and both other
  renderers (`llama_console.render_markdown_table`, and `Console_.table`'s Rich
  path) now size to the widest row. Deliberately widening rather than
  truncating: dropping a row's extra cells would turn a caller's bug into a
  table that is quietly wrong about which value sits under which heading, and an
  unnamed trailing column is visible where a shifted one is not.
  `config_value` stopped at the first ` | `, so `config.samplers` recorded
  `temp 0.7` for a profile serving `--temp 0.7 --top-p 0.8 --top-k 20
  --repeat-penalty 1.1`; it takes an opt-in `rest=True` for that one line, whose
  value is itself pipe-separated. And `calibrate()` counted an item with no
  reference solution as ungradeable without counting it as checked, so
  `n_checked - n_ungradeable` -- read as the gradeable count by `llama-test
  list` -- could go negative. Neither is a measurement error: the samplers
  column is written and never read, the fingerprint is computed in the shell
  over the complete text, and no published item in HumanEval, MBPP or DS-1000
  ships without a reference, so the calibration counts on disk are unaffected.
  **Migration 5 carries no DDL and one `schema_note`**, for the samplers fix:
  the column holds different things either side of 2026-09-04 under the same
  name, and a column whose meaning shifts mid-table is what that table exists to
  explain. No `config_id` changed and nothing became incomparable. Verified: all
  five reproduced before the fix and pass after; all four `compare` modes run
  against the real database; `logs/llama.db` backed up first, and integrity,
  foreign keys and every row count (3 runs, 186 results, 186 answers, 185
  requests, 1392 GPU samples, 11104 scrapes) identical afterwards, with the
  migration applying once and staying idempotent on reconnect.
- **2026-09-04** (fifth): Deleted the pre-database files from the gitignored
  `logs/`. The 2026-08-30 entry below kept them deliberately -- "the old files
  stay in gitignored `logs/` as a reference that no code reads" -- and five days
  later nothing had read them, which is the evidence that entry was waiting for.
  Gone: `tests.jsonl` (252K), `tests.log`, `answers/` (three suite runs of
  exported markdown), `.active-run.json`, `.requests.37995.jsonl` and the
  markdown serving log `Qwen3.8-27B-UD-Q3_K_XL.log`. Two orphaned
  `.server.<pid>.log` captures went with them: `llama-serve` tees the server's
  `-lv 4` output there and deletes it on exit, so a surviving one is a server
  that was killed, and both pids were long dead. `logs/llama.db` is the only
  thing left in the directory. **What this costs, stated rather than
  discovered later: every measurement taken before 2026-08-30 is now gone.**
  They were never imported and now cannot be. That is acceptable for the reason
  the move happened in the first place -- those formats stored statistics
  computed at write time rather than the samples behind them, so a figure in
  them could never be recomputed, which is exactly the defect that made this
  project mis-estimate the per-layer `-ngl` cost once -- and the numbers worth
  keeping were transcribed into `README.md` with their full configuration, as
  the maintenance policy requires. The reason to delete rather than keep
  indefinitely is that a directory of files no code reads is a trap: a reader
  finds `tests.jsonl` sitting beside `llama.db` and has no way to tell which
  one is authoritative, and the answer has been "the database" since
  2026-08-30. Migration 4 carries **no DDL and one `schema_note`**, because the
  deletion falsified a note already inside the database: `NOTES_1` tells a
  reader those files "remain in logs/ as a historical reference", and an
  applied migration is never edited, so the correction is a new note rather
  than a rewrite. `README.md`'s copy of the same sentence was updated in the
  same change, since it is documentation rather than history. `llama.db` itself
  was not touched: backed up first, and integrity, foreign keys and every row
  count (3 runs, 186 results, 186 answers, 185 requests, 1392 GPU samples,
  11104 scrapes) checked identical afterwards.
- **2026-09-04** (fourth): Investigated a run full of `fail_error`s and found
  two defects, one in the harness and one in an adapter, plus a structural gap
  that let the second one exist. Both are fixed here.
  **First, a dead server was being recorded as a model failure.** `run_item`
  graded any transport error as `fail_error`, so when the server stopped
  mid-suite on 2026-09-05T00:05:49Z, the remaining 56 items were written as
  failures in one second with the reason `no response from port 8090`. That run
  reads 13/100 = 13% and what it actually measured is 13/44 = 30%. It was not
  self-correcting either: `(suite_run_id, benchmark, item_id)` is unique, so
  `--resume` found those items already done and would have skipped them
  forever. A benchmark outcome is a statement about the model's answer and a
  connection refused is not one, so `ask()` now marks that case and `run_item`
  raises `ServerGone` **before anything is written**; the suite catches it,
  reports what was measured, prints the resume line and exits 1. HTTPError is
  deliberately excluded: the server answered, and a 400 can be specific to one
  item, which is a per-item fact worth recording. Verified against a stub server
  rigged to answer three requests and die: 3 rows written, 21 not, exit 1, and
  `--resume` then ran exactly those 21 to a complete 24.
  **Second, `tests/adapters/ds1000.toml` was telling the model the wrong
  answer variable.** Its `prompt_template` ended "Assign the answer to `result`
  as the problem asks", which is false for **194 of the 511 in-filter items**:
  DS-1000 items name their own output variable in the problem text (`b = ... #
  put solution in this variable`), and the reference solutions assign `result`
  in 317, `df` in 103, `a` in 13, `B` in 6, `b` in 5. Items 295 and 297 failed
  `NameError: name 'b' is not defined`; item 295's answer (`np.eye(4)[a]`) was
  executed by hand and is numerically identical to the expected result, so a
  correct answer was graded wrong by this repo's own instruction. The template
  now defers to the problem. Stated because it bounds the claim: among the 44
  items actually attempted, those wanting `result` passed 8/25 and those wanting
  another name 4/13, so at this n the bug shows **no aggregate effect** — it is
  a definite defect that cost at least two confirmed items, not a demonstrated
  driver of the failure rate. Grader calibration could never have caught it:
  `selfcheck` runs the reference solutions, which use the right names, and
  reports 100% while the template misleads every model.
  **Third, and the reason the second one could happen silently: nothing
  fingerprinted the adapter.** `dataset_revision` pins the published items and
  nothing pinned the wrapper this repo puts around them, so editing a
  `prompt_template` made every old result incomparable with every new one with
  nothing recording the discontinuity — the exact failure `config_id` prevents
  for serving flags and `system_sha` for system prompts. Migration 3 adds
  `result.adapter_sha` and puts it in the grouping key of `v_pass_rate` and of
  `llama-test compare`, beside `model`, `config_id`, `tier` and `system_sha`.
  It is a sha1 over the **parsed** `prompt_template`, `[item]`, `[filter]` and
  `[check]`, not over the file's bytes, which is the one place it deliberately
  differs from `system_sha`: an adapter carries the prose explaining why it is
  shaped as it is, and hashing that would file every comment edit as a
  measurement discontinuity. NULL means **unknown**, not none — the opposite of
  `system_sha`'s NULL — because a row predating the migration cannot say what
  adapter it ran under; `compare` shows it as `?` and never pools it with a
  known adapter. Two `schema_note` rows record both facts, including that
  NULL-adapter ds1000 rows were measured under the wrong template.
  **The rows already written were deleted**, since the fix above prevents new
  ones but cannot clean up old ones. 65 of them, not the 56 first counted: 56
  in `20260904T235723Z-d6e7b5`, 8 in `20260905T000635Z-220db1` and 1 in
  `20260904T223432Z-3ae35a`. None had a `request` or an `answer` row -- a
  transport failure produces neither -- so nothing was orphaned, and integrity
  and foreign keys were checked after. What that corrected: the ds1000 standard
  run reads **13/44 = 29.5%** instead of 13/100 = 13.0%, `3ae35a` reads 66/78
  instead of 66/79, and `220db1` disappeared from `compare` entirely rather
  than sitting there as a 0/8 = 0.0% row, because all eight of its rows were
  the same dead server and it never measured anything. Both surviving runs are
  resumable again. This is the one kind of deletion this store permits: the
  rows were not measurements, and keeping them would have meant every future
  reader re-deriving the same correction. A `prune` of samples would not have
  touched them; the append-only rule covers the schema, not rows that record an
  event that never happened.
- **2026-09-04** (third): Wrote four candidate system prompts for the local
  models and put them beside the deployed one, so the question "what does the
  assistant's own prompt cost a local model" has an experiment rather than an
  opinion. `assistant.txt` stays the verbatim Open WebUI text and is the
  baseline. The rewrite is `assistant-local.txt`, and `assistant-direct.txt`,
  `style-only.txt` and `minimal.txt` are an ablation of it, each dropping one
  thing from the one above, so a `compare` table attributes a difference
  instead of only showing one. **None of them is deployed**; Open WebUI still
  serves `assistant.txt`, and if a candidate measures better it is adopted
  there with the copy here updated in the same change, per the convention
  above. The three substantive changes in the rewrite are all things that bite
  a 7B model with a 2048 token cap and do not bite a hosted 27B. First, the
  deployed prompt's "do not hesitate to ask clarifying questions before
  providing a full response" is a **scored failure** on a single-turn
  benchmark item: a model that asks instead of answering emits no code and
  grades as wrong. That is a real property of the prompt and not a harness
  artifact, so the rewrite keeps the intent -- state assumptions, invite
  correction -- and moves the question after the answer rather than in place of
  it. Second, "be informative and delve into topics" can spend the whole token
  budget on prose and truncate the code mid-function, which grades as wrong and
  reads as a quality problem rather than a length one; the rewrite bounds the
  explanation to the question instead. Third, the rewrites name the code fence,
  because `extract_code` takes the last fenced block containing a definition
  and passes an unfenced answer to the grader whole. That third one is a
  **confound and is recorded as one**: all four rewrites name the fence and
  `assistant.txt` does not, so an `assistant` versus `assistant-local` delta
  mixes the rewrite with formatting compliance, while the comparison among the
  four rewrites is clean because that instruction is identical across them. The
  alternative was writing prompts that win the benchmark, which was rejected:
  a prompt tuned to the grader measures the grader, and the thing under
  evaluation is a prompt somebody would actually deploy. `llama-test list`
  gained a third table naming each prompt with its sha and first line, since
  with five of them the sha is the identity a result is grouped by and it
  should be readable without opening files or running a suite. **Nothing is
  measured yet.** The run is `--suite smoke` once with no `--system` and once
  per prompt against a served profile; until that exists, no claim is made
  here about which prompt is better or about what any of them costs.
- **2026-09-04** (second): `llama-test` can send a system prompt, and a system
  prompt is now part of what identifies a measurement. `--system <name>` puts
  the contents of `prompts/system/<name>.txt` in front of the item as a
  `system` message; without the flag nothing is sent, which is the same request
  body every run before today made. Opt-in is the whole design: the alternative
  considered was a default prompt, and it would have silently made every
  recorded result incomparable with every new one, which is the exact failure
  the 2026-08-23 `--parallel` entry describes. There is no server-side option
  to do this instead — checked `llama-server --help` on this build rather than
  assumed — so it lives in the request body, which is also where Open WebUI
  puts its own. The design question that mattered was where the identity goes.
  It is deliberately **not** in `config_id`: that fingerprint is computed by
  `_vramlog_config` over the serving flags before any request exists, folding a
  request property into it would change every existing id, and a server serves
  many prompts. Instead migration 2 adds `system_name` and `system_sha` to
  `result` and puts `system_sha` in the grouping key of `v_pass_rate` and of
  `llama-test compare`, beside `model`, `config_id` and `tier`. Grouping is the
  point rather than a nicety: without it a run with a prompt and a run without
  one would be averaged into a single pass rate, and the measurement would look
  fine while answering the wrong question. The identity is the **sha of the
  file's bytes**, with the name carried alongside for reading. A prompt edited
  in place is a different prompt, so runs either side of an edit stay separate,
  and `compare` prints a caveat naming any prompt whose name appears under more
  than one sha — the case that would otherwise look like an unexplained
  regression. NULL means *no system prompt was sent*, not *unknown*: migration
  2 carries a `schema_note` saying so, because nothing else in the database
  distinguishes "recorded before the feature existed" from "deliberately none",
  and both are in fact the same thing here. This brings `prompts/` back, five
  days after the 2026-08-30 entry deleted it, and the rule that deleted it is
  unchanged: the five files removed then were *unscored test items*, and
  nothing under `prompts/system/` is a test item, is graded, or states an
  expected answer. `prompts/system/assistant.txt` is the Open WebUI prompt
  copied verbatim so the assistant's actual configuration can be benchmarked;
  Open WebUI stays the source of truth and the copy has to be updated with it.
  `llama-ui`'s Tests screen gained a matching selector defaulting to none.
  One bug was found and fixed on the way, worth recording because it failed
  quietly in the worst possible way: `llama_test.py` carried an unused
  `nargs=argparse.REMAINDER` positional, so `llama-test humaneval/HumanEval/0
  --system assistant` swallowed the flag, sent no system message, and recorded
  the run as having had none — a wrong measurement with no error anywhere. The
  catch-all is deleted; unknown flags now fail loudly, and `--system` works in
  either position. Verified end to end against a stub OpenAI-compatible server
  that echoes the request body, so the message actually sent could be read
  rather than inferred; its rows were then deleted from `logs/llama.db` and the
  database integrity-checked. No GPU measurement has been made with a system
  prompt yet — the A/B (`--suite smoke` with and without `--system assistant`)
  is the user's to run, and until it is, nothing here claims what a system
  prompt costs.
- **2026-09-04** (first): Added a third serving profile, `qwen25c`
  (`unsloth/Qwen2.5-Coder-7B-Instruct-GGUF`, `Q4_K_M`, 4.36 GiB, alias
  `qwen2.5-coder-7b`). The reason it is worth a profile rather than a one-off
  `llama-server` invocation is that it is the first local model here that fits
  in 6 GB of VRAM outright: `-ngl 99` with no `--n-cpu-moe` and no `-ot`, so
  nothing is read from system RAM. Every throughput number recorded in this
  project so far is bound by exactly that -- `qwen36` at ~7-8 t/s and `qwen38`
  at ~3 t/s are reading CPU-resident weights over system RAM at every token --
  so a fully resident model is the one configuration whose speed the existing
  measurements say nothing about. **Nothing about it is measured yet**, and no
  figure for it is quoted in `README.md`; `llama-test --suite smoke` against a
  served instance is what would produce one, and it will be directly comparable
  to the existing runs because it lands in `logs/llama.db` under its own
  `config_id` (`71bc58dd` as of this change) with the same benchmark items.
  What it costs, stated because it is a real trade and not a free win: the
  model is a 7.6 B coder against a 27 B and a 35 B, it covers coding only, and
  quality is the thing `llama-test` exists to measure rather than assume.
  Three configuration decisions worth recording. Its context is **16384, not
  the model's full 32768**: this GGUF is 28 layers with 4 KV heads of 128, so a
  `q8_0` KV cache costs ~29.7 KiB/token, which is ~476 MiB at 16K against ~952
  MiB at 32K on top of 4.36 GiB of weights and the compute buffer -- the full
  window fits inside 6 GiB only with less margin than this project's own
  `LLAMA_VRAM_HEADROOM_MIB` (300) warns at, so it is opt-in via `LLAMA_CTX` and
  to be confirmed with `llama-vram`, not assumed. It sets **no speculative
  flags** (Qwen2.5 predates the `nextn`/MTP tensors `qwen38` drafts from) and
  **no reasoning effort** (not a thinking model: no `reasoning_content`, so the
  token budget is all answer, which matters more than it sounds given that
  reasoning tokens dominate `qwen36`'s wall clock on short prompts). Its
  samplers are Qwen2.5-Coder's own `generation_config.json` values
  (`--temp 0.7 --top-p 0.8 --top-k 20 --repeat-penalty 1.1`), read from the
  repo rather than guessed. Three smaller fixes came with it, each of which was
  a latent copy of the profile list waiting to disagree with `llama-env.sh`.
  Profile names now live in one `LLAMA_PROFILE_NAMES` array exposed as
  `llama-env.sh profile-names`; `llama_console.py` and `llama_ui.py` read it
  instead of the hardcoded `("qwen38", "qwen36")` each carried, so a fourth
  profile will appear in `llama-profiles` and the dashboard picker without
  touching either. `llama-profile-json` now reports `reasoning` as empty for a
  profile that sets no thinking effort -- it was reporting `medium`
  unconditionally, which would have had the dashboard emit `LLAMA_REASONING`
  for a server that ignores it -- matching the test `_vramlog_config` already
  made before recording `n/a`. And `llama-serve`'s "confirm VRAM headroom
  before treating `-ngl` as tuned" warning is now scoped to a dense profile
  that is *partially* offloaded, since at `-ngl 99` there is no layer count
  being chosen. Nothing in the fingerprint changed, so every existing
  `config_id` still names the same configuration.
- **2026-08-30** (last): Stored answers are rendered as markdown when a human
  is reading them, and left alone when a machine is. Two paths: `llama-test
  answer` prints through a new `llama_console.write_markdown`, and `llama-ui`
  gained an **Answers** tab that lists a suite run's items and renders the
  selected one into a Textual `Markdown` widget. The reason is that a response
  is markdown with fenced code in it, and the code is the part that reads worst
  as flat text -- which is what a grading harness was leaving people to read.
  The constraint this had to respect is the one `llama_console` exists for: a
  piped `llama-test answer ... > answer.md` must contain the document and
  nothing else, and Rich reflows paragraphs and pads code blocks, so rendering
  to a redirected stream would corrupt exactly the artifact someone redirected
  in order to keep. So `write_markdown` is gated on the existing
  `wanted()` -- not a TTY, or `NO_COLOR`/`LLAMA_PLAIN`, or no Rich, means raw --
  and it is the only place in this repo Rich writes to stdout at all; `Console_`
  still writes to stderr on purpose. Verified byte-identical output on the
  redirected path and on `--export`, which is the whole point of the guard.
  Two shape decisions follow from the destination and are worth recording
  because they look like inconsistency otherwise. The chain of thought keeps its
  `<details>` wrapper in a file and loses it on a terminal: nothing in a
  terminal expands one, and *both* Rich's and Textual's markdown drop raw HTML
  blocks, so a collapsed document rendered to a terminal would show the
  reasoning under no heading at all. And a response is handed over unfenced only
  when it carries a fence of its own; without one it keeps the outer fence,
  because the graded text is code and reflowing it into paragraphs would destroy
  the indentation that makes it code -- unhighlighted and correct beats
  highlighted and wrong. That check is deliberately *not* the extractor in
  `llama_tests.py`: that one decides what gets graded and must stay strict,
  while this one only decides how to print, where a wrong guess costs colour.
  Known limitation, stated rather than discovered later: highlighting depends on
  the model emitting a language tag on its fence, so a missing or wrong info
  string silently loses the colour. Fine for Python today; if a multi-language
  benchmark is ever added it will be more visible. The UI tab defaults to
  failures, which is the pairing for `compare --by failures` -- that view names
  the items worth looking at and this one shows them -- and keeps the thinking
  off behind a toggle, because reasoning traces run to tens of thousands of
  characters on this model and parsing one into a widget on every row change
  would make the table feel broken. It also shows the `llama-test answer`
  invocation for the highlighted row, per the rule the dashboard already
  follows: the form teaches the flags rather than hiding them. One helper was
  added to `llama_db` for it, `suite_runs()`, so a run can be picked without
  knowing its coined id.
- **2026-08-30** (later): All measurement data moved from nine hand-rolled
  file formats in `logs/` to one SQLite database, `logs/llama.db`. The reason
  is that markdown was not just written but *parsed back*: `llama_log.py`
  read values out of rendered table cells on every merge, which is where the
  "all four tables were extended by appending columns only, so historical rows
  keep their meaning positionally" rule and the `LEGACY_REQUEST_SUMMARY`
  positional remap came from, and why every block was re-rendered whole on
  every write. Those rules are retired: markdown is now **output only**
  (`--format markdown`, so a measured table can be pasted into `README.md` as
  the maintenance policy requires) and no code reads it. `logs/tests.log`,
  `logs/tests.jsonl`, `logs/answers/` and `logs/<model>-<quant>.log` stop
  being written. `scripts/llama_log.py` is deleted; the statistics and parsers
  worth keeping moved to `scripts/llama_stats.py`, the storage to
  `scripts/llama_db.py`, and the recorder loop out of shell into
  `scripts/llama_record.py` (which takes `jq` off the recorder path;
  `llama-vram-log.sh` is now a wrapper that resolves the profile, computes
  the fingerprint, and execs it). Six things this bought, each of which was a
  real defect and not a tidiness argument. **First, the 2026-08-23 retention
  rule is reversed**: every GPU sample and every `/metrics` scrape is now
  kept, and summaries are derived on read. The old rule discarded raw samples
  once a newer run finished and kept only the summary computed at the time,
  which meant a statistic computed wrongly could never be recomputed — and
  this project has already had to correct a statistic once (the per-layer
  `-ngl` cost). At ~60 bytes a row and 5 s intervals a day of continuous
  serving is ~1 MB; `llama-db prune --before <date>` exists for the day that
  matters and touches only samples and scrapes, never results or answers.
  **Second, `config_id` is a foreign key** instead of a string resolved by
  globbing `logs/*.log` and parsing every markdown block in every file to
  rebuild a lookup dict. A hand-started server records NULL rather than the
  string `"unrecorded"`: a string sentinel would have to be exempt from the
  constraint, and then the constraint would guarantee nothing. The name
  survives at the display layer. **Third, the `server totals` scrape-timing
  defect is fixed by storing the whole series.** Only the first and last
  scrape were kept, so a delta taken as the server stopped held the prompt
  half of a request and not the generation half (llama.cpp updates prompt
  counters at prompt time and generation counters at task completion); with
  every scrape stored the delta can end after the final completion, and the
  intermediate values are a throughput curve rather than a lost measurement.
  **Fourth, a request's throughput and its verdict are one transaction and one
  foreign key** instead of two rows in two independent stores with nothing
  connecting them. **Fifth, the exclusion blow-up is fixed**: a 24-item
  `smoke` suite was writing 569 rows, 545 of them `skipped` — 489 DS-1000
  items outside the adapter's library filter and 72 marked ungradeable by
  calibration, re-recorded every run. Pass rates were never affected, but the
  store was 23x the tier it described. Exclusions are a property of the
  adapter, the calibration and this box's library versions, so they now live
  in `suite_exclusion`, written once against a dataset revision; the same
  suite writes 24 rows. **Sixth, `logs/.active-run.json` is gone**: a run with
  `ended_at IS NULL` is the active run, and one whose recorded pid is dead is
  closed by a sweep on connect. The file was removed by an EXIT trap that a
  `kill -9` skips, so a crash left a stale marker that later results were
  filed under. Two more constraints replaced comments: `outcome` is a `CHECK`
  so an unknown outcome is unwritable, and `(suite_run_id, benchmark,
  item_id)` is unique so a resumed suite cannot double-count. Percentiles and
  throttle-bit decoding deliberately stayed in Python — reimplementing linear
  interpolation between closest ranks in SQL would silently change every
  recorded number. **No historical data was imported**, by decision, so
  `llama-test compare` says nothing until a new serving run and a new test run
  happen; the old files stay in gitignored `logs/` as a reference that no code
  reads. **The fingerprint itself is unchanged** — still `_vramlog_config` in
  `scripts/llama-vram-log.sh`, over the same six lines — so a `config_id`
  quoted in an old log still names the same serving configuration. Two
  `schema_note` rows record both of those facts inside the database. The one
  capability that had to be rebuilt rather than carried over is the serving
  comparison the log files opened with: it is now `llama-test compare --by
  serving`, one row per configuration from its most recent run, with the
  `derived` table (cpu-resident layers, ms/token, effective CPU bandwidth,
  headroom in layers) and the least-squares `-ngl` fit beneath it, plus a live
  view in `llama-ui` that is only possible because samples land as they are
  taken. Verified before shipping: schema integrity and migration idempotency;
  a stdlib-only import audit plus an end-to-end recorder run under bare
  `python3` with `.venv` moved aside; a `kill -9` mid-run leaving its samples
  intact and the run closed as stale on the next connect; one item writing
  exactly one request, one result and one answer, mutually linked, with the
  stdout/stderr contract unchanged; a resumed suite finding its work already
  done; 300 results written while sampling every 0.5 s with no `database is
  locked`; and statistic parity — a speculative run's acceptance and mean_len
  came out of `v_request` as 0.932 and 2.864, exactly the figures recorded on
  2026-08-23. The A/B against the real server is the user's to run.
- **2026-08-30**: Local serving configurations are now judged on *correctness*
  as well as speed, which reverses the 2026-08-23 position that "adding scoring
  would mean application code, which this repo deliberately does not hold". The
  reversal is deliberate and the reason is that the tuning loop had become
  unfalsifiable: `-ngl`, `-ot`, `--parallel` and MTP speculative decoding were
  being chosen on tokens/second alone, with the answers eyeballed once and
  thrown away, so a configuration that ran faster and answered worse was
  indistinguishable from one that ran faster and answered the same. The five
  unscored files in `prompts/` are deleted; their exact wrapper survives as the
  HumanEval adapter's `prompt_template`. Test items come only from published
  benchmarks that ship their own ground truth — nothing in this repo authors a
  test or its answer — because a hand-written suite would measure the author's
  guesses about the model, and its numbers would compare to nothing outside
  this machine. The three: **HumanEval** (164, MIT, Chen et al. 2021),
  **MBPP sanitized** (427, CC-BY-4.0, Austin et al. 2021), **DS-1000** (1000,
  CC-BY-SA-4.0, Lai et al. 2022, filtered to the 511 Pandas/Numpy items so the
  grading environment needs only those two libraries). Grading executes the
  benchmark's own harness; `reasoning_content` is never graded. Tiers are
  `smoke` (24, the config A/B), `standard` (300), `full` (1030), each seeded so
  the same items are drawn for every configuration, and the comparison refuses
  to put rows from different tiers side by side. The metric is pass rate *and*
  passes per minute, always printed with `passed/attempted` beside it: at
  n=24 one item is 4pp, so a bare percentage would invite conclusions the
  sample cannot support. Contamination is expected and is not a defect here —
  HumanEval and MBPP will sit near ceiling for a 2026 model, but a
  ceiling-hugging benchmark still detects a serving configuration that breaks
  output, which is the actual question; DS-1000 is perturbed against
  memorization and carries the discriminating power. **Known coverage gap,
  stated rather than papered over**: this measures coding and data analysis.
  Math and statistics, two of the four primary use cases named above, are not
  measured at all; adding GSM8K or MATH is a new adapter TOML, not new code.
  Two findings worth keeping. First, **grader calibration**: 72 of DS-1000's
  own reference solutions fail in this environment, and none of it is the
  grader's fault — they are written against pandas 1.x and this box has 3.0.5,
  so `DataFrame.append`, `replace(method=)` and `delim_whitespace` are simply
  gone. Scoring those as model failures would have understated every model by
  ~14pp on that benchmark forever. Instead each benchmark's reference
  solutions are run with no model involved and the failures are recorded as
  *ungradeable* in `tests/data/<bench>/CALIBRATION.json`, then dropped from the
  pool *before* sampling so a tier stays exactly the size it advertises. The
  calibration self-invalidates when the dataset hash or the library versions
  change. On pandas 3.0.5 / numpy 2.5.2 / python 3.14.7: HumanEval 164/164 and
  MBPP 427/427 reference solutions pass, DS-1000 439 of 511 are gradeable.
  Second, the prompt-source change did **not** invalidate the prefill figures
  already in `README.md`: checked against the server's `/tokenize` rather than
  assumed, the five old files and their templated replacements tokenize to the
  same length and differ in exactly one token id each. Operationally,
  `llama-test` is now the single entry point (`list`, `fetch`, `selfcheck`,
  a single item, `--suite`, `compare`, `report`, `ui`), results append to
  `logs/tests.jsonl` with a fsync per item so an interrupted run is still
  valid, joined to the serving run by the `config_id` in
  `logs/.active-run.json`, and the existing `llama_log.py request` path is
  still written so the four tables in the serving log keep filling. Rich
  output and a Textual dashboard (`llama-ui`) were added over the shell
  surface, which introduces this repo's first dependencies: `requirements.txt`
  and an auto-bootstrapped `<repo>/.venv` (this Python is PEP 668
  externally-managed, so a venv is required, not merely tidy). Every entry
  point degrades to plain stdlib output when the venv is absent, and the
  telemetry recorder was deliberately not routed through it. Stated plainly
  because it is a real risk and not a theoretical one: grading runs
  model-generated Python in a subprocess, in a temp cwd, under a timeout, with
  `-I`. That is process isolation, not a sandbox — it is what the upstream
  benchmark runners do and is fine on a single-user local box, and it is not
  safe against adversarial output.
- **2026-08-24**: First multi-prompt measurement of `qwen38` with MTP
  speculative decoding: `humaneval1`-`humaneval4` in one server session (build
  95b8e33e1/10597, `-ngl 20` with the `-ot` pin, `--spec-draft-n-max 2`,
  `--parallel 1`, effort medium, temperature 0, four cold prefills). All four
  answers were correct. Generation held a 2.87-3.00 t/s band and draft
  acceptance ran 87.4% to 96.2% (91.9% over the run), so the earlier
  single-prompt figure of 2.89 t/s at 88.8% was representative rather than
  lucky. The finding worth keeping is about prefill, not generation: cold
  prefill ranged 41.26 to 55.24 t/s across prompts of 105-139 tokens under
  identical flags, a 34% spread, which means a single-prompt prefill comparison
  cannot resolve anything smaller than that -- and prefill is the instrument the
  `-ngl` spill cliff is read with. Full numbers with their flags are in
  README.md. Also learned, and now documented as a known limitation: the
  `server totals` row is scraped on the sampling interval, and llama.cpp updates
  its prompt counters when a prompt is processed but its generation counters
  when the task completes, so stopping the server immediately after a request
  leaves that row holding the prompt half and not the generation half. It is
  short by exactly one request's output here while its prompt tokens match the
  `llama-test` table exactly. Nothing is wrong with either table; they are
  sampled at different moments, and the per-request rows are the complete ones.
- **2026-08-23** (last): Each log file now opens with a `## comparison`
  section: one row per `config-id` (ngl, parallel, spec, -ot, fused_gdn, cold
  prefill t/s, generation t/s, acceptance, peak VRAM, headroom, run count),
  sorted by generation throughput descending, plus a `### derived` table of
  cpu-resident layers, ms/token and effective CPU bandwidth. The blocks
  themselves already held everything needed to choose an `-ngl`, but choosing
  meant scrolling between blocks and dividing by hand, which is how the
  per-layer cost came to be mis-estimated once already. The whole section is
  derived: it is stripped and rebuilt on every merge rather than parsed back, so
  it can never drift from the blocks below it, and nothing in it is
  fingerprinted. Each row is a configuration's most recent run rather than an
  average over its history, since an older run may predate a rebuild or a busy
  machine. Figures fall back to `/metrics` when a configuration has no
  `llama-test` rows, marked `*`, because a number covering every client and
  arbitrary prompts is worth having but is not the same measurement.
  Configurations with no throughput at all sort last, not as zero. Effective CPU
  bandwidth is computed only for dense models -- for an MoE the denominator is
  the routed experts, not the resident weights, and dividing by all of them
  would understate it severalfold, so it prints `n/a (moe)`. When two or more
  configurations differ only in `-ngl`, ms/token is fit against cpu-resident
  layers by least squares and reported as slope plus intercept. The intercept is
  the point: `ms_per_token / cpu_resident_layers` charges the fixed cost (the
  GPU-resident layers, sampling, the draft head) to the resident layers and
  overstates the per-layer price, which was an error in an earlier analysis of
  this data and is why the fit is reported rather than the ratio.
- **2026-08-23** (latest): Run summaries gained distribution, not just means.
  The GPU table now carries p50/p95 for utilization and power, p50/p95/max for
  SM clock, a `util active avg` over the samples with non-zero utilization, the
  run's minimum free VRAM as `vram headroom (MiB)`, and the distinct set of
  `clocks_throttle_reasons.active` bits seen over the run. Percentiles were
  added because the mean was misleading in a specific way: sampling covers the
  whole life of the server, so a run that spent 32 s of 92 s serving logged
  `util avg/max = 1/9` and looked idle. The active-only average is the number to
  compare between configurations; the raw average still measures how much of a
  session was spent waiting for a prompt. Throttle reasons are recorded per run
  rather than per sample -- per sample they would be a column of identical hex,
  and what matters is whether a limit was ever hit while a measurement was
  taken. `GpuIdle` is expected here and is not a fault; the thermal and power
  bits are what invalidate a comparison. Bits without a documented name are
  printed as hex rather than guessed at. Headroom is warned about inline (a
  `> warning:` line naming the run, under `LLAMA_VRAM_HEADROOM_MIB`, default
  300) because the whole point of the `-ngl` sweep on this card is finding the
  layer count just below the spill cliff, and a run that fit with 40 MiB to
  spare is a result that will not reproduce after a context-size change. The
  `load log:` group converts headroom into layers using the model's own
  GPU-resident bytes divided by the layers that got there, which is an average
  over unequal layers (the output head and `blk.64` are pinned by `-ot` and are
  not block-sized), so it is a hypothesis to test with a run, not a number to
  plan around. Speculative decoding gained `acceptance` and `mean_len` in both
  request tables; they are blank rather than zero when nothing was drafted, so
  a non-speculative configuration is visibly not a 0% one. `mean_len` in the
  `llama-test` tables is derived -- build 10597 keeps `n_draft_verif_steps` in
  the slot's stats and exposes it only through `/metrics`
  (`tools/server/server-task.cpp:1560`), never in a response's `timings`
  (`tools/server/server-common.cpp:81`) -- so steps are inferred as
  `draft_n / --spec-draft-n-max`, which is exact only while every step drafts
  the full depth. `draft-mtp` at `p_min = 0` does, and the server log states
  `n_max=2, n_min=0, p_min=0.00` at load; the `server totals` row beside it now
  scrapes `spec_decode_num_drafts_total` and carries the server's exact figure,
  which is the one to believe if they ever disagree. On the first run recorded
  with both (`qwen38`, 2026-08-24T02:25:34Z, build 95b8e33e1/10597, `-ngl 20`
  with the `-ot` pin, `--spec-draft-n-max 2`) they agreed exactly: 44 drafted,
  41 accepted, 22 verification steps counted by the server against 22 inferred,
  both tables reading acceptance 0.932 and mean_len 2.864. All four tables were
  extended by appending columns only, so historical rows keep their meaning
  positionally and are padded on re-render rather than migrated.
- **2026-08-23** (later still): A log block's header is now three groups, and
  two of them are not fingerprinted. `server flags:` is the old config lines
  unchanged -- same text, so every existing `config-id` is preserved -- and is
  still what the hash covers. `request params (llama-test):` records what was
  actually in the request body, read back out of the body rather than
  re-derived; it exists because the `samplers:` line records the *server's*
  defaults while a `llama-test` request overrides them with `temperature: 0`, so
  a reader was being shown sampler values that were not in effect for the
  measurement. `load log:` records what the server said about the model it
  loaded: the reported layer split (not the `-ngl` that was asked for),
  `n_slots`/`n_ctx_slot`/`kv_unified`, per-device model buffer sizes, whether
  the fused Gated Delta Net kernels resolved to enabled or disabled, whether
  the MTP head was used or ignored, `DEPRECATED` lines verbatim, and a count of
  ignored tensors with their name prefixes. `fused_gdn` is the reason this
  group is worth the trouble: llama.cpp resolves those kernels per context at
  load time by checking that the fused node landed on the same device as its
  layer (`src/llama-context.cpp:504`), so two runs with an identical
  fingerprint can execute different operations at different speeds. None of it
  is fingerprinted: it is observed per run, not configured, and hashing it
  would make a run that served no `llama-test` request a different
  configuration from one that did. Each group is replaced by a run that has
  something to say about it and left alone by one that does not, so a
  hand-started server does not overwrite an earlier run's observations with
  "unavailable". To get the facts at all, `llama-serve` now passes `-lv 4`
  (`LLAMA_LOG_VERBOSITY`) -- `print_info`, `load_tensors` and
  `resolve_fused_ops` print nothing at the default verbosity -- and tees the
  server's output to a temporary `logs/.server.<pid>.log` that the recorder
  parses and `llama-serve` deletes on exit. `-lv` and `--metrics` are both
  excluded from the fingerprint: they change what the server says about itself,
  not what it computes. KV cache types and batch sizes became profile variables
  (`LLAMA_P_CACHE_K/V`, `LLAMA_P_BATCH/UBATCH`) in the same change, so the
  flags passed and the flags recorded come from one place; their defaults are
  the previous literals, so the config lines and their hashes are unchanged.
- **2026-08-23**: `--parallel 1` moved out of `qwen38`'s speculative flags into
  its own profile variable (`LLAMA_P_PARALLEL`, default 1, override
  `LLAMA_PARALLEL`) and is now always passed by `llama-serve`. Bundled with
  `--spec-type draft-mtp ...`, it disappeared whenever `LLAMA_SPEC=off` dropped
  those flags — and omitting `--parallel` is not the same as passing 1:
  llama-server defaults it to `-1` (auto), which resolves to 4 slots with
  `kv_unified = true` (build 10597, `common/arg.cpp:1400`,
  `tools/server/server.cpp:152-155`). Every non-speculative baseline therefore
  ran a different attention/KV configuration from the speculative run it was
  meant to be the baseline for, measured at 15.63 t/s prompt processing at
  `n_slots = 4` against 26.38 t/s at `n_slots = 1`. Consequence: the MTP
  measurement logged below still has no valid baseline, and any
  speculative-vs-plain comparison made before this date should be discarded,
  not adjusted. Checked rather than assumed while fixing this: `-c` is the
  *total* context, which non-unified slots divide between them
  (`src/llama-context.cpp:291-301`), so the old auto path was not "4x the KV
  cache" — it was 4 slots sharing one unified cache of the same size. Passing
  `--parallel` inside `LLAMA_SPEC` is now refused outright, since it would be
  sent twice and recorded wrong. `--parallel` also joined the telemetry
  `config-id` fingerprint, which by construction changes every existing id;
  `scripts/llama_log.py` now writes a dated note into each log file's header
  saying so, and a block with no `parallel:` line is one whose slot count was
  never recorded.
- **2026-08-23**: Serving logs now record throughput, not just GPU telemetry.
  Each configuration block gained `### previous runs - requests` (per-run
  totals and averages over the `llama-test` requests made during that run:
  prompt tokens, prompt parse time, output tokens, output time, end-to-end
  time) and `### previous runs - server totals` (deltas of the server's
  `/metrics` counters), plus a `#### requests` table carrying llama.cpp's raw
  `timings` fields per request. `llama-serve` now always passes `--metrics`;
  that flag is deliberately excluded from the config fingerprint, like the
  build string, because it does not change inference and including it would
  re-fingerprint every existing block. The two throughput tables are kept
  separate rather than combined because they measure different populations:
  `llama-test` requests are exact, per-request, and use a version-controlled
  prompt at temperature 0, but miss Open WebUI traffic; `/metrics` sees every
  client but exposes only cumulative counters, and as of build 10597 has no
  request counter at all (checked in `tools/server/server-task.cpp`), so that
  table has no request count. End-to-end time is the wall clock `llama-test`
  measures, not `prompt_ms + predicted_ms`, because on a streamed response the
  two differ and the wall clock is what was actually waited. Log assembly moved
  from awk in `scripts/llama-vram-log.sh` to `scripts/llama_log.py`: four
  tables, retention, and eleven statistics were past what the awk merge could
  carry legibly. The shell functions remain the only interface — the Python is
  never called directly. Known limitation, unchanged and now documented in
  `README.md`: the config lines describe the profile as resolved when the
  recorder started, not the argv of the process actually serving, so a
  hand-started server can be filed under a configuration it never ran with.
- **2026-08-23** (later): First measurement of `qwen38` with MTP speculative
  decoding, via `llama-test humaneval0` on build `95b8e33e1` (10597): 2.89 t/s
  generation over 958 completion tokens, 51.4 t/s prompt processing, 690 tokens
  drafted with 613 accepted (88.8% acceptance, covering 72% of the output),
  5519 of 6144 MiB VRAM in use. The MTP head loads and drafts as intended
  (`common_speculative_init_result: creating MTP draft context`). This is not a
  clean A/B: the non-speculative number available for comparison (2.50 t/s) came
  from a server that also ran `-ngl 22` without `-ot`, so the flags differ in
  three ways at once. A `LLAMA_SPEC=off` run under otherwise identical flags is
  still owed before claiming a speedup. Numbers recorded in README.md with their
  full flag set.
- **2026-08-23**: The `qwen38` profile now serves with speculative decoding off
  the model's own MTP head: `--spec-type draft-mtp --spec-draft-n-max 2
  --parallel 1`. No draft model is involved — the GGUF carries
  `qwen35.nextn_predict_layers = 1` and `blk.64.nextn.*` tensors, verified by
  reading the file's metadata, and that block is already pinned to the GPU by
  the `-ot` above. Draft depth is 2 rather than the default 3 because a
  rejected draft is wasted compute on a model whose layers mostly run on the
  CPU; `--parallel 1` because concurrent server slots would contend with
  drafting for the same GPU, and this is a single-user setup. `qwen36` is
  deliberately left without these flags: its weights are not on this machine,
  so whether it has an MTP head is unverified, and passing `draft-mtp` to a
  model without one would fail at load. Both the flags and their absence are in
  the telemetry `config-id` fingerprint, so a speculative run and a plain run
  are logged as separate configurations. Not yet measured against an
  unspeculated baseline: `LLAMA_SPEC=off llama-serve qwen38` is the A/B, and
  `llama-test`'s `draft_n`/`draft_n_accepted` is the acceptance rate to judge
  it by.
- **2026-08-23**: Added `llama-test` to `scripts/llama-env.sh`: it posts a
  saved prompt from `prompts/<name>.txt` to the running server and prints the
  answer plus llama.cpp's `timings` block. The point is comparability while
  tuning `qwen38`'s `-ngl`/`-ot`: the prompt is a file in version control
  rather than retyped, `temperature` is pinned to 0, and the model alias and
  `reasoning_effort` come from the profile, so two runs differ only by the
  serving flags under test. First prompt is `humaneval0` (the HumanEval
  `has_close_elements` task), chosen because coding assistance is a primary use
  case and the answer is easy to eyeball as right or wrong. This is a
  spot-check, not an eval harness: nothing is scored or recorded, and adding
  scoring would mean application code, which this repo deliberately does not
  hold. `llama-test` streams the response (the answer on stdout,
  the model's thinking on stderr, so redirecting stdout captures the completion
  alone); `LLAMA_TEST_STREAM=0` restores a single blocking request. Streaming is
  the default because on this hardware a short prompt spends minutes in
  reasoning tokens before any answer text appears, and a silent terminal for
  that long is indistinguishable from a hung server. The model name is read from the
  running server (`GET /v1/models`) rather than taken from the profile: the
  profile describes an intended configuration, the server is already serving
  something, and the first version of this labelled a run with the default
  profile's alias while a different model answered. A mismatch warns and tests
  what is running.
- **2026-08-23**: The dense `qwen38` profile now pins two tensor groups to the
  GPU with `-ot "output\.weight=CUDA0,blk\.64\..*=CUDA0"` regardless of
  `-ngl`: the output projection and the final block (the model reports
  `block_count = 65`, so blocks run `blk.0` to `blk.64`), both read on every
  token. `-ngl` alone fills layers from the bottom up, so on a 6 GB card the
  last block and the output head are exactly what gets left on the CPU. This is
  a placeholder in the same sense `-ngl 20` is: it has not been measured yet
  against an unpinned run, and `llama-sweep-ngl` now passes the same `-ot` so
  the layer-count sweep reflects the real serving configuration. `-ot` was
  added to the telemetry `config-id` fingerprint (as an `override-tensors`
  line), so runs with and without it are logged as separate configurations and
  are directly comparable. Override per run with `LLAMA_OT`.
- **2026-08-23**: GPU telemetry is now recorded automatically for every local
  serving run. `llama-serve` (in `scripts/llama-env.sh`, which replaced the
  deleted `llama-local.sh` and now carries per-model profiles instead of loose
  env vars) starts `scripts/llama-vram-log.sh` in the background and stops it
  when `llama-server` exits; the recorder also stops on its own once the port
  stops answering, so an interrupted shell cannot leave it sampling. Samples
  (temperature, utilization, memory used/total, power, SM clock, at
  `LLAMA_VRAM_INTERVAL`, default 5 s) are appended to
  `logs/<model-name>-<quant>.log` as markdown tables, grouped into blocks by a
  `config-id` fingerprint over the serving flags and sampler values, so runs
  under different settings are never averaged together. The llama.cpp build is
  recorded per run rather than fingerprinted, so a rebuild does not fragment a
  configuration's history. Retention: only the most recent run of a
  configuration keeps its full sample table; when a newer run finishes, the
  previous one collapses to a single avg/max summary row. This was chosen over
  keeping every sample because a multi-hour session at 5 s intervals is
  thousands of rows, and the reason to keep old runs is comparison, not
  replay. `logs/` is gitignored: the captures are machine-specific and
  regenerated on every run, so README.md and this file stay the durable
  record. Motivation is tuning the dense `qwen38` profile, whose `-ngl 26` is
  still an untested placeholder and needs VRAM-headroom evidence that outlives
  the session. Disable with `LLAMA_VRAM_LOG=0`.
- **2026-08-17**: Stood up local inference on the laptop's RTX 3060 (6 GB) as
  a parallel track to OpenRouter, using llama.cpp `llama-server` with
  `Qwen3.6-35B-A3B-UD-Q4_K_XL.gguf` (34.66 B total / ~3 B active, 20.81 GiB)
  served under the alias `qwen3.6-35b-a3b` on port 8090. Config:
  `-ngl 99 --n-cpu-moe 34 -c 65536 --flash-attn 1 --cache-type-k/v q8_0
  -t 6 -b 512 --ubatch-size 512 --jinja`; the model is ~3.5x larger than
  total VRAM, so all layers are offloaded but the expert tensors of 34 layers
  stay in system RAM. A sparse MoE was chosen over a dense 32 B specifically
  because only ~3 B parameters activate per token, which is what makes
  RAM-resident experts tolerable. Verified end to end with a
  `POST /v1/chat/completions` call, which returns chain of thought in a
  separate `reasoning_content` field. A `llama-bench` thread sweep
  (4,6,8,10,12,14 threads, build `60eeeb608` / 10472) showed generation flat
  at 7.08 to 7.94 t/s and prompt processing at 71.8 to 78.3 t/s, with error
  bars wider than the differences: generation is RAM-bandwidth bound, not
  core-bound, so 6 threads remains the default. At ~5.2 t/s end to end on a
  real request (reasoning tokens dominate), local is roughly an order of
  magnitude slower than OpenRouter, so OpenRouter stays the default backing
  for Open WebUI and local remains under evaluation. The shell functions and
  aliases for this (`llama-qwen`, `llama-sweep-threads`, `llama-check`,
  `llama-vram`) were moved out of `~/.bashrc` into `llama-local.sh` in this
  repo, which is now sourced from `~/.bashrc`. Note the earlier "24GB+ GPU at
  Q4" self-host budget in "Migration plan" was written for dense models; the
  MoE route makes a 6 GB GPU workable, at a large speed cost.
- **2026-07-21**: Replaced the custom React frontend and FastAPI backend (both
  added 2026-07-20, below) with [Open WebUI](https://github.com/open-webui/open-webui),
  run via Docker, connected directly to OpenRouter — the user judged a
  generic, actively-maintained chat UI easier to manage long-term than
  maintaining custom frontend/backend code. `backend/` and `frontend/` were
  deleted entirely, including the CLI (`main.py`), the FastAPI server and its
  bespoke `/api/chat/stream`/`/api/sessions*` routes, the shared
  CLI/web session storage (`backend/sessions/`), and the `usage.jsonl`
  latency/token logging + `analyze_logs.py` A/B tooling — none of these have
  a replacement now that Open WebUI talks to OpenRouter directly, and Open
  WebUI owns its own chat history instead. The coding/reasoning/reasoning_alt
  task selector is replaced by registering one Open WebUI model entry per
  task (see "Models in use" above); the system prompt formerly injected
  server-side from `backend/INSTRUCTIONS.txt` is now set per-model in Open
  WebUI's model config (see `README.md`). No local-migration story is lost:
  swapping the OpenAI-compatible base URL is now done in Open WebUI's
  connection settings instead of a backend `.env` file.
- **2026-07-20**: Added a web frontend replicating Claude.ai's UI/UX
  (assistant-ui + Bun + React, in `frontend/`) backed by a new FastAPI server
  (`backend/server.py` + `backend/src/api/`). This required moving the entire
  Python project from the repo root into `backend/`, so `main.py`,
  `requirements.txt`, `sessions/`, `logs/`, etc. are now under `backend/` — see
  the updated root `README.md`. Added `ask_stream()` (a streaming sibling to
  `ask()`, in `src/assistant.py`) and `list_sessions()` (`src/memory.py`) to
  support the frontend; `ask()`'s signature/behavior is unchanged, so the CLI is
  unaffected. No provider-specific SDKs were introduced on either side.
- **2026-07-19**: `deepseek/deepseek-r1-distill-qwen-32b` (reasoning) and
  `qwen/qwq-32b` (reasoning_alt) both returned 404 "No endpoints found" from
  OpenRouter and are confirmed removed from its catalog (checked via
  `GET /api/v1/models`), not just renamed. The only remaining DeepSeek R1 variants
  are `deepseek-r1-distill-llama-70b` (70B, exceeds the 24GB-GPU-at-Q4 self-host
  budget) and full `deepseek-r1`/`deepseek-r1-0528` (671B MoE, not self-hostable at
  all). Switched both `REASONING_MODEL` and `REASONING_MODEL_ALT` to
  `qwen/qwen3-32b` (dense 32.8B, native thinking mode via `include_reasoning`, fits
  the self-host constraint). This collapses the A/B slot to a single model for now;
  the alt slot needs a genuinely different candidate before evaluation can resume.
