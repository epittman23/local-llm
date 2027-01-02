# Model Download Commands

The manual replacement for the deleted `lllm-fetch` shell command (Phase 2c
of the migration, 2026-09-18): there is no "download weights" action in the
Server page (`serving/weights.py`'s `FetchProcess` exists, but no route mounts
it), so weights for a profile not already on disk are fetched by hand
with these `hf` CLI commands, one per profile. Repo, quant pattern and local
dir come from the seed migrations below, which are what `serving/profiles.py`
reads from Postgres (the first four were copied from
[`docs/serving-baseline/profiles.json`](../serving-baseline/profiles.json),
the frozen record of the old shell profiles).

These are the four profiles the seed migration
(`migrations/versions/5a1f0c3e9b27_add_benchmark_serving_profiles.py`)
creates, and the two `7a9807e21ba6_add_qwen4_and_ling3_serving_profiles.py`
added on 2026-12-08, plus the two embedding profiles of
`d8e41f6a2c95_add_embedding_serving_profiles.py` (2027-01-01). A profile created later from the Server page lives only in Postgres;
its command is the template below filled in from that profile's `hf_repo`,
`hf_pattern` and `model_path` directory. The exception is a repository that
keeps a quant in a folder of its own, as `qwen4`'s does: `hf download` keeps
the repository's folders, so `--local-dir` is the folder *above* the one
`model_path` names, or the file lands one level too deep.
`serving/weights.py`'s `fetch_argv()` does not know that and would use
`model_path`'s own directory, which is harmless only while no route
mounts it.

## Template
```
hf download < model > --local-dir ~/models/< alias > --include "*< quant >*"
```

`~/models` is the default for `LLAMA_MODELS`, the directory
`serving/launcher.py`'s `resolve_model_path()` substitutes into a profile's
`{LLAMA_MODELS}/...` path. If `LLAMA_MODELS` is set to somewhere else,
download there instead, or the Server page will not find the file.

---
## Every profile
Both downloads in one go, into `LLAMA_MODELS` (default `~/models`). The
sizes recorded in [AGENTS.md](../../AGENTS.md#models-in-use) come to about 38 GiB
(`qwen4` 33.75, `ling3` 4.49).
```
M="${LLAMA_MODELS:-$HOME/models}"
hf download unsloth/Qwen4-35B-A3B-GGUF --local-dir "$M/qwen4-35b-a3b" --include "*UD-Q4_K_XL*"
hf download inclusionAI/Ling-3.0-tiny-GGUF --local-dir "$M/ling3-tiny" --include "*Q4_K_M*"
```

## Qwen 4 35B A3B (`qwen4`)
```
hf download unsloth/Qwen4-35B-A3B-GGUF --local-dir ~/models/qwen4-35b-a3b --include "*UD-Q4_K_XL*"
```

The repository keeps this quant in a `UD-Q4_K_XL/` folder as two split files,
so it lands in `~/models/qwen4-35b-a3b/UD-Q4_K_XL/`, where the profile's
`model_path` expects the first. The pattern leaves out the separate MTP-head
GGUFs (`MTP/`) and the `mmproj` vision files, which nothing here uses.
Checked on 2026-12-08 against the repository's file list (the pattern
matches exactly the two split files); the weights on this machine were
fetched by URL rather than with `hf`, so the command itself has not been run.

## Ling 3.0 Tiny (`ling3`)
```
hf download inclusionAI/Ling-3.0-tiny-GGUF --local-dir ~/models/ling3-tiny --include "*Q4_K_M*"
```

## Retrieval models

Not `llama-server` weights: the backend loads these itself, from the Hugging
Face cache, and runs offline, so each must be fetched once with its own `hf`
([dependencies.md](dependencies.md#offline-model-cache)). From `apps/server`:

```
HF_HUB_OFFLINE=0 .venv/bin/hf download BAAI/bge-m3 --exclude "onnx/*" --exclude "imgs/*"
HF_HUB_OFFLINE=0 .venv/bin/hf download BAAI/bge-reranker-v2-m3
HF_HUB_OFFLINE=0 .venv/bin/hf download Qwen/Qwen3-Embedding-0.6B
HF_HUB_OFFLINE=0 .venv/bin/hf download Qwen/Qwen3-Reranker-0.6B
```

| Model | Role | Size | Status |
|---|---|---|---|
| `BAAI/bge-m3` | embeddings | about 2.2 GB | in use, and the default of a fresh database |
| `BAAI/bge-reranker-v2-m3` | reranker | about 2.2 GB | in use |
| `Qwen/Qwen3-Embedding-0.6B` | embeddings | 1.2 GB, Apache 2.0 | to be compared; not used by the app |
| `Qwen/Qwen3-Reranker-0.6B` | reranker | 1.2 GB, Apache 2.0 | to be compared; not used by the app |

The two Qwen3 commands were run on 2027-01-01, and both models load in the app's own
code.

## Embedding profiles
Served by `llama-server` for the Retrieval benchmark
([llama-cpp.md](llama-cpp.md#embedding-profiles)); not needed for anything else. Both files (1.7 GiB, Apache
2.0) were downloaded and their SHA-256 checked on 2027-01-01.

### Qwen3 Embedding 0.6B (`qwen3-embed-f16`, `qwen3-embed-q8`)
```
hf download Qwen/Qwen3-Embedding-0.6B-GGUF --local-dir ~/models/qwen3-embedding-0.6b --include "*.gguf"
```

## Retired profiles
Needed only to restore a profile retired on 2026-12-24.

### Qwen 3.8 27B (`qwen38`)
```
hf download unsloth/Qwen3.8-27B-GGUF --local-dir ~/models/qwen38-27b --include "*UD-Q3_K_XL*"
```

### Qwen 3.6 35B A3B (`qwen36`)
```
hf download unsloth/Qwen3.6-35B-A3B-GGUF --local-dir ~/models/qwen36-35b-a3b --include "*UD-Q4_K_XL*"
```

### Qwen 2.5 Coder 7B (`qwen25c`)
```
hf download unsloth/Qwen2.5-Coder-7B-Instruct-GGUF --local-dir ~/models/qwen25-coder-7b --include "*Q4_K_M*"
```

### Qwen 3 Coder 30B A3B (`qwen3c`)
```
hf download unsloth/Qwen3-Coder-30B-A3B-Instruct-GGUF --local-dir ~/models/qwen3-coder-30b-a3b --include "*Q4_1*"
```
