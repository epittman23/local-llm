"""Vector search returns a collection's true nearest chunks, not an index's guess.

The `ivfflat` index on `document_chunk` is approximate: it looks in one list
of 100, across every collection, and its lists are drawn while the table is
empty. Postgres prefers it once a collection is large and the table has been
analyzed. These tests make the planner prefer it for a small one.

They run on a fresh Postgres with pgvector (TEST_DATABASE_URL; CI provides one).
"""

import random

import pytest
from sqlalchemy import event
from test_schema_drift import fresh_database

from local_llm.retrieval.vector.dbs import pgvector

__all__ = ['fresh_database']

CHUNKS = 400
DIMENSIONS = 32


def _vector(rng):
    return [rng.gauss(0, 1) for _ in range(DIMENSIONS)]


def _cosine(a, b):
    def dot(x, y):
        return sum(i * j for i, j in zip(x, y, strict=True))

    return dot(a, b) / (dot(a, a) * dot(b, b)) ** 0.5


@pytest.fixture
def client(fresh_database, monkeypatch):
    monkeypatch.setattr(pgvector, 'PGVECTOR_DB_URL', fresh_database)
    monkeypatch.setattr(pgvector, 'PGVECTOR_PGCRYPTO', False)
    monkeypatch.setattr(pgvector, 'PGVECTOR_CREATE_EXTENSION', True)
    monkeypatch.setattr(pgvector, 'PGVECTOR_INDEX_METHOD', '')
    client = pgvector.PgvectorClient()
    engine = client.session.get_bind()

    @event.listens_for(engine, 'begin')
    def prefer_an_index_that_gives_the_order(connection):
        for other_way in ('seqscan', 'bitmapscan', 'sort'):
            connection.exec_driver_sql(f'SET LOCAL enable_{other_way} = off')

    try:
        yield client
    finally:
        client.session.remove()
        engine.dispose()


def _true_and_found(client):
    rng = random.Random(0)
    chunks = {f'chunk-{i}': _vector(rng) for i in range(CHUNKS)}
    client.insert('kb', [{'id': name, 'text': name, 'vector': list(v), 'metadata': {}} for name, v in chunks.items()])
    queries = [_vector(rng) for _ in range(10)]
    true = [sorted(chunks, key=lambda name: -_cosine(query, chunks[name]))[:10] for query in queries]
    found = client.search('kb', vectors=[list(q) for q in queries], limit=10)
    return true, found.ids


def test_a_search_finds_the_true_nearest_chunks_on_postgres(client):
    true, found = _true_and_found(client)
    assert found == true


def test_an_index_method_chosen_in_the_environment_is_still_used_on_postgres(client, monkeypatch):
    monkeypatch.setattr(pgvector, 'PGVECTOR_INDEX_METHOD', 'ivfflat')
    true, found = _true_and_found(client)
    # The approximate index misses some: it was asked for, and the test above can tell the two apart.
    assert found != true
