"""retrieval/prefixes.py - the instruction an embedding model expects in front of a query.

Some models are trained with a task instruction before every query and none
before a document, and retrieve worse without it. It belongs to the model, so
it follows the model chosen in Admin > Settings > Documents: a fixed setting
would go on being sent to the next model. Setting RAG_EMBEDDING_QUERY_PREFIX
overrides it for every model, and an empty value sends none.
"""

from __future__ import annotations

from typing import Final

#: What a caller passes for a query when no prefix was configured: the embedding function puts in the model's own.
MODEL_QUERY_PREFIX: Final = "<the embedding model's own query prefix>"

#: The `query` prompt in Qwen3-Embedding's own config_sentence_transformers.json. No space after `Query:`.
QWEN3_QUERY_PREFIX: Final = (
    'Instruct: Given a web search query, retrieve relevant passages that answer the query\nQuery:'
)


def query_prefix(model: str | None) -> str | None:
    """The prefix `model` was trained to see before a query, or None.

    Matched inside the name, because the same model is named differently by
    the Hugging Face cache, a local path and a server.
    """
    return QWEN3_QUERY_PREFIX if 'qwen3-embedding' in (model or '').lower() else None


def resolve(prefix: str | None, model: str | None) -> str | None:
    """`prefix` as it is sent: the model's own where the caller left it to the model."""
    return query_prefix(model) if prefix == MODEL_QUERY_PREFIX else prefix
