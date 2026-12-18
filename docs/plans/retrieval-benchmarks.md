# Retrieval benchmarks, and Qwen3-Embedding-0.6B as the embedding model

> **Status: planned, not built.** Written 2026-12-18 from the owner's
> answers of the same day (see "Decisions"). Each phase is one pull request.
> It follows [benchmark-chat-mode.md](benchmark-chat-mode.md), which sends
> retrieval and embedding testing here, and replaces the roadmap's "tune
> the retrieval settings as an experiment under `experiments/`".

## What the owner asked for

On 2026-12-18 the owner asked to be able to test the embedding models and
the retrieval (RAG) system, not only the chat models, and to switch the
embedding model to Qwen3-Embedding-0.6B.

When the plan is done:
- the default embedding model is Qwen3-Embedding-0.6B;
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
| Embedding model | `sentence-transformers/all-MiniLM-L6-v2` (384 dimensions), `RAG_EMBEDDING_ENGINE` empty, so sentence-transformers runs it in the backend on the CPU build of torch (`config.py`; `docs/guides/dependencies.md`). sentence-transformers 6.3.0, transformers 5.27.1. | Phase 1 |
| Query prefix | `RAG_EMBEDDING_QUERY_PREFIX`, unset; applied to queries only (`retrieval/utils.py`). | Phase 1 |
| Model files | `make backend` sets `HF_HUB_OFFLINE=1`, so an embedding or reranking model must already be in the Hugging Face cache. | Phase 1 |
| Vector store | pgvector in the app's Postgres; the column is created at `PGVECTOR_INITIALIZE_MAX_VECTOR_LENGTH` (1536) and checked against the stored column at startup (`check_vector_length`). | Phase 1 (checked) |
| Retrieval settings | Top 3 results (`RAG_TOP_K`), chunks of 1000 characters with 100 overlap, Markdown-header splitting on, hybrid search off (`RAG_HYBRID_BM25_WEIGHT` 0.5 when on), no reranker. | Phase 2 (measured) |
| Other engines | `ollama`, `openai` and `azure_openai` embedding engines exist; `openai` can point at any OpenAI-compatible `/v1/embeddings`. | Phase 3 |
| Knowledge | No knowledge base holds anything that matters yet (owner, 2026-12-18), so re-embedding is cheap now. | Phase 1 |
| Per-entry file context | Each Workspace entry sends attachments whole or by retrieval (docs/plans/per-model-file-context.md). | Phase 4 |
| Serving | One `llama-server`, on port 8090, holding the chat model being measured. | Phase 3 |

## Design

### Phase 1: Qwen3-Embedding-0.6B as the default

- `RAG_EMBEDDING_MODEL` defaults to `Qwen/Qwen3-Embedding-0.6B`, still
  through sentence-transformers in the backend (engine empty), so uploads
  and retrieval never depend on a `llama-server` being up. A served copy
  is Phase 3's candidate, not the default.
- Queries get the model's instruction prefix through
  `RAG_EMBEDDING_QUERY_PREFIX`; documents get none, as the model card
  specifies. The exact prefix is taken from the model card at build time
  and recorded in the decisions entry.
- `docs/guides/model-downloads.md` gains the download command, since the
  backend runs offline; a missing model is already refused with a message.
- Its vectors (1024 dimensions) fit the 1536 column. Phase 1 checks how a
  vector shorter than the column is stored today (MiniLM's 384 already
  is) before relying on it, and changes nothing if it holds.
- Existing knowledge is re-embedded with Reindex once the model is set.
- **Cost on the laptop:** the model is about 27 times larger than MiniLM,
  so embedding on the CPU is much slower. Phase 1 measures documents per
  second on the laptop's i9-12900H for both models and records it with its
  configuration, so the cost is known, not guessed.

### Phase 2: retrieval scored on its own

- **Dataset.** A public retrieval set in scientific or technical topics,
  vendored under `benchmarks/data/datasets/` like the others: a corpus,
  queries, and which passages answer each query. The candidate is BEIR's
  SciFact (about 5,000 abstracts, 300 test queries); the choice and its
  licence are confirmed at the start of the phase and recorded. A set built
  from the owner's own documents comes later (Decisions).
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
- A sweep over the settings (the old "tune retrieval" item) is a run of
  several configurations; an Optuna search over them can come later if the
  grid gets large.

### Phase 3: embedding through `llama-server`

- One `llama-server` holds one model, and the chat model being measured
  already holds port 8090. An embedding model is served by a second
  `llama-server` with `--embedding`, on its own loopback port (8092), CPU
  only on the laptop (`-ngl 0`) so it never takes VRAM from the chat model.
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
| Default model | Switch to Qwen3-Embedding-0.6B. |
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
| 1 | Default model, query prefix, download guide, vector-length check, throughput measured | pytest: the default and prefix are applied to queries only; a 1024-dimension vector round-trips through pgvector | dependencies.md, model-downloads.md, README model setup, decisions, roadmap |
| 2 | Dataset, retrieval runner on the app's code, tables (migration), Retrieval page | pytest on the metrics against hand-computed cases; the throwaway collection is always dropped; Vitest and Playwright for the page | benchmarks.md, README "Pages and URLs", MAP.md |
| 3 | Embedding profiles, second `llama-server`, Server page controls | pytest on the profile kind and fingerprint; a real-stack run (workflow E) | llama-cpp.md, AGENTS.md "Local inference", decisions |
| 4 | Attachments on chat-mode items, an end-to-end dataset | pytest that attachments are removed after each item | benchmarks.md, decisions |

## Risks

- **The new model is slow on the CPU.** Uploads of large documents will
  take noticeably longer than with MiniLM. Phase 1 measures it; if it is
  unacceptable for daily use, the owner decides between keeping it, a
  served copy (Phase 3), or waiting for the inference server's GPU.
- **Two `llama-server` processes compete for RAM.** The embedding model is
  small (well under 2 GB), but MoE profiles keep their experts in system
  RAM; the Server page shows both processes' memory.
- **Scores from different splitters or prefixes are not comparable.** All
  of them are in the configuration sha, so they never pool.
- **Dataset licences.** Each vendored set carries its licence file, as the
  existing ones do; one that cannot be redistributed is fetched instead.
- **pgvector's fixed column.** A future model above 1536 dimensions needs
  a migration and a reindex; the halfvec path for more than 2000 already
  exists.

## Docs that move with it

- `docs/guides/benchmarks.md`: Phases 2 and 4.
- `docs/guides/dependencies.md`, `model-downloads.md`, README "Model
  setup": Phase 1.
- `docs/guides/llama-cpp.md`, AGENTS.md "Local inference": Phase 3.
- `docs/decisions.md`, `docs/roadmap-timeline.mmd`, ROADMAP.md: this plan's
  PR and each phase.
- README "Pages and URLs" and MAP.md: Phase 2.
