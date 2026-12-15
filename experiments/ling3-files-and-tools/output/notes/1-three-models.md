# Three chats on one paper: ling3, qwen4, qwen3.8-flash

Compared 2026-12-10. Paper: Hubacher, Chen & Park, "Side effects from the copper IUD: do they decrease over time?", *Contraception* 2009;79:356–62 (`nihms112297.pdf`, 12 pages). Every chat asked the same two questions:

1. "Can you explain this paper?"
2. "does the use of prophylactic ibuprofen affect the occurrence and severity of side effects?"

| Chat export | Model | Where it ran | DB chat id |
|---|---|---|---|
| `chat-Explaining Paper.json` | `ling-3.0-tiny` | local llama-server (`ling3`) | `1cc24d9e` |
| `chat-Paper Explanation Request.json` | `qwen4-35b-a3b` | local llama-server (`qwen4`) | `afaa36d9` |
| `chat-Paper Explanation Request-flash.json` | `qwen/qwen3.8-flash` | OpenRouter | `570976f0` |

Only the active branch of each chat is scored. ling3's turn 1 had three attempts: two separate root messages, then a regenerate. The scored answer (`66fcacb0`) is the third, and the other two were no better (see "ling3's other attempts").

## The setup was not the same, and that matters more than the models

| | ling3 | qwen4 | flash |
|---|---|---|---|
| How it saw the paper | 3 RAG chunks only | full text via `pdftotext` in the sandbox | full text via `view_knowledge_file` + `pdftotext -layout` for the tables |
| Tools used | none | `bash` | `bash`, knowledge-file tools; in turn 2 also `search_web`, `fetch_url` |
| Sandbox container for the chat | **none** | yes | yes |
| Prompt tokens, turn 1 | 9,679 | 72,521 | 102,221 |

"Explain this paper" needs the whole document, and top-k retrieval can't supply it. ling3 got three chunks: the GLIMMIX methods paragraph, Table 1 and the reference list. Its retrieval scores were 0.03 or lower, so all three were irrelevant. Neither the abstract nor the results were in its context. At ~36k characters (~9k tokens), the paper would have fit whole in any of the three contexts. Most of ling3's turn-1 failure is a pipeline failure, and **this is not a like-for-like model comparison**. Turn 2 is fairer: there ling3's retrieval did find the right passages (scores 0.80–0.92, including the "we accounted for … analgesics" paragraph), and it still got the answer wrong.

## Quantitative

Wall time = `chat_message.updated_at − created_at` from Postgres. Token counts are summed over the whole tool loop. **The tok/s columns come from the final LLM call only** (llama.cpp timings). Both local models ran under the power caps applied 2026-12-09 (GPU 1575 MHz, CPU turbo off).

| Turn | Model | Answer words | Reasoning chars | Tool calls (failed) | Prompt tok (cached) | Completion tok | Gen tok/s | Prefill tok/s | Wall s | Cost |
|---|---|---|---|---|---|---|---|---|---|---|
| 1 | ling3 | 285 | 1,067 | 0 | 9,679 (8,356) | 639 | 149 | 2,416 | **14** | local |
| 1 | qwen4 | 583 | 220 | 5 (0)¹ | 72,521 (51,282) | 1,257 | 22.5 | 214 | 206 | local |
| 1 | flash | 1,042 | 3,313 | 6 (0) | 102,221 (59,904) | 3,004 | — | — | 53 | $0.0068 |
| 2 | ling3 | 235 | 3,736 | 0 | 10,039 (8,356) | 1,154 | 150 | 2,470 | **22** | local |
| 2 | qwen4 | 322 | 2,049 | 0 | 16,733 (**0**) | 894 | 22.8 | 207 | 182 | local |
| 2 | flash | 654 | 13,703 | 9 (1)² | 196,808 (123,136) | 5,041 (3,407 reasoning) | — | — | 86 | $0.0120 |

¹ Two of qwen4's calls returned nonzero, though it recovered. The first guessed a nonexistent upload filename (`fff2a895-….pdf`), and the second probed for a `pypdf` that isn't installed.
² `bash` → "Tool "bash" not found"; it fell back to `grep_knowledge_files`.

Citations: ling3 and qwen4 cite everything as `[1]`. Only flash tells its sources apart (`[1]` paper, `[7]` Cochrane, `[11]` the 2006 trial). Those numbers are its source-list indexes, so they aren't sequential.

## Fact-check, turn 1: coverage of the paper

✓ = covered correctly, ½ = partly, ✗ = missing or wrong.

| Point from the paper | ling3 | qwen4 | flash |
|---|---|---|---|
| Title, authors, journal | ½ | ✓ | ✓ |
| The actual question: do side effects decrease over time? | ✗ (wrong premise) | ✓ | ✓ |
| Design: secondary analysis of an ibuprofen RCT; 1,947 TCu380A users in Chile | ½ | ✓ | ✓ |
| Motivation: attrition bias and the prevalence-only approach | ✗ | ✓ | ✓ |
| Mixed-effects models, four analysis groups (All / Completers / Incompleters / LOCF) | ½ | ✓ | ✓ |
| Menstrual pain and blood loss decrease, even under LOCF | ✗ | ✓ | ✓ |
| Intermenstrual problems don't improve; day counts increase | ✗ | ✓ | ✓ |
| Serious problems are mixed (pain ↓, bleeding no change/↑ in subgroups, spotting ↑) | ✗ | ✓ | ✓ |
| Key numbers (38% → ~⅓; 68% → 48%; 1.1 → 0.3 per 100 woman-weeks) | ✗ | ✓ | ✓ (cell-level, from Tables 3–5) |
| Caveat: subjective reports vs ~50% objective rise in blood loss | ✗ | ✓ | ✓ |
| Ancillary: analgesic control unchanged; age ≤24 and nulliparity | ✗ | ½ (no analgesic result) | ✓ |
| Counseling message / NSAIDs as treatment | ✗ | ✓ | ✓ |
| **Score (of 12)** | **1.5** | **11.5** | **12** |

## Errors

| Turn | Model | Severity | Error |
|---|---|---|---|
| 1 | ling3 | **major** | Says the paper is "specifically investigating whether the use of prophylactic ibuprofen affects the occurrence and severity of side effects". That's false. Ibuprofen was the parent trial's intervention, and here it's only a covariate. **This false premise is where question 2 came from**, so all three models got a question built on it. |
| 1 | ling3 | minor | "accounted for the use of ibuprofen and other types of effects or decreasing problems": two chunks spliced into nonsense. |
| 1 | ling3 | minor | Labels a methods sentence ("each analysis set … has unique biases and strengths") as the paper's conclusion. |
| 2 | ling3 | **major** | Answers "Yes" and concludes ibuprofen "did influence the experience of side effects". The paper says the opposite: after controlling for analgesic use, "the patterns described above did not change". |
| 2 | ling3 | **major** | Presents the pooled time-trend figures (38% / ⅓ / ¼ reporting more or less pain) as evidence of an ibuprofen effect. Those figures pool both trial arms. |
| 2 | ling3 | minor | Cites `[10]` and `[13]` as if they were sources it had. They are reference numbers inside the chunk text. |
| 2 | qwen4 | **major** | "From my broader knowledge … prophylactic ibuprofen was found to reduce IUD removals … roughly halving the rate". That's the opposite of the truth (see PubMed below). It is flagged as outside knowledge, but it is still a confident, specific hallucination, and it contradicts the rest of qwen4's otherwise correct answer. |
| 1 | flash | minor | Lists "Chilean public clinics, parous women, mean age 25 — not a general population" among caveats "stated by the authors". That's flash's own inference. |
| 1 | flash | minor | "Serious pain dropped from 9.1% to 4.7%" smooths over period 3 (6.6%). The incidence density does fall monotonically. |
| 1 | flash | cosmetic | Its pre-tool preamble ("I'll read the full paper before summarizing it.") is left at the top of the saved answer. |

No factual errors found in qwen4 turn 1 or flash turn 2.

### Question 2: the right answer, according to PubMed

- **This paper** pools the ibuprofen and placebo arms and never compares them. It adjusts for analgesic use, and the serious-problem trends didn't change.
- **The parent trial** (Hubacher et al., *Hum Reprod* 2006, [doi:10.1093/humrep/del029](https://doi.org/10.1093/humrep/del029)): 2,019 women, 1,011 on ibuprofen and 1,008 on placebo. There were 105 bleeding/pain removals in the ibuprofen arm and 85 on placebo; the hazard ratio was 1.0 at 6 months and 1.2 at 12 months, neither significant. Prophylactic ibuprofen "does not reduce removal rates".
- **The Cochrane review the paper cites** (Grimes et al. 2006, [doi:10.1002/14651858.CD006034.pub2](https://doi.org/10.1002/14651858.CD006034.pub2)): 15 trials with 2,702 women. NSAIDs reduce IUD-associated bleeding and pain when used as treatment. Prophylactic ibuprofen in the first six menses "appears unwarranted".

| Model | Verdict |
|---|---|
| ling3 | **Wrong.** Accepts the false premise and asserts an effect the paper rules out. |
| qwen4 | **Right about the paper, wrong about the trial.** It correctly rejects the premise and correctly reports the "did not change" result, then attaches a made-up "halving" claim. |
| flash | **Right, and complete.** It rejects the premise, explains ibuprofen's three roles in the paper, fetched the trial and the Cochrane abstracts, and its numbers match PubMed exactly (2,019; 1,011/1,008; 85/105; HR 1.0/1.2; 15 trials, 2,702 women). It also separates prophylactic from therapeutic use, which is the distinction that answers the question. |

## Qualitative

**ling3: fast and confidently wrong.** At 14–22 s it was the quickest by far. It generates at ~150 tok/s fully on the GPU, about 6.5× qwen4. But its answers mostly restate retrieved fragments; complete sentences are spliced from chunk boundaries. Its reasoning trace spends most of its length on citation-format rules ("the sources all have id="1"…") and very little on the content. In turn 2 it had the right evidence and drew the opposite conclusion from it. Its query-generation step also emitted raw tool-call markup (`<tool_call>bash <arg_key>command</arg_key>…`), and that markup was sent as the retrieval query.

**qwen4: thorough and well-organized, slow, one serious hallucination.** Its turn-1 explanation is accurate and well structured: question, study, method, findings, caveat, why it matters. It is pitched at a reader who wants the gist, not every table cell. Turn 2 is honest about the paper's limits ("only partially addressed", "does not show") but then reaches into parametric memory and gets the parent trial backwards. Latency is the cost: 206 s and 182 s. In turn 2 the cache was 0 tokens, so 81 s of the 182 went to re-prefilling 16.7k tokens at ~207 tok/s.

**flash: the best answers, and the most expensive in tokens.** Its turn 1 is a near-complete referee-style summary: a design table, cell-level numbers from Tables 3–5, all four analysis groups read together, and the authors' own caveats. Turn 2 is the only answer that fully resolves the user's question. It verified outside claims with tools instead of answering from memory. It spent ~300k prompt tokens and 13.7k reasoning characters over two turns, but at $0.019 total and 53–86 s it was still 2–4× faster than qwen4. At 1,042 words, turn 1 is long for "can you explain this paper?". qwen4's 583 words would suit a casual reader better.

## Ranking

| | Accuracy | Completeness | Faithfulness to the source | Speed | Overall |
|---|---|---|---|---|---|
| flash | 1 | 1 | 1 | 2 | **1** |
| qwen4 | 2 | 2 | 2 (one hallucination in turn 2) | 3 | **2** |
| ling3 | 3 | 3 | 3 | 1 | **3** |

## App-side findings (not model quality)

1. **The ling3 chat had no sandbox container.** The other two chats did (`lllm-sandbox-afaa36d9…`, `lllm-sandbox-570976f0…`), so the code interpreter apparently wasn't on for ling3, and it could only use RAG. Before drawing conclusions about ling3, rerun it with tools on. Its GLM-style `<tool_call>` markup in the query step also suggests its tool calls may not parse even then (as `qwen25c`'s fenced-JSON calls didn't). That is untested.
2. **Whole-document questions get top-k chunks.** For a ~9k-token PDF, full-context mode (no retrieval) would give every model the whole paper. That alone would probably have fixed most of ling3's turn 1.
3. **flash turn 2: "Tool bash not found"** while that chat's sandbox container was still running. `bash` was available in turn 1 of the same chat, so the tool list changed between turns. This looks like a bug.
4. **No prefix-cache reuse across turns on qwen4** (turn 2: 0 cached tokens). This is likely because per-turn RAG context lands early in the prompt. On a ~200 tok/s prefill, that costs over a minute per follow-up.
5. ling3 turn 2 and qwen4 cite reference numbers from inside the paper (`[10]`, `[13]`) or cite everything as `[1]`. The citation format makes it hard to tell what a claim actually rests on.

## Reproducing

```
python3 -I metrics.py ~/Downloads/chat-*.json 66fcacb0=14 b0dea3f8=22 24bdc181=206 d6349a11=182 f3158e91=53 4ef59f71=86
```

`metrics.py` walks each export's active branch and prints the quantitative table. The wall times come from Postgres (`select id, updated_at - created_at from chat_message where chat_id = …`), since the export doesn't record them. The fact-check was done by hand against the PDF and the two PubMed abstracts.
