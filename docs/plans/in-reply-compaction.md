# Plan: compaction inside a long reply

> **Status: built 2026-12-11.** Written the same day from the owner's
> answers (see "Decisions"). One pull request, stacked on the step-saving
> fix (`fix/save-reply-steps`).

## What the owner asked for

On 2026-12-11 a chat on local `qwen4` delegated six foreground sub-agents,
one per reference PDF. Context compaction was on, yet one sub-agent's
request reached 65,482 of the 65,536 tokens llama-server holds, and its
`write_file` call broke off. The owner asked why the sub-agent did not
compact at the context limit, and chose that it should: once a reply's
steps near the window, the older steps are summarized, and the window is
read from llama-server itself.

When this is done, a sub-agent (or any reply with a long chain of tool
calls) on a model with a small window keeps working past the point where
its tool outputs alone would fill the window, and compaction triggers
below the served window on any model, without a setting to keep in step
with the serving profile.

## What exists today

- **Compaction** (`utils/context_compaction.py`) runs once per request, in
  `process_chat_payload` (`_compact_history`), before the first model call,
  and only for a saved chat with stored history.
- **It cuts only at user messages** (`_find_compaction_boundary`), and does
  nothing for three or fewer messages. A sub-agent is one user message (its
  task) and one reply holding every tool round, so it can never be cut.
- **Inside a reply nothing is trimmed.** Each tool round's continuation
  (`_StreamingReply._continuation_form_data`) sends the chat's messages plus
  every output item so far (`convert_output_to_messages`). The code
  interpreter's continuation does the same.
- **The threshold** is a model entry's `compact_token_threshold` param, else
  the global `chat.context_compaction.token_threshold`, capped by
  `token_cap`. The owner's install has 100,000 and 250,000; no model entry
  sets its own. Local `qwen4` serves 65,536, so the threshold is never
  reached before the window is.
- **No model knows its window.** `model_context_length` reads an entry's
  `contextLength` (used for attached files); no entry on the owner's
  install sets it. llama-server reports its window at `GET /props`
  (`default_generation_settings.n_ctx`, 65536 for `qwen4` on 2026-12-11).
- **The summary** is written by `_generate_summary` with the compaction
  model (`chat.context_compaction.model`, else the chat's model), stored as
  `contextSummary` on the checkpoint message, and sent as a
  `[CONVERSATION SUMMARY]` appended to the system message.
- **`open_webui:` output items** other than the code interpreter are skipped
  by `convert_output_to_messages`, and the frontend lists step items in
  `apps/web/src/lib/chat/replySteps.ts`.

## Design

### 1. The served window sets the threshold

- A new `served_context_length(model)` in `utils/context_compaction.py`:
  for a model on an OpenAI-compatible connection (`urlIdx`), `GET
  <base URL without /v1>/props` with the connection's key and a 2 s
  timeout, and read `default_generation_settings.n_ctx` (else a top-level
  `n_ctx`).
- **Cached per base URL**: a window for 60 s (serving a different profile
  restarts llama-server with another window); no window (a 404 from
  OpenRouter, a timeout) for 10 minutes, so a cloud connection costs one
  extra request per ten minutes at most.
- **Fallback order**: the served window, then the entry's `contextLength`,
  then none.
- **The threshold** becomes the smallest of the current threshold (entry
  param or global, capped) and `window - reserve`, where the reserve is
  what `_answer_reserve` already keeps for the answer: the request's or
  entry's `max_tokens`, else a quarter of the window. For `qwen4` at 65,536
  that is 49,152.
- **Both kinds of compaction use it**: chat compaction before a request
  and the in-reply compaction below. A chat on `qwen4` therefore compacts
  at 49,152 instead of never.

### 2. Older steps of a reply are summarized

- **When**: before each continuation request, in `_continue_after_tools` and
  `_continue_after_code`. The size is the last streamed response's usage
  (prompt plus completion tokens) plus an estimate of the items added since
  (the tool outputs), the same way `_exceeds_token_threshold` counts.
- **Where it cuts**: only between tool rounds, never between a
  `function_call` and its `function_call_output`. The newest rounds are kept,
  about `chat.context_compaction.retention_percentage` of the reply's steps
  and at least the latest round; everything older is summarized. With
  fewer than two rounds before the kept part, nothing is compacted.
- **The summary request** goes to the compaction model through
  `_generate_summary`, with a new default template for steps: the task (the
  last user message), the previous steps summary if any, and the steps
  being compacted. It asks to keep what the reply needs to go on: files
  read and written (paths), figures and results found, decisions taken,
  and what is left to do. Each compacted item is cut to a fixed length in
  that prompt, so the summary request itself fits the window.
- **What the model sees next**: the chat's messages up to the user's
  message, then the summary as an assistant message ("Summary of my earlier
  steps in this reply: ..."), then the kept steps. The summary goes after
  the user's message, not into the system message, so the prefix
  llama-server has cached (system prompt and task) stays valid.
- **What is stored**: a new output item, `{'type':
  'open_webui:steps_summary', 'text': ..., 'compacted_items': N}`,
  inserted where the cut is. The output keeps every original step, so the
  chat still shows them all. `convert_output_to_messages` treats the last
  summary item as standing for everything before it in the output, so a
  continued reply, a later turn's replay and a sub-agent's next round all
  send the summary instead of the old steps. A later compaction summarizes
  the previous summary together with the newer steps.
- **What the chat shows**: the step list gets a quiet row, "Earlier steps
  summarized" with the number of steps, that opens to the summary text
  (`replySteps.ts` and its renderer, checked against the interface
  standard, dark first). While it runs, a `status` event (action
  `context_compaction`, which the reply's status line shows) says
  "Summarizing earlier steps", then "Earlier steps summarized", or that it
  failed.
- **On failure** the reply goes on uncompacted, as chat compaction does
  today, and the failure is logged.
- **Sub-agents** need nothing of their own: their replies run through the
  same `_StreamingReply`.
- **Out of scope**: the stateful Responses API path (`previous_response_id`,
  where the provider holds the conversation), and a single generation
  longer than what is left of the window (the 23,548-token `write_file` of
  2026-12-11). The reserve makes the second rarer, but it is still recorded
  as cut off by length.

## Decisions

- **2026-12-11, owner:** inside one long reply, compaction summarizes the
  older steps with the compaction model (not clearing old tool results
  without a model call, and not postponed).
- **2026-12-11, owner:** the threshold accounts for a small window by
  asking llama-server for its served window (not by the entry's context
  length alone, and not by a hand-set per-model threshold).
- **2026-12-11, owner:** two pull requests: the step-saving fix first, this
  one stacked on it.
- **2026-12-11, decided in planning:** the summary goes after the user
  message as an assistant message, to keep llama-server's cached prefix;
  every original step stays in the stored output and on screen; the last
  summary item stands for everything before it on replay; chat compaction
  uses the served window too.
- **2026-12-11, decided while building:**
  - The size checked before a continuation is an estimate of the whole
    request about to be sent (messages and tool schemas), not the last
    usage plus what was added: not every provider reports usage on a
    streamed reply, and the estimate counts the same thing the window
    holds.
  - The steps summary has its own prompt and its own call
    (`summarize_steps`), sharing the model choice and task params with the
    chat summary (`_summary_completion`). When the task model sets no
    params it may write up to 4,096 tokens.
  - The row shows no count: the output items it stands for (calls and
    results) do not match the steps the list shows, so a number would
    mislead.
  - From the pre-PR review: the size is the larger of the estimate and
    the last request's reported tokens (the reply's usage is cumulative
    across rounds, so the last request's own count is kept apart); steps
    worth less than an eighth of the threshold are not summarized, so a
    request whose fixed part is near or past the threshold pays for a
    summary only once that much has piled up (skipping whenever the fixed
    part alone is past the threshold was tried and dropped: on the
    throwaway stack the tool schemas alone passed an 8,192-token window's
    threshold, and the request then grew unchecked); nothing is summarized
    while a continued reply's stored output is held apart from the new
    steps (a summary would stand for steps it never saw); a failed summary
    is not retried in the same reply (it would cost minutes every round on
    a local model), and a successful one clears the usage floor; a
    reserve over half the window takes a quarter of it, and the reserve
    is the one function the whole-file fit already used; an unreachable
    or 5xx connection is asked again after 15 s, a definite answer without
    a window after ten minutes; the summary prompt bounds the task and the
    previous summary to an eighth of the steps' budget each, and a
    thinking model's reasoning or an answer cut off by its length counts as
    no summary.
  - Left as a limit at first: the request that resumes a paused reply
    (ask mode, `ask_user`) was not compacted, since it is built by
    `process_chat_payload` from the stored output, outside the reply's
    loop. Sub-agents always run in `full` mode, so the case this plan was
    written for was covered.
  - The follow-up (2026-12-11, later): every continue of a reply with
    stored output now leaves that output to the drain's splice
    (`drain_approved_tool_calls`), which compacts it with the reply's own
    check (`compact_output_steps`, shared with `_StreamingReply`) before
    appending it, and stores the summary with the message. The splice
    records how many messages it appended (`metadata['resumed_messages']`),
    and the reply drops them once the stored output has joined its own:
    until then a continued reply sent its stored steps twice from its
    second round of tools on, which a test showed. When the count is
    unknown, the reply keeps the replay and adds only the steps after it,
    and is not compacted.

## Phase (one pull request)

Tasks:

1. `served_context_length` with its cache and fallbacks, and the threshold
   that uses it, in `utils/context_compaction.py`.
2. The in-reply check, cut, summary and stored item in
   `utils/middleware.py`, for tool rounds and code blocks.
3. The summary item in `convert_output_to_messages` (`utils/misc.py`).
4. The summary row in the reply's steps (`apps/web`).
5. A stub `/props` and a long tool-loop phrase with large outputs in
   `scripts/throwaway-stack/stub.py`, for the real-backend check.

Tests:

- pytest: the served window read, cached, negative-cached and falling back;
  the threshold with and without a window; the cut never splits a call
  from its output; a reply over the threshold summarizes before its
  continuation, and the continuation holds the task, the summary and only
  the kept steps; a failed summary goes on uncompacted; replay of an output
  with one and with two summary items. New tests stand on their own rather
  than adding cases to recorded fixtures.
- Vitest: the summary row renders, opens and reads in dark.
- Real backend (throwaway stack, stub serving `/props` with a small window):
  a chat whose tool loop passes the threshold shows "Earlier steps
  summarized", stores the item, and finishes; the stub's request log shows
  the continuation shrank.

Docs in the same change: `docs/guides/features.md` (compaction inside a
reply, the served window), `docs/decisions.md` (a dated entry), the roadmap
timeline and ROADMAP.md together, and this plan's status.

## Risks

- **A summary that loses what the reply needs.** The template asks for
  paths, results and next steps by name, and the kept rounds carry the most
  recent detail. The model can re-read a file it needs again.
- **Time.** On local `qwen4` a summary is another long request (minutes).
  The owner chose this over clearing outputs without a model call.
- **The golden streaming fixture** may change if the new check adds
  `config_get` or other recorded calls to its tool-round cases. That is a
  PR-gate finding (an edited golden file), and it will be put to the owner
  with the diff before the PR, as for the step-saving fix.
- **An extra request to each connection** for `/props`, at most once a
  minute for a local one and once per ten minutes for a cloud one.
