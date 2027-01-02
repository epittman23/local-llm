# Backend dependencies

This repo has exactly one Python environment now:
`apps/server/.venv`, which `make backend` keeps in sync with
`apps/server/pyproject.toml` + `apps/server/uv.lock` (`uv sync --frozen`)
on every run. Those two files are the only place backend dependencies are
declared; add or change one with `uv add` / `uv lock` from `apps/server/`.
Write names in lowercase (`pyjwt`, not `PyJWT`): Dependabot's Brotli updates
failed from 2026-10-24 to 2026-12-24 because it added its new pin beside the
capitalised one instead of replacing it, so a critical fix never arrived.

The backend needs **Python 3.12**: `requires-python = ">= 3.12, < 3.13.0a1"`
(3.11 was listed until 2026-10-09, but the pinned scipy 1.18 already needed
3.12, so it never actually installed there). uv picks or downloads a 3.12
interpreter itself, so a newer system `python3` (3.15 on the current Ubuntu
26.04 machine) doesn't matter.

What the default install includes, and what it leaves out:

- **torch is the CPU build**, from the PyTorch CPU index (`[tool.uv.sources]`
  in `pyproject.toml`). It only runs sentence-transformers' embedding and
  reranking models here; llama-server does inference. A CUDA build added
  ~5 GB and competed with llama-server for VRAM.
- **pgvector is the only vector store.** It lives in the app's own Postgres.
  The twelve other stores the inherited code supported (Chroma, Milvus,
  Qdrant, Pinecone, Weaviate, Elasticsearch, OpenSearch, Oracle 23ai,
  MariaDB, openGauss, S3 Vectors, Valkey) were removed on 2026-10-17, along
  with their dependencies. Any other `VECTOR_DB` value stops startup.
- **Loaders and integrations this install doesn't use** (the Qdrant
  client for external knowledge connections, MongoDB, ColBERT, Azure
  Search, Playwright, unstructured) are in the `all` extra, not the default
  install.
  Each is imported only when configured, so nothing breaks without them;
  RAG uploads of `.rst`/`.xml` files report `unstructured` missing (Excel and
  PowerPoint fall back to pandas / python-pptx). Install them with
  `uv sync --extra all` from `apps/server/`.
- **`orjson`**, an optional faster JSON library behind the `ENABLE_ORJSON`
  setting, was removed with that setting on 2026-12-24: every release from
  3.10.6 to the latest, 3.13.0, has a critical advisory with no fix. The
  backend uses Python's own `json`. `pymilvus`, the last package that needed
  orjson, went the same day, with the option to connect an external Milvus
  knowledge base.
- **`nltk` and `RestrictedPython`** (unused, with unpatched advisories of
  their own) were removed on 2026-10-09.

Two dependencies exist for the Benchmarks section: `scikit-learn` grades the
DS-1000 SciPy/Sklearn problems (a direct dependency since 2027-01-01; it was only
sentence-transformers' before), and `pyyaml` is needed for DS-1000 items that round-trip through
YAML. scipy is a hard dependency (the Report page's request fails outright
without it), and so is statsmodels (added 2026-10-19), which supplies the
cluster-robust errors, Wilson intervals, exact McNemar and Holm behind Compare
and Report. The estimators that use it are imported on first use rather than
at backend startup, since statsmodels and the parts of scipy it loads take
about three seconds to import. matplotlib is installed by
default but optional in code (the report falls back to unicode plots).
`math-verify[antlr4_13_2]` (Apache-2.0, added 2026-12-08) grades MATH-500
answers by equivalence; the adapter pins its version, SymPy's and the ANTLR
runtime's, and a test fails when the installed ones differ.

### Optuna

`optuna` and `optuna-dashboard` (both MIT, pure Python, added 2026-10-28)
drive the Benchmarks > Pre-screen page. They bring in `bottle`; everything
else they need was already installed. Every pre-screen is an Optuna study,
and Optuna keeps its studies in the app's own Postgres, in a schema of their
own:

- **The `optuna` schema.** Migration `c8e1f5a2d907` creates it, empty.
  Optuna creates and migrates its tables inside it (`studies`, `trials`,
  `version_info`, its own `alembic_version`, ...). A separate schema is what
  keeps Optuna's `alembic_version` apart from the app's in `public`.
- **The search path is in the connection URL.**
  `benchmarks/prescreen/study.py` turns `DATABASE_URL` into a `psycopg` URL
  with `options=-csearch_path=optuna`. It has to be the URL:
  `RDBStorage.upgrade()` hands Alembic the bare URL, so a search path set
  any other way would let an Optuna schema upgrade run in `public`.
- **The pre-screen refuses** a `DATABASE_URL` that is not Postgres, and an
  app configured to run in the `optuna` schema itself (`DATABASE_SCHEMA`).
- **Optuna's own Alembic is a second migration authority**, confined to
  that schema. `uv.lock` pins Optuna, so its tables change only with a
  deliberate version bump. After a bump, the first pre-screen or dashboard
  start finds the stored version behind Optuna's head and upgrades the
  schema itself (`storage.upgrade()`), with a warning in the backend log.
  Nothing else needs doing; to check, compare
  `SELECT version_num FROM optuna.alembic_version` with
  `optuna.storages.RDBStorage(url).get_head_version()`.
- **Downgrading the app's migration** drops the schema with `CASCADE`. That
  removes only Optuna's copy of the studies; the `benchmark_prescreen_*`
  tables are the record.

## Runtime data (`DATA_DIR`)

Uploads, caches, the Benchmarks section's grader calibrations and LiveCodeBench's fetched increments (the other benchmarks are vendored), answer exports and
reports live under `DATA_DIR`. `make backend` pins it to `apps/server/data`
(gitignored) instead of relying on `env.py`'s default, because that default
is relative to the package and moved once already, when `apps/server/backend/`
was flattened; a moved default would silently start the backend on an empty
directory. Override it with `make backend DATA_DIR=/some/where`. Chats,
accounts, settings and benchmark results are in Postgres, not here.

## Offline model cache

`make backend` sets `HF_HUB_OFFLINE=1`, so the backend never reaches Hugging
Face at runtime. The sentence-transformers embedding model
(`RAG_EMBEDDING_MODEL`, default `BAAI/bge-m3`, about 2.2 GB, since 2027-01-01) and
any reranking model must therefore already be in the local Hugging Face cache.
(A backend started by hand without that variable downloads a missing model
itself, every file in the repository included.)
If one is missing, the backend still starts, but loading the embedding
function fails and knowledge uploads are not embedded. In Admin > Settings >
Documents, a missing embedding model is refused with an error that says
whether an earlier model is still in use; nothing is saved. A Documents save
loads the embedding model only when it changed or none is loaded (the Update
embedding model button always loads it), so while a newly chosen model is
missing the page's other settings cannot be saved either, unless retrieval is
bypassed. A blank local model name is refused. A reranking
model that cannot load is not refused: the save goes through with hybrid
search turned off, a warning names the model, and the toggle shows off. A
Web Search save reloads the reranker too, so it can give the same warning.
Reindex in the Danger Zone checks the embedding model embeds before it
deletes any vectors, and refuses with the reason if not. It still deletes
each collection before embedding it again, so a file that fails during the
run (a provider limit, an embedder that stops) loses its vectors; such files
are named in the result instead of a plain "Success".
The local Whisper model for speech to text (Admin > Settings > Audio, engine
"Whisper (Local)", default `base`) is a faster-whisper model in
`WHISPER_MODEL_DIR` (default `apps/server/data/cache/whisper/models`), not
in the Hugging Face cache, so fetch it there once, from `apps/server`:

```sh
HF_HUB_OFFLINE=0 .venv/bin/hf download Systran/faster-whisper-base --cache-dir data/cache/whisper/models
```

Each size name maps to a repository in faster-whisper's `_MODELS` list
(`faster_whisper/utils.py`); `small` is `Systran/faster-whisper-small`. An
Audio save loads the model only when the
local engine is chosen, its model changes, or the model field's "Update
model" button is used; a model that cannot load refuses the save with an
error naming it, and nothing is saved. Otherwise it loads on the first
transcription.
Fetch a model once with the backend's own `hf`, outside `make backend`:

```sh
cd apps/server
HF_HUB_OFFLINE=0 .venv/bin/hf download BAAI/bge-m3 --exclude "onnx/*" --exclude "imgs/*"
```

Give each pattern its own `--exclude`: `hf download` reads a second
pattern after one `--exclude` as a file name to fetch, and then downloads
only metadata. The models in use since 2026-10-24 (`BAAI/bge-m3` and
`BAAI/bge-reranker-v2-m3`) are in
[assistant-tools.md](assistant-tools.md#knowledge-retrieval), and every retrieval
model's command is in [model-downloads.md](model-downloads.md#retrieval-models).
