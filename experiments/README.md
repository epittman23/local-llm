# Experiments

One folder per experiment, named for what it tests:

```
experiments/<name>/
├── report.md   what was tried, under which configuration, what came out
├── scripts/    everything that produced the output, runnable again
└── output/     results: tables, metrics, logs, working notes
    └── raw/    not committed: chat exports, captured requests, anything
                holding a chat, a document's text or a large dump
```

- **`report.md`** starts with the date and a status line, records the
  hardware, model file, llama.cpp build and flags beside every number (as
  AGENTS.md's maintenance policy asks of measurements), states what is
  planned as planned, and ends by saying where its raw material is.
- **`output/raw/`** is gitignored (`/experiments/*/output/raw/`). The
  repository is public, so anything holding a chat or a third party's text
  goes there; the report carries the numbers.
- A report is a record: it is not updated afterwards, except to fix an
  error. A later experiment that revisits the question gets its own folder
  and links back.
- Nothing here is linted or tested; the scripts are kept as they ran.

| Experiment | Date | Question |
|---|---|---|
| [embedding-throughput](embedding-throughput/report.md) | 2027-01-01 | How fast bge-m3 and Qwen3-Embedding-0.6B embed documents on the laptop's CPU |
| [react-native-chat](react-native-chat/report.md) | 2026-12-30 | Whether a native phone app is worth its cost next to the installed web app (not yet run on a phone) |
| [ling3-files-and-tools](ling3-files-and-tools/report.md) | 2026-12-10 | How ling3 answers about an attached paper: retrieval against full context, tool calls, a router |
