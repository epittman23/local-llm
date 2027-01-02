"""benchmarks/retrieval/runner.py - ask one question of one setup, through the app's own retrieval.

Nothing of the search is copied here. Documents go in through
`save_docs_to_vector_db`, as an upload does, and queries through
`query_collection_with_hybrid_search` or `query_collection`, as a chat's do, so
a change to either is measured without anyone porting it. Three things differ:

- the models are this run's own, in a stand-in request, or the embedding model
  this backend serves: the ones chats use, on `app.state`, are never touched,
  nor are the stored settings;
- the collection is the run's own and is dropped by whoever made it;
- a failed step raises instead of being worked around (retrieval/strict.py).

Setups whose chunks and vectors would be the same share one index, because
embedding is what takes the time.
"""

from __future__ import annotations

import asyncio
import gc
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from types import SimpleNamespace
from typing import Any

from local_llm.benchmarks.retrieval import metrics
from local_llm.benchmarks.retrieval.dataset import Question
from local_llm.benchmarks.retrieval.setup import RetrievalSetup, ServedEmbedder, SetupRefused, cached_config

#: Documents indexed between two looks at the cancel flag: few, so a backend shutdown need not wait long.
BATCH = 4

Progress = Callable[[dict], Awaitable[None]]


class Stopped(Exception):
    """The run was cancelled."""


@dataclass
class Index:
    collection: str
    chunks: int
    seconds: float


@dataclass
class Answer:
    query_id: str
    documents: list[str]
    chunks: int
    seconds: float
    scores: dict[str, float | None]


def check_on_disk(model: str) -> None:
    """Refuse a model that was never downloaded: a run does not fetch one.

    Its config.json stands for it. Asking for the whole repository would refuse
    bge-m3, which the guide downloads without its ONNX files and pictures.
    """
    from pathlib import Path

    if not Path(model).is_dir() and cached_config(model) is None:
        raise SetupRefused(f'{model} is not in the Hugging Face cache; docs/guides/model-downloads.md has the command')


async def check_served(served: ServedEmbedder) -> None:
    """Refuse a server that is still loading, or that is not the one this backend started."""
    import aiohttp

    try:
        async with (
            aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=10)) as session,
            session.get(f'{served.url}/models') as response,
        ):
            names = [m['id'] for m in (await response.json())['data']] if response.status == 200 else None
    except (aiohttp.ClientError, OSError, TimeoutError, ValueError, KeyError) as exc:
        raise SetupRefused(
            f'the embedding server does not answer (is it still starting?): {exc or type(exc).__name__}'
        ) from exc
    if names is None:
        raise SetupRefused(f'the embedding model {served.alias} is still loading')
    if served.alias not in names:
        raise SetupRefused(f'the embedding server answers as {", ".join(names)}, not as {served.alias}')


async def served_build(served: ServedEmbedder) -> str:
    """The llama.cpp build the server is running, as it says itself: the one on disk may be newer."""
    import aiohttp

    async with (
        aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=10), raise_for_status=True) as session,
        session.get(f'{served.url.removesuffix("/v1")}/props') as response,
    ):
        return (await response.json())['build_info']


def _as_format(model: Any, number_format: str) -> tuple[Any, str]:
    """The model in the number format asked for, and the format it then has."""
    if not hasattr(model, 'parameters'):
        raise SetupRefused(f'{type(model).__name__} models cannot be measured: their number format is not known')
    if number_format == 'float32':
        import torch

        model = model.to(torch.float32)
    return model, str(next(model.parameters()).dtype).removeprefix('torch.')


async def load_embedder(setup: RetrievalSetup) -> tuple[Any, str]:
    from local_llm.retrieval.vector.dbs.pgvector import VECTOR_LENGTH
    from local_llm.routers.retrieval import get_ef

    assert setup.embedding_model
    if setup.served is not None:
        size = len(await _embed(setup, None, 1)('size'))
        _fits(setup, size, VECTOR_LENGTH)
        return None, 'served'
    await asyncio.to_thread(check_on_disk, setup.embedding_model)
    model = await asyncio.to_thread(get_ef, '', setup.embedding_model, False)
    if model is None:
        raise SetupRefused(f'{setup.embedding_model} did not load; the backend log says why')
    _fits(setup, len(await asyncio.to_thread(model.encode, 'size')), VECTOR_LENGTH)
    return _as_format(model, setup.embedding_format)


def _fits(setup: RetrievalSetup, size: int, kept: int) -> None:
    if size > kept:
        raise SetupRefused(
            f'{setup.embedding_model} gives {size} dimensions and the vector store keeps {kept}: '
            'the rest would be cut off'
        )


def _embed(setup: RetrievalSetup, embedder, batch_size: int) -> Any:
    """The app's own embedding function, over the loaded model or the server."""
    from local_llm.retrieval.utils import get_embedding_function

    engine, url = ('', '') if setup.served is None else ('openai', setup.served.url)
    return get_embedding_function(engine, setup.embedding_model, embedder, url, '', batch_size)


async def load_reranker(setup: RetrievalSetup) -> tuple[Any, str | None]:
    from local_llm.routers.retrieval import get_rf

    if not setup.hybrid or not setup.reranking_model:
        return None, None
    await asyncio.to_thread(check_on_disk, setup.reranking_model)
    model = await asyncio.to_thread(get_rf, '', setup.reranking_model, auto_update=False)
    return _as_format(model, setup.reranking_format)


def _config(config, setup: RetrievalSetup) -> Any:
    """A copy of the app's retrieval settings with the setup's in them; a plain one, which cannot be saved."""
    config = SimpleNamespace(**{key: value for key, value in vars(config).items() if not key.startswith('_')})
    setup.apply(config)
    return config


async def build_index(
    question: Question, setup: RetrievalSetup, embedder, config, collection: str, progress: Progress, should_stop
) -> Index:
    """Put the question's documents into `collection` as an upload would."""
    from langchain_core.documents import Document

    from local_llm.retrieval.strict import failures_raise
    from local_llm.retrieval.vector.async_client import ASYNC_VECTOR_DB_CLIENT
    from local_llm.routers.retrieval import save_docs_to_vector_db

    config = _config(config, setup)
    request: Any = SimpleNamespace(
        app=SimpleNamespace(state=SimpleNamespace(ef=embedder, main_loop=asyncio.get_running_loop()))
    )
    ids = list(question.documents)
    started = time.perf_counter()
    for first in range(0, len(ids), BATCH):
        if should_stop():
            raise Stopped()
        batch = [
            Document(page_content=question.documents[i], metadata={'source': i, 'name': i})
            for i in ids[first : first + BATCH]
        ]
        with failures_raise():
            await asyncio.to_thread(save_docs_to_vector_db, request, batch, collection, config, add=True)
        await progress({'type': 'indexed', 'done': first + len(batch), 'total': len(ids)})
    seconds = time.perf_counter() - started
    with failures_raise():
        stored = await ASYNC_VECTOR_DB_CLIENT.get(collection_name=collection)
    ids_stored = stored.ids[0] if stored and stored.ids else []
    sources = {m['source'] for m in stored.metadatas[0]} if stored and stored.metadatas else set()
    if sources != set(ids):
        raise RuntimeError(f'{len(ids) - len(sources)} of {len(ids)} documents did not reach the index')
    return Index(collection, len(ids_stored), seconds)


async def ask_all(
    question: Question,
    setup: RetrievalSetup,
    embedder,
    reranker,
    config,
    collection: str,
    progress: Progress,
    should_stop,
) -> list[Answer]:
    """Ask every query, one at a time so that each one's time is its own, and score what comes back."""
    from local_llm.retrieval.strict import failures_raise
    from local_llm.retrieval.utils import (
        get_reranking_function,
        query_collection,
        query_collection_with_hybrid_search,
    )

    top_k, top_k_reranker, threshold = setup.top_k, setup.top_k_reranker, setup.relevance_threshold
    weight, enriched = setup.keyword_weight, setup.enriched_texts
    if top_k is None or top_k_reranker is None or threshold is None or weight is None or enriched is None:
        raise ValueError('the setup has unset fields: fill it first')
    config = _config(config, setup)
    embed = _embed(setup, embedder, config.RAG_EMBEDDING_BATCH_SIZE)
    rerank = get_reranking_function('', setup.reranking_model, reranker, config.RAG_RERANKING_BATCH_SIZE)

    async def search(text: str) -> dict:
        if setup.hybrid:
            return await query_collection_with_hybrid_search(
                collection_names=[collection],
                queries=[text],
                embedding_function=embed,
                k=top_k,
                reranking_function=rerank,
                k_reranker=top_k_reranker,
                r=threshold,
                hybrid_bm25_weight=weight,
                enable_enriched_texts=enriched,
            )
        return await query_collection(
            None,
            collection_names=[collection],
            queries=[text],
            embedding_function=embed,
            k=top_k,
            allow_hybrid=False,
        )

    answers = []
    depth = setup.depth()
    with failures_raise():
        # The first search also warms the models up; its time would count against one query.
        await search(next(iter(question.queries.values())))
        for n, (query_id, text) in enumerate(question.queries.items(), 1):
            if should_stop():
                raise Stopped()
            started = time.perf_counter()
            found = await search(text)
            seconds = time.perf_counter() - started
            if found.get('fallback'):
                raise RuntimeError(f'the search fell back to {found["fallback"]!r} ranking')
            chunks = [m['source'] for m in found['metadatas'][0]]
            documents = metrics.documents_in_order(chunks)
            scores = metrics.score(documents, question.relevant[query_id], depth)
            answers.append(Answer(query_id, documents, len(chunks), seconds, scores))
            await progress({'type': 'asked', 'done': n, 'total': len(question.queries)})
    return answers


async def drop(collection: str) -> None:
    from local_llm.retrieval.vector.async_client import ASYNC_VECTOR_DB_CLIENT

    await ASYNC_VECTOR_DB_CLIENT.delete_collection(collection_name=collection)


def free_memory() -> None:
    """Give back a model that nothing refers to any more: each holds 1 to 2 GB."""
    gc.collect()
