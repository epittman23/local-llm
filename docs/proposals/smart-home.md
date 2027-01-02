# Proposed Smart Home and Voice Assistant

> **PROPOSED ONLY. NOTHING IN THIS DOCUMENT IS BUILT, BOUGHT OR SCHEDULED.**

| Field   | Value |
| ------- | ----- |
| Written | 2027-01-01, checked against the code the same day |
| State   | Proposed, not started. The [roadmap](../ROADMAP.md) lists early smart home groundwork as a long-term item, about two years out |
| Related | [proposed-inference-server.md](proposed-inference-server.md), [speech.md](speech.md), [the phone app plan](../plans/mobile-app.md) |

## What the owner asked for

Stated on 2027-01-01. These and the decisions below are the owner's; everything after them is a
proposal.

1. Connect the whole app to a smart home on real hardware: a voice assistant (in the manner of
   Amazon Alexa), cameras, thermostat, TV, lights and so on.
2. The voice assistant has all the tools and capabilities of a normal chat.
3. It recognises who is talking and applies that person's account permissions to sensitive
   requests.
4. At most six accounts, possibly including children's.
5. Security and privacy matter most and are protected under all circumstances. External services
   are chosen carefully, and current and foreseeable vulnerabilities are considered.
6. **Local only**: voice, home and camera data is never sent to a cloud model.

Added by the owner on 2027-01-02:

7. **One app.** All of this is used through local-llm's own app, which is to become an iPhone app
   that shows the web pages and adds native parts
   ([the phone app plan](../plans/mobile-app.md), "Where this leads: one app"). Home Assistant
   works behind the server, and nobody needs to open its app.
8. Talking to the assistant in the car through CarPlay, an Apple Watch app, widgets, and above all
   automations that start on arriving or leaving. Entering navigation was only an idea.

No design can promise that nothing will ever go wrong. Requirement 5 is read here as: one failure
exposes as little as possible, and an uncertain case is refused.

## Decisions

The owner answered the proposal's open questions on 2027-01-01.

| Question | Decision |
| -------- | -------- |
| Who can read voice chats? | Admins can read children's, not other adults'. Everyone is told |
| Web search in a local-only chat? | Yes, for recognised adults, and never once private or home data is in the chat |
| When does full-capability voice come? | After the inference server. Until then voice does only simple commands, through Home Assistant alone |
| Private network? | Keep Tailscale |
| How long are records kept? | Voice chats 30 days, the log 90 days, camera recordings 7 days |
| What can be installed? | The owner may move, so only devices that can be taken along, until that is settled |
| What is owned already? | Kasa plugs and a Google TV. New devices may be bought for the rest |
| Who else is around? | Occasional visitors, who are guests |
| When? | Much later. The roadmap's long-term horizon stands |
| One app or several? (2027-01-02) | One, local-llm's own. Home Assistant's app is at most a fallback for the car |

## Summary

- **Home Assistant** is the hub. It talks to the devices, runs automations, and answers simple
  commands that anyone may give, so the house works when the model does not.
- **This app** is the assistant. Voice is another way into its normal chat, not a second
  assistant inside Home Assistant.
- **Voice picks the account; it never approves a sensitive action.** That takes the person's
  phone.
- **The server enforces every rule** about people and data. A prompt, the model and the caller
  enforce none. The hub handles alone only what a guest may do.
- **Locks, alarms and garage doors are not connected** in any phase below.
- Full-capability voice waits for the inference server, and a model on it that calls tools
  reliably.

## What exists today

Read from the code on 2027-01-01. Nothing here was run against Home Assistant.

| Area | Today | Consequence |
| ---- | ----- | ----------- |
| House control | The backend has an MCP client (`utils/mcp/client.py`), with bearer-key and OAuth connections, and a connection can be granted to chosen users or groups (`has_connection_access`) | Typed chats may be able to control the house by configuration alone. Untested |
| Built-in tools for other callers | Web search, memory, the code interpreter and the rest are added only when the request carries a session id and the model entry allows them (`utils/middleware.py`, `use_builtin_tools`) | A plain API call gets few of a chat's tools |
| A caller's own `tools` | They replace the app's: tool resolution is skipped | Pointing a Home Assistant conversation integration at `/api/v1/chat/completions` does not meet requirement 2 |
| Chats without a browser | Automations run them, without the code interpreter; the benchmark harness runs the code interpreter too | There are patterns for a voice endpoint to follow |
| Tool approval | Off by default (`chat.tool_permissions.enable`). When on, the request names its own mode, and without one tools run unasked; automations and channels never ask (`_tool_approval_mode`) | It is a convenience, **not a security boundary** |
| Permissions | Cover features and workspace objects, per user and group | Nothing expresses "may unlock the front door" |
| Background work | Titles and similar tasks can use a separate task model, chosen in settings (`get_task_model_id`) | A chat on a local model could still send its text elsewhere |
| Model fallback | Off by default (`ENABLE_CUSTOM_MODEL_FALLBACK`); when on, a Workspace entry whose base model is missing runs on another | Must be impossible for local-only chats |
| Other people's chats | An admin can open them: `ENABLE_ADMIN_CHAT_ACCESS` stays on (owner decision 2026-12-30) | The setting is all or nothing. Opening children's voice chats but not other adults' needs a new rule |
| A person's own chats | A chat can search and read the same person's other chats, memories and notes, and create automations | A cloud chat could pull in what a local chat holds |
| Phone alerts | Web push exists, encrypted to the device (`utils/web_push.py`) | Can carry "approval needed" |
| Recordings | `/audio/transcriptions` keeps a recording only for the request | The voice service must do the same |
| Network | The backend listens on `127.0.0.1` and phones reach it over Tailscale Serve ([guide](../guides/phone.md)). Opening it to the LAN would mean plain HTTP | Stay on loopback. The hub needs a path of its own (below) |
| Local speed | Each serving profile has one slot; both models think first; `ling3` seldom calls tools in the app | One person at a time, and slowly |

## Design

```mermaid
flowchart LR
    sat["Voice satellite"] -->|audio| ha["Home Assistant"]
    ha -->|audio| speech["Speech service: text + speaker"]
    speech --> ha
    ha -->|what a guest may do| dev["Devices"]
    ha -->|anything else| voice["App: voice endpoint"]
    voice --> policy["Policy check"]
    policy --> chat["Normal chat, as that account"]
    chat -->|tool call| policy
    policy -->|allowed| ha
    policy -->|sensitive| phone["Approval on the person's phone"]
    phone --> policy
```

### The hub

Home Assistant runs on its own always-on machine, not on the laptop or the inference server. Its
[MCP server](https://www.home-assistant.io/integrations/mcp_server/) offers a "Device control"
address, `/api/mcp/assist`, that reaches only the devices exposed to voice assistants. The app
uses that one. The main address can reach everything, logs and scripts included. Choosing an
address does not limit a credential, so the app signs in as a **non-admin** Home Assistant user.
Whether that user could still control unexposed devices through Home Assistant's other APIs is
unverified, and phase 1 checks it.

**Simple commands skip the app**, so the hub may answer by itself only what a guest may do. Its
own sentence matching is exposed to those devices alone, with the guest limits set in the hub.
Anything that depends on who is asking goes through the app.

**The hub reaches the app** through a separate listener that serves the voice endpoint and nothing
else, over the private network, with access controls that let the hub reach only that. Its
credential works on that endpoint alone. Tailscale Serve as it is set up now would show the hub
the whole app.

### The voice endpoint

A new backend route takes the text, the satellite, the likely speaker and a confidence score. It
runs a normal saved chat through the same pipeline as the browser, with the tools the account may
use, and returns a short text to speak. The full answer stays in the person's chats. A small
custom Home Assistant integration calls it.

| A chat does this | By voice |
| ---------------- | -------- |
| Long answers, code, tables | A short spoken summary; the whole answer is in the chat |
| Slow tools | "I'm working on it", then an announcement that names no private detail |
| `ask_user` questions | Asked aloud, or on the phone when the answer is private |
| Approvals | On the phone only |

### Who is speaking

Home Assistant is not known to identify speakers, so a local speech service does it: speech to
text and a speaker embedding from the same audio. One candidate is SpeechBrain's
[ECAPA-TDNN](https://huggingface.co/speechbrain/spkrec-ecapa-voxceleb) (Apache-2.0), whose model
card reports a 0.80% equal error rate on VoxCeleb1. That figure says little about short commands
across a noisy room, or about children, so the cutoff comes from tests in the real rooms.

- Every request is identified afresh. A match never carries over to the next one.
- Below the cutoff, the request runs as **guest**. Between an adult and a child, it runs as the
  child. Guest limits are never looser than a child's, so an unrecognised child gains nothing.
- Guest is an account of its own, with no memory, notes, calendar or sign-in. An admin can read
  its chats.
- The identity is set by the server and is not part of the prompt, so "I'm Dad" changes nothing.
- No admin account is ever used by voice. An admin has a separate everyday account.
- The speaker claim comes from the hub, so a compromised hub could forge it. This is why it can
  never unlock more than the personal level below. People who do not want even that exposed turn
  the personal level off for voice.

### The car, the watch and widgets

Not built, and dependent on the iPhone app. They use the same voice endpoint and policy check as a
home speaker, with one difference: **the signed-in phone says whose account it is**, so no voice
needs recognising. That makes the phone the weak point, so these limits are proposed:

- They act as that account, at no more than the personal level and web search. Anything
  sensitive still needs an approval with a passkey on the phone, which is not asked for while
  driving: the request waits or lapses.
- An unlocked phone in someone else's hands could ask as its owner. Signing the device out, or
  revoking its session, ends it.
- These chats are local only, like any voice chat. Turning speech into text happens on the phone
  itself or at home, never at a cloud service.
- In the car, answers are short and spoken, and what should be read stays in the chat.
- Away from home the phone reaches the server over Tailscale. Whether that holds up in a moving car
  is untested. With no connection, nothing is done and the person is told.
- Widgets show on a locked phone, so they hold no chat text or home state unless the person turns
  that on.

### Arriving and leaving

The phone watches a few places the person chose, and tells the server "arrived" or "left" with the
place's name. Coordinates stay on the phone.

- It is off until each person turns it on for their own phone, and a child's needs a parent.
- It is home data: it goes to no cloud model, and is deleted after 30 days with voice chats.
- Others in the household do not see it, admins included, except where a shared automation shows it
  by what it does. People are told that.
- **An arrival proves little**, since a phone's position can be faked and a phone can be lent. It may
  set off open and comfort actions only, and never anything sensitive.
- iOS decides when a place is noticed, so it can be late or missed. Nothing safety-related depends
  on it.

### What each account may do

The levels are fixed in the backend, one per action. An action without a level is refused, so
every tool of a normal chat needs one before voice is built. The table applies to voice and to
any chat with house tools, and equally to a Home page, a widget, the watch and the car: the server
checks the account's level whichever way a request arrives. Limits by room, hour and range are set per account.

| Level | Examples | Adult | Child | Guest |
| ----- | -------- | ----- | ----- | ----- |
| Open | lights, TV, timers, the time | yes | yes, within limits | yes, within the strictest limits |
| Comfort | thermostat | confident match | confident match, within a set range | no |
| Working | answering, calculations, code in the sandbox, making images | yes | answering and calculations | answering only |
| Personal | own calendar, notes, memory, files, knowledge, past chats | confident match | confident match | no |
| Outside | web search, fetching a page | confident match | no | no |
| Cameras | a live view | in the app, signed in; never by voice | no | no |
| Sensitive | deleting, sending, creating automations | phone approval | no | no |
| Not connected | locks, alarm, garage door | no | no | no |

A child's account also has its own model entry. Its prompt helps, but the limits are the server's,
because a prompt is not protection.

### Approval on the phone

- The server holds the exact action and its arguments; changing either voids the approval.
- It is confirmed in the app on a signed-in phone with a passkey, which uses the phone's
  fingerprint, face or PIN. Passkeys would be new to the app.
- It works once and expires within about a minute. No answer is a refusal.
- The alert says only "approval needed". The details are shown in the app.

### Keeping data local

A chat that starts by voice, or is given house tools, is **local only**:

- **The mark comes first.** House tools are offered only to a chat already marked, before its first
  request. Marking on first use would be too late: a cloud model would have read the question and
  the list of devices by then. An existing cloud chat cannot be converted.
- **The mark is permanent and spreads.** Whatever a marked chat creates carries it: sub-agents,
  automations, notes, memories, files and branches of the chat.
- **Unmarked chats cannot see marked data**, in chat search, memory, notes, knowledge or files.
- **One check where requests leave the app** refuses, for a marked chat, any model connection not
  on an admin-set list of local addresses. It covers titles, compaction, embeddings, reranking and
  speech as well as the reply.
- **No fallback.** If no local model answers, the person is told so.

### Who can read what, and for how long

| Record | Who can read it in the app | Deleted after |
| ------ | -------------------------- | ------------- |
| An adult's voice chats | that adult | 30 days |
| A child's voice chats | the child and admins | 30 days |
| A guest's voice chats | admins | 30 days |
| The log of sensitive requests | admins | 90 days |
| Camera recordings | adults, signed in | 7 days |
| Raw voice audio | nobody | once transcribed |

Deletion is automatic and covers backups on the same schedule. Notes and memories a chat saved stay
until their owner deletes them. These rules hold inside the app: whoever administers the server
can still reach its database and disks, and people are told that too.

## External services

| Service | What it would learn | Proposal |
| ------- | ------------------- | -------- |
| OpenRouter and other cloud models | prompts, device states, tool results | never for local-only chats |
| Cloud speech | recordings of the home | never |
| Web search (SearXNG) | the engines it asks see the query and the home's IP address | adults only, and never once private or home data is in the chat |
| Tailscale | accounts, device names, connection details; not content | kept (owner decision); already in use for phones. Its free plan allows six users, exactly the limit here |
| Apple and Google push | which device, when, and the app's address; the text is encrypted | acceptable, with the fixed text above |
| Device makers' clouds | usage, possibly video | choose devices that work locally; no cloud cameras |
| Home Assistant's own cloud | remote connections | not used |
| Update servers | the home's IP address and versions | needed for security updates |

Web search in a local-only chat is the one deliberate way out, allowed by the owner on those
terms.

## Threats

| Threat | Protection | What remains |
| ------ | ---------- | ------------ |
| **Instructions hidden in content.** Researchers [hijacked Gemini through calendar invites](https://arxiv.org/html/2508.12175v1) and operated home devices | Once a chat holds outside content (web, files, mail, invites), house control and anything that sends data out is blocked for the rest of that chat, and for any chat that reads something saved from it. An adult can allow one exact action from their phone | A misleading answer |
| **Private data carried out** in a search or a fetched address | Once private or home data is in the chat, outside tools are off for the rest of it, with no approval that turns them on | What was sent before |
| **A recorded or cloned voice** | Voice never approves a sensitive action or shows a camera | Comfort, personal data and web search as that person; each can turn these off for voice |
| **The wrong person recognised** | Restrictive defaults and a tested cutoff | Some mistakes |
| **TV or a voice through a window** | Usually unrecognised, so a guest: open actions within the strictest limits | A nuisance. A recording of an enrolled person is the row above |
| **A compromised hub.** Home Assistant [fixed critical flaws in 2026.12.2](https://www.home-assistant.io/blog/2026/12/11/critical-security-update-in-home-assistant-2026-12-2/) disclosed on 2026-12-10 | Prompt updates, no internet exposure, a credential for the voice endpoint only | A great deal: every connected device, everything said to a satellite and every spoken answer, and, by forging the speaker, anyone's personal level and web search. This is the strongest reason to turn the personal level off |
| **A compromised camera or bulb** | Its own network, with no internet access and no way to reach the app | That device |
| **A malicious add-on or model file** | Few add-ons, pinned versions, checksums | Supply-chain attacks cannot be ruled out |
| **A stolen phone** | Passkey per approval, sessions that can be revoked | What is open on an unlocked phone, and asking the assistant as its owner |
| **A faked or lent phone's position** | Arrivals set off open and comfort actions only | Lights or heating at the wrong time |
| **A stolen hub or server** | Encrypted disks and backups | A machine taken while running |
| **Misuse within the household**, such as watching or listening to others | Visible rules on who sees what, and a log | Largely a matter of trust |
| **The model misunderstands** | Limits on ranges and rates, everything reversible | Small mistakes |

### Rules that do not bend

1. Voice, home and camera data never goes to a cloud model.
2. Recordings are deleted as soon as they are transcribed, and audio leaves a satellite only after
   its wake word.
3. Voiceprints are encrypted, stay on the home's own machines, are made only with consent (a
   parent's, for a child), and are deleted on request. Nobody needs one to use the open level.
4. If identity, policy, approval or logging fails, the action is refused.
5. Nothing is reachable from the internet, and no router port is opened.
6. Every sensitive request is logged with its speaker, score and outcome, without audio.
7. Wall switches, the thermostat and keys always work without any of this.
8. No cameras or always-listening devices in bedrooms or bathrooms without the agreement of the
   person whose room it is.
9. Visitors are told about microphones and cameras by a notice where they enter, and every
   satellite can be muted by hand. Recording laws differ by place, are not covered here, and are
   checked before the first camera or satellite is installed.

## Hardware

Only the sourced rows were checked. This is for much later, so models and prices are chosen again
before buying, and nothing is bought before phase 1 ends. Since the owner may move, nothing is
wired into the building until that is settled.

| Part | Candidate | Note |
| ---- | --------- | ---- |
| Hub | an Intel N100-class mini PC, or Home Assistant Green | the mini PC leaves room for speech |
| Satellite | [Voice Preview Edition](https://www.home-assistant.io/voice-pe/) | $69 list price; open firmware |
| Lights | Zigbee bulbs and plugs, and a USB Zigbee stick | no cloud, and they move with the owner; wall switches wait |
| Plugs | the owner's Kasa plugs | expected to work locally over Wi-Fi; to be confirmed for the exact models with their internet access blocked, and replaced if they need the cloud |
| TV | the owner's Google TV | controllable from the hub, but it reports to Google whatever this design does, and its remote has a microphone of its own. It stays off the app's network |
| Thermostat | one with local Zigbee, Z-Wave or Matter control | waits for a settled home; check the wiring first |
| Cameras | wired, RTSP, H.264 | no cloud account; cabling waits for a settled home |
| Recorder | Frigate, on [hardware it recommends](https://docs.frigate.video/frigate/hardware) | Hailo or Intel OpenVINO; Coral is no longer recommended for most new installs |
| Network | a router and switch with VLANs | separates devices from the app |
| Model | the [inference server](proposed-inference-server.md) | should serve at least two requests at once |

## Phases

Each ends with a decision by the owner to go on. An approved phase becomes a plan in `docs/plans/`
first.

| Phase | Work | Done when |
| ----- | ---- | --------- |
| 0. Safety first | The roadmap's precondition: test agents run as their own Linux user, without `infra/.env` or Docker (phase 3 of [the agent account plan](../plans/agent-account.md)). Then the local-only mark, action levels, blocking after outside content, and the log | Tests show that no request of a marked chat reaches an address off the list, background tasks included; that an unmarked chat cannot read marked data; and that what a marked chat creates is marked |
| 1. Trial, no purchases | Home Assistant in Docker with virtual devices, connected over MCP to typed chats on a local model, and a first Home page in `apps/web` | A typed chat and the Home page control a virtual light, and a page with hidden instructions cannot, in the same turn or a later one |
| 2. First devices | The hub, the separate network, a few lights, the Kasa plugs | It works with the internet unplugged |
| 3. Accounts | Roles, child accounts, phone approval | Each cell of the table that exists by then has a test; later phases add theirs |
| 4. Simple voice | One satellite, with Home Assistant's own commands and local speech. Everyone is a guest and the app is not involved | Open commands work; nothing else is reachable |
| 5. Full voice, after the inference server | The endpoint and integration, then the speech service and enrolment | The model calls tools reliably in a test of its own, and the tests below meet limits the owner sets |
| 6. Thermostat, TV, cameras | One at a time, each with its own review | The owner accepts each |
| 7. Car, watch, widgets, arrivals | Native parts of the iPhone app, which has its own plan; arrivals need phase 3, and voice in the car needs phase 5 | Tested on the owner's phone and in the car; a lent phone can do nothing sensitive |

Connecting a lock, an alarm or a garage door is outside this proposal. It would need a proposal
and a security review of its own.

### Testing speaker recognition

Recorded on the real satellite, in the real rooms, with consent: every enrolled person, visitors,
people who sound alike, TV noise, distance, a played-back recording and a cloned voice. Two rates
are reported for each person: how often someone else is taken for them, and how often they are
turned away. Children are measured separately and enrolled again every 6 to 12 months, as their
voices change.
