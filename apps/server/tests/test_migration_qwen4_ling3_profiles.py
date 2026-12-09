"""Revision 7a9807e21ba6 seeds the qwen4 and ling3 serving profiles.

The definitions are checked against the app's own validator without a
database. The migration itself runs against a fresh Postgres database
migrated to the revision before it (c17c2aeb2577).

The database tests need TEST_DATABASE_URL, like test_schema_drift.py: a
throwaway Postgres with pgvector. CI provides one and fails rather than skips
without it.
"""

import importlib.util
import os
import subprocess
import sys
import uuid
from pathlib import Path

import pytest
from sqlalchemy import create_engine, text
from sqlalchemy.engine import make_url

from local_llm.benchmarks.serving.profiles import ServingProfile, resolve, validate_definition

SERVER_DIR = Path(__file__).resolve().parents[1]
BEFORE = 'c17c2aeb2577'
REVISION = '7a9807e21ba6'
MIGRATION = SERVER_DIR / 'local_llm/migrations/versions/7a9807e21ba6_add_qwen4_and_ling3_serving_profiles.py'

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


def _seed() -> list[dict]:
    spec = importlib.util.spec_from_file_location('migration_7a9807e21ba6', MIGRATION)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module.SEED


def test_the_seed_holds_the_two_profiles():
    assert [entry['name'] for entry in _seed()] == ['qwen4', 'ling3']


@pytest.mark.parametrize('entry', _seed(), ids=lambda entry: entry['name'])
def test_each_definition_passes_the_profile_validator_and_resolves(entry):
    definition = validate_definition(entry['definition'])
    fields = {k: v for k, v in definition.items() if k != 'notes'}
    config = resolve(ServingProfile(name=entry['name'], **fields))
    assert config.ngl == 99
    assert config.moe == entry['definition']['moe']


@pytest.fixture
def database_url():
    """A new database on the TEST_DATABASE_URL server, dropped afterwards."""
    url = os.environ.get('TEST_DATABASE_URL')
    if not url:
        if os.environ.get('CI'):
            pytest.fail('TEST_DATABASE_URL is not set; CI must run this test')
        pytest.skip('set TEST_DATABASE_URL to a throwaway Postgres + pgvector database to run this test')
    name = f'lllm_qwen4_ling3_{uuid.uuid4().hex[:12]}'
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


def profiles(engine) -> dict:
    """name -> (is_default, [(version, model_path, moe, ctx)])"""
    with engine.connect() as conn:
        rows = conn.execute(
            text(
                'SELECT p.name, p.is_default, v.version, v.model_path, v.moe, v.ctx '
                'FROM benchmark_profile p JOIN benchmark_profile_version v USING (profile_id) '
                'ORDER BY p.name, v.version'
            )
        )
        out: dict = {}
        for name, is_default, version, model_path, moe, ctx in rows:
            out.setdefault(name, (is_default, []))[1].append((version, model_path, moe, ctx))
        return out


def test_upgrade_adds_both_profiles_and_leaves_the_others(engine, alembic):
    before = profiles(engine)
    alembic('upgrade', REVISION)
    after = profiles(engine)

    assert set(after) - set(before) == {'qwen4', 'ling3'}
    assert {name: after[name] for name in before} == before
    assert after['qwen4'] == (
        False,
        [(1, '{LLAMA_MODELS}/qwen4-35b-a3b/UD-Q4_K_XL/Qwen4-35B-A3B-UD-Q4_K_XL-00001-of-00002.gguf', 40, 65536)],
    )
    assert after['ling3'] == (False, [(1, '{LLAMA_MODELS}/ling3-tiny/Ling-3.0-tiny-Q4_K_M.gguf', None, 131072)])
    assert [name for name, (is_default, _) in after.items() if is_default] == ['qwen38']


def test_a_profile_already_named_qwen4_is_left_as_it_is(engine, alembic):
    with engine.begin() as conn:
        profile_id = conn.execute(
            text(
                'INSERT INTO benchmark_profile (name, display_name, is_default, created_at) '
                "VALUES ('qwen4', 'Mine', false, 1) RETURNING profile_id"
            )
        ).scalar_one()
        conn.execute(
            text(
                'INSERT INTO benchmark_profile_version (profile_id, version, created_at, arch, alias, model_path, '
                'ctx, threads, ngl, moe, spec, samplers, extra) '
                "VALUES (:p, 1, 1, 'moe', 'mine', '/m/mine.gguf', 8192, 4, 99, 38, '[]', '[]', '[]')"
            ),
            {'p': profile_id},
        )
    alembic('upgrade', REVISION)
    assert profiles(engine)['qwen4'] == (False, [(1, '/m/mine.gguf', 38, 8192)])
    assert 'ling3' in profiles(engine)


def test_running_the_upgrade_again_inserts_nothing(engine, alembic):
    alembic('upgrade', REVISION)
    first = profiles(engine)
    alembic('stamp', BEFORE)
    alembic('upgrade', REVISION)
    assert profiles(engine) == first


def test_downgrade_removes_both_while_unused(engine, alembic):
    before = profiles(engine)
    alembic('upgrade', REVISION)
    alembic('downgrade', BEFORE)
    assert profiles(engine) == before


def test_downgrade_keeps_a_profile_a_run_has_served(engine, alembic):
    alembic('upgrade', REVISION)
    with engine.begin() as conn:
        version_id = conn.execute(
            text(
                'SELECT v.version_id FROM benchmark_profile_version v '
                "JOIN benchmark_profile p USING (profile_id) WHERE p.name = 'ling3'"
            )
        ).scalar_one()
        conn.execute(
            text(
                'INSERT INTO benchmark_config (config_id, alias, config_text, first_seen) '
                "VALUES ('test-config', 'ling-3.0-tiny', 'x', 1)"
            )
        )
        conn.execute(
            text(
                'INSERT INTO benchmark_run (config_id, model, quant, build, port, started_at, profile_version_id) '
                "VALUES ('test-config', 'ling3', 'Q4_K_M', '13085', 8090, 1, :v)"
            ),
            {'v': version_id},
        )
    alembic('downgrade', BEFORE)
    after = profiles(engine)
    assert 'ling3' in after
    assert 'qwen4' not in after


@pytest.mark.parametrize(
    'change',
    [
        "UPDATE benchmark_profile SET is_default = (name = 'ling3')",
        "UPDATE benchmark_profile SET archived_at = 1 WHERE name = 'ling3'",
        "UPDATE benchmark_profile SET display_name = 'Mine' WHERE name = 'ling3'",
    ],
    ids=['made-default', 'archived', 'renamed'],
)
def test_downgrade_keeps_a_profile_the_owner_has_changed(engine, alembic, change):
    alembic('upgrade', REVISION)
    with engine.begin() as conn:
        conn.execute(text(change))
    alembic('downgrade', BEFORE)
    after = profiles(engine)
    assert 'ling3' in after
    assert 'qwen4' not in after


def test_downgrade_keeps_a_profile_with_a_second_version(engine, alembic):
    alembic('upgrade', REVISION)
    with engine.begin() as conn:
        conn.execute(
            text(
                'INSERT INTO benchmark_profile_version (profile_id, version, created_at, arch, alias, model_path, '
                'ctx, threads, ngl, moe, spec, samplers, extra) '
                "SELECT profile_id, 2, 2, 'moe', 'x', '/m/x.gguf', 8192, 6, 99, NULL, '[]', '[]', '[]' "
                "FROM benchmark_profile WHERE name = 'ling3'"
            )
        )
    alembic('downgrade', BEFORE)
    after = profiles(engine)
    assert [version for version, *_ in after['ling3'][1]] == [1, 2]
    assert 'qwen4' not in after
