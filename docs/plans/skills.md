# Skills: `/` in the chat box, folder skills, upload, and model-called skills

> **Status: built, all four phases (`/` offers skills, prompts in the
> `+` menu; folder skills and upload; models load skills on their own;
> skill files read-only in the sandbox).** The owner settled every decision below on
> 2026-12-13 and merged the plan as #1214; none is open. Four phases, one pull request each, built in
> order with the owner present. The reference throughout is Claude Code's
> skills (a folder holding a `SKILL.md` with `name`/`description`
> frontmatter, plus scripts and references), used where it fits this app.

## What the owner asked for

On 2026-12-13 the owner asked for four changes to skills:

1. **`/` in the chat box opens skills, not prompts.** Today the placeholder
   reads "Type / for prompts".
2. **A skill can be a folder**: a `SKILL.md` plus other files (scripts,
   references), so more complicated skills work.
3. **Skills can be uploaded** (a folder or a zip) instead of each one being
   made by hand.
4. **Models see the available skills and call one on their own**, when the
   skill allows it.

## What exists today

| Part | Where | Today |
|---|---|---|
| The `/` menu | `apps/web/src/routes/chat/ChatInput.tsx` (`commandAt`, `replaceCommand`, `fillPromptVariables`) | `/` lists the user's prompts (`getPrompts`); picking one replaces the command with the prompt's text, its `{{variables}}` filled. `#` is files and knowledge, `@` a model. The Svelte original also offered skills (`d863707:apps/openwebui/src/lib/components/chat/MessageInput/Commands/Skills.svelte`, on `$` and under `/`); the React port dropped them. |
| "Type / …" text | `ChatInput.tsx` (placeholders), `routes/workspace/prompts/PromptsPage.tsx`, `PromptCreateDialog.tsx`, `PromptEditView.tsx`, `routes/ui/components.tsx` | All tell the user prompts are on `/`. |
| The skill row | `models/skills.py` (`skill` table: `id`, `name` unique, `description`, `content` text, `meta.tags`, `is_active`), migration `a1b2c3d4e5f6` | A skill is one Markdown text. Its id is a slug (`[a-z0-9_-]+`, checked in `routers/skills.py` create). |
| Workspace > Skills | `routes/workspace/skills/` (`SkillsPage`, `SkillEditor`, `skillTypes.ts`), `lib/utils/skills.ts` (`parseFrontmatter`) | Made by hand, or imported from a `.json` export or a single `.md` (the frontend's own `parseFrontmatter` splits lines on `:`, so a multi-line or quoted YAML value reads wrongly). Export is JSON. |
| Skills in a chat | `utils/middleware.py` `_apply_skills`, `extract_skill_ids_from_messages`, `strip_skill_mentions` | The skills offered are the request's `skill_ids` (the frontend never sends any), the model entry's `meta.skillIds`, and skills mentioned in **any** message by a `<$id\|label>` or `</id\|label>` tag (nothing in the React app writes those). A mentioned skill goes in whole; the rest are listed in `<available_skills>` for `view_skill`. Without builtin tools every listed skill goes in whole. |
| `view_skill` | `tools/builtin.py`, offered by `utils/tools.py` `_skill_tools` when `__skill_ids__` is non-empty | Returns a skill's name and content. It loads **any** skill the user can read, not only the ones offered. |
| Sub-agents | `utils/subagents.py` | Carry the parent's `skill_ids` into their runs. |
| The sandbox | `sandbox/uploads.py`, `sandbox/backend.py` `put_uploads`, docs/guides/sandbox.md "Uploads" | Before every `bash` and `view` call, the chat's attached files are copied into `DATA_DIR/sandbox/uploads/<key>`, bind-mounted read-only at `/workspace/uploads`. A copy is skipped when the set is unchanged (per sandbox, by name, id, size and hash) and redone after a start. |

## The design

### `/` offers skills; prompts move to the `+` menu (Phase 1)

- **The `/` menu** lists the skills the user can read that are enabled and
  not marked `user-invocable: false` (Phase 2 parses that key; until then
  every enabled skill is listed). Each row shows `/<id>`, the name and the
  description's first line. Matching is on id, name and description, as
  prompts matched today. With none, the row says "No skills yet. Create
  one in Workspace > Skills", linked (STA-2), as prompts do now. The list
  is read from `GET /api/v1/skills/` once per menu opening and cached like
  `prompts-all` is today.
- **Picking a skill** removes the typed `/query` and adds the skill as a
  chip in the composer's attachment row (with an × to take it off), not as
  text in the message. On send, the message's text is prefixed with one
  `</id|Name>` tag per chip. The backend already reads that tag.
- **That message only** (owner decision). `extract_skill_ids_from_messages`
  changes to read tags from the **last user message only**. A skill
  mentioned there goes to the model whole for that turn, as today. In later
  turns it is only listed like any other skill (Phase 3). Today a tag in any
  earlier message would load the skill whole on every later turn.
- **The user's message shows the chip.** The message renderer turns each
  `</id|Name>` tag at the start of a user message into a small label with
  the skill's name. The raw tag never shows. Editing the message keeps the
  tags out of the text box and puts them back in front on save. The label
  is not a link (decided while building, 2026-12-14): the skill may since
  have been deleted or unshared, and the label records what was used.
- **Prompts leave the chat box's keys** (owner decision). The composer's `+`
  menu (`InputMenus.tsx`) gets an **Insert prompt** item that opens a
  searchable list of the user's prompts. Picking one inserts its text at
  the cursor, with `{{variables}}` filled exactly as `/` does today: the
  same `fillPromptVariables` and `InputVariablesDialog`. A user without
  prompts sees "No saved prompts yet" linked to Workspace > Prompts.
- **Words.** The placeholder becomes "Message. Type / for skills, # for
  files, @ for a model" (short: "Message. / skills, # files, @ model"). The
  prompt pages' help text and `/ui`'s example change from "type / in a chat"
  to "insert it from the + menu in a chat".

### A skill is a folder (Phase 2)

- **Storage.** `SKILL.md` stays in `skill.content`, so everything that reads
  a skill today keeps working. The other files go in a new table,
  `skill_file`: `skill_id` (foreign key, cascade delete), `path` (relative,
  `/`-separated), `size`, `sha256`, `data` (bytea), and `updated_at`, with
  primary key `(skill_id, path)`. Postgres holds everything, so a skill
  survives with the database and the owner's backups. At 50 MiB a skill at
  most, bytea is adequate. This is a new Alembic revision (`new-migration`);
  nothing applied is edited.
- **Frontmatter is parsed on the server**, with PyYAML (already a
  dependency, `safe_load`), whenever `content` is written (create, update,
  upload). It honours `name`, `description`, `disable-model-invocation`
  (bool, default false) and `user-invocable` (bool, default true). The two
  flags are stored in `meta` (`meta.disable_model_invocation`,
  `meta.user_invocable`). Other keys are kept in the text and ignored.
  Malformed YAML is a 400 naming the line. A blank name or description in
  the form is filled from the frontmatter, as the editor does now. The
  frontend's `parseFrontmatter` stays only for the editor's live fill.
- **Path rules**, checked on every write: relative; no `..` component; no
  absolute or drive paths; no control characters; at most 255 bytes a
  component and 1024 a path; not `SKILL.md` itself (that is `content`); and
  no two paths equal after Unicode NFC. A name a sandbox could not hold is
  refused, not renamed.
- **Limits** (owner decision): at most 500 files, 10 MiB a file and 50 MiB
  a skill uncompressed, `SKILL.md` included. A zip is read entry by entry
  with its declared sizes checked *and* the bytes actually read counted, so
  a zip bomb stops at the cap.
- **The editor** gains a **Files** section under the instructions: the tree
  of the skill's files with sizes, **Add files** (a file picker),
  **Download** per file, **Delete** per file (confirmed), and a read-only
  view of a text file. Editing a non-`SKILL.md` file in place is not in
  scope; re-upload it.
- **Routes** (all under `/api/v1/skills`, same access checks as update):
  `GET /id/{id}/files` (the list), `GET /id/{id}/files/{path}` (the bytes),
  `POST /id/{id}/files` (multipart: add or replace files),
  `DELETE /id/{id}/files/{path}`, and `GET /id/{id}/download` (the skill as
  a zip: `<id>/SKILL.md` and its files).

### Uploading skills (Phase 2)

- **Workspace > Skills** gets **Upload skill** beside Import JSON, behind the
  same `skills_import` permission. It takes a `.zip`, a folder (a folder
  picker; the browser sends each file with its relative path), or a single
  `SKILL.md` or `.md`.
- **What counts as one skill.** The folder or zip must hold a `SKILL.md` at
  its root, or in exactly one top-level folder (the usual shape of a zipped
  skill folder). A zip that holds several skill folders, each with its own
  `SKILL.md`, imports each one; the dialog lists them before anything is
  written. Files outside any skill folder are refused, by name, except
  what an operating system adds (`__MACOSX/`, `.DS_Store`, `Thumbs.db`,
  `desktop.ini`), which is ignored (decided while building, 2026-12-14).
  A whole upload is held to one skill's limits, so a set of skills larger
  than 50 MiB is uploaded in parts.
- **The id** is the frontmatter `name` made into a slug, else the folder's
  name, else the file's. The **name** is the frontmatter `name`, made
  readable as today (`formatSkillName`).
- **Collisions** (owner decision): when an id already exists, the dialog
  names it and offers **Replace** or **Cancel** for that skill. Replace
  swaps `SKILL.md` and the whole file set in one transaction, keeping the
  id, its sharing and its on/off state. Only someone with write access to
  the existing skill sees Replace; anyone else sees why not. A name that
  clashes with a *different* id is refused, since names are unique.
- **One route**, `POST /api/v1/skills/upload` (multipart). Without
  `replace` it validates everything and returns the skills it would create
  and the clashes, writing nothing (the dialog's preview). With
  `confirm=true` and the ids to replace, it writes them. An uploaded skill
  is private (grants are never read from an upload, as JSON import drops
  them).
- **JSON export and import keep working** for `SKILL.md`-only skills. A JSON
  export of a skill with files says how many files were left out, and
  points to **Download as zip**.

### Models call skills on their own (Phase 3)

- **What is offered** (owner decision): every enabled skill the user can
  read whose `SKILL.md` does not set `disable-model-invocation: true`, plus
  the model entry's skills and the skill chips of the latest message (those
  two even if they set the flag: the entry's author or the user chose
  them). The manifest stays `<available_skills>` with each skill's id, name
  and description. It is built in `_apply_skills` from one skills query
  (`Skills.get_skills(user_id=...)`, the access-filtered list the `/` menu
  reads), so the chat path gains no `Chats.*` call.
- **Without builtin tools** (legacy function calling, or a model with
  builtin tools off) the model cannot call `view_skill`, so today's
  behaviour narrows: only the entry's skills and the latest message's chips
  go in whole, as now. The wider set is never pasted in whole, which would
  fill the context window.
- **`view_skill` loads only what was offered.** It refuses an id not in
  `__skill_ids__` ("not available in this chat"), so leaving a skill out of
  the manifest actually stops a model from loading it. Its access check
  stays.
- **`view_skill(id, path?)`** (owner decision: a read tool as well as the
  mount). Without `path` it returns the name, the `SKILL.md` text and the
  list of the skill's files (path and size). If the code interpreter is on,
  it also says where they are in the sandbox (`/workspace/skills/<id>/`).
  With `path` it returns that file's text, at most 256 KiB of it, marked
  as cut when longer. A file that is not UTF-8 text returns its size and a
  note that it can be reached only through the sandbox.
- **Sub-agents** get the same manifest and the same `view_skill` limits from
  the `skill_ids` they already carry, which now hold the wider set.
- **The system prompt.** The manifest gains one line telling the model to
  load a skill with `view_skill` when its description fits the task,
  before starting, and to read referenced files with `path`. The copy in
  `benchmarks/data/prompts/assistant.txt` is the deployed system prompt,
  not this manifest, so it does not change.

### Skill files in the sandbox (Phase 4)

- **`/workspace/skills/<id>/`** holds each offered skill: `SKILL.md` and
  its files, read-only, filled like `/workspace/uploads`. `sandbox/skills.py`
  mirrors `sandbox/uploads.py`. Before every `bash` and `view` call, under
  the sandbox's lock, the backend's new `put_skills` makes
  `DATA_DIR/sandbox/skills/<key>` hold exactly the offered skills. It is
  bind-mounted read-only at `/workspace/skills` (a second mount beside
  uploads). Scripts run from there with `bash` (`python
  /workspace/skills/<id>/scripts/x.py`); they can write only to the rest of
  `/workspace`.
- **The copy is skipped when nothing changed**: a record per sandbox of
  each skill's id and `updated_at` and each file's sha256. It is dropped
  when the sandbox stops, like the uploads record. Skills are copied in a
  fixed order: the latest message's chips, then the entry's skills, then
  the rest by name. They stop at 200 MiB together (the uploads total). A
  skill left out gets a note in the `bash` result's stderr, and
  `view_skill` says it is not in the sandbox.
- **Sub-agents** share the parent's sandbox (`_share_parent_sandbox`), so
  they see the same `/workspace/skills`.
- **A model without the code interpreter** still reads files through
  `view_skill(id, path)`; nothing is mounted for it.

## Decisions

All settled by the owner on 2026-12-13.

| # | Question | Answer |
|---|---|---|
| D1 | Where prompts go once `/` means skills | Out of the chat box's keys: inserted from the composer's `+` menu; they stay in Workspace > Prompts. |
| D2 | How a model reaches a skill's other files | Both: a read-only `/workspace/skills/<id>/` mount in the sandbox (scripts can run), and `view_skill` reading a file by path. |
| D3 | Which skills a model sees and may load | Every enabled skill the user can read, unless its `SKILL.md` sets `disable-model-invocation: true`; the entry's skills still apply; `view_skill` refuses what was not offered. |
| D4 | Upload formats and limits | `.zip`, a folder, or a single `.md`; 500 files, 10 MiB a file, 50 MiB a skill uncompressed; `..`, absolute paths and symlinks refused. |
| D5 | An uploaded id that already exists | The dialog asks: Replace (keeps id, sharing and on/off; writers only) or Cancel. |
| D6 | What picking a skill from `/` does | That message only: a chip; the skill goes in whole for that turn; later turns list it like the rest; `user-invocable: false` hides it from `/`. |
| D7 | Present or unattended | Present: one PR per phase; stop only for an unsettled choice or a PR-gate finding. |
| D8 | PR-gate pre-approval | Re-recording a chat golden or recorded fixture (e.g. `tests/fixtures/function_chat_completion.json`) whose content changes because the skills manifest or the tool list changed, in the phase that changes it, listed under `## Gate changes` with its reasoning. Any other finding stops the PR for the owner. |

Decided from the code and the rules, not asked:

- Folder files live in Postgres (`skill_file`), not under `DATA_DIR`, so a
  skill is one database object and the sandbox copy reads it like uploads
  read file storage.
- Frontmatter is parsed on the server with PyYAML `safe_load`.
- A mention tag counts only in the latest user message (D6 needs it).
- Without builtin tools the wide manifest is never pasted in whole.
- The `skill_file` table cascades on skill delete. The user purge
  (`utils/user_purge.py`) reassigns a purged user's skills rather than
  deleting them, and files follow their `skill_id`, so it needs no change;
  a test confirms the files survive a reassignment.

## Phases

Each phase is one PR off an updated `main`, with `make check` green, the
`reviewer` pass, `make pr-gate`, and docs in the same change.

### Phase 1: `/` offers skills; prompts move to the `+` menu

- `ChatInput.tsx`: the `/` source becomes skills; skill chips in the
  attachment row; tags prefixed on send; placeholders.
- `InputMenus.tsx`: **Insert prompt**, reusing the variables dialog.
- The user message renderer: tag to chip.
- `middleware.py`: `extract_skill_ids_from_messages` reads the latest user
  message only.
- Words on the prompt pages and `/ui`.
- Tests: Vitest for the `/` list, the chip and the send payload, Insert
  prompt with variables, and the message chip; a Playwright flow for `/`
  to a skill and to send (mocked backend); pytest for mention scope (an
  old tag no longer loads a skill whole).
- Docs: README "Pages and URLs" if anything there names `/`;
  docs/guides/features.md (composer, skills); `docs/decisions.md`;
  roadmap timeline.
- UI standard: dark first; screenshots 16:9 and 9:16.
- Real check (crosses the seam): agent account, a skill picked with `/`,
  the request carries the tag, the reply follows the skill, and the next
  turn does not reload it.

### Phase 2: folder skills and upload

- Migration: `skill_file`; `SkillFiles` model; frontmatter parsing on
  write; the routes above; the upload route with preview and confirm;
  the zip download.
- Frontend: the editor's Files section; **Upload skill** with its preview
  and collision dialog; JSON export's note.
- Tests: pytest for path rules, every limit (count, file, total,
  zip-bomb by actual bytes), symlink and `..` entries, several skills in
  one zip, Replace keeping grants and state, a non-writer refused, and
  frontmatter flags; Vitest for the dialog and Files section; a
  Playwright upload flow.
- Docs: features.md; MAP.md if a major file is added; decisions;
  timeline; a skills section in a guide (`docs/guides/features.md` or a
  new `docs/guides/skills.md`, listed in AGENTS.md's table).
- Real check: upload a zipped folder skill as the agent account, see its
  files, download it back, and replace it.

### Phase 3: models call skills on their own

- `_apply_skills`: the wide manifest, the narrowing without builtin
  tools, the manifest's instruction line.
- `view_skill`: offered-only, `path`, file list, sandbox hint.
- Sub-agents carry the wider set.
- Tests: pytest for what is offered (opt-out flag, entry skills even if
  opted out, access), `view_skill` refusing an un-offered id, path
  reading (text, cut, binary), sub-agent inheritance; re-record a golden
  if the manifest changes it (D8).
- Docs: docs/guides/assistant-tools.md (`view_skill`); features.md;
  decisions; timeline.
- Real check: with `qwen/qwen3.8-flash` and no chip, a task whose wording
  matches one skill's description; the model calls `view_skill` and
  follows it, and reads one of its files by path.

### Phase 4: skill files in the sandbox

- `sandbox/skills.py`, `put_skills` in `backend.py` (Kata and Fake), the
  second read-only mount, the per-sandbox record, the stderr note.
- Tests: `tests/test_sandbox_skills.py` against the FakeBackend (copy,
  skip when unchanged, recopy after stop, the 200 MiB cap and order, an
  un-offered skill absent); a Kata acceptance test,
  `tests/test_sandbox_skills_kata.py`, under `LLLM_TEST_KATA=1` like
  `test_sandbox_uploads_kata.py` (read-only as UID 1000, a script runs,
  writes to the rest of `/workspace` work).
- Docs: docs/guides/sandbox.md (a "Skills" section beside "Uploads");
  decisions; timeline.
- Real check: the agent account, a skill with a script, the model runs
  `/workspace/skills/<id>/scripts/...` with `bash`, and the output is
  right. Run the Kata test on the host.

## Risks

| Risk | Handling |
|---|---|
| Every skill in the manifest makes each request longer | The manifest is id, name and description only; descriptions are cut to their first 300 characters in the manifest. Many skills cost tokens; the owner sees it in the context meter. |
| A wide `skill_ids` changes recorded fixtures | Pre-approved (D8), and only in Phase 3. |
| A zip bomb or a path escape | Counted bytes, not declared sizes; path rules on every write, not only upload; the sandbox mount is read-only and outside the workspace volume. |
| A model running an uploaded skill's script | It runs only in the Kata sandbox, as UID 1000, with the network rules the sandbox already has; the files are read-only there. A skill is the user's own or shared with them. |
| Large bytea rows slow skill listing | List and search routes never select `skill_file.data`; only the file routes, download and the sandbox copy read it. |
| Old chats with tags in earlier messages | They no longer reload the skill every turn (D6), which is the intended change; the chip still renders. |

## Docs that move with it

`docs/decisions.md` (an entry per phase), `docs/roadmap-timeline.mmd`
and ROADMAP.md's copy, docs/guides/features.md, docs/guides/assistant-tools.md
(Phase 3), docs/guides/sandbox.md (Phase 4), MAP.md for new major files,
README "Pages and URLs" only if a URL or its query changes, and this plan's
status line after each phase.
