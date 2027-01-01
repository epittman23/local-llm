"""Revision d8e41f6a2c95 gives serving profiles a kind and seeds the two embedding ones.

Runs against a fresh Postgres database migrated to the revision before it, so
it needs TEST_DATABASE_URL, like test_schema_drift.py. CI provides one and
fails rather than skips without it. The definitions themselves are checked in
test_embedding_profiles.py.
"""

import os
import subprocess
import sys
import uuid
from pathlib import Path

import pytest
from sqlalchemy import create_engine, text
from sqlalchemy.engine import make_url

SERVER_DIR = Path(__file__).resolve().parents[1]
BEFORE = 'b5d20c8e7f31'
REVISION = 'd8e41f6a2c95'

# Runs in a subprocess, so the migrations run in a process with its own DATABASE_URL.
ALEMBIC = r"""
import sys
from alembic import command
from alembic.config import Config
from local_llm.env import PACKAGE_DIR

cfg = Config(str(PACKAGE_DIR / 'alembic.ini'))
cfg.set_main_option('script_location', str(PACKAGE_DIR / 'migrations'))
action, revision = sys.argv[1:3]
getattr(command, action)(cfg, revision)
"""


@pytest.fixture
def database_url():
    """A new database on the TEST_DATABASE_URL server, dropped afterwards."""
    url = os.environ.get('TEST_DATABASE_URL')
    if not url:
        if os.environ.get('CI'):
            pytest.fail('TEST_DATABASE_URL is not set; CI must run this test')
        pytest.skip('set TEST_DATABASE_URL to a throwaway Postgres + pgvector database to run this test')
    name = f'lllm_embedders_{uuid.uuid4().hex[:12]}'
    admin = create_engine(url, isolation_level='AUTOCOMMIT')
    with admin.connect() as conn:
        conn.execute(text(f'CREATE DATABASE {name}'))
    try:
        yield make_url(url).set(database=name).render_as_string(hide_password=False)
    finally:
        with admin.connect() as conn:
            conn.execute(text(f'DROP DATABASE IF EXISTS {name} WITH (FORCE)'))
        admin.dispose()


@pytest.fixture
def alembic(database_url, tmp_path):
    def run(action: str, revision: str) -> None:
        env = {
            **os.environ,
            'DATABASE_URL': database_url,
            'DATA_DIR': str(tmp_path),
            'HF_HUB_OFFLINE': '1',
            'ENABLE_DB_MIGRATIONS': 'false',
        }
        result = subprocess.run(
            [sys.executable, '-c', ALEMBIC, action, revision],
            cwd=SERVER_DIR,
            env=env,
            capture_output=True,
            text=True,
            timeout=600,
        )
        assert result.returncode == 0, result.stderr[-4000:]

    return run


@pytest.fixture
def engine(database_url, alembic):
    alembic('upgrade', BEFORE)
    engine = create_engine(database_url)
    yield engine
    engine.dispose()


def rows(engine, query: str) -> list[tuple]:
    with engine.connect() as conn:
        return [tuple(row) for row in conn.execute(text(query))]


def names(engine) -> set[str]:
    return {name for (name,) in rows(engine, 'SELECT name FROM benchmark_profile')}


SEEDED = {'qwen3-embed-q8', 'qwen3-embed-f16'}


def test_upgrade_seeds_the_embedders_and_every_other_profile_stays_a_chat_one(engine, alembic):
    before = names(engine)
    alembic('upgrade', REVISION)
    kinds = dict(rows(engine, 'SELECT name, kind FROM benchmark_profile'))
    assert {name for name, kind in kinds.items() if kind == 'embedding'} == SEEDED
    assert {name for name, kind in kinds.items() if kind == 'chat'} == before
    pooled = rows(
        engine,
        'SELECT p.kind, v.pooling FROM benchmark_profile p JOIN benchmark_profile_version v USING (profile_id)',
    )
    assert set(pooled) == {('chat', None), ('embedding', 'last')}


def test_running_the_upgrade_again_inserts_nothing(engine, alembic):
    alembic('upgrade', REVISION)
    first = rows(engine, 'SELECT * FROM benchmark_profile ORDER BY profile_id')
    alembic('stamp', BEFORE)
    alembic('upgrade', REVISION)
    assert rows(engine, 'SELECT * FROM benchmark_profile ORDER BY profile_id') == first


def test_downgrade_removes_the_unused_and_archives_an_embedder_the_owner_changed(engine, alembic):
    before = names(engine)
    alembic('upgrade', REVISION)
    with engine.begin() as conn:
        conn.execute(text("UPDATE benchmark_profile SET display_name = 'Mine' WHERE name = 'qwen3-embed-q8'"))
    alembic('downgrade', BEFORE)
    assert names(engine) == before | {'qwen3-embed-q8'}
    archived = "SELECT archived_at IS NOT NULL FROM benchmark_profile WHERE name = 'qwen3-embed-q8'"
    assert rows(engine, archived) == [(True,)]
    columns = "SELECT column_name FROM information_schema.columns WHERE table_name LIKE 'benchmark_profile%'"
    assert not {('kind',), ('pooling',)} & set(rows(engine, columns))
