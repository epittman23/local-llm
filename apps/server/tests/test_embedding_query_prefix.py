"""The query instruction follows the embedding model, and the default model is the configured one (#1248)."""

from __future__ import annotations

import asyncio
import os
import subprocess
import sys

import pytest

from local_llm.retrieval import prefixes, utils


class _Encoder:
    """Stands in for a SentenceTransformer: records the prompt it is given."""

    def __init__(self):
        self.prompts = []

    def encode(self, text, batch_size, prompt=None):
        import numpy

        self.prompts.append(prompt)
        return numpy.zeros((len(text), 2) if isinstance(text, list) else 2)


QWEN = 'Qwen/Qwen3-Embedding-0.6B'


@pytest.mark.parametrize(
    ('model', 'prefix', 'sent'),
    [
        (QWEN, prefixes.MODEL_QUERY_PREFIX, prefixes.QWEN3_QUERY_PREFIX),
        ('BAAI/bge-m3', prefixes.MODEL_QUERY_PREFIX, None),
        # A document: callers pass the content prefix, which is unset.
        (QWEN, None, None),
        # A configured prefix wins, and an empty one switches the model's own off.
        (QWEN, 'search: ', 'search: '),
        (QWEN, '', None),
    ],
)
def test_the_in_process_model_gets_its_own_query_prefix(model, prefix, sent):
    encoder = _Encoder()
    embed = utils.get_embedding_function('', model, encoder, '', '', 1)
    asyncio.run(embed('question', prefix))
    assert encoder.prompts == [sent]


def test_a_served_model_gets_the_same_text_in_front_of_queries_only(monkeypatch):
    sent = []

    async def batch(model, texts, url, key, prefix, user):
        sent.extend(texts)
        return [[0.0] for _ in texts]

    monkeypatch.setattr(utils, 'agenerate_openai_batch_embeddings', batch)
    embed = utils.get_embedding_function('openai', 'qwen3-embedding-0.6b-q8', None, 'http://x', '', 8)
    asyncio.run(embed('question', prefixes.MODEL_QUERY_PREFIX))
    asyncio.run(embed(['one', 'two'], prefixes.MODEL_QUERY_PREFIX))
    asyncio.run(embed(['document'], None))
    instruction = prefixes.QWEN3_QUERY_PREFIX
    assert sent == [f'{instruction}question', f'{instruction}one', f'{instruction}two', 'document']


@pytest.mark.parametrize(
    ('env', 'expected'),
    [
        ({}, ('BAAI/bge-m3', prefixes.MODEL_QUERY_PREFIX, None)),
        ({'RAG_EMBEDDING_QUERY_PREFIX': ''}, ('BAAI/bge-m3', '', None)),
        ({'RAG_EMBEDDING_QUERY_PREFIX': 'search: '}, ('BAAI/bge-m3', 'search: ', None)),
    ],
)
def test_a_fresh_install_starts_on_the_configured_model(env, expected):
    clean = {k: v for k, v in os.environ.items() if not k.startswith('RAG_EMBEDDING')}
    code = (
        'from local_llm import config as c; '
        'print("RESULT", repr((c.RAG_EMBEDDING_MODEL, c.RAG_EMBEDDING_QUERY_PREFIX, c.RAG_EMBEDDING_CONTENT_PREFIX)))'
    )
    done = subprocess.run([sys.executable, '-c', code], env={**clean, **env}, capture_output=True, text=True)
    assert f'RESULT {expected!r}' in done.stdout, done.stderr[-2000:]
