"""Embedding serving profiles: what one may hold, how it is launched and named, and that chat never finds one."""

import contextlib
import importlib.util
from pathlib import Path

import pytest
import pytest_asyncio
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from local_llm.benchmarks.serving.fingerprint import config_id, config_lines
from local_llm.benchmarks.serving.launcher import build_argv, dense_partial_offload_warning
from local_llm.benchmarks.serving.power_cap import UNCAPPED
from local_llm.benchmarks.serving.profiles import ProfileError, ServingProfile, resolve, validate_definition
from local_llm.internal.db import Base
from local_llm.models.benchmarks import profiles as profile_table
from local_llm.models.benchmarks.profiles import BenchmarkProfile, BenchmarkProfiles, BenchmarkProfileVersion

MIGRATION = (
    Path(__file__).resolve().parents[1] / 'local_llm/migrations/versions/d8e41f6a2c95_add_embedding_serving_profiles.py'
)


def _seed() -> list[dict]:
    spec = importlib.util.spec_from_file_location('migration_d8e41f6a2c95', MIGRATION)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module.SEED


EMBEDDER = _seed()[0]['definition']
TABLES = [BenchmarkProfile.__table__, BenchmarkProfileVersion.__table__]
CHAT = {**EMBEDDER, 'alias': 'chat', 'pooling': None, 'ngl': 99}


def _config(definition):
    return resolve(ServingProfile.from_definition('p', validate_definition(definition)))


@pytest.mark.parametrize('entry', _seed(), ids=lambda entry: entry['name'])
def test_the_seeded_profiles_are_valid_and_get_their_models_query_prefix(entry):
    from local_llm.retrieval.prefixes import QWEN3_QUERY_PREFIX, query_prefix

    config = _config(entry['definition'])
    assert (config.pooling, config.ngl) == ('last', 0)
    assert query_prefix(config.alias) == QWEN3_QUERY_PREFIX


def test_an_embedding_model_is_launched_as_one_and_kept_off_the_gpu():
    argv = build_argv(_config(EMBEDDER))
    assert argv[argv.index('--pooling') + 1] == 'last'
    assert '--embedding' in argv and '--jinja' not in argv
    assert argv[argv.index('--device') + 1] == 'none'
    assert dense_partial_offload_warning(_config(EMBEDDER)) is None


def test_a_chat_model_gets_none_of_the_embedding_flags_or_lines():
    config = _config(CHAT)
    assert not {'--embedding', '--pooling', '--device'} & set(build_argv(config))
    assert '--jinja' in build_argv(config)
    assert not [line for line in config_lines(config, caps=UNCAPPED) if 'embedding' in line]


def test_pooling_is_part_of_the_fingerprint():
    last, mean = _config(EMBEDDER), _config({**EMBEDDER, 'pooling': 'mean', 'batch': 8192, 'ubatch': 8192})
    assert config_lines(last, caps=UNCAPPED)[-1] == 'embedding: pooling=last'
    assert len({config_id(last), config_id(mean), config_id(_config({**EMBEDDER, 'pooling': None}))}) == 3


@pytest.mark.parametrize(
    ('change', 'message'),
    [
        ({'pooling': 'rank'}, 'pooling must be one of'),
        ({'pooling': 'mean'}, 'ubatch'),
        ({'pooling': 'mean', 'batch': 512, 'ubatch': 8192}, 'batch and ubatch'),
        ({'ngl': 99}, 'runs on the CPU'),
        ({'samplers': ['--temp', '0']}, 'samplers'),
        ({'reasoning_effort_default': 'low'}, 'reasoning_effort_default'),
        ({'extra': ['--pooling=cls']}, 'set by the launcher'),
        ({'extra': ['-dev', 'CUDA0']}, 'set by the launcher'),
        ({'extra': ['--host', '0.0.0.0']}, 'set by the launcher'),
        ({'extra': ['--n-gpu-layers=99']}, 'set by the launcher'),
    ],
)
def test_an_embedding_definition_that_cannot_work_is_refused(change, message):
    with pytest.raises(ProfileError, match=message):
        validate_definition({**EMBEDDER, **change})


@pytest_asyncio.fixture
async def db(tmp_path, monkeypatch):
    engine = create_async_engine(f'sqlite+aiosqlite:///{tmp_path}/profiles.db')
    async with engine.begin() as conn:
        await conn.run_sync(
            lambda c: Base.metadata.create_all(
                c, tables=[BenchmarkProfile.__table__, BenchmarkProfileVersion.__table__]
            )
        )
    sessions = async_sessionmaker(engine, expire_on_commit=False)

    @contextlib.asynccontextmanager
    async def context(_db=None):
        async with sessions() as session:
            yield session

    monkeypatch.setattr(profile_table, 'get_async_db_context', context)
    yield
    await engine.dispose()


@pytest.mark.asyncio
async def test_lookups_find_chat_profiles_unless_asked(db):
    await BenchmarkProfiles.create(name='c', display_name='C', definition=CHAT)
    await BenchmarkProfiles.create(name='e', display_name='E', definition=EMBEDDER, kind='embedding')

    async def names(**kind):
        return [entry.profile.name for entry in await BenchmarkProfiles.list_profiles(**kind)]

    assert (await names(), await names(kind='embedding'), await names(kind=None)) == (['c'], ['e'], ['c', 'e'])
    assert await BenchmarkProfiles.get_by_name('e') is None
    found = await BenchmarkProfiles.get_by_name('e', kind='embedding')
    assert found is not None and found.to_serving_profile().pooling == 'last'


@pytest.mark.asyncio
async def test_an_embedding_profile_stays_one_and_is_never_the_default(db):
    chat = await BenchmarkProfiles.create(name='c', display_name='C', definition=CHAT)
    embedder = await BenchmarkProfiles.create(name='e', display_name='E', definition=EMBEDDER, kind='embedding')
    with pytest.raises(ProfileError, match='needs its pooling'):
        await BenchmarkProfiles.add_version(embedder.profile.profile_id, definition={**EMBEDDER, 'pooling': None})
    with pytest.raises(ProfileError, match='belongs to an embedding profile'):
        await BenchmarkProfiles.add_version(chat.profile.profile_id, definition=EMBEDDER)
    with pytest.raises(ProfileError, match='cannot be the default'):
        await BenchmarkProfiles.set_default(embedder.profile.profile_id)
