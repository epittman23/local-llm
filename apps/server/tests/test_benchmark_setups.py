"""Results are grouped by everything that answered them, so no two setups pool (#1244)."""

from __future__ import annotations

import asyncio
import uuid

import pytest

from local_llm.benchmarks.analysis import compare, report, setups
from local_llm.benchmarks.analysis.report_figures import Figures
from local_llm.benchmarks.evaluation.effort import EFFORT_USED
from local_llm.models.benchmarks.tests import BenchmarkHarnesses, BenchmarkResults
from local_llm.routers.benchmarks import compare as compare_router

CONFIGS = {'c1': 'arch: x\nreasoning effort: medium', 'c2': 'arch: x\nreasoning effort: high'}
SPECS = {
    'sha-entry-a': {'model_entry': 'coder'},
    'sha-entry-b': {'model_entry': 'writer'},
    'sha-cloud': {'model_entry': 'coder', 'target': 'cloud', 'connection': 'openrouter.ai'},
}


def _rows(passes: int, of: int = 4, run: str = 'r', **over) -> list[dict]:
    return [
        {
            'suite_run_id': run,
            'at': 1000 + n,
            'model': 'm',
            'config_id': 'c1',
            'tier': 'smoke',
            'benchmark': 'b',
            'item_id': f'i{n}',
            'dataset_revision': 'rev',
            'adapter_sha': 'ad',
            'outcome': 'pass' if n < passes else 'fail_answer',
            'wall_ms': 60000,
            'params': {'max_tokens': 'context', 'temperature': 0},
            'timings': {'predicted_n': 100, 'predicted_ms': 1000.0},
            **over,
        }
        for n in range(of)
    ]


def _through(sha: str, passes: int, **over) -> list[dict]:
    return _rows(passes, harness_sha=sha, timings={}, run=sha, **over)


def _effort(value: str) -> dict:
    return {'params': {'max_tokens': 'context', 'temperature': 0, 'reasoning_effort': value}}


def _every_setup() -> list[dict]:
    """One configuration measured bare at two efforts and through two entries, and one cloud entry."""
    return setups.label(
        [
            *_rows(1),
            *_rows(2, run='low', **_effort('low')),
            *_through('sha-entry-a', 3),
            *_through('sha-entry-b', 4),
            *_through('sha-cloud', 4, config_id=None),
        ],
        CONFIGS,
        SPECS,
    )


def test_a_row_recorded_before_efforts_is_the_same_setup_as_a_new_one():
    new = {'params': {'max_tokens': 'context', 'temperature': 0, EFFORT_USED: 'medium'}}
    groups = compare.group_records(setups.label([*_rows(4), *_rows(4, run='new', **new)], CONFIGS, {}))
    assert [(g.effort, len(g.records)) for g in groups] == [('medium', 8)]


def test_every_setup_is_its_own_row_and_none_is_lost():
    groups = compare.group_records(_every_setup())
    rows, blocks = compare.rows_for(groups, {})

    assert sorted((row['setup'], row['passed']) for row in rows) == [
        ('m @ c1, effort low', 2),
        ('m @ c1, effort medium', 1),
        ('m @ c1, through coder (sha-entr), effort medium', 3),
        ('m @ c1, through writer (sha-entr), effort medium', 4),
        ('m @ openrouter.ai, through coder (sha-clou), effort provider default', 4),
    ]
    _, table = compare.benchmark_rows(groups)
    assert [row['config_id'] for row in table if row['target'] == 'openrouter.ai'] == [None]
    assert [row['flags'] for row in rows if row['target'] == 'openrouter.ai'] == [{}]
    assert sorted(row['b_passed'] for row in table) == ['1/4', '2/4', '3/4', '4/4', '4/4']
    # Two entries are compared with each other, and two efforts; bare, app and cloud are never in one block.
    assert sorted(len(block['levels']) for block in blocks) == [1, 2, 2]
    assert {(block['mode'], block['target']) for block in blocks} == {
        ('bare', 'local'),
        ('app', 'local'),
        ('app', 'cloud'),
    }
    for block in blocks:
        assert len(set(block['levels'])) == len(block['levels']) == len(block['letters'])


def test_an_app_row_keeps_its_passes_per_minute_and_has_no_token_speed():
    (row,), _ = compare.rows_for(compare.group_records(setups.label(_through('sha-entry-a', 4), CONFIGS, SPECS)), {})
    assert row['passes_per_minute'] == pytest.approx(1.0)
    assert row['gen_tps'] is None and row['prefill_tps'] is None
    assert row['system'] == "the entry's"


def test_a_baseline_is_a_setup_or_a_configuration():
    groups = compare.group_records(setups.label([*_rows(1), *_rows(2, run='low', **_effort('low'))], CONFIGS, {}))
    rows, _ = compare.rows_for(groups, {}, baseline='m @ c1, effort medium')
    assert {row['effort']: row['vs_baseline'] for row in rows} == {'medium': 0.0, 'low': 0.25}
    rows, _ = compare.rows_for(groups, {}, baseline='c1')
    assert all(row['vs_baseline'] is not None for row in rows)


def test_a_cloud_row_is_not_said_to_be_a_server_started_by_hand():
    cloud = setups.label(_through('sha-cloud', 4, config_id=None), CONFIGS, SPECS)
    assert 'started by hand' not in ' '.join(compare.caveats(compare.group_records(cloud), {}))
    by_hand = setups.label(_rows(4, config_id=None), CONFIGS, SPECS)
    assert 'started by hand' in ' '.join(compare.caveats(compare.group_records(by_hand), {}))


def test_the_report_keeps_setups_apart_and_repeats_within_one():
    records = _every_setup()
    assert len(report.blocks_of(records)) == 5
    assert report.repeat_cells(records) == {}
    assert len(report.repeat_cells([*records, *_every_setup()])) == 20


def test_configurations_that_differ_only_in_their_default_effort_are_compared():
    records = setups.label([*_rows(1), *_rows(4, run='c2', config_id='c2')], CONFIGS, {})
    (block,) = report.blocks_of(records, level_factor='config_id')
    assert sorted(block.levels()) == ['c1', 'c2']
    assert (block.benchmark, block.adapter, block.max_tokens) == ('b', 'ad', 'context')
    # The same configuration asked at another effort is another question to the sweep.
    asked = setups.label(_rows(2, run='low', **_effort('low')), CONFIGS, {})
    assert len(report.blocks_of([*records, *asked], level_factor='config_id')) == 2


def test_a_harness_is_not_reported_as_confounded_with_what_it_names():
    records = setups.label([*_through('sha-entry-a', 3), *_through('sha-entry-b', 4)], CONFIGS, SPECS)
    blocks = report.blocks_of(records)
    text, audit = report.audit_design(records, blocks, report.Regimes({}))
    assert 'perfectly confounded' not in text
    assert not audit.blocked('factor:model_entry') and audit.blocked('factor:effort')


def test_a_whole_report_reads_every_setup():
    result = report._assemble(_every_setup(), {}, {}, [], {}, Figures(enabled=False))
    for words in ('through coder', 'through writer', 'openrouter.ai', 'effort low'):
        assert words in result.markdown


def test_compare_reads_app_and_cloud_results_from_the_database():
    mark = uuid.uuid4().hex[:8]

    async def go():
        await BenchmarkHarnesses.record(f'cloud-{mark}', {**SPECS['sha-cloud'], 'mark': mark})
        for sha in (None, f'cloud-{mark}'):
            for row in _rows(1, of=1, run=f'{sha}-{mark}', model=f'm-{mark}', config_id=None, harness_sha=sha):
                await BenchmarkResults.add_result({**row, 'seed': 0})
        rows = await BenchmarkResults.list_results(model=f'm-{mark}')
        table = await compare_router.get_compare(by='config', tier=None, baseline=None, user=None)
        return await setups.described(rows), table

    records, table = asyncio.run(go())
    assert sorted((r['target'], r['model_entry'], r['effort']) for r in records) == [
        ('cloud', 'coder', 'provider default'),
        ('local', '', ''),
    ]
    assert len([row for row in table['rows'] if row['model'] == f'm-{mark}']) == 2


def test_the_benchmark_view_shows_the_newest_results_and_says_what_it_leaves_out():
    old = {'params': {'max_tokens': '8192', 'temperature': 0}}
    records = [{**r, 'at': 100} for r in _rows(4, run='old', **old)] + [{**r, 'at': 200} for r in _rows(1)]
    for order in (records, records[::-1]):
        groups = compare.group_records(setups.label(order, CONFIGS, {}))
        assert [row['b_passed'] for row in compare.benchmark_rows(groups)[1]] == ['1/4']
        assert ['1 older set' in note for note in compare.older_results_note(groups)] == [True]
    assert compare.older_results_note(groups[:1]) == []


def test_a_cloud_row_is_never_the_baseline_an_unrecorded_configuration_names():
    rows, _ = compare.rows_for(compare.group_records(_every_setup()), {}, baseline='unrecorded')
    assert {row['vs_baseline'] for row in rows} == {None}


def test_one_configuration_beside_one_cloud_entry_is_not_a_confound():
    records = setups.label([*_rows(1), *_through('sha-cloud', 4, config_id=None)], CONFIGS, SPECS)
    text, _ = report.audit_design(records, report.blocks_of(records), report.Regimes({}))
    assert '`config_id` and `target`' not in text
