"""retrieval/strict.py - whether a failed step of a search is an error or something to work around.

A chat works around failures: a reranker that raises is replaced by embedding
similarity, a hybrid search that fails by a vector one, a vector search that
fails by whatever else was found. A benchmark must not, or it would score the
workaround under the setup's name. Inside `failures_raise()` every such place
raises instead. It is a context variable, so it follows the search into its
tasks and worker threads and touches no other request.
"""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager
from contextvars import ContextVar

_strict: ContextVar[bool] = ContextVar('retrieval_failures_raise', default=False)


def strict() -> bool:
    return _strict.get()


@contextmanager
def failures_raise() -> Iterator[None]:
    token = _strict.set(True)
    try:
        yield
    finally:
        _strict.reset(token)
