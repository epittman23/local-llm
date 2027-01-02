"""benchmarks/analysis/compare.py and the /compare router's response shapes.

The grouping and row builders are pure, so they are tested on fixture dicts;
the router is tested with its database reads monkeypatched, so nothing here
needs Postgres.

Run from apps/server:

    python -m pytest tests/test_compare.py
"""

from __future__ import annotations

import asyncio
import io
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from local_llm.benchmarks.analysis import compare
from local_llm.benchmarks.serving import telemetry_recorder
from local_llm.routers.benchmarks import compare as compare_router
from local_llm.utils.auth import get_admin_user

ADMIN = SimpleNamespace(id='admin-1', email='admin@example.com')

CONFIG_A = [
    'arch: dense | ngl: 20 | ctx: 16384 (total) | parallel: 1 | threads: 12 | moe: n/a',
    'override-tensors: n/a',
    'speculative: off',
    'cache: k=q8_0 v=q8_0 | fa: on | batch: 512 | ubatch: 512',
    'reasoning effort: medium',
    'samplers: llama.cpp defaults',
]
CONFIG_B = [line.replace('fa: on', 'fa: off') for line in CONFIG_A]
CONFIG_C = [line.replace('ngl: 20', 'ngl: 24').replace('batch: 512 |', 'batch: 1024 |') for line in CONFIG_A]


def rec(
    config,
    item,
    outcome,
    *,
    benchmark='ds1000',
    tier='smoke',
    window=None,
    cluster=None,
    wall_ms=60000,
    at=1,
    max_tokens=None,
):
    return {
        'model': 'm',
        'config_id': config,
        'tier': tier,
        'benchmark': benchmark,
        'item_id': item,
        'outcome': outcome,
        'system_sha': None,
        'adapter_sha': f'{benchmark}-sha',
        'dataset_revision': f'{benchmark}-rev',
        'item_window': window,
        'cluster': cluster,
        'wall_ms': wall_ms,
        'at': at,
        'timings': {'predicted_n': 100, 'predicted_ms': 10000},
        'params': {} if max_tokens is None else {'max_tokens': max_tokens},
    }


def run(config, outcomes, **kw):
    return [rec(config, str(i), 'pass' if o else 'fail_assert', **kw) for i, o in enumerate(outcomes)]


# ---------------------------------------------------------------------------
# flags
# ---------------------------------------------------------------------------
def test_fa_is_extracted_so_a_two_flag_difference_is_seen():
    # #131: configs differing only in fa used to compare as identical.
    assert compare.flags_of(CONFIG_A)['fa'] == 'on'
    assert compare.differing(compare.flags_of(CONFIG_A), compare.flags_of(CONFIG_B)) == ['fa']


# ---------------------------------------------------------------------------
# blocks
# ---------------------------------------------------------------------------
def test_groups_split_by_tier_benchmark_and_window():
    records = (
        run('aaaa', [1, 0])
        + run('aaaa', [1, 1], tier='full')
        + run('aaaa', [1], benchmark='humanevalplus')
        + run('aaaa', [1], window='2025-01-01..')
        + run('aaaa', [0], window='2025-02-01..')
    )
    groups = compare.group_records(records)
    assert len(groups) == 5
    assert len(compare.blocks_of(groups)) == 5


def test_rows_are_ordered_within_blocks_never_across_them():
    # #132: a full-tier row must not be ranked against a smoke-tier one.
    records = run('aaaa', [1, 1, 1, 0]) + run('bbbb', [1, 0, 0, 0]) + run('cccc', [1, 1], tier='full')
    rows, blocks = compare.rows_for(compare.group_records(records), {})
    assert [r['tier'] for r in rows] == ['full', 'smoke', 'smoke']
    assert [r['config_id'] for r in rows if r['tier'] == 'smoke'] == ['aaaa', 'bbbb']
    assert len(blocks) == 2


def test_baseline_delta_is_per_block():
    records = (
        run('aaaa', [1, 1, 0, 0])
        + run('bbbb', [1, 1, 1, 0])
        + run('aaaa', [1, 0], tier='full')
        + run('bbbb', [1, 1], tier='full')
        + run('cccc', [1], tier='standard')
    )
    rows, _ = compare.rows_for(compare.group_records(records), {}, baseline='aaaa')
    by = {(r['tier'], r['config_id']): r for r in rows}
    assert by[('smoke', 'bbbb')]['vs_baseline'] == pytest.approx(0.25)
    assert by[('full', 'bbbb')]['vs_baseline'] == pytest.approx(0.5)
    assert by[('standard', 'cccc')]['vs_baseline'] is None
    assert by[('standard', 'cccc')]['vs_baseline_note'] == 'baseline not measured on this block'


def test_row_carries_interval_counts_and_group():
    rows, blocks = compare.rows_for(compare.group_records(run('aaaa', [1] * 8)), {'aaaa': CONFIG_A})
    row = rows[0]
    assert (row['passed'], row['attempted'], row['n_problems'], row['n_samples']) == (8, 8, 8, 8)
    assert row['pass_rate'] == 1.0
    assert row['pass_rate_ci'][0] == pytest.approx(0.675592, abs=1e-6)
    assert row['se_kind'] == 'iid' and row['n_clusters'] is None
    assert row['group'] == 'a'
    assert row['flags']['fa'] == 'on'
    assert row['passes_per_minute'] == pytest.approx(1.0)
    assert blocks[0]['pairs'] == []


def test_repeated_runs_are_averaged_within_a_problem():
    records = run('aaaa', [1, 0]) + run('aaaa', [1, 1], at=2)
    row = compare.rows_for(compare.group_records(records), {})[0][0]
    assert (row['passed'], row['attempted']) == (3, 4)
    assert row['n_problems'] == 2 and row['n_samples'] == 4
    assert row['pass_rate'] == pytest.approx(0.75)


def test_clusters_make_the_error_cluster_robust():
    records = [rec('aaaa', str(i), 'pass' if i % 3 else 'fail_assert', cluster=f'Pandas/{i // 2}') for i in range(12)]
    row = compare.rows_for(compare.group_records(records), {})[0][0]
    assert row['se_kind'] == 'cluster' and row['n_clusters'] == 6
    assert 'few clusters' in row['note']


def test_pairs_holm_and_letters():
    # Three configurations on the same 30 problems: a clearly better than c.
    a = [1] * 30
    b = [1] * 22 + [0] * 8
    c = [1] * 5 + [0] * 25
    records = run('aaaa', a) + run('bbbb', b) + run('cccc', c)
    rows, blocks = compare.rows_for(compare.group_records(records), {})
    block = blocks[0]
    assert block['holm_m'] == 3
    pairs = {(p['a'], p['b']): p for p in block['pairs']}
    ac = pairs[('m @ aaaa', 'm @ cccc')]
    assert ac['test'] == 'exact McNemar' and ac['discordant'] == [25, 0]
    assert ac['significant'] and ac['p_holm'] >= ac['p']
    assert block['letters']['m @ aaaa'] != block['letters']['m @ cccc']
    assert {r['config_id']: r['group'] for r in rows}['aaaa'].startswith('a')


def test_a_pair_with_no_shared_problems_is_left_out_of_holm():
    records = [rec('aaaa', 'x', 'pass'), rec('bbbb', 'y', 'fail_assert')]
    block = compare.rows_for(compare.group_records(records), {})[1][0]
    assert block['holm_m'] == 0
    assert block['pairs'][0]['p'] is None and block['pairs'][0]['note'] == 'n/a (no shared problems)'
    assert set(block['letters'].values()) == {'a'}


def test_underpowered_is_flagged_when_the_difference_is_below_the_mde():
    a = [1, 1, 1, 1, 0, 1, 1, 0]
    b = [1, 1, 1, 0, 1, 1, 0, 0]
    pair = compare.rows_for(compare.group_records(run('aaaa', a) + run('bbbb', b)), {})[1][0]['pairs'][0]
    assert not pair['significant'] and pair['underpowered'] is True
    assert pair['mde_holm'] > abs(pair['mean_diff'])


def test_benchmark_view_is_flat():
    # #130: per-benchmark values at the top level, as the page reads them.
    records = run('aaaa', [1, 0]) + run('aaaa', [1, 1], benchmark='humanevalplus')
    columns, rows = compare.benchmark_rows(compare.group_records(records))
    assert columns == SETUP_COLUMNS + ['ds1000_passed', 'ds1000_pass_rate'] + [
        'humanevalplus_passed',
        'humanevalplus_pass_rate',
    ]
    assert rows[0]['ds1000_passed'] == '1/2' and rows[0]['ds1000_pass_rate'] == 0.5
    assert rows[0]['humanevalplus_pass_rate'] == 1.0


def test_failure_rows_carry_the_suite_run_id():
    # B-D9: a Failures row links to Answers ?run=, so it names its suite run.
    records = [
        {**rec('aaaa', '1', 'fail_assert'), 'suite_run_id': 'run-a'},
        {**rec('aaaa', '2', 'pass'), 'suite_run_id': 'run-a'},
        rec('bbbb', '3', 'fail_timeout'),
    ]
    rows = compare.failure_rows(compare.group_records(records))
    assert sorted((r['config_id'], r['item_id'], r['suite_run_id']) for r in rows) == [
        ('aaaa', '1', 'run-a'),
        ('bbbb', '3', ''),
    ]


def test_multi_flag_warning_within_a_block():
    records = run('aaaa', [1, 0]) + run('cccc', [1, 1])
    notes = compare.caveats(compare.group_records(records), {'aaaa': CONFIG_A, 'cccc': CONFIG_C})
    assert any('differ in 2 flags (batch, ngl)' in n for n in notes)


def test_a_small_block_is_named_in_words_not_by_its_raw_key():
    # WRD-2: the note starts with a capital and names the block as a reader would.
    records = run('aaaa', [1, 0], benchmark='mbppplus', window='2025-01..2025-03')
    notes = compare.caveats(compare.group_records(records), {'aaaa': CONFIG_A})
    (small,) = [n for n in notes if 'Fewer than 50 problems' in n]
    assert small.startswith('> note: Fewer than 50 problems in MBPP+ at the smoke tier, items from 2025-01..2025-03,')
    assert ' | ' not in small and 'adapter' not in small


#: What the per-benchmark table says about a setup, before its pass rates.
SETUP_COLUMNS = ['model', 'config_id', 'target', 'model_entry', 'harness_sha', 'effort', 'tier', 'system']


def test_block_words_say_who_answered():
    words = compare.block_words(('full', 'b', '', '', '', '', '', 'app', 'cloud'), {})
    assert words.endswith(', answered through the app by a cloud model')


def test_block_words_fall_back_to_the_benchmark_id_and_name_the_prompt_and_revision():
    key = ('full', 'newbench', 'sha1', 'terse', '', 'abcdef0123456789', '8192', 'bare', 'local')
    words = compare.block_words(key, {})
    assert words.startswith('newbench at the full tier, system prompt terse, revision ')
    assert words.endswith(', answer budget 8,192 tokens')
    assert compare.block_words(('smoke', '', '', '', '', '', '', 'bare', 'local'), {}) == (
        'an unnamed benchmark at the smoke tier, answer budget unrecorded'
    )


def test_two_answer_budgets_are_two_blocks_never_averaged():
    # An answer cut off at 2,048 tokens and one that fit in 8,192 are different
    # questions, so the same configuration at both is two groups in two blocks.
    records = run('aaaa', [1, 0], max_tokens=2048) + run('aaaa', [1, 1], max_tokens=8192)
    groups = compare.group_records(records)
    assert len(groups) == 2
    assert {g.max_tokens for g in groups} == {'2048', '8192'}
    assert len(compare.blocks_of(groups)) == 2
    rows, blocks = compare.rows_for(groups, {'aaaa': CONFIG_A})
    assert len(blocks) == 2
    assert {b['max_tokens'] for b in blocks} == {'2048', '8192'}
    assert {r['block'] for r in rows} == {b['key'] for b in blocks}
    assert any('budget 2048' in b['key'] for b in blocks)


def test_a_row_without_a_recorded_budget_is_its_own_group():
    records = run('aaaa', [1, 0]) + run('aaaa', [1, 1], max_tokens=8192)
    groups = compare.group_records(records)
    assert {g.max_tokens for g in groups} == {'', '8192'}
    unknown = next(g for g in groups if not g.max_tokens)
    assert 'budget ?' in compare.block_label(unknown.block_key)
    assert len(compare.blocks_of(groups)) == 2


def test_a_missing_params_dict_does_not_break_grouping():
    row = rec('aaaa', '0', 'pass')
    row['params'] = None
    (group,) = compare.group_records([row])
    assert group.max_tokens == ''


# ---------------------------------------------------------------------------
# the router's response shapes
# ---------------------------------------------------------------------------
@pytest.fixture
def client(monkeypatch):
    records = run('aaaa', [1, 1, 0]) + run('bbbb', [1, 0, 0])

    async def fetch_results(tier=None, model=None):
        return [r for r in records if not tier or r['tier'] == tier]

    async def fetch_config_blocks():
        return {'aaaa': CONFIG_A, 'bbbb': CONFIG_B}

    async def exclusion_note():
        return []

    async def serving_summary():
        return [{'config_id': 'aaaa', 'config_text': '\n'.join(CONFIG_A), 'gen_tps': 5.0, 'model': 'm'}]

    monkeypatch.setattr(compare, 'fetch_results', fetch_results)
    monkeypatch.setattr(compare, 'fetch_config_blocks', fetch_config_blocks)
    monkeypatch.setattr(compare, 'exclusion_note', exclusion_note)
    monkeypatch.setattr(compare, 'serving_summary', serving_summary)

    app = FastAPI()
    app.include_router(compare_router.router, prefix='/compare')
    app.dependency_overrides[get_admin_user] = lambda: ADMIN
    return TestClient(app)


def test_config_response_has_rows_blocks_and_notes(client):
    body = client.get('/compare/', params={'by': 'config', 'baseline': 'aaaa'}).json()
    assert set(body) == {'rows', 'blocks', 'notes'}
    assert body['rows'][0]['pass_rate_ci'] is not None
    assert body['blocks'][0]['levels'] == ['m @ aaaa', 'm @ bbbb']
    assert body['rows'][1]['vs_baseline'] == pytest.approx(-1 / 3)


def test_serving_response_puts_rows_under_rows(client):
    # #129: the rows used to arrive under `derived_columns`.
    body = client.get('/compare/', params={'by': 'serving'}).json()
    assert set(body) == {'rows', 'derived', 'notes'}
    assert body['rows'][0]['gen_tps'] == 5.0
    assert body['derived'][0]['config_id'] == 'aaaa'


def test_benchmark_response_has_columns(client):
    body = client.get('/compare/', params={'by': 'benchmark'}).json()
    assert body['columns'][:8] == SETUP_COLUMNS
    assert body['rows'][0]['ds1000_passed'] == '2/3'


@pytest.mark.parametrize(
    'adapters',
    [KeyError('id'), TypeError('bad'), OSError('gone'), {'humanevalplus': ['not', 'a', 'table']}],
    ids=['key-error', 'type-error', 'os-error', 'non-dict-entry'],
)
def test_benchmark_names_word_a_note_and_never_fail_compare(monkeypatch, adapters):
    def fake_load():
        if isinstance(adapters, Exception):
            raise adapters
        return adapters

    monkeypatch.setattr(compare, '_names', None)
    monkeypatch.setattr(compare, 'load_adapters', fake_load)
    assert compare._benchmark_names() == {}
    assert compare._names is None  # a failure is retried, not kept


def test_benchmark_names_are_read_once(monkeypatch):
    calls = []

    def fake_load():
        calls.append(1)
        return {'humanevalplus': {'name': 'HumanEval+'}, 'x': {}}

    monkeypatch.setattr(compare, '_names', None)
    monkeypatch.setattr(compare, 'load_adapters', fake_load)
    assert compare._benchmark_names() == {'humanevalplus': 'HumanEval+', 'x': 'x'}
    assert compare._benchmark_names() == {'humanevalplus': 'HumanEval+', 'x': 'x'}
    assert len(calls) == 1


def _served(monkeypatch, runs, *, aggregates, deltas):
    """A database of finished runs, one per configuration."""

    def reads(values):
        async def read(key):
            return values.get(key)

        return read

    async def latest():
        return [
            SimpleNamespace(run_id=i, config_id=config, model='m', quant='Q4', build='b1', started_at=i, ended_at=i + 1)
            for i, config in runs.items()
        ]

    configs = {
        config: SimpleNamespace(
            config_id=config, alias='a', config_text='\n'.join(CONFIG_A).replace('ngl: 20', f'ngl: {i}')
        )
        for i, config in runs.items()
    }
    loads = {
        i: SimpleNamespace(model_dump=lambda i=i: {'run_id': i, 'layers_total': 40, 'layers_gpu': i}) for i in runs
    }
    monkeypatch.setattr(compare.BenchmarkRuns, 'get_latest_run_per_config', latest)
    monkeypatch.setattr(compare.BenchmarkConfigs, 'get_by_id', reads(configs))
    monkeypatch.setattr(compare.BenchmarkRequests, 'get_run_request_aggregate', reads(aggregates))
    monkeypatch.setattr(compare.BenchmarkGpuSamples, 'get_run_aggregates', reads({}))
    monkeypatch.setattr(compare.BenchmarkRunLoadInfos, 'get_by_run_id', reads(loads))
    monkeypatch.setattr(compare.BenchmarkMetricsScrapes, 'get_delta', reads({**dict.fromkeys(runs, {}), **deltas}))


def _scraped(monkeypatch, **values):
    """What the recorder stores of a /metrics page holding these llama.cpp counters."""
    page = '# HELP\n' + ''.join(f'llamacpp:{name} {value}\n' for name, value in values.items())
    monkeypatch.setattr(telemetry_recorder.urllib.request, 'urlopen', lambda *a, **k: io.BytesIO(page.encode()))
    return telemetry_recorder.scrape_metrics(8090)


def _by_serving():
    return compare.serving_rows(asyncio.run(compare.serving_summary()))


TESTED = {'cold_prompt_n': 500, 'cold_prompt_ms': 5000, 'predicted_n': 300, 'predicted_ms': 10000}


def test_a_run_no_test_was_measured_on_takes_its_speed_from_the_servers_counters(monkeypatch):
    counters = _scraped(
        monkeypatch,
        tokens_predicted_total=3000,
        tokens_predicted_seconds_total=20,
        prompt_tokens_total=8000,
        prompt_seconds_total=4,
    )
    # Stopped during its first answer: llama.cpp counts the prompt then, and the generation only at the end.
    cut_off = {'prompt_tokens_total': 900.0, 'prompt_seconds_total': 3.0}
    _served(
        monkeypatch,
        {10: 'tested', 20: 'chatted', 30: 'idle', 40: 'cut off'},
        aggregates={10: TESTED},
        deltas={20: counters, 40: cut_off},
    )

    rows, derived, _ = _by_serving()

    speeds = {r['config_id']: (r['gen_tps'], r['prefill_tps'], r['source']) for r in rows}
    assert speeds == {
        'chatted': (150.0, 2000.0, 'metrics'),
        'tested': (30.0, 100.0, 'requests'),
        'idle': (None, None, None),
        'cut off': (None, 300.0, 'metrics'),
    }
    # The table of derived figures says it too, since they rest on the same speeds.
    assert {r['config_id']: r['source'] for r in derived} == {
        'chatted': 'metrics',
        'tested': 'requests',
        'idle': None,
        'cut off': 'metrics',
    }


def test_the_cost_of_a_layer_is_fitted_to_the_speeds_the_tests_measured(monkeypatch):
    counters = {'tokens_predicted_total': 3000.0, 'tokens_predicted_seconds_total': 20.0}
    _served(monkeypatch, {10: 'tested', 20: 'chatted'}, aggregates={10: TESTED}, deltas={20: counters})
    assert not any('cpu-resident layers over' in note for note in _by_serving()[2])

    _served(
        monkeypatch,
        {10: 'tested', 20: 'tested too', 30: 'chatted'},
        aggregates={10: TESTED, 20: TESTED},
        deltas={30: counters},
    )
    assert any('over 2 configurations' in note for note in _by_serving()[2])
