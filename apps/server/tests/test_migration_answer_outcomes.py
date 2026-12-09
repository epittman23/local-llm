"""Revision 7d2b9e4a1c58 lets benchmark_result hold the outcomes fail_answer and no_answer.

Migrates a fresh database to the revision before it (7a9807e21ba6),
checks the old constraint refuses the new outcomes, upgrades, and checks the
new constraint takes them and still refuses anything else. The downgrade
restores the old list, and refuses while a row holds a new outcome. See
docs/plans/math-stats-benchmarks.md, M4.

Runs on a fresh SQLite file, and also on a fresh database of the throwaway
Postgres that TEST_DATABASE_URL names (as test_schema_drift.py needs), which CI
always provides.
"""

import os
import subprocess
import sys
import uuid
from pathlib import Path

import pytest
from sqlalchemy import create_engine, text
from sqlalchemy.engine import make_url
from sqlalchemy.exc import IntegrityError

SERVER_DIR = Path(__file__).resolve().parents[1]
BEFORE = '7a9807e21ba6'
REVISION = '7d2b9e4a1c58'
OLD = ('pass', 'fail_assert', 'fail_error', 'fail_timeout', 'no_code', 'skipped')
NEW = ('fail_answer', 'no_answer')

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


# The migration is written for both databases the app can run on: SQLite copies
# the table (batch mode) where Postgres alters the constraint. Postgres joins in
# wherever TEST_DATABASE_URL names a throwaway server, as CI always does.
BACKENDS = ['sqlite', *(['postgres'] if os.environ.get('TEST_DATABASE_URL') else [])]


@pytest.fixture(params=BACKENDS)
def database_url(request, tmp_path):
    """A new database, dropped afterwards."""
    if request.param == 'sqlite':
        yield f'sqlite:///{tmp_path}/outcomes.db'
        return
    url = os.environ['TEST_DATABASE_URL']
    name = f'lllm_outcomes_{uuid.uuid4().hex[:12]}'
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
    def run(action: str, revision: str, check: bool = True) -> subprocess.CompletedProcess:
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
        if check:
            assert result.returncode == 0, result.stderr[-4000:]
        return result

    return run


@pytest.fixture
def engine(database_url, alembic):
    alembic('upgrade', BEFORE)
    engine = create_engine(database_url)
    yield engine
    engine.dispose()


def put(engine, outcome: str, item: str = 'x') -> None:
    with engine.begin() as conn:
        conn.execute(
            text(
                'INSERT INTO benchmark_result'
                ' (suite_run_id, at, model, benchmark, item_id, dataset_revision, tier, seed, outcome)'
                " VALUES ('run', 1, 'm', 'math500', :item, 'r', 'smoke', 0, :outcome)"
            ),
            {'item': item, 'outcome': outcome},
        )


def outcomes(engine) -> list[str]:
    with engine.connect() as conn:
        return sorted(o for (o,) in conn.execute(text('SELECT outcome FROM benchmark_result')))


@pytest.mark.parametrize('outcome', NEW)
def test_the_old_constraint_refuses_the_new_outcomes(engine, outcome):
    with pytest.raises(IntegrityError):
        put(engine, outcome)


@pytest.mark.parametrize('outcome', OLD + NEW)
def test_the_new_constraint_takes_every_listed_outcome(engine, alembic, outcome):
    alembic('upgrade', REVISION)
    put(engine, outcome)
    assert outcomes(engine) == [outcome]


def test_the_new_constraint_still_refuses_anything_else(engine, alembic):
    alembic('upgrade', REVISION)
    with pytest.raises(IntegrityError):
        put(engine, 'fail_wrong')


def test_existing_rows_survive_the_upgrade(engine, alembic):
    for i, outcome in enumerate(OLD):
        put(engine, outcome, item=str(i))
    alembic('upgrade', REVISION)
    assert outcomes(engine) == sorted(OLD)


def test_running_the_upgrade_again_changes_nothing(engine, alembic):
    alembic('upgrade', REVISION)
    alembic('stamp', BEFORE)
    alembic('upgrade', REVISION)
    put(engine, 'no_answer')
    assert outcomes(engine) == ['no_answer']


def test_downgrade_restores_the_old_list(engine, alembic):
    put(engine, 'pass')
    alembic('upgrade', REVISION)
    alembic('downgrade', BEFORE)
    assert outcomes(engine) == ['pass']
    with pytest.raises(IntegrityError):
        put(engine, 'no_answer', item='y')


@pytest.mark.parametrize('outcome', NEW)
def test_downgrade_refuses_while_a_row_holds_a_new_outcome(engine, alembic, outcome):
    alembic('upgrade', REVISION)
    put(engine, outcome)
    result = alembic('downgrade', BEFORE, check=False)
    assert result.returncode != 0
    assert 'fail_answer or no_answer' in result.stderr
    assert outcomes(engine) == [outcome]
