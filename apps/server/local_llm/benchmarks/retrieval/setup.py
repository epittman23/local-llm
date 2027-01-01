"""benchmarks/retrieval/setup.py - one way of searching, as the benchmark names and fingerprints it.

`RetrievalSetup` holds every retrieval setting that can change which passages
come back. Left unset, each takes what Admin > Settings > Documents has now, so
an empty setup is the app as it is configured. `fingerprint()` adds what the
code decides (the prefixes, the loaded number formats, the index), and its sha
is what results are grouped by.

Only models loaded in this process are accepted: an embedding or reranking
service is refused, so no run sends the dataset anywhere or costs money.
"""

from __future__ import annotations

import hashlib
import json
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

#: 'stored' loads a model as its weights were saved; Qwen3's are bfloat16, which this CPU runs slowly.
NumberFormat = Literal['stored', 'float32']

#: Each field, and the key it has in the app's RetrievalConfig.
CONFIG_KEYS = {
    'embedding_model': 'RAG_EMBEDDING_MODEL',
    'text_splitter': 'TEXT_SPLITTER',
    'markdown_headers': 'ENABLE_MARKDOWN_HEADER_TEXT_SPLITTER',
    'chunk_size': 'CHUNK_SIZE',
    'chunk_overlap': 'CHUNK_OVERLAP',
    'chunk_min_size_target': 'CHUNK_MIN_SIZE_TARGET',
    'hybrid': 'ENABLE_RAG_HYBRID_SEARCH',
    'keyword_weight': 'HYBRID_BM25_WEIGHT',
    'enriched_texts': 'ENABLE_RAG_HYBRID_SEARCH_ENRICHED_TEXTS',
    'top_k': 'TOP_K',
    'top_k_reranker': 'TOP_K_RERANKER',
    'relevance_threshold': 'RELEVANCE_THRESHOLD',
    'reranking_model': 'RAG_RERANKING_MODEL',
}
#: What decides the stored chunks and their vectors: setups that share these share one index.
INDEX_FIELDS = (
    'embedding_model',
    'embedding_format',
    'text_splitter',
    'markdown_headers',
    'chunk_size',
    'chunk_overlap',
    'chunk_min_size_target',
)


class SetupRefused(Exception):
    """A setup that cannot be measured, and why."""


class RetrievalSetup(BaseModel):
    label: str | None = Field(default=None, max_length=80)
    embedding_model: str | None = Field(default=None, min_length=1)
    embedding_format: NumberFormat = 'stored'
    text_splitter: Literal['', 'character', 'token', 'token_transformers'] | None = None
    markdown_headers: bool | None = None
    chunk_size: int | None = Field(default=None, ge=50, le=100_000)
    chunk_overlap: int | None = Field(default=None, ge=0)
    chunk_min_size_target: int | None = Field(default=None, ge=0)
    hybrid: bool | None = None
    keyword_weight: float | None = Field(default=None, ge=0, le=1)
    enriched_texts: bool | None = None
    top_k: int | None = Field(default=None, ge=1, le=200)
    top_k_reranker: int | None = Field(default=None, ge=1, le=200)
    relevance_threshold: float | None = Field(default=None, ge=0, le=1)
    #: '' is no reranker: a hybrid search then orders its candidates by embedding similarity.
    reranking_model: str | None = None
    reranking_format: NumberFormat = 'stored'

    model_config = ConfigDict(extra='forbid')

    @model_validator(mode='after')
    def _overlap_fits(self):
        if self.chunk_size is not None and self.chunk_overlap is not None and self.chunk_overlap >= self.chunk_size:
            raise ValueError('chunk_overlap must be smaller than chunk_size')
        return self

    def filled(self, config) -> RetrievalSetup:
        """This setup with every unset field taken from the app's RetrievalConfig."""
        stored = {field: getattr(config, key) for field, key in CONFIG_KEYS.items() if getattr(self, field) is None}
        changed_embedder = self.embedding_model not in (None, config.RAG_EMBEDDING_MODEL)
        if config.RAG_EMBEDDING_ENGINE and not changed_embedder:
            raise SetupRefused(
                f'the configured embedding engine is {config.RAG_EMBEDDING_ENGINE!r}: name an embedding_model that '
                'this backend can load itself'
            )
        if config.RAG_RERANKING_ENGINE and self.reranking_model is None and config.ENABLE_RAG_HYBRID_SEARCH:
            raise SetupRefused(
                f'the configured reranking engine is {config.RAG_RERANKING_ENGINE!r}: name a reranking_model that '
                "this backend can load itself, or '' for none"
            )
        stored = {
            k: ('' if v is None else v) if k in ('reranking_model', 'text_splitter') else v for k, v in stored.items()
        }
        filled = RetrievalSetup(**{**self.model_dump(), **stored})
        if not filled.embedding_model:
            raise SetupRefused('no embedding model is configured')
        return filled

    def depth(self) -> int:
        """How many chunks a search returns at most."""
        assert self.top_k is not None and self.top_k_reranker is not None
        return min(self.top_k, self.top_k_reranker) if self.hybrid else self.top_k

    def apply(self, config) -> None:
        """Put this filled setup into `config`, a copy made for the run. Never saved."""
        for field, key in CONFIG_KEYS.items():
            setattr(config, key, getattr(self, field))
        config.RAG_EMBEDDING_ENGINE = ''
        config.RAG_RERANKING_ENGINE = ''

    def index_key(self) -> tuple:
        return tuple(getattr(self, field) for field in INDEX_FIELDS)


def fingerprint(setup: RetrievalSetup, *, embedding_dtype: str, reranking_dtype: str | None) -> dict:
    """Everything that decides a filled setup's results. What it does not use is left out, so it cannot split them."""
    from local_llm.config import PGVECTOR_INDEX_METHOD, RAG_EMBEDDING_CONTENT_PREFIX, RAG_EMBEDDING_QUERY_PREFIX
    from local_llm.retrieval.prefixes import resolve

    out = setup.model_dump(exclude={'label', 'embedding_format', 'reranking_format'})
    if not setup.hybrid:
        # A vector search has no keywords, no reranker and no threshold.
        for unused in ('keyword_weight', 'enriched_texts', 'top_k_reranker', 'relevance_threshold', 'reranking_model'):
            del out[unused]
        reranking_dtype = None
    out['text_splitter'] = out['text_splitter'] or 'character'
    out['embedding_dtype'] = embedding_dtype
    out['reranking_dtype'] = reranking_dtype
    out['query_prefix'] = resolve(RAG_EMBEDDING_QUERY_PREFIX, setup.embedding_model) or ''
    out['content_prefix'] = RAG_EMBEDDING_CONTENT_PREFIX or ''
    out['vector_index'] = PGVECTOR_INDEX_METHOD or 'exact'
    return out


def sha(fingerprinted: dict) -> str:
    return hashlib.sha256(json.dumps(fingerprinted, sort_keys=True).encode()).hexdigest()[:16]
