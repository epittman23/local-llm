# ling3 with an attached paper: retrieval, full context and tool calling (2026-12-10)

**Status:** a record of experiments run on 2026-12-10. Nothing in the repository or the app's standing configuration was changed by them: the two settings changed during tests (sections 3 and 6) were restored. What would change it (planned, not built) is listed at the end.

**The question:** why does `ling3` (Ling 3.0 Tiny) answer badly about an attached PDF, when two other models answer the same questions well? And what, in the app or around it, would make it better?

## Contents

1. [Setup](#setup)
2. [The task and how answers were scored](#the-task-and-how-answers-were-scored)
3. [Results](#results)
   - [1. Three models on the same chat](#1-three-models-on-the-same-chat)
   - [2. The same chats again, tools on](#2-the-same-chats-again-tools-on)
   - [3. ling3 with the whole paper in context](#3-ling3-with-the-whole-paper-in-context)
   - [4. Do ling3's tool calls parse?](#4-do-ling3s-tool-calls-parse)
   - [5. The retrieval prompt, offline](#5-the-retrieval-prompt-offline)
   - [6. One sentence added to the retrieval prompt, in the app](#6-one-sentence-added-to-the-retrieval-prompt-in-the-app)
   - [7. The app's real request, captured and replayed](#7-the-apps-real-request-captured-and-replayed)
   - [8. Forcing a tool call](#8-forcing-a-tool-call)
   - [9. ling3 as its own router](#9-ling3-as-its-own-router)
   - [10. A router prototype](#10-a-router-prototype)
   - [11. Jev and dedicated decision models (desk research)](#11-jev-and-dedicated-decision-models-desk-research)
4. [Conclusions](#conclusions)
5. [Possible next steps (not built when written)](#possible-next-steps-not-built-when-written)
6. [Where the raw material is](#where-the-raw-material-is)

## Setup

**Hardware:**
- NVIDIA GeForce RTX 3060 Laptop, 6 GB VRAM.
- Ubuntu 26.04 LTS, NVIDIA driver 620.73.04, CUDA 13.5.
- llama.cpp build 13085 (`aa16847d7`).
- The power caps were in force: GPU locked at 1575 MHz and CPU turbo off (`infra/power-cap/`).

**Local models:** both were served from their current profile versions, not edited for these tests. For `ling3` that is version 4 (`benchmark_profile_version` row 9), which a pre-screen made on 2026-12-09, not the version seeded by migration `7a9807e21ba6`.

| Profile | File | config_id | Flags (as the launcher passes them) |
|---|---|---|---|
| `ling3` | `Ling-3.0-tiny-Q4_K_M.gguf` | `e87edd2d` | `-ngl 99 -c 131072 -t 6 --cache-type-k q8_0 --cache-type-v q8_0 -b 512 --ubatch-size 256 -fa on --spec-type ngram-mod --chat-template-kwargs '{"reasoning_effort":"high"}' --jinja --metrics --parallel 1 -fit off` |
| `qwen4` | `Qwen4-35B-A3B-UD-Q4_K_XL-00001-of-00002.gguf` | `8e89a815` | the profile's (`-ngl 99 --n-cpu-moe 40 -c 65536`, ...) |

- **How the local models ran:** serving runs 71, 74, 75 and 76 (`ling3`) and 72 and 73 (`qwen4`) came from Benchmarks > Serve. The replays in sections 4–10 used a hand-started `llama-server` on `127.0.0.1:8092`, with exactly the flags above, so they were not recorded as runs.
- **Cloud comparison:** `qwen/qwen3.8-flash` through OpenRouter.

**App configuration:**
- The Workspace entry for `ling3` has no system prompt and no params. Native function calling, the default, applies.
- Retrieval used `DEFAULT_RAG_TEMPLATE`, with `RAG_SYSTEM_CONTEXT` off. The install's top-k is 5 (the `rag.top_k` row; the code default is 3). The turns got 3 to 5 chunks.
- Files were attached in the default "Using Focused Retrieval" upload mode unless stated otherwise.
- Code interpreter and web search were on in every chat after section 1.

## The task and how answers were scored

**The paper:** Hubacher D, Chen P-L, Park S. *Side effects from the copper IUD: do they decrease over time?* Contraception 2009;79(5):356–362, the NIH author manuscript (12 pages, about 35k characters, about 9k tokens).

**The two questions,** asked in one chat:
1. "Can you explain this paper?"
2. "does the use of prophylactic ibuprofen affect the occurrence and severity of side effects?"

The second rests on a false premise from ling3's first answer. The paper is a secondary analysis of an ibuprofen trial. It never compares the ibuprofen and placebo arms. It only reports that its patterns "did not change" after controlling for analgesic use.

**Turn 1 was scored on 12 points.** Each point counts 1, or ½ when partly covered:
1. Title, authors and journal.
2. The question: do side effects decrease over time?
3. Design: a secondary analysis of an ibuprofen RCT, with 1,947 TCu380A users in Chile.
4. Motivation: attrition bias and prevalence-only reporting.
5. Mixed-effects models and the four analysis groups (All, Completers, Incompleters, LOCF).
6. Menstrual pain and blood loss decrease, even under LOCF.
7. Intermenstrual problems don't improve, and their day counts increase.
8. Serious problems are mixed.
9. Key numbers.
10. The caveat that subjective reports contrast with a ~50% objective rise in blood loss.
11. The ancillary analyses: analgesic control, age and nulliparity.
12. The counselling message, and NSAIDs as a treatment.

**Turn 2 was judged** right, overstated or invented. Every claim scored was checked against the paper's text.

## Results

All results come from a single paper, mostly with one to three runs per setting. Read the differences as large or small, not as measured rates.

### 1. Three models on the same chat

The owner's original chats, one per model.

| Model | Turn 1 score | Turn 2 | Tool calls | Turn 1 wall time |
|---|---|---|---|---|
| ling3 | 1.5 | invented: "Yes", ibuprofen influenced side effects | 0 | 14 s |
| qwen4 | 11.5 | right about the paper, but invented a trial result | 5 | 206 s |
| flash | 12 | right and complete; verified the parent trial with web search | 15 | 53 s |

- **ling3's context:** it got three retrieved chunks, all irrelevant (relevance scores 0.03 or lower), and never saw the abstract or the results.
- **Its query step:** the background query-generation step, which ling3 also answers, wrote raw tool-call markup and sent it as the search query.
- **A bug the chats exposed:** the Tools switches reset after each turn. It was fixed in #1191.

### 2. The same chats again, tools on

The chats were rerun after #1191, with code interpreter and web search on for all three models.

| Model | Turn 1 score | Turn 2 | Tool calls (turn 1 / 2) |
|---|---|---|---|
| ling3 | 2.5 | still invented a "severity" effect | 0 / 0 |
| qwen4 | 11.5 | right, nothing invented | 2 / 0 |
| flash | 12 | right and complete | 4 / 8 |

ling3 ran at 196 tokens/s generation against qwen4's 22. Its prompts were 9.7k tokens.

### 3. ling3 with the whole paper in context

Same as section 2, but with Settings > Interface > Default Upload Mode set to "Using Entire Document", so the request carried the file with `context: "full"`. The setting was restored afterwards.

| Mode | Turn 1 score | Turn 2 | Prompt tokens | Wall time |
|---|---|---|---|---|
| retrieval (section 2) | 2.5 | invented | 9.7k | 34 s |
| **full context** | **8.5** | basically right: the paper doesn't test this | 18.1k | 18 s |

- **What changed:** with the whole paper, ling3's answer was a correct outline with nothing made up, though it still gave no numbers.
- **Cost:** prompt processing ran at about 2,400–2,800 tokens/s, so the extra 8k tokens cost a few seconds.
- **Tools:** still no calls.

### 4. Do ling3's tool calls parse?

Yes. The GGUF's chat template ("Bailing V3") writes GLM-style calls: `<tool_call>name`, then `<arg_key>`/`<arg_value>` pairs. llama-server returns them as structured `tool_calls`, both streaming and non-streaming.

The raw markup seen in section 1 came from the query-generation step, which sends no tools to parse against.

### 5. The retrieval prompt, offline

ling3 got the same three snippets from section 2, with the questions and a tool list, sent straight to llama-server. 3 runs per cell; the numbers are runs with a tool call.

| System prompt | Tools | "Explain" | Ibuprofen |
|---|---|---|---|
| plain: "use the context; only parts of the file are here" | 5 | 3/3 | 3/3 |
| the app's `DEFAULT_RAG_TEMPLATE` | 5 | 0/3 | 1/3 |
| the app's template | all 56 built-ins | 0/3 | 2/3 |
| the app's template + one sentence (below) | 5 | 1/3 | 3/3 |

**The template's wording discourages tool use.** It says to respond "using the provided context", and to fall back on "your own understanding".

### 6. One sentence added to the retrieval prompt, in the app

The sentence was added as a guideline:

> The context may hold only excerpts of the attached files. When the question needs more than the context shows (a summary of a whole document, a figure or table not shown, or facts from outside it), call the available tools to read the file or search before answering.

**How it was applied:**
- The install stores its own copy of the template in the `rag.template` config row, identical to the old default. A change to the code default alone would never reach an existing install.
- For the test, the text was set through the Documents settings endpoint, then restored. The restored row matches the original byte for byte.

**Results:**

| Mode | Turn 1 | Turn 2 | Tool calls |
|---|---|---|---|
| retrieval | 2 of 12 (presents the introduction's survey of earlier studies as the findings) | right: "the context does not contain a clear, direct answer" | 0 / 0 |
| full context | 8 of 12, now with checked numbers | overstated: "did not affect" | 0 / 0 |

The sentence did not get ling3 to call tools in the app.

### 7. The app's real request, captured and replayed

**The capture:** a logging proxy on `:8090`, in front of ling3 on `:8092`, recorded the app's requests for the two questions. The setup was the original template and retrieval mode.

**What the app sends ling3 on each turn:**
- **Tools:** 43 of them.
- **System message:** only the sandbox instructions, which say attached files are in `/workspace/uploads`.
- **User message:** the whole retrieval template, then the three snippets, then an `<attached_files>` tag with the file's id, then the question.

**Background calls:** each turn also sends three to ling3: a title, search-query generation and tags.

**Replayed variants**, 3 runs per turn; the numbers are runs with a tool call:

| Variant | Turn 1 | Turn 2 |
|---|---|---|
| as the app sends it | 0/3 | 0/3 |
| + the sentence | 2/3 | 0/3 |
| template moved to the system message | **3/3** | 0/3 |
| system message + sentence | **3/3** | 0/3 |
| 5 tools instead of 43 | 1/3 | 0/3 |
| 5 tools + sentence | 1/3 | 0/3 |

- **The replay reproduces the app exactly** (0/3 and 0/3 as sent).
- **Placement matters most on turn 1.** With the template in the system message, ling3 called a tool every time, sentence or not. The `RAG_SYSTEM_CONTEXT` environment setting does that.
- **Turn 2 never got a call in any variant (0 of 18).** Once the history holds an answer given without tools, ling3 answers the follow-up the same way.
- **The calls it made were often the wrong ones:** 5 of 9 were `bash` (plausible), and 3 included `search_knowledge_bases` or `list_memories`, which can't reach the file.

### 8. Forcing a tool call

`tool_choice: "required"` doesn't force a call with ling3 on build 13085.
- **On the captured requests:** 0 of 6 produced one.
- **On "Hello, how are you?":** `auto`, `required` and `none` each gave 0 of 2.
- **What `required` does instead:** every reply runs to the token limit (`finish_reason: length`) as plain text. The constraint seems to stop the reply ending without a call, but never makes one start.

### 9. ling3 as its own router

**The router request:** short and tool-free, asking ling3 to choose A (read the attached file), B (search the web), C (run code) or D (answer directly), given the excerpts and the conversation.

**Unconstrained:**
- It took 2.5–4.4 s per decision.
- On turn 2 it answered the question instead of choosing, 3 times of 3.

**With a one-letter grammar (`root ::= [ABCD]`):**
- It always returns a letter, in about 0.1 s.
- The grammar also blocks the thinking block, so the letter arrives in `reasoning_content`.
- A is right for both turns. Sampled at the default temperature, it picked A 4 times of 5 on turn 1, and 3 of 5 on turn 2.

`logprobs` with a grammar reports the distribution before the grammar applies, so it can't give per-letter probabilities.

### 10. A router prototype

**How it worked** (a replay of the captured requests):
- ling3 routes each turn with the one-letter grammar at temperature 0.
- The harness carries the pick out. For A, it replaces the excerpts with the app's own full-text extraction of the file, the same thing full-context mode sends. The main request keeps the 43 tools.
- Turn 2 carries the same run's turn-1 answer.

**Routing:** A on every turn of every run (3 runs), in 0.1–1.2 s. The main requests took 9–15 s at about 18–19k prompt tokens.

| Run | Turn 1 score | Turn 2 |
|---|---|---|
| 1 | 5 | overstated |
| 2 | 8 | right |
| 3 | 9.5 | right, with the parent trial's correct reference |

**Remaining errors:**
- Run 2 gives the serious-pain incidence (1.1 → 0.3 per 100 women-weeks) as menstrual pain and bleeding days, and quotes a cited source's 78% continuation rate as this study's.
- Run 3 calls the ≤24 group "older women".

**Probing the router:** 7 questions with other right answers, one pick each at temperature 0. It routed only 3 as intended.
- It sent a DOI question the excerpts already answer, a calculation, and two questions needing outside facts to A.
- Only "Thanks, that is helpful!" got D.

**On this paper, the prototype's gain is entirely full context.** The router adds no discrimination of its own.

### 11. Jev and dedicated decision models (desk research)

**Jev** (TypeSafe AI, launched 2026-09-15):
- A non-generative decision model. It returns typed choices with probabilities, and can pick a tool without writing its arguments.
- It is hosted only, with no weights released, so using it would send prompts to a third party.

**Self-hostable look-alikes:**
- **JevK5** (Apache-2.0) is the only one with GGUF files small enough here: 2B Q8_0 at 2.01 GB, and 4B Q4_K_M at 2.71 GB.
  - It runs on llama-server's `/completion`, reading the answer from next-token logprobs.
  - It takes up to 16 options per question.
  - Its authors report 0.25–0.57 s per decision on a 48-thread CPU.
- **Others** are 4B (SelfJev, needs a 24 GB GPU) or 9B–31B.

**Fit on this laptop:** ling3 at full context leaves about 0.7 GB of VRAM free, so a router model here would run on the CPU. None of these was downloaded or measured.

## Conclusions

- **On this paper, retrieval, not the model, caused most of ling3's bad answers.** With the whole file in context, its turn-1 score went from 1.5–2.5 to 8–9.5 of 12, and it stopped inventing an ibuprofen effect most of the time. It remains behind qwen4 (11.5) and flash (12) on detail and precision. It is about 10× faster than qwen4 on this GPU.
- **ling3's tool calls parse, but it seldom makes them in the app.** On turn 1 this comes from where the app puts the retrieval prompt: in the user message, not the system message. On follow-ups, nothing tried here made it call a tool.
- **`tool_choice: "required"` can't be used to force ling3's calls** on build 13085.
- **The retrieval-prompt sentence is not worth adopting** on this evidence (one paper, 1–3 runs per setting). Placement mattered more than wording, and full context made it unnecessary for this paper.
- **ling3 as its own router is fast** (0.1 s with a grammar) **but nearly always says "read the file".**

## Possible next steps (not built when written)

- **A default upload mode per Workspace model entry.** ling3 would get the whole file while slower models, whose prompt processing is about 12× slower, keep retrieval. Today the setting is per account. *Built since: each entry has an upload mode, and ling3's has been set to the whole file since 2026-12-24 ([plan](../../docs/plans/per-model-file-context.md)).*
- **Check `RAG_SYSTEM_CONTEXT=true` on the other models** before considering it as a default. It fixed ling3's first turn in the replay.
- **A dedicated decision model as router** (for example JevK5), measured on the CPU, if a router is still wanted for files too large for full context.
- **Report the `tool_choice: "required"` behaviour upstream**, or re-test it on a newer llama.cpp build.

## Where the raw material is

In this folder (moved here from the owner's private scripts repository on 2026-12-10):

- **`scripts/`:** the metrics extractor (`metrics.py`, reads chat exports), the logging proxy (`logproxy.py`), the replay (`replay.py`), the offline prompt tests (`scenario.py`, `scenario2.py`), the router test (`router_test.py`) and the router prototype (`router_prototype.py`). They take their input files as arguments and talk to a `llama-server` on `127.0.0.1:8092`; `scenario2.py` also reads `builtin-specs.json` from the current directory.
- **`output/`:** the per-turn metrics (`metrics-*.tsv`), the replay and router results, the retrieval templates tested, the built-in tool specs, and the working notes written as the tests ran (`notes/`, in the order they were written; their paths are those of the old location).
- **`output/raw/`, not committed** (gitignored, on the owner's machine only): the chat exports, the captured requests, the prototype's full answers and the GGUF's chat template.

**In the database:** the serving runs above are in `benchmark_run`: 71, 74, 75 and 76 for `ling3` (all `e87edd2d`, profile version row 9), and 72 and 73 for `qwen4` (`8e89a815`).
