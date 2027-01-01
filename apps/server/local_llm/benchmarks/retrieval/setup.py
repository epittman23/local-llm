"""benchmarks/retrieval/setup.py - one way of searching, as the benchmark names and fingerprints it.

`RetrievalSetup` holds every retrieval setting that can change which passages
come back. Left unset, each takes what Admin > Settings > Documents has now, so
an empty setup is the app as it is configured. `fingerprint()` adds what the
code decides (the prefixes, the loaded number formats, the index), and its sha
is what results are grouped by.

The models are loaded in this process, or the embedding model is the one this
backend serves on loopback (routers/benchmarks/embedder.py). Any other embedding
or reranking service is refused, so no run sends the dataset anywhere or costs money.
"""

from __future__ import annotations

import hashlib
import json
import os
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, PrivateAttr, ValidationError, model_validator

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
    'tokenizer',
    'markdown_headers',
    'chunk_size',
    'chunk_overlap',
    'chunk_min_size_target',
)
#: The setting that names what a token splitter counts with.
TOKENIZER_KEYS = {'token': 'TIKTOKEN_ENCODING_NAME', 'token_transformers': 'RAG_TOKENIZER_MODEL'}


class SetupRefused(Exception):
    """A setup that cannot be measured, and why."""


@dataclass(frozen=True)
class ServedEmbedder:
    """The embedding model this backend is serving: where, and as which configuration."""

    profile: str
    alias: str
    #: Names the weights file, the pooling and every launch flag.
    config_id: str
    url: str


class RetrievalSetup(BaseModel):
    label: str | None = Field(default=None, max_length=80)
    embedding_model: str | None = Field(default=None, min_length=1)
    embedding_format: NumberFormat = 'stored'
    #: The embedding profile being served, used in place of a model loaded here.
    embedding_server: str | None = Field(default=None, min_length=1)
    text_splitter: Literal['', 'character', 'token', 'token_transformers'] | None = None
    #: What a token splitter counts with: a tiktoken encoding, or a model ('' is the embedding model's own).
    tokenizer: str | None = None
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
    _served: ServedEmbedder | None = PrivateAttr(default=None)

    @model_validator(mode='after')
    def _overlap_fits(self):
        if self.chunk_size is not None and self.chunk_overlap is not None and self.chunk_overlap >= self.chunk_size:
            raise ValueError('chunk_overlap must be smaller than chunk_size')
        return self

    @property
    def served(self) -> ServedEmbedder | None:
        """The server a filled setup embeds with; None when its model is loaded here."""
        return self._served

    def _check_server(self, served: ServedEmbedder | None) -> ServedEmbedder:
        from local_llm.config import RAG_EMBEDDING_PREFIX_FIELD_NAME

        if served is None or served.profile != self.embedding_server:
            raise SetupRefused(f'the embedding profile {self.embedding_server!r} is not being served')
        if self.embedding_model not in (None, served.alias) or self.embedding_format != 'stored':
            raise SetupRefused(
                'embedding_server decides the embedding model and its number format: leave those fields out'
            )
        if RAG_EMBEDDING_PREFIX_FIELD_NAME is not None:
            raise SetupRefused(
                'RAG_EMBEDDING_PREFIX_FIELD_NAME is set, and llama-server ignores such a field: '
                "queries would go without the model's instruction"
            )
        return served

    def filled(self, config, served: ServedEmbedder | None = None) -> RetrievalSetup:
        """This setup with every unset field taken from the app's RetrievalConfig, and `served` if it asks for it."""
        server = self._check_server(served) if self.embedding_server is not None else None
        stored = {field: getattr(config, key) for field, key in CONFIG_KEYS.items() if getattr(self, field) is None}
        changed_embedder = self.embedding_model not in (None, config.RAG_EMBEDDING_MODEL)
        if config.RAG_EMBEDDING_ENGINE and not changed_embedder and server is None:
            raise SetupRefused(
                f'the configured embedding engine is {config.RAG_EMBEDDING_ENGINE!r}: name an embedding_model that '
                'this backend can load itself'
            )
        hybrid = config.ENABLE_RAG_HYBRID_SEARCH if self.hybrid is None else self.hybrid
        if config.RAG_RERANKING_ENGINE and self.reranking_model is None and hybrid:
            raise SetupRefused(
                f'the configured reranking engine is {config.RAG_RERANKING_ENGINE!r}: name a reranking_model that '
                "this backend can load itself, or '' for none"
            )
        stored = {
            k: ('' if v is None else v) if k in ('reranking_model', 'text_splitter') else v for k, v in stored.items()
        }
        splitter = self.text_splitter if self.text_splitter is not None else stored['text_splitter']
        if splitter not in TOKENIZER_KEYS:
            stored['tokenizer'] = ''
        elif self.tokenizer is None:
            stored['tokenizer'] = str(getattr(config, TOKENIZER_KEYS[splitter]) or '')
        fields = {**self.model_dump(), **stored}
        if server is not None:
            fields['embedding_model'] = server.alias
            if splitter == 'token_transformers' and not fields['tokenizer']:
                raise SetupRefused("name a tokenizer: a served model's own cannot be loaded here")
        if not fields['markdown_headers']:
            # Only the Markdown splitter merges chunks that are too small.
            fields['chunk_min_size_target'] = 0
        try:
            filled = RetrievalSetup(**fields)
        except ValidationError as exc:
            # Possible only with the app's values filled in, such as its overlap beside a smaller chunk size.
            why = '; '.join(f'{".".join(map(str, e["loc"]))} {e["msg"]}'.strip() for e in exc.errors())
            raise SetupRefused(f"with the app's settings filled in, this setup is not valid: {why}") from exc
        if not filled.embedding_model:
            raise SetupRefused('no embedding model is configured')
        filled._served = server
        return filled

    def depth(self) -> int:
        """How many chunks a search returns at most."""
        assert self.top_k is not None and self.top_k_reranker is not None
        return min(self.top_k, self.top_k_reranker) if self.hybrid else self.top_k

    def apply(self, config) -> None:
        """Put this filled setup into `config`, a copy made for the run. Never saved."""
        for field, key in CONFIG_KEYS.items():
            setattr(config, key, getattr(self, field))
        if self.text_splitter in TOKENIZER_KEYS:
            setattr(config, TOKENIZER_KEYS[self.text_splitter], self.tokenizer)
        config.RAG_EMBEDDING_ENGINE = ''
        if self._served is not None:
            # Never the stored address or key, which may be a paid service's.
            config.RAG_EMBEDDING_ENGINE = 'openai'
            config.RAG_OPENAI_API_BASE_URL = self._served.url
            config.RAG_OPENAI_API_KEY = ''
        config.RAG_RERANKING_ENGINE = ''

    def index_key(self) -> tuple:
        server = self._served.config_id if self._served is not None else None
        return (*(getattr(self, field) for field in INDEX_FIELDS), server)


def cached_config(model: str) -> Path | None:
    """The config.json of a model in the local cache, found as `get_model_path` looks for it; None without one."""
    from huggingface_hub import try_to_load_from_cache

    repo = model if '/' in model else f'sentence-transformers/{model}'
    found = try_to_load_from_cache(repo, 'config.json', cache_dir=os.getenv('SENTENCE_TRANSFORMERS_HOME'))
    return Path(found) if isinstance(found, str) else None


def revision(model: str) -> str | None:
    """The commit of a cached model; None for a folder of the user's own."""
    if Path(model).exists() or (found := cached_config(model)) is None:
        return None
    return found.parent.name


def fingerprint(setup: RetrievalSetup, *, embedding_dtype: str, reranking_dtype: str | None) -> dict:
    """Everything that decides a filled setup's results. What it does not use is left out, so it cannot split them."""
    from local_llm.config import (
        PGVECTOR_INDEX_METHOD,
        PGVECTOR_USE_HALFVEC,
        RAG_EMBEDDING_CONTENT_PREFIX,
        RAG_EMBEDDING_QUERY_PREFIX,
    )
    from local_llm.env import SENTENCE_TRANSFORMERS_CROSS_ENCODER_SIGMOID_ACTIVATION_FUNCTION
    from local_llm.retrieval.prefixes import resolve

    out = setup.model_dump(exclude={'label', 'embedding_format', 'reranking_format', 'embedding_server'})
    if setup.served is not None:  # left out otherwise, so a setup from before it keeps its sha
        out['embedding_server'] = setup.served.config_id
    if not setup.hybrid:
        # A vector search has no keywords, no reranker and no threshold.
        for unused in ('keyword_weight', 'enriched_texts', 'top_k_reranker', 'relevance_threshold', 'reranking_model'):
            del out[unused]
        reranking_dtype = None
    out['text_splitter'] = out['text_splitter'] or 'character'
    out['embedding_dtype'] = embedding_dtype
    out['embedding_revision'] = revision(setup.embedding_model or '')
    out['reranking_dtype'] = reranking_dtype
    if setup.hybrid and setup.reranking_model:
        out['reranking_revision'] = revision(setup.reranking_model)
        out['reranking_sigmoid'] = SENTENCE_TRANSFORMERS_CROSS_ENCODER_SIGMOID_ACTIVATION_FUNCTION
    out['query_prefix'] = resolve(RAG_EMBEDDING_QUERY_PREFIX, setup.embedding_model) or ''
    out['content_prefix'] = RAG_EMBEDDING_CONTENT_PREFIX or ''
    out['vector_index'] = PGVECTOR_INDEX_METHOD or 'exact'
    out['half_precision_vectors'] = PGVECTOR_USE_HALFVEC
    return out


def sha(fingerprinted: dict) -> str:
    return hashlib.sha256(json.dumps(fingerprinted, sort_keys=True).encode()).hexdigest()[:16]
