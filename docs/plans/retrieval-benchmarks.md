# Retrieval benchmarks, and Qwen3-Embedding-0.6B as the embedding model

> **Superseded on 2026-12-18 by [benchmarks.md](benchmarks.md),** the one
> live plan for the Benchmarks section. This file stays as the record of its
> design and decisions; where the two differ, benchmarks.md holds.

> **Status: planned, not built.** Written 2026-12-18 from the owner's
> answers of the same day (see "Decisions"). Each phase is one pull request.
> It follows [benchmark-chat-mode.md](benchmark-chat-mode.md), which sends
> retrieval and embedding testing here, and replaces the roadmap's "tune
> the retrieval settings as an experiment under `experiments/`".

## What the owner asked for

On 2026-12-18 the owner asked to be able to test the embedding models and
the retrieval (RAG) system, not only the chat models, and to switch the
embedding model to Qwen3-Embedding-0.6B. Retrieval matters because it
decides what the chat model sees: in the ling3 experiment of 2026-12-10
([report](../../experiments/ling3-files-and-tools/report.md)) the three
chunks retrieved for a question about an attached paper were all
irrelevant (relevance 0.03 or lower), so the model never saw the abstract or
the results. The owner also wants the reranker and the chunking and search
settings improved, from measurements rather than guesses.

When the plan is done:
- the embedding model in use is whichever of bge-m3 and
  Qwen3-Embedding-0.6B scores better on the Retrieval page;
- Benchmarks can score retrieval on its own (whether the right passages
  come back near the top) for any embedding model, chunking, number of
  results, hybrid weight and reranker, and store and compare the scores
  like the other tests;
- an embedding model can be served by `llama-server` as well as by
  sentence-transformers, and compared on the same footing;
- chat-mode tests can carry attached documents, so retrieval is also
  measured end to end, by graded answers.

## What exists today

| Piece | Today | Changes in |
|---|---|---|
| Embedding model | **Configured (what runs):** `BAAI/bge-m3` (1024 dimensions, about 2.2 GB), set in Admin > Settings > Documents and stored in the database since 2026-10-24 (decisions; `docs/guides/assistant-tools.md`). **Code default** (`config.py`, used only by a fresh database): `sentence-transformers/all-MiniLM-L6-v2` (384 dimensions). Either way `RAG_EMBEDDING_ENGINE` is empty, so sentence-transformers runs the model in the backend on the CPU build of torch. sentence-transformers 6.3.0, transformers 5.27.1. Stored settings win over the code default. | Phase 1 |
| Query prefix | `RAG_EMBEDDING_QUERY_PREFIX`, unset; applied to queries only (`retrieval/utils.py`). | Phase 1 |
| Model files | `make backend` sets `HF_HUB_OFFLINE=1`, so an embedding or reranking model must already be in the Hugging Face cache. | Phase 1 |
| Vector store | pgvector in the app's Postgres; the column is created at `PGVECTOR_INITIALIZE_MAX_VECTOR_LENGTH` (1536), checked against that setting at startup (`check_vector_length`). `adjust_vector_length` zero-pads a shorter vector, which leaves cosine similarity unchanged, and **silently truncates** a longer one (`pgvector.py`). | Phase 2 (guard) |
| Retrieval settings | **Configured:** hybrid search on (the keyword half is Postgres full-text search matching any of the question's words, `pgvector.py`'s `hybrid_search`), the top 5 candidates (`TOP_K`) reranked by `BAAI/bge-reranker-v2-m3` on the CPU, the best 3 kept (`TOP_K_RERANKER`). Chunks of 1000 characters with 100 overlap, Markdown-header splitting on. **Code defaults:** top 3, hybrid off, no reranker. | Phase 2 (measured) |
| Other engines | `ollama`, `openai` and `azure_openai` embedding engines exist; `openai` can point at any OpenAI-compatible `/v1/embeddings`. | Phase 3 |
| Knowledge | No knowledge base holds anything that matters yet (owner, 2026-12-18), so re-embedding is cheap now. | Phase 1 |
| Per-entry file context | Each Workspace entry sends attachments whole or by retrieval (docs/plans/per-model-file-context.md). | Phase 4 |
| Serving | One `llama-server`, on port 8090, holding the chat model being measured. | Phase 3 |

## Design

### Phase 1: Qwen3-Embedding-0.6B made ready to compare

- Nothing the app runs changes in this phase: bge-m3, its reranker, hybrid
  search and the top-k values stay as configured. The owner chose to
  measure first and switch to the winner (Phase 2).
- Qwen3-Embedding-0.6B and Qwen3-Reranker-0.6B are added to
  `docs/guides/model-downloads.md` (the backend runs offline), and the
  code default in `config.py` moves from all-MiniLM-L6-v2 to the configured
  bge-m3, so a fresh database starts on what runs today.
- **How a switch is made**, once Phase 2 picks a winner: in Admin >
  Settings > Documents, where the stored setting is read (by the owner,
  with the values given, since the agent account cannot write settings;
  workflow F), followed by Reindex. The code default follows in the same
  PR.
- **The query instruction.** Qwen3-Embedding expects queries to carry a
  task instruction (`Instruct: <task>` then `Query:`) and documents none.
  The app's `RAG_EMBEDDING_QUERY_PREFIX` applies one fixed prefix to
  queries only. Phase 1 sets a general retrieval instruction from the model
  card and records it; Phase 2 records the instruction per dataset, since
  the card makes it task-specific. The same prefix string is used on the
  in-process and served paths (the in-process path passes it as a
  sentence-transformers prompt, the `openai` path prepends it to the text),
  or the two copies cannot score alike.
- Both models give 1024-dimension vectors, which pad into the 1536 column
  as bge-m3's already do, so no migration is needed.
- **Cost.** Qwen3-Embedding-0.6B (about 0.6 B parameters) is about the size
  of bge-m3 (about 0.57 B), so embedding speed should be similar. Phase 1
  measures documents per second for both on the laptop's i9-12900H and
  records it with its configuration.
- `docs/guides/model-downloads.md` gains the download command, since the
  backend runs offline; `dependencies.md` and `assistant-tools.md`, which
  name MiniLM and bge-m3, are brought up to date.

### Phase 2: retrieval scored on its own

- **Dataset.** A public retrieval set in scientific or technical topics:
  a corpus, queries, and which documents answer each query. The candidate
  is BEIR's SciFact (5,183 abstracts, 300 test queries). Its licence is
  believed to be non-commercial (CC BY-NC), so it is likely fetched on
  demand, as LiveCodeBench is, rather than vendored; the choice and its
  licence are confirmed at the start of the phase and recorded. Its
  relevance labels are per document while the app retrieves chunks, so
  each chunk keeps its document id and a hit is scored by document. A set
  built from the owner's own documents comes later (Decisions).
- **Through the app's own retrieval code.** A run builds a throwaway
  collection with the same loader, splitter, embedding function, vector
  store and query path a chat uses, under a reserved collection name owned
  by the benchmark user of benchmark-chat-mode.md, and drops it at the end.
  It is a flag on the one pipeline, not a copy, so a change to retrieval is
  measured without anyone porting it.
- **Scores.** For each query: whether an answering passage is in the top
  k (recall@k for k = 1, 3, 5, 10), nDCG@10 and the reciprocal rank (MRR).
  Also recorded: time to index the corpus, embedding throughput, and query
  latency.
- **The configuration** is the embedding engine, model and query prefix,
  the chunk size, overlap and splitter, the number of results, hybrid
  search and its weight, and the reranker. Its sha groups results, as
  `config_id` does for serving.
- **Where.** A Retrieval page in Benchmarks: pick a dataset and one or
  more configurations, run, and compare them in a table with confidence
  intervals, as Compare does. Results go in their own tables (a migration);
  nothing in the chat benchmarks' tables changes.
- **First comparisons.** The configured setup (bge-m3, its reranker,
  hybrid on, 5 then 3) is the baseline. Against it: Qwen3-Embedding-0.6B;
  `Qwen/Qwen3-Reranker-0.6B` in place of the BGE reranker (same size,
  instruction-aware, 32k context, loads as a sentence-transformers
  `CrossEncoder` on transformers 4.51 or later; its model card reports it
  ahead on English, long-document and code retrieval, measured on its own
  embedder's candidates, so it is checked here on ours); no reranker; a wider net (about 20 candidates reranked down to 5);
  chunks of a few hundred tokens with some overlap; hybrid off and other
  keyword weights. Recall is read before any chat model is involved, which
  separates "the search found the wrong chunks" (the ling3 case) from "the
  model ignored the right ones".
- A sweep over the settings (the old "tune retrieval" item) is a run of
  several configurations; an Optuna search over them can come later if the
  grid gets large. Phase 2 ends with the owner choosing which settings
  become the configured ones, applied in Admin > Settings > Documents.
- **A dimension guard.** Since a vector longer than the column is
  truncated without error, a retrieval run refuses a model whose output is
  longer than the column, and chat embedding logs a warning when it
  happens.

### Phase 3: embedding through `llama-server`

- One `llama-server` holds one model, and the chat model being measured
  already holds port 8090. An embedding model is served by a second
  `llama-server` with `--embedding`, on its own loopback port (8092), CPU
  only on the laptop (`-ngl 0`) so it never takes VRAM from the chat model.
  The port is a named setting (`LLLM_EMBED_PORT`, default 8092), like the
  dashboard's; the ling3 experiment's scripts also used 8092 by hand, which
  the guide notes.
- Qwen3-Embedding needs last-token pooling (`--pooling last`) and an
  end-of-text token after each input; Phase 3 sets and checks both, or the
  served copy cannot match the in-process one.
  On the inference server it may move to the GPU.
- It is a serving profile of a new kind, `embedding`, started and stopped
  from the Server page (benchmark-chat-mode.md, Phase 4). The launcher,
  profile and fingerprint changes follow the `serving-change` skill, with a
  `benchmark_schema_note` if any existing `config_id` would change (the
  intent is that none does).
- The Retrieval page reaches it through the existing `openai` embedding
  engine pointed at `http://127.0.0.1:8092/v1`, so the app gains no new
  engine. The first candidate is a GGUF of Qwen3-Embedding-0.6B, which also
  shows whether the served and in-process copies of the same model score
  alike.
- Chat retrieval keeps using the in-process default unless the owner
  points the app's embedding setting at the served copy.

### Phase 4: retrieval end to end

- Chat-mode test items (benchmark-chat-mode.md) can carry attached
  documents. The harness uploads them for the benchmark user before the
  item and deletes them after.
- A question-answering set over long documents is graded on the final
  answer; it is chosen at the start of the phase.
- It measures each entry's file-context setting (whole file or retrieval)
  and the embedding configuration together, keyed by both.
- Depends on benchmark-chat-mode.md Phases 1 to 3.

## Decisions

All made by the owner on 2026-12-18.

| Question | Decision |
|---|---|
| Scope | Both levels: retrieval scored on its own first, then graded chat tests with attached documents. |
| Dataset | A public set first, for reproducible results; a set built from the owner's own documents later. |
| Embedding models | Compare sentence-transformers models and models served by `llama-server`, now. |
| Location | A Retrieval part of the Benchmarks section, stored and compared like the other tests. |
| Default model | Measure first: Qwen3-Embedding-0.6B against the configured bge-m3 on the Retrieval page, then switch to the winner (the owner, after learning the app runs bge-m3, not MiniLM; this replaces their first answer, a switch to Qwen3 up front). |
| Reranker and settings | Improve them from measurements: Phase 2 compares rerankers, the candidate count, chunking and hybrid search against the configured setup. |
| Own plan | Retrieval testing is its own plan and docs PR, not a phase of benchmark-chat-mode.md. |

Decided here from the code and AGENTS.md (not asked):
- the default stays in-process (sentence-transformers), so retrieval never
  needs a running `llama-server`;
- the served embedding model runs on its own port, CPU only on the laptop;
- retrieval runs reuse the chat's retrieval code under a flag;
- SciFact as the first candidate dataset, confirmed at Phase 2;
- the metrics: recall@1/3/5/10, nDCG@10, MRR, and timings.

## Phases

| Phase | PR | Tests | Docs |
|---|---|---|---|
| 1 | Code default to bge-m3, query prefix, download guide, throughput of both embedders measured | pytest: the default and prefix are applied to queries only; a 1024-dimension vector round-trips through pgvector | dependencies.md, model-downloads.md, README model setup, decisions, roadmap |
| 2 | Dataset, retrieval runner on the app's code, tables (migration), dimension guard, Retrieval page | pytest on the metrics against hand-computed cases; the throwaway collection is always dropped; a model longer than the column is refused; Vitest and Playwright for the page | benchmarks.md, README "Pages and URLs", MAP.md |
| 3 | Embedding profiles, second `llama-server`, Server page controls | pytest on the profile kind and fingerprint; a real-stack run (workflow E) | llama-cpp.md, AGENTS.md "Local inference", decisions |
| 4 | Attachments on chat-mode items, an end-to-end dataset | pytest that attachments are removed after each item | benchmarks.md, decisions |

## Risks

- **The switch may not help.** The two models are the same size, and the
  ling3 failure may come from chunking or keyword matching rather than the
  embedder. Phase 2 measures both against the same set; if bge-m3 scores
  better, the owner can switch back with one setting and a reindex.
- **Two `llama-server` processes compete for RAM.** The embedding model is
  small (well under 2 GB), but MoE profiles keep their experts in system
  RAM; the Server page shows both processes' memory.
- **Scores from different splitters or prefixes are not comparable.** All
  of them are in the configuration sha, so they never pool.
- **Dataset licences.** Each vendored set carries its licence file, as the
  existing ones do; one that cannot be redistributed is fetched instead.
- **pgvector's fixed column.** A model above 1536 dimensions would be
  truncated silently today; Phase 2's guard refuses it, and using one needs
  `PGVECTOR_INITIALIZE_MAX_VECTOR_LENGTH` raised, a migration and a
  reindex (the halfvec path for more than 2000 already exists).

## Docs that move with it

- `docs/guides/benchmarks.md`: Phases 2 and 4.
- `docs/guides/dependencies.md`, `assistant-tools.md`, `model-downloads.md`,
  README "Model setup": Phase 1.
- `docs/guides/llama-cpp.md`, AGENTS.md "Local inference": Phase 3.
- `docs/decisions.md`, `docs/roadmap-timeline.mmd`, ROADMAP.md: this plan's
  PR and each phase.
- README "Pages and URLs" and MAP.md: Phase 2.
