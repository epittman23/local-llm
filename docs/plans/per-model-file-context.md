# Plan: per-model file context

> **Status: complete.** Phases 1, 2 and 3 are built (retrieval placement,
> upload mode and the fall-back to retrieval, per model), and `ling3` was
> set on the owner's install on 2026-12-24. Written 2026-12-10 from the owner's answers of the
> same day (see "Decisions").

## What the owner asked for

Two settings that today apply to every model at once should be chosen per
model, in the model's entry under Workspace > Models (2026-12-10):

1. **Where the retrieved text goes:** the system message or the user
   message.
2. **The default upload mode:** focused retrieval or the entire document.
   When the entire document will not fit in the model's context window, the
   file falls back to retrieval instead of the request failing.

The reason is the record in
[experiments/ling3-files-and-tools/report.md](../../experiments/ling3-files-and-tools/report.md).
On one paper, `ling3` answered far better with the whole file in context
than through retrieval (turn 1 at 8.5 of 12 against 1.5 to 2.5), and in the
replayed app request it read its context more reliably with the retrieval
prompt in the system message. `qwen4` and the OpenRouter models answer well
as they are, and system placement costs them their prompt cache on
retrieval turns, so neither change can be global.

When this is done, the owner sets `ling3` to "Entire document" once, and
every file attached in a chat with `ling3` goes in whole, while `qwen4` in
the next chat still gets focused retrieval.

## What exists today

- **Placement** is one environment variable, `RAG_SYSTEM_CONTEXT`
  (`env.py:312`, default off: user message). It is read in two places in
  `utils/middleware.py`: `apply_source_context_to_messages` (the normal
  path) and `_add_source_context` (after tool calls). Neither is given the
  model.
- **Upload mode** is one account setting, Settings > Interface > "Default
  Upload Mode" (`defaultUploadContext` in the user's `ui` settings). The
  frontend applies it when a file is attached: `useAttachments.ts` writes
  `context: 'full'` into the file item, and the backend only sees the item.
  So the backend cannot tell an account default from an explicit choice,
  and a model switched after attaching keeps the old mode. Pasted long text
  and canvas files are attached with `context: 'full'` explicitly.
- **Full context in the backend:** `chat_completion_files_handler` skips
  query generation when every item is full (`all_full_context`), and
  `retrieval/utils.py`'s `_file_item` loads the file's whole text from the
  database for a full item, or its vector collection otherwise.
- **Every uploaded file is embedded** (`uploadFile(..., process: !image)`,
  `process` defaults true on the server), whatever its mode, so a full item
  can fall back to retrieval without re-processing.
- **No model knows its context window.** Model entries carry no such field,
  and `params.num_ctx` is an Ollama option sent to the server, not a
  description.
- **Model metadata** (`ModelMeta`) allows extra keys (`extra='allow'`), so
  new per-model settings need no migration.
- `DEFAULT_RAG_TEMPLATE` holds `{{CONTEXT}}` only, no `{{QUERY}}`. With the
  whole file in the system message, the system message stays the same from
  turn to turn and the prompt cache holds; with retrieval it changes with
  the chunks.

## Design

Three new keys in a model's `meta`, each unset by default, so every
existing entry behaves exactly as today:

| Key | Values | Unset means |
|---|---|---|
| `ragPlacement` | `system`, `user` | `RAG_SYSTEM_CONTEXT` decides, as today |
| `defaultUploadContext` | `full`, `focused` | the account's Default Upload Mode decides |
| `contextLength` | tokens, a positive integer | no fallback check |

### Placement

`apply_source_context_to_messages` and `_add_source_context` take the
model and call one helper, `rag_in_system_message(model)`, which returns
the model's `ragPlacement` when set and `RAG_SYSTEM_CONTEXT` otherwise. The
replay path after a tool call (`middleware.py` near the `#164` comment)
already keeps the system message, so it needs no change.

### Upload mode, resolved in the backend at send time

The mode is decided per request, for the model that request goes to,
which also makes a multi-model chat right (each model gets its own
request). In `chat_completion_files_handler`, before `all_full_context` is
computed, each file item gets its effective mode:

1. An explicit `context` already on the item wins: pasted long text, canvas
   files, and items from chats saved before this change.
2. Otherwise the model's `defaultUploadContext`, when set.
3. Otherwise the account's Default Upload Mode, read from the user's
   `settings.ui.defaultUploadContext` (`UserSettings.ui`).
4. Otherwise focused retrieval.

The frontend stops writing the account default into the item
(`useAttachments.ts`), so step 1 only ever sees explicit choices. Items in
chats saved before the change keep the `full` they were saved with; that is
the one place an account default still beats a model's setting, and only
for files already attached.

### Falling back to retrieval when a file will not fit

Only for a model with `contextLength`, and only for items that resolved to
full and have a file id (so they have a vector collection):

- **Count:** the file's stored text (the same `data.content` full mode
  would send) and the request's messages, with the configured tiktoken
  encoding (`rag.tiktoken_encoding_name`). That encoding only approximates
  the Qwen and Ling tokenizers, so counts are multiplied by 1.15.
- **Budget:** `contextLength` minus a reserve for the answer, the system
  prompt and the tool schemas: the model's `max_tokens` parameter when set,
  else a quarter of `contextLength`. A quarter of `ling3`'s 131072 is
  32768, which covers its ~10k tokens of tool schemas and a long thinking
  answer.
- **Order:** files are taken in the order they were attached; each that
  still fits stays full, each that does not falls back to retrieval.
- **Shown:** a status line in the reply for each file that fell back
  ("too large to send whole; using retrieval"), the same status mechanism
  query generation already uses.
- Query generation then runs as usual for the files that fell back, because
  `all_full_context` is computed after the fallback.

### The model editor

A new **Files** group in the editor's Capabilities section, shown only
while "File context" is on:

- **Attached files:** Account default / Focused retrieval / Entire document.
- **Context window:** a number field in tokens, empty by default, with the
  help text "Files sent whole fall back to retrieval when they would not
  fit. Leave empty if unknown."
- **Retrieved text goes in:** Server default / System message / User
  message.

It follows the interface standard (`ui-standard` skill: dark first, both
widths, keyboard, the words). Settings > Interface's "Default Upload Mode"
gains the help text "A model's own setting, under Workspace > Models,
takes precedence."

## Decisions

- **2026-12-10, placement is per model, not global.** Asked whether every
  model should get system-message placement, given that it costs the prompt
  cache on retrieval turns (about 3 s per turn measured on `ling3`, an
  estimated ~40 s on `qwen4`, and the cache discount on OpenRouter), the
  owner chose a per-model setting beside the upload mode. The default stays
  the user message (`RAG_SYSTEM_CONTEXT`).
- **2026-12-10, a model's upload mode beats the account default.** An
  explicit full-text attach (pasted long text) still stays full.
- **2026-12-10, a file too large for the context falls back to
  retrieval,** which needs the context-window field on the model entry.
- **2026-12-10, a recorded-fixture change is approved for Phase 1.**
  `tests/fixtures/chat_payload.json` records the arguments of each call
  `process_chat_payload` makes, and `apply_source_context_to_messages` now
  also receives the model; the owner approved the re-recorded fixture as
  the PR's one gate finding.
- **2026-12-10, after merge, `ling3`'s entry on the owner's install is set
  to "Entire document"** (with a context window of 131072), by the agent,
  through the owner's real stack (workflow skill, section F).
- **2026-12-10, Phase 2: the settings test lists the one setting the
  backend reads.** `interfaceSettingDefs.test.ts` checks every offered
  setting is read somewhere in the frontend; Default Upload Mode is now
  read by the backend at send time (`default_upload_context`, with its own
  tests), so the test names it in a `readByBackend` list.
- **2026-12-10, Phase 3: a character estimate where tiktoken cannot
  load.** tiktoken fetches its encoding on first use, so an install
  without it (offline) counts about three characters a token instead of
  failing the request. The status line is a new `file_sent_by_retrieval`
  action that carries its own description, so the chat shows it without a
  frontend change. The context window is checked only while its field is
  shown (file upload and file context on).
- **2026-12-10, Phase 3 review: when a file stays whole.** A file whose
  indexing failed or has not finished stays whole (falling back would send
  nothing), and nothing falls back while the admin's bypass or full
  context mode sends every file whole anyway. The reserve takes the chat's
  own `max_tokens` before the entry's. tiktoken loads in a thread with a
  10-second limit, caches under the data directory, and a failed load is
  retried on the next request.
- Decided from the code, not asked: resolution in the backend at send time
  (attach-time resolution goes stale on a model switch and cannot serve a
  multi-model chat); the token margin (1.15) and reserve (a quarter of the
  context); fallback order (attach order); the meta keys' names follow the
  existing camelCase meta keys (`builtinTools`, `skillIds`).

## Phases

Each phase is one pull request, stacked on the last, one open at a time.

### Phase 1: placement per model

- `rag_in_system_message(model)` and the two call sites; the model passed
  to `apply_source_context_to_messages`.
- The editor's "Retrieved text goes in" field (with the Files group).
- Tests: pytest for the helper and for both call sites with each value and
  unset (system vs user message, env fallback); Vitest for the editor
  logic (the key written, removed when "Server default").
- Docs: `docs/guides/assistant-tools.md` (retrieval), README's model setup.

### Phase 2: upload mode per model

- The resolution in `chat_completion_files_handler`; `useAttachments.ts`
  stops baking the account default in; the editor's "Attached files" field;
  the help text in Settings > Interface.
- Tests: pytest for the precedence (explicit item, model, account, none)
  and that `all_full_context` sees the resolved modes; Vitest that an
  attached file carries no `context` unless explicit, and for the editor
  field (the editor's tests are Vitest; built that way instead of the
  Playwright first planned, since Playwright mocks the backend and the seam
  is checked on the throwaway stack).
- Real-backend check (crosses the seam): `scripts/throwaway-stack`, a chat
  with a model set to Entire document while the account says Focused, and
  the reverse; confirm from the request what was sent.

### Phase 3: fallback to retrieval

- `contextLength` and the editor field; the count, budget, order and status
  line.
- Tests: pytest with a small `contextLength` (one file fits, a second does
  not; a model without `contextLength` never falls back; an item without a
  file id is left full); the status event emitted.
- Real-backend check: a model with a deliberately small context window and
  two attached files.

### After the merges

- Set `ling3` on the owner's install: Entire document, context window
  131072 (section F of the workflow skill). Done on 2026-12-24.
- Docs that move with it: a `docs/decisions.md` entry (per-model file
  context adopted; ling3 set to whole files) with its roadmap milestone,
  AGENTS.md's `ling3` row, and the experiment record's next steps pointed
  here.

## Risks

- **A whole file plus a long chat still overflows.** The check counts the
  messages too, but the reserve is an estimate; a request can still exceed
  the window by the tool schemas or the answer. The server's error is the
  same as today's in that case.
- **The tokenizer estimate is off for some file.** The 1.15 margin absorbs
  the usual difference; a file near the limit may fall back when it would
  have fit, which costs quality, not a failure.
- **An old chat's files stay full** against a model now set to focused.
  Accepted; re-attaching the file gives the model's mode.
- **Counting needs each full file's text** read from the database once more
  per request. `_file_item` reads it anyway; the count reuses one read per
  file where the code allows.

## Follow-up, not in this plan

Tuning the retrieval settings themselves (top-k, reranker, chunk size and
overlap, hybrid weight, relevance threshold) for answer quality, which the
owner asked for after this work (2026-12-10). It is an experiment, so it
lives in `experiments/<name>/` at the top of the repository, with its
`report.md`, `scripts/` and `output/` (the owner's layout for experiments,
2026-12-10).
