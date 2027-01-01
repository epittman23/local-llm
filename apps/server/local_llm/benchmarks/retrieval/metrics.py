"""benchmarks/retrieval/metrics.py - how well one query's results answer it.

The app returns chunks and the datasets judge documents, so a ranking of
chunks is first made one of documents: each at the place of its best chunk.
Without that, two chunks of one right document would count twice.

A setup that returns 3 chunks was never asked for a 5th result, so recall@5
and recall@10 are None for it, not its recall@3 under another name. nDCG@10 and
the reciprocal rank are given for what was returned; `depth`, kept beside
them, says how much that was.
"""

from __future__ import annotations

import math
from collections.abc import Collection, Iterable, Sequence

RECALL_AT = (1, 3, 5, 10)
NDCG_AT = 10


def documents_in_order(chunk_documents: Iterable[str]) -> list[str]:
    """The documents of a ranking of chunks, best first, each once."""
    return list(dict.fromkeys(chunk_documents))


def score(ranked: Sequence[str], relevant: Collection[str], depth: int) -> dict[str, float | None]:
    """One query's scores. `ranked` holds documents, each once; `depth` is how many chunks the setup returns."""
    if not relevant:
        raise ValueError('a query without a judged document cannot be scored')
    if len(set(ranked)) != len(ranked):
        raise ValueError('a document is ranked twice')
    hits = [document in relevant for document in ranked]
    out: dict[str, float | None] = {
        f'recall_at_{k}': sum(hits[:k]) / len(relevant) if k <= depth else None for k in RECALL_AT
    }
    gained = sum(1 / math.log2(place + 2) for place, hit in enumerate(hits[:NDCG_AT]) if hit)
    best = sum(1 / math.log2(place + 2) for place in range(min(len(relevant), NDCG_AT)))
    out['ndcg_at_10'] = gained / best
    out['reciprocal_rank'] = next((1 / (place + 1) for place, hit in enumerate(hits) if hit), 0.0)
    return out


def mean(scores: Sequence[dict[str, float | None]]) -> dict[str, float | None]:
    """Each score's mean over the queries; None where the setup does not have it."""
    if not scores:
        return {}
    out: dict[str, float | None] = {}
    for name in scores[0]:
        values = [value for row in scores if (value := row[name]) is not None]
        out[name] = sum(values) / len(values) if len(values) == len(scores) else None
    return out


def paired(
    baseline: dict[str, dict], other: dict[str, dict], *, resamples: int = 5000, seed: int = 0
) -> dict[str, dict | None]:
    """Each score's mean difference from the baseline over the same queries, with a 95% bootstrap interval.

    Query by query, because queries differ far more in difficulty than setups
    do in quality. None for a score either setup does not have.
    """
    import numpy as np

    if set(baseline) != set(other):
        raise ValueError('the two runs did not answer the same queries')
    queries = sorted(baseline)
    picks = np.random.default_rng(seed).integers(0, len(queries), (resamples, len(queries)))
    out: dict[str, dict | None] = {}
    for name in baseline[queries[0]]:
        pairs = [(other[q][name], baseline[q][name]) for q in queries]
        if any(a is None or b is None for a, b in pairs):
            out[name] = None
            continue
        differences = np.array([a - b for a, b in pairs], dtype=float)
        low, high = np.percentile(differences[picks].mean(axis=1), [2.5, 97.5])
        out[name] = {
            'mean': float(differences.mean()),
            'low': float(low),
            'high': float(high),
            'better': int((differences > 0).sum()),
            'worse': int((differences < 0).sum()),
        }
    return out
