# Does ling3 call tools? (2026-12-10)

ling3 made no tool calls in any of 8 app turns, even with the code interpreter and web search on. This test asks whether that is a parsing failure or the model choosing not to call tools.

**Setup:**
- `llama-server` was started by hand on `127.0.0.1:8092` with the `ling3` profile's flags (`e87edd2d`) plus `-lv 4`, using build 13085 (`aa16847d7`).
- The model was `Ling-3.0-tiny-Q4_K_M.gguf` on the RTX 3060 Laptop (6 GB), under the power caps.
- The app's stack was not running.

## 1. Parsing works

The GGUF's template (`ling3-template.jinja`, "Bailing V3") asks for GLM-style calls: `<tool_call>name` followed by `<arg_key>`/`<arg_value>` pairs.

llama-server turns that text into proper `tool_calls`, both non-streaming and streaming. With `tool-req.json`, the reply is `bash {"command":"wc -l /etc/hostname"}` with `finish_reason: tool_calls`.

The raw `<tool_call>bash <arg_key>…` text seen in the original chat came from the app's retrieval query-generation step, which sends no `tools` to parse against. It was not from a chat turn.

## 2. The app's retrieval template stops it calling tools

Each scenario used the 3 retrieved snippets ling3 got in the retrieval rerun (`../rerun-2026-12-10/chat-rerun-ling3.json`), the two questions from the chats, and 3 runs per question.

| System prompt | Tools | Prompt tokens | "Explain this paper": runs with a call | Ibuprofen question: runs with a call |
|---|---|---|---|---|
| plain: "use the context; only parts of the file are here" (`scenario.py`) | 5 | 1,302 | **3/3** (`view_knowledge_file`) | **3/3** (`view_knowledge_file` ×2, `search_web`) |
| app's `DEFAULT_RAG_TEMPLATE` (`rag-template.txt`) | 5 | 2,312 | **0/3** | 1/3 |
| app's template | all 56 built-ins (`builtin-specs.json`) | 10,709 | **0/3** | 2/3 |
| app's template + one hint line (`rag-template-hint.txt`) | 5 | 2,366 | 1/3 | **3/3** |

The 10,709-token case is close to the app's real ling3 turn (9,713 tokens). On "explain this paper" it reproduces what happened there: ling3 answers from the snippets without reading the file. On the ibuprofen question it does not: it called a tool 2 of 3 times, while the app's turns made no call.

The cause is the template's instructions. It tells the model to "Respond to the user query using the provided context", and, if the context lacks the answer, to use "your own understanding". A small model follows that literally.

The hint line ("the context holds only excerpts … call the available tools to read the file or search before answering") fixes the narrow question but not the broad one.

**Caveats:**
- These are 3 runs per cell, so the numbers are indicative only.
- The tool list is generated from `tools/builtin.py` with `get_builtin_tool_spec`. The app offers only a configured subset, so the real request differs.
- The system message only approximates where the app places the retrieval context.

## Files

- `scenario.py <export.json>`: the plain-prompt case.
- `scenario2.py <export.json> {template5|templateall} <template.txt>`: the template cases.
- `builtin-specs.json` was generated with the backend's virtualenv. It needs a dummy `LLLM_SECRET_KEY` of 32 or more characters to import.

## 3. In the app with the sentence added (2026-12-10)

**The change:** a reworded sentence was added to `DEFAULT_RAG_TEMPLATE`, built on a local branch that was never committed and was scrapped on 2026-12-10. "Holds only excerpts" became "may hold only excerpts", so that it is also true when the whole file is in context:

> The context may hold only excerpts of the attached files. When the question needs more than the context shows (a summary of a whole document, a figure or table not shown, or facts from outside it), call the available tools to read the file or search before answering.

**How it reached the app:**
- The install stores its own copy of the template in the `rag.template` config row, identical to the old default. A code default alone never reaches it.
- The branch therefore also adds a migration. It deletes that row only when it equals the old default, so startup re-seeds it from the new one. This is the same pattern as `52b5a00a0e74`.
- For this run, the new text was set through the Documents settings endpoint instead.
- Afterwards the old text was restored, and the stored row equals the original default again.

**Run conditions:**
- ling3 was served as run 76 (`e87edd2d`), with code interpreter and web search on and the same two questions.
- Retrieval chat: `1b2818dd…` (`chat-hint-ling3-retrieval.json`).
- Full-context chat: `e5ec5287…` (`chat-hint-ling3-full.json`). Default Upload Mode was "Using Entire Document" for that chat only, and was restored to focused afterwards.
- Metrics are in `metrics-hint.tsv`.

| Mode | Turn | Tool calls | Prompt tok | Words | Wall s | Score / verdict | Before the sentence |
|---|---|---|---|---|---|---|---|
| retrieval | 1 | 0 | 9,782 | 317 | 23 | 2 of 12 | 1.5 (original), 2.5 (rerun) |
| retrieval | 2 | 0 | 10,907 | 251 | 19 | right: "the context does not contain a clear, direct answer", no invented effect | invented an effect both times |
| full | 1 | 0 | 18,105 | 505 | 15 | 8 of 12 | 8.5 |
| full | 2 | 0 | 18,923 | 186 | 13 | overstated: "did not affect" | right: "the paper doesn't test this" |

**ling3 still made no tool calls in the app, in either mode.**
- The tools were most likely in the request: about 8.5k of turn 1's 9,782 prompt tokens are hard to account for otherwise, though the app adds prompt text (memory, its own instructions) not captured here.
- Its reasoning never considers a tool.
- Retrieval turn 2 ended by *offering* to search ("If you'd like, I can search…") instead of searching.
- The offline test called a tool on this question 3 of 3 times. Two differences remain untested:
  - **Placement:** the app prepends the template to the user message (`RAG_SYSTEM_CONTEXT` is off by default). The offline test put it in the system message.
  - **Tool list:** the offline hint runs offered 5 tools, not the app's full list.

**Answers:**
- **Retrieval turn 1** is still poor. It presents the introduction's survey of earlier studies as the paper's findings: the India study of 2,700 users, the 609 CuT380A users, Pizarro et al., and the "two factors severely limit our understanding". It gives the journal and doi correctly.
- **Retrieval turn 2** is the best retrieval answer ling3 has given to this question. It says the context doesn't answer it, and its facts are right: 1,200 mg daily (the paper adds "during menses"), 1,962 women aged 18–49, and the 38% / about a third / about a quarter pain figures.
- **Full-context turn 1** now gives numbers, all checked against the paper: 1,947 women, Chile, 6,440 forms, the four periods, the group sizes 6,655 / 5,297 / 1,358 / 7,148, LOCF preferred by the FDA, and the ~50% objective blood-loss caveat. It calls the 6 → 5.6 mean *days of bleeding* "menstrual blood loss". This time it drops the analgesic/parity/age analyses and the counselling point.
- **Full-context turn 2** claims ibuprofen "did not affect" side effects. That reads the analgesic-adjusted analysis as a test of the ibuprofen arms, which the paper never compares.

Each cell is one run, so the full-context differences from the previous run (8 vs 8.5; turn 2 worse) can't be separated from noise. One run per mode in the app produced no tool calls with the sentence. In every ibuprofen turn so far, ling3 has made none in the app, with or without the sentence, where the offline harness got calls without it. So the offline harness does not match the app's request in some way that matters, and the sentence has not yet been tested under the app's real conditions. The one gain, retrieval turn 2's honest "no clear answer", is also a single run.

**Next experiment:** capture the app's actual request (a logging proxy in front of a hand-started llama-server) and replay variants of it offline: template in the user vs system message, full vs short tool list, with and without the sentence.

## 4. The app's real request, captured and replayed (2026-12-10)

**Capture:**
- `logproxy.py` sat on `:8090`, in front of ling3 hand-started on `:8092` with the profile's flags.
- The app (original prompt, retrieval mode, both tools on) ran the two questions in chat `6338b4ac…` (`chat-capture-ling3.json`). ling3 made no tool calls, as before.
- Requests are in `capture-app.jsonl` (gitignored: it holds the chat).

**What the app sends on each turn:**
- **Tools:** 43, from `get_current_timestamp` through `delete_calendar_event`. They include `view_knowledge_file`, `grep_knowledge_files`, `bash`, `view`, `search_web` and `fetch_url`.
- **System message:** only the sandbox instructions (1,987 chars). It says attached files are in `/workspace/uploads`.
- **User message:** the whole retrieval template, then the 3 snippets, then an `<attached_files>` tag with the file's id, then the question.
- **Background calls:** three per turn, also answered by ling3: a title, search-query generation and tags.

**Replay** (`replay.py`): the captured requests sent straight to `:8092`, 3 runs per cell, results in `replay-results.txt`.

| Variant | Turn 1 runs with a call | Turn 2 runs with a call |
|---|---|---|
| as the app sends it | 0/3 | 0/3 |
| + the sentence | 2/3 | 0/3 |
| template moved to the system message | **3/3** | 0/3 |
| system message + sentence | **3/3** | 0/3 |
| 5 tools instead of 43 | 1/3 | 0/3 |
| 5 tools + sentence | 1/3 | 0/3 |

**Findings:**
- **The replay reproduces the app:** 0/3 and 0/3 as sent.
- **Placement matters most on turn 1.** With the template in the system message, ling3 called a tool every time, with or without the sentence. The app's `RAG_SYSTEM_CONTEXT` environment setting does exactly that.
- **A shorter tool list did not help.**
- **Turn 2 never gets a call in any variant (0 of 18).** Once the history holds an answer given without tools, ling3 answers the follow-up the same way.
- **The calls it makes are often the wrong ones.** Of 9: 5 used `bash` (plausible, since the file is in `/workspace/uploads`), 1 `view_knowledge_file`, 1 `view`, and 3 included `search_knowledge_bases` or `list_memories`, which can't reach this file.

## 5. Jev as a tool router (research notes, 2026-12-10)

- **Jev** (TypeSafe AI, launched 2026-09-15) is a non-generative "System One" decision model. It answers bounded questions (choose one of N options, yes/no, score) with typed answers and probabilities. It picks a tool but writes no arguments.
- **Hosted only.** No weights have been released, and no data-retention policy was found. Using it would send prompts to a third party, against this project's privacy goal.
- **Self-hostable look-alikes:**
  - **JevK5** (Apache-2.0, built on Qwen3.5) is the only one with GGUF files: 2B Q8_0 2.01 GB, 4B Q4_K_M 2.71 GB.
    - It runs on llama-server's `/completion` and reads the answer from next-token logprobs.
    - It takes up to 16 options per question; "none" would have to be an option of your own.
    - The authors' own figures: about 0.25 s (2B) and 0.57 s (4B) per decision on a 48-thread CPU, for ~170-token inputs.
    - Adoption is small (12.7k downloads a month, 5 likes).
  - **SelfJev** (4B) has no GGUF and needs a 24 GB GPU.
  - The rest are 9B-31B.
- **Fit on this laptop:**
  - ling3 at full context leaves about 0.7 GB of the 6 GB card free, so a router would run on the CPU, with turbo off. Its speed there is unmeasured.
  - Asking it 4-5 coarse options ("read the attached file / search the web / run code / answer directly") keeps the input short and under the 16-option limit. The main request would then get only those tools, with `tool_choice: "required"`.

## 6. Forced tool calls and ling3 as its own router (2026-12-10)

**Setup:**
- ling3 was hand-started on `:8092` with the profile's flags.
- `router_test.py` replays the two captured requests. Results are in `router-results.txt`.
- Only the first tool call is examined; no tool runs.

**Forcing a call (`tool_choice: "required"`) doesn't work with ling3 on build 13085.**
- 0 of 6 real requests produced a call.
- On "Hello, how are you?", `required` gave 0 of 2 calls, against 0 of 2 with `auto` and 0 of 2 with `none`. The one call seen earlier with `required` was chance.
- With `required`, every reply ran to the token limit (`finish_reason: length`) as plain text. The constraint stops the reply from *ending* without a call but never forces one to start, so ling3 writes ordinary text until it runs out.

**ling3 as router: a short, tool-free request asking for one of four options.** The options were A read the attached file, B search the web, C run code, D answer directly.
- **Unconstrained:** turn 1 picked A, D, A in 2.5–4.4 s. On turn 2 it answered the question instead of choosing, all 3 times.
- **With a one-letter grammar (`root ::= [ABCD]`):** it always returns a letter, in about **0.1 s**, with no thinking. The grammar also blocks the reasoning block, so the letter arrives in `reasoning_content`.
  - Turn 1 picked A 4/5 times. Turn 2 picked A 3/5 and D 2/5.
  - A is right for both turns. The paper never compares the ibuprofen arms, and the excerpts don't hold the analgesic-adjusted result.
- **Probabilities:** `logprobs` with the grammar reports the pre-grammar distribution, whose top tokens aren't letters. Getting real probabilities would need JevK5's approach: `/completion` with a raw prompt that ends where the letter goes.
- **Router then a narrowed tool list:** with tools cut to the route's set (and the no-op `required`), turn 1 produced 1 file-reading call in 3. Narrowing the tools alone doesn't make ling3 call them.

**What follows for a router design:**
- The router's pick should trigger the action in the app, not ask ling3 to call a tool.
  - "Read the file" would mean loading the whole file into that turn's context (full-context mode for one turn), which section 3 showed ling3 uses well.
  - "Search the web" would mean running the search up front, as the app's legacy mode does.
- A grammar-constrained ling3 router costs about 0.1 s, but its unthinking picks are noisy (7 of 10 right here).
- A dedicated decision model (JevK5 2B/4B, section 5) or a better router prompt are the obvious ways to make the pick more reliable.

## 7. Router prototype (2026-12-10)

**How it works** (`router_prototype.py`):
- ling3 routes each recorded turn with the one-letter grammar (temperature 0, no tools).
- The harness then carries out the pick. **A** replaces the retrieved excerpts with the app's own full-text extraction (35,293 chars, taken from the full-context chat's sources), the same thing full-context mode sends. B (web search) is not implemented; C and D send the request unchanged.
- The main request keeps the app's 43 tools. Turn 2 carries the same run's turn-1 answer.
- 3 runs, with answers in `proto-answers.json`. ling3 ran on `:8092` with the profile's flags.

**Routing:** A on every turn of every run, in 0.1–1.2 s. The main requests took 18.0–19.1k prompt tokens and 9–15 s, and none called a tool.

| Run | Turn 1 (of 12) | Turn 2 |
|---|---|---|
| 1 | 5 | overstated: ibuprofen "did not appear to alter" side effects, from the analgesic-adjusted result |
| 2 | 8 | right: the analysis "does not break down side effect outcomes by the ibuprofen vs. placebo group" |
| 3 | 9.5 | right: the paper doesn't provide it; points to the 2006 *Hum Reprod* trial (correct reference) |

For comparison, on turn 1 the app scored 1.5–2.5 in retrieval mode and 8–8.5 in full-context mode. On turn 2 it invented an effect in 2 of 3 retrieval runs.

**Errors checked against the paper:**
- **Run 2** gives the 1.1 → 0.3 per 100 women-weeks figure (serious *pain*) as menstrual pain and bleeding days. It also credits this study with a 78% first-year continuation rate, which the paper cites from another source [20].
- **Run 3** writes "older women (≤24 years)", but ≤24 is the younger group. Everything else it states checks out: 42 models, the four periods, the 15%–50% attrition range, the extension caveat and the full reference.
- **Run 1** leaves out all numbers and the counselling point.

**Probing the router** (`router-probes.txt`, one pick each, temperature 0): 3 of 7 went as intended.
- It routed to A for a DOI question the excerpts already answer, a calculation (wanted C), and two questions needing outside facts (wanted B).
- Only "Thanks, that is helpful!" got D.
- Without thinking, ling3 as router is close to "always read the file".

**What follows:**
- On this paper, the prototype's gain is entirely full context: about 7.5 of 12 on average, against about 2 with retrieval.
- The router adds no discrimination of its own. A router only pays off if it says no when the excerpts suffice, or picks web or code, and ling3 doesn't.
- Testing that properly would need a real decision model (JevK5, section 5) or a thinking router, which costs 2.5–4.4 s and drifted into answering on turn 2 (section 6).
- For short files, the simpler route is full-context mode for ling3, for example a default upload mode set per model.
