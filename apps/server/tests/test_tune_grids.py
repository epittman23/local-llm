"""benchmarks/data/tuning/: every shipped Tune grid loads and names real overrides.

The Tune page refuses a sweep for a profile with no grid ("no search space"),
which is what happened to ling3 and qwen4 until 2026-12-09: their profiles
were seeded without one. Run from apps/server:

    python -m pytest tests/test_tune_grids.py
"""

from __future__ import annotations

import itertools

import pytest

from local_llm.benchmarks.paths import GRID_DIR
from local_llm.benchmarks.serving.profiles import Overrides, ServingProfile, resolve
from local_llm.benchmarks.tuning.tune_schedule import TuneRefused, load_grid

#: Every seeded serving profile; each needs a grid or Tune refuses it.
SEEDED = {'ling3', 'qwen25c', 'qwen36', 'qwen38', 'qwen3c', 'qwen4'}

#: The LLAMA_* variables Overrides.from_env reads. A knob outside these would
#: be dropped on the way to llama-server, so every candidate would be the baseline.
OVERRIDES = {
    'LLAMA_MODEL',
    'LLAMA_CTX',
    'LLAMA_THREADS',
    'LLAMA_NGL',
    'LLAMA_MOE',
    'LLAMA_OT',
    'LLAMA_PARALLEL',
    'LLAMA_CACHE_K',
    'LLAMA_CACHE_V',
    'LLAMA_BATCH',
    'LLAMA_UBATCH',
    'LLAMA_SPEC',
    'LLAMA_REASONING',
    'LLAMA_FA',
    'LLAMA_FA_LEGACY',
}

DENSE = {'qwen25c', 'qwen38'}


def _names() -> list[str]:
    return sorted(p.stem for p in GRID_DIR.glob('*.toml'))


def test_every_seeded_profile_has_a_grid():
    assert set(_names()) >= SEEDED


def test_a_profile_with_no_grid_is_refused_with_the_known_ones():
    with pytest.raises(TuneRefused, match=r'no search space at .*nope\.toml \(defined: .*ling3.*qwen4'):
        load_grid(None, 'nope')


@pytest.mark.parametrize('name', _names())
def test_grid_loads_and_names_its_own_profile(name):
    grid = load_grid(None, name)
    assert grid.id == name
    assert grid.profile == name
    assert set(grid.knobs) <= OVERRIDES
    if name in DENSE:
        assert 'LLAMA_MOE' not in grid.knobs


@pytest.mark.parametrize('name', _names())
def test_every_speculative_value_resolves(name):
    """A LLAMA_SPEC value that resolve() refuses would fail every candidate holding it."""
    grid = load_grid(None, name)
    profile = ServingProfile(name=name, arch='moe', alias='a', model_path='/m/x.gguf', ctx=65536, threads=6, ngl=99)
    for value in grid.knobs.get('LLAMA_SPEC', []):
        config = resolve(profile, Overrides.from_env({'LLAMA_SPEC': str(value)}))
        assert config.spec == (() if value == 'off' else tuple(str(value).split()))


@pytest.mark.parametrize('name', _names())
def test_every_point_satisfies_or_names_a_constraint(name):
    """Constraints parse against every point, so none raises mid-sweep."""
    grid = load_grid(None, name)
    defaults = {'ctx': 65536, 'batch': 512, 'ubatch': 512}
    knobs = sorted(grid.knobs)
    points = list(itertools.product(*(grid.knobs[k] for k in knobs)))
    assert points
    for point in points:
        overrides = {k: str(v) for k, v in zip(knobs, point, strict=True)}
        broken = grid.violated(overrides, defaults)
        assert broken is None or broken in grid.constraints
