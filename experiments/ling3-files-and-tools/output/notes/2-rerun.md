# Rerun of the three paper chats, 2026-12-10

This reruns the comparison in [../report.md](../report.md). It uses the same paper (`nihms112297.pdf`), the same two questions and the same models. The local models used the same serving configs as the originals: ling3 `e87edd2d` (run 74, originally 71) and qwen4 `8e89a815` (run 73, originally 72). The web UI was built from `main` at `eaf249b6`, which includes the Tools-switch fix (epittman23/local-llm#1191).

**What was held constant this time:**
- Every chat and every turn ran with the **code interpreter on and web search on**. The request payloads captured in the page confirm it for all six turns.
- Between turn 1 and turn 2, each chat was left for a chat on another model and then reopened, as in the original runs. The switches stayed on each time; before the fix, this is where they reset.
- The PDF was uploaded fresh into each chat, as before.

Runs were driven in the in-app browser against `:4000` (the desktop app serves the same pages). Exports: `chat-rerun-{flash,qwen4,ling3}.json`; per-turn metrics: `metrics.tsv`.

## Quantitative, original → rerun

| Turn | Model | Answer words | Reasoning chars | Tool calls (failed) | Tools used | Prompt tok | Completion tok | Gen tok/s | Wall s | Cost |
|---|---|---|---|---|---|---|---|---|---|---|
| 1 | ling3 | 285 → 328 | 1,067 → 8,634 | 0 → 0 | none | 9,679 → 9,713 | 639 → 2,769 | 149 → 196 | 14 → 34 | local |
| 1 | qwen4 | 583 → 643 | 220 → 292 | 5 (2) → 2 (0) | bash | 72,521 → 38,310 | 1,257 → 1,158 | 22.5 → 22.0 | 206 → 180 | local |
| 1 | flash | 1,042 → 886 | 3,313 → 2,558 | 6 (0) → 4 (0) | bash, view_knowledge_file | 102,221 → 60,648 | 3,004 → 2,391 | — | 53 → 47 | $0.0068 → $0.0064 |
| 2 | ling3 | 235 → 208 | 3,736 → 0 | 0 → 0 | none | 10,039 → 10,364 | 1,154 → 292 | 150 → 147 | 22 → 15 | local |
| 2 | qwen4 | 322 → 278 | 2,049 → 2,461 | 0 → 0 | none | 16,733 → 17,591 | 894 → 910 | 22.8 → 23.0 | 182 → 143 | local |
| 2 | flash | 654 → 582 | 13,703 → 10,883 | 9 (1) → 8 (0) | bash, grep_knowledge_files, search_web, fetch_url | 196,808 → 174,559 | 5,041 → 4,279 | — | 86 → 66 | $0.0120 → $0.0108 |

Wall time is `chat_message.updated_at − created_at`. Token counts are summed over the tool loop; tok/s is the final call only. Both local models ran under the power caps.

- **flash turn 2 now has `bash`.** In the original, it called `bash` and got "Tool bash not found" (finding 3 in the original report). This time all 8 calls succeeded. That error was the switch reset: the code interpreter had silently turned off when another chat was opened.
- **qwen4 turn 1 found the file first time.** It made 2 calls with no failures, against 5 calls with 2 failures before (a guessed filename and a missing `pypdf`). It also used about half the prompt tokens. This is run-to-run variation, not a setup change.
- **qwen4 turn 2 cached 8,258 tokens** this time, against 0 before, and finished in 143 s instead of 182. The original report's finding 4 (no prefix-cache reuse on qwen4) doesn't reproduce every time.
- **ling3 spent far more on reasoning in turn 1** (8.6k characters, 2.8k completion tokens) and none in turn 2. It is still the fastest model by a wide margin.

## Fact-check

### Turn 1: coverage (same 12 points as the original)

| Point | ling3 | qwen4 | flash |
|---|---|---|---|
| Title, authors, journal | ✗ | ✓ | ✓ |
| The question: do side effects decrease over time? | ½ ("whether menstrual pain side effects decrease when a woman uses an IUD") | ✓ | ✓ |
| Design: secondary analysis of an ibuprofen RCT; 1,947 users in Chile | ✗ | ✓ | ✓ |
| Motivation: attrition bias, prevalence-only reporting | ✗ | ✓ | ✓ |
| Mixed-effects models, four analysis groups | ½ (says four, describes All, Completers, Incompleters; no LOCF, no models) | ✓ | ✓ |
| Menstrual pain and blood loss decrease, even under LOCF | ½ (pain only, implied by 38% → about ⅓) | ✓ | ✓ |
| Intermenstrual problems don't improve; day counts increase | ✗ | ✓ | ✓ |
| Serious problems mixed | ✗ | ✓ | ✓ |
| Key numbers | ½ (38% → ⅓, ¼ less pain) | ✓ | ✓ |
| Caveat: subjective reports vs ~50% objective blood-loss rise | ✗ | ✓ | ✓ |
| Ancillary: analgesic control; age; nulliparity | ½ (says analyses controlled for ibuprofen, no result) | ½ (age, nulliparity; no analgesic result) | ✓ |
| Counseling message / NSAIDs as treatment | ✗ | ✓ | ✓ |
| **Score (of 12)** | **2.5** (was 1.5) | **11.5** (same) | **12** (same) |

Every number in the three turn-1 answers matches the paper, including ling3's 6,655, 5,961, 5,297, 1,358, 6,440, 38%, ⅓ and ¼. flash added detail the original lacked: the four period boundaries, the GLIMMIX setup, 42 models, the LOCF form count (7,148), the funder.

ling3 no longer opens with the false premise that the paper is an ibuprofen study. Its conclusion is wrong in emphasis, though. It says the study "concludes" that about 25% report reduced pain, so the IUD "may be beneficial for some women". That figure is a descriptive aside, not the finding, and the actual question (decrease over time) goes unanswered.

### Turn 2: the ibuprofen question

The correct answer is unchanged from the original report. According to PubMed, the parent trial ([doi:10.1093/humrep/del029](https://doi.org/10.1093/humrep/del029)) randomized 2,019 women: 1,011 to ibuprofen and 1,008 to placebo. It recorded 105 vs 85 removals for bleeding and pain, with hazard ratios of 1.0 and 1.2 at 6 and 12 months, both non-significant. Prophylactic ibuprofen "does not reduce removal rates". This paper pools both arms, and controlling for analgesics didn't change its trends.

| Model | Original verdict | Rerun verdict |
|---|---|---|
| ling3 | **Wrong**: "Yes", ibuprofen influenced side effects | **Still unsupported, but less wrong.** Correctly says side effects fell over time even after controlling for ibuprofen, and gets the incompleter pattern and the 42 models right. It then ends: ibuprofen "does not significantly reduce the occurrence of side effects but may help in managing the severity". Neither half is in the paper; the severity claim is invented. |
| qwen4 | **Right about the paper, wrong about the trial** (invented "roughly halving") | **Right, no hallucination.** Says the paper doesn't answer this, explains ibuprofen's role as a covariate, says controlling for it didn't change the conclusions, and says the trial's own results aren't in its context. Offers to search for them instead of guessing. It had web search on but didn't use it unprompted. |
| flash | **Right and complete** | **Right and complete again.** Same structure and the same verified numbers (2,019; 1,011/1,008; 105/85; HR 1.0/1.2), and it separates prophylactic from therapeutic use in a table. Its closing aside, that the Cochrane review "has since been updated (CD006034.pub3, 2022)", is unverified: I didn't confirm it on PubMed. |

## What changed and why

1. **The setup is now the same for all three.** The originals differed partly because of the switch bug: flash lost `bash` in turn 2. The rerun removes that, so this is closer to a like-for-like model comparison than the original was.
2. **qwen4's hallucination didn't recur.** The same model at the same config answered turn 2 honestly this time. One run each is not enough to say how often it invents the trial result; the earlier answer shows it can.
3. **ling3 still doesn't use tools.** It was offered the same tools as the others. Native function calling is the default, and its model entry doesn't override it. It answered from the 3–4 RAG chunks each time and made no tool call, so no sandbox was started. Its turn-1 prompt (9,713 tokens) is within 34 tokens of the original's, so it probably had the tools both times.
4. **Correction to the original report.** Finding 1 there inferred that ling3's code interpreter was off because its chat had no sandbox container. That inference doesn't hold: containers appear only after a chat's first tool call. The original chats' containers have since been removed, and ling3's rerun has none because it called nothing.

## Ranking

The same as before: **flash > qwen4 > ling3**. The gap between flash and qwen4 is narrower this time. Without the hallucination, qwen4 matched flash on accuracy, but it was less complete in turn 2 because it didn't fetch the trial, and it was 2–3× slower. ling3 remains fast but unreliable: it scored 2.5 of 12 on turn 1 and invented a conclusion on turn 2.

## ling3 with the whole paper in context

The same as the ling3 rerun above, but with Settings > Interface > Default Upload Mode set to "Using Entire Document". That setting was turned on for this chat only and restored to "Using Focused Retrieval" afterwards. The captured requests show the PDF sent with `context: "full"` in both turns. Serving was again `e87edd2d` (run 75), with code interpreter and web search on and the same chat round trip between turns. Export: `chat-rerun-ling3-full.json`; metrics: `metrics-ling3-full.tsv`.

| Turn | Mode | Answer words | Reasoning chars | Tool calls | Prompt tok | Completion tok | Gen tok/s | Wall s |
|---|---|---|---|---|---|---|---|---|
| 1 | retrieval (rerun) | 328 | 8,634 | 0 | 9,713 | 2,769 | 196 | 34 |
| 1 | **full** | 549 | 353 | 0 | 18,061 | 888 | 131 | 18 |
| 2 | retrieval (rerun) | 208 | 0 | 0 | 10,364 | 292 | 147 | 15 |
| 2 | **full** | 261 | 4,741 | 0 | 18,882 | 1,447 | 138 | 15 |

The whole paper added about 8.4k prompt tokens. Prefill ran at about 2,400–2,800 tok/s, so it cost a few seconds, and both turns finished in 15–18 s. ling3 still called no tools.

### Turn 1: 8.5 of 12 (retrieval: 1.5 original, 2.5 rerun)

| Point | Full context |
|---|---|
| Title, authors, journal | ✗ |
| The question: do side effects decrease over time? | ✓ |
| Design | ½ (secondary analysis, 1,947 first-time users; no ibuprofen RCT, no Chile) |
| Motivation | ✓ (attrition and individual-level change vs the prevalence approach) |
| Mixed-effects models, four analysis groups | ✓ (all four, LOCF included) |
| Menstrual pain and blood loss decrease | ½ (decrease, p < 0.05; doesn't say it holds under LOCF) |
| Intermenstrual problems unchanged; day counts increase | ✓ |
| Serious problems mixed | ✓ (pain down; bleeding unchanged overall, worse in Incompleters and LOCF; spotting worse) |
| Key numbers | ✗ (none at all) |
| Caveat: subjective vs ~50% objective blood-loss rise | ✓ |
| Ancillary: analgesics, parity, age | ½ (mentioned, no results) |
| Counseling / NSAIDs as treatment | ✓ |

Everything it states is in the paper, including the sensitivity analysis (about 2% of data after 13.5 months; excluding it would truncate about 8% of participants) and the strengths (sample size, little loss to follow-up, ample follow-up). It has no invented content and no false premise. The weakness is the lack of numbers: it is a correct qualitative outline, not a summary someone could cite figures from. Its last line says "others (particularly bleeding) may worsen, especially for women who had the IUD removed early". That's a slight overstatement of the serious-bleeding result, which got worse only in the Incompleters and LOCF groups.

### Turn 2: right, with two slips

It says the paper doesn't answer the question. It explains that the parent trial's outcome was continuation and quotes the result correctly: after controlling for analgesics, "the patterns described above did not change". It also separates NSAIDs as treatment from prevention. It invents no effect, unlike the original "Yes" and the rerun's "may help in managing the severity".

Two slips:
- **The ibuprofen arms:** it describes the sample as women who received ibuprofen "and those who received placebo (incompleters)". Placebo and Incompleters are unrelated groupings.
- **The paper's subject:** it ends by calling the paper's "primary contribution" the question of IUD continuation rates. That was the parent trial's question; this paper is about side effects over time.

It also still cites the paper's internal reference numbers (`[10]`, `[18]`) as sources, as in the original run.

### What this says

Most of ling3's poor showing was the retrieval pipeline, not the model. Given the whole 12-page paper, it went from 1.5–2.5 to 8.5 of 12 on turn 1 with nothing made up, and from an invented ibuprofen effect to a basically correct "the paper doesn't test this". It is still clearly behind qwen4 (11.5) and flash (12), because it gives no numbers and makes small errors of attribution in turn 2. It is also about 10× faster than qwen4 on this GPU. For "explain this document" questions on short files, full-context mode is the setting that matters most for a small local model.
