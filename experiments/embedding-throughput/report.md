# How fast bge-m3 and Qwen3-Embedding-0.6B embed on the laptop's CPU

**2027-01-01. Done.** Phase 4 of [the Benchmarks plan](../../docs/plans/benchmarks.md)
(#1248). It measures speed alone; which model finds the right passages is
phase 5's question.

## Result

| Model | Number format | Documents per second | One query |
|---|---|---|---|
| `BAAI/bge-m3` (configured) | float32 | 1.48 (1.44 to 1.48) | 74 ms |
| `Qwen/Qwen3-Embedding-0.6B`, as the app loads it | bfloat16 | 0.37 (0.37 to 0.37) | 504 ms |
| `Qwen/Qwen3-Embedding-0.6B`, converted | float32 | 1.06 (1.05 to 1.06) | 170 ms |

Median of three runs, with the range. A document is one chunk.

- **As the app loads it today, Qwen3-Embedding embeds at a quarter of bge-m3's
  speed.** Its weights are stored as bfloat16 and sentence-transformers keeps
  that format, which this CPU runs slowly; sentence-transformers warns about it.
- **In float32 it reaches 72%** of bge-m3's speed, and a query takes about
  0.1 s longer. So the plan's guess of similar speed holds only roughly, and only in
  float32.
- **Batches of 8 did not help**, in one run each: 1.49, 0.31 and 1.01 documents per second.
- `Qwen/Qwen3-Reranker-0.6B` loads through the app's own reranker code and put
  the right passage first for two test questions. It loads as bfloat16 too.

To use float32 in the app, start the backend with
`SENTENCE_TRANSFORMERS_MODEL_KWARGS='{"dtype": "float32"}'`
(`SENTENCE_TRANSFORMERS_CROSS_ENCODER_MODEL_KWARGS` for the reranker). Both
were checked to load float32; the timings above come from converting the loaded
model instead. Loaded that way, the embedder gives the similarities of its model
card's example to within 0.001. Nothing was changed in the app; phase 5 has to choose the format before it times
Qwen3.

## Configuration

- 12th Gen Intel Core i9-12900H, 62 GiB RAM, Ubuntu 26.04, CPU turbo off (the
  power caps), 14 torch threads. Nothing else was running.
- torch 2.16.0+cpu, sentence-transformers 6.3.0, transformers 5.27.1.
- `BAAI/bge-m3` from the local cache; `Qwen/Qwen3-Embedding-0.6B` at revision
  `97b0c614`, `Qwen/Qwen3-Reranker-0.6B` at `e61197ed`.
- Text: 12 chunks (8,414 characters; 2,611 tokens for bge-m3 and 2,370 for
  Qwen3) spread over three of this repository's guides at commit `3b33f34f`,
  cut at 1000 characters with 100 overlap, as the app cuts an upload but
  without its Markdown-header step.
- Embedded through the app's `get_embedding_function`, one chunk per batch
  (`RAG_EMBEDDING_BATCH_SIZE`'s default). Queries carry each model's own
  prefix: none for bge-m3, the instruction for Qwen3.

Twelve chunks are enough to compare the models, not to predict the time a
large upload takes.

## Files

`scripts/measure.py` runs it again, as its first lines say. `output/batch-1.json`
holds the three runs, and `batch-8.json` the single one made with `BATCHES=8 REPEATS=1`.
The reranker, float32-setting and model-card checks were done by hand and have no
output here.
