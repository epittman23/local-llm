"""Which models in the model list are local and served, and who is shown which (#1240).

Covers utils/local_models.py and its use in the /api/models route: an admin
sees every local model, marked served or not; anyone else sees only the
served ones; and the shared list get_all_models publishes is never cut down
for one user.

Run from apps/server:

    python -m pytest tests/test_local_models.py
"""

from __future__ import annotations

import asyncio
import time
from types import SimpleNamespace

import pytest

from local_llm.models.benchmarks.profiles import (
    BenchmarkProfileEntry,
    BenchmarkProfileModel,
    BenchmarkProfiles,
    BenchmarkProfileVersionModel,
)
from local_llm.utils import local_models

ADMIN = SimpleNamespace(id='admin-1', role='admin')
USER = SimpleNamespace(id='user-1', role='user')
ALIASES = {'ling-3.0-tiny': 'ling3', 'qwen4-35b-a3b': 'qwen4'}


def _models():
    """ling3 is served (its bare alias is listed); qwen4 is not, only its Workspace entry is."""
    return [
        {'id': 'qwen/qwen3.6-27b', 'name': 'Qwen 3.6', 'owned_by': 'openai'},
        {'id': 'ling-3.0-tiny', 'name': 'ling-3.0-tiny', 'owned_by': 'openai'},
        {'id': 'ling3-chat', 'preset': True, 'info': {'id': 'ling3-chat', 'base_model_id': 'ling-3.0-tiny'}},
        {'id': 'qwen4-chat', 'preset': True, 'info': {'id': 'qwen4-chat', 'base_model_id': 'qwen4-35b-a3b'}},
        {'id': 'coder', 'preset': True, 'info': {'id': 'coder', 'base_model_id': 'qwen/qwen3.6-27b'}},
    ]


def _by_id(models):
    return {m['id']: m for m in models}


def test_marks_local_models_served_or_not_and_leaves_cloud_ones_alone():
    models = _models()
    local_models.mark_local(models, ALIASES)
    marked = _by_id(models)

    assert marked['ling-3.0-tiny']['local'] == {'profile': 'ling3', 'alias': 'ling-3.0-tiny', 'served': True}
    assert marked['ling3-chat']['local'] == {'profile': 'ling3', 'alias': 'ling-3.0-tiny', 'served': True}
    assert marked['qwen4-chat']['local'] == {'profile': 'qwen4', 'alias': 'qwen4-35b-a3b', 'served': False}
    assert 'local' not in marked['qwen/qwen3.6-27b']
    assert 'local' not in marked['coder']


def test_a_preset_named_like_an_alias_does_not_make_it_served():
    models = [{'id': 'qwen4-35b-a3b', 'preset': True, 'info': {'base_model_id': 'qwen4-35b-a3b'}}]

    local_models.mark_local(models, ALIASES)
    assert models[0]['local']['served'] is False


def test_without_aliases_nothing_is_marked():
    models = _models()
    local_models.mark_local(models, {})
    assert all('local' not in m for m in models)


def test_an_admin_sees_every_model_and_anyone_else_only_served_local_ones():
    marked = _models()
    local_models.mark_local(marked, ALIASES)

    assert [m['id'] for m in marked if not local_models.hidden_from(m, ADMIN)] == [m['id'] for m in _models()]
    assert [m['id'] for m in marked if not local_models.hidden_from(m, USER)] == [
        'qwen/qwen3.6-27b',
        'ling-3.0-tiny',
        'ling3-chat',
        'coder',
    ]


def _entry(profile_id, name, alias, *, is_default=False):
    now = int(time.time())
    return BenchmarkProfileEntry(
        profile=BenchmarkProfileModel(
            profile_id=profile_id, name=name, display_name=name, is_default=is_default, created_at=now
        ),
        version=BenchmarkProfileVersionModel(
            version_id=profile_id,
            profile_id=profile_id,
            version=1,
            created_at=now,
            arch='moe',
            alias=alias,
            model_path='/models/x.gguf',
            ctx=4096,
            threads=6,
            ngl=99,
            spec=[],
            samplers=[],
            extra=[],
        ),
    )


def test_profile_aliases_maps_each_alias_to_its_profile(monkeypatch):
    async def list_profiles(**kwargs):
        return [_entry(1, 'ling3', 'ling-3.0-tiny'), _entry(2, 'qwen4', 'qwen4-35b-a3b')]

    monkeypatch.setattr(BenchmarkProfiles, 'list_profiles', list_profiles)

    assert asyncio.run(local_models.profile_aliases()) == ALIASES


def test_a_shared_alias_goes_to_the_default_profile_else_the_first(monkeypatch):
    entries = [_entry(1, 'first', 'same'), _entry(2, 'second', 'same'), _entry(3, 'other', 'own')]

    async def list_profiles(**kwargs):
        return entries

    monkeypatch.setattr(BenchmarkProfiles, 'list_profiles', list_profiles)
    assert asyncio.run(local_models.profile_aliases()) == {'same': 'first', 'own': 'other'}

    entries[1] = _entry(2, 'second', 'same', is_default=True)
    assert asyncio.run(local_models.profile_aliases()) == {'same': 'second', 'own': 'other'}


def test_a_database_error_leaves_the_list_unmarked(monkeypatch):
    async def list_profiles(**kwargs):
        raise RuntimeError('database unreachable')

    monkeypatch.setattr(BenchmarkProfiles, 'list_profiles', list_profiles)

    assert asyncio.run(local_models.profile_aliases()) == {}


@pytest.fixture
def route(monkeypatch):
    """Drive main.get_models with the model list, access filtering and config faked."""
    from local_llm import main

    shared = _models()

    async def get_all_models(request, refresh=False, user=None):
        return shared

    async def get_filtered_models(models, user, db=None):
        # As the real one does: a model with no Workspace row (a bare alias) is the admins' only.
        if user.role == 'admin':
            return models
        return [m for m in models if isinstance(m.get('info'), dict) and m['info'].get('id') == m['id']]

    async def profile_aliases():
        return ALIASES

    async def config_get(key):
        return None

    monkeypatch.setattr(main, 'get_all_models', get_all_models)
    monkeypatch.setattr(main, 'get_filtered_models', get_filtered_models)
    monkeypatch.setattr(main, 'profile_aliases', profile_aliases)
    monkeypatch.setattr(main.Config, 'get', config_get)

    def call(user):
        return asyncio.run(main.get_models(SimpleNamespace(), user=user))['data']

    return call, shared


def test_the_route_marks_local_models_for_an_admin(route):
    call, _ = route
    listed = _by_id(call(ADMIN))

    assert listed['qwen4-chat']['local']['served'] is False
    assert listed['ling3-chat']['local']['served'] is True
    assert 'local' not in listed['coder']


def test_the_route_hides_unserved_local_models_from_a_member_only(route):
    call, shared = route

    member = _by_id(call(USER))
    assert 'qwen4-chat' not in member
    # Marked before access filtering removed its bare alias, so the served entry stays served and listed.
    assert member['ling3-chat']['local']['served'] is True
    # The list get_all_models shares with chat requests keeps it, so an admin still has it.
    assert 'qwen4-chat' in _by_id(shared)
    assert 'qwen4-chat' in _by_id(call(ADMIN))
