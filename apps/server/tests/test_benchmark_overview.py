"""The Overview's leaders and recent list (docs/plans/benchmarks.md, phase 9)."""

from __future__ import annotations

import asyncio
import threading

import pytest

from local_llm.benchmarks.analysis import compare, overview, setups
from local_llm.models.benchmarks.prescreen import BenchmarkPrescreenSweeps
from local_llm.models.benchmarks.retrieval import MAX_SETUPS, BenchmarkRetrievals
from local_llm.models.benchmarks.tests import BenchmarkHarnesses, BenchmarkResults
from local_llm.models.benchmarks.tune import BenchmarkTuneSweeps

CONFIGS = {'c1': 'reasoning effort: medium', 'c2': 'reasoning effort: medium', 'c3': 'reasoning effort: medium'}
SPECS = {
    'sha-chat': {'model_entry': 'Coder'},
    'sha-cloud': {'model_entry': 'Cloud coder', 'target': 'cloud', 'connection': 'openrouter.ai'},
}


def _rows(config: str | None, passes: int, of: int = 40, at: int = 1000, **over) -> list[dict]:
    return [
        {
            'suite_run_id': f'run-{config}',
            'at': at + n,
            'model': 'm',
            'config_id': config,
            'tier': 'standard',
            'benchmark': 'b',
            'item_id': f'i{n}',
            'dataset_revision': 'rev',
            'adapter_sha': 'ad',
            'outcome': 'pass' if n < passes else 'fail_answer',
            'wall_ms': 60000,
            'params': {'max_tokens': 'context', 'temperature': 0},
            'timings': {},
            **over,
        }
        for n in range(of)
    ]


def _leaders(*rows: list[dict]) -> list[dict]:
    return overview.leaders(setups.label([r for part in rows for r in part], CONFIGS, SPECS))


def test_the_best_pass_rate_leads_with_the_verdict_compare_gives():
    rows = [*_rows('c1', 10), *_rows('c2', 38), *_rows('c3', 30)]
    (row,) = _leaders(rows)

    assert row['leader']['config_id'] == 'c2'
    assert (row['leader']['pass_rate'], row['leader']['n_problems']) == (0.95, 40)
    assert row['next_best']['config_id'] == 'c3'
    _, (block,) = compare.rows_for(compare.group_records(setups.label(rows, CONFIGS, SPECS)), {})
    assert row['pair'] in block['pairs']
    assert {row['pair']['a'], row['pair']['b']} == {row['leader']['setup'], row['next_best']['setup']}


def test_a_setup_that_answered_only_part_of_the_questions_neither_leads_nor_comes_next():
    (row,) = _leaders(_rows('c1', 20), _rows('c2', 3, of=3), _rows('c3', 10))
    assert (row['leader']['config_id'], row['next_best']['config_id'], row['partial']) == ('c1', 'c3', 1)


def test_a_setup_that_lost_one_question_to_an_error_can_still_lead():
    (row,) = _leaders(_rows('c1', 20), _rows('c2', 39, of=39))
    assert row['leader']['config_id'] == 'c2'


def test_a_setup_alone_has_nothing_to_be_judged_against():
    (row,) = _leaders(_rows('c1', 20))
    assert row['next_best'] is None
    assert row['pair'] is None


def test_chat_bare_and_cloud_answers_each_have_their_own_leader():
    found = _leaders(
        _rows('c1', 20),
        _rows('c1', 30, harness_sha='sha-chat', suite_run_id='chat'),
        _rows(None, 40, harness_sha='sha-cloud', suite_run_id='cloud'),
    )
    assert [(r['group'], r['leader']['pass_rate'], r['next_best']) for r in found] == [
        ('chat', 0.75, None),
        ('bare', 0.5, None),
        ('cloud', 1.0, None),
    ]
    assert found[2]['leader']['config_id'] is None


def test_two_ways_of_asking_are_never_mixed_and_the_latest_is_shown():
    other = {'system_sha': 'p1', 'system_name': 'terse', 'suite_run_id': 'later'}
    (row,) = _leaders(_rows('c1', 40), _rows('c2', 10, at=5000, **other))
    assert row['leader']['config_id'] == 'c2'
    assert row['next_best'] is None
    assert row['system'].startswith('terse')


@pytest.mark.parametrize('of', [1, 20])
def test_a_slice_asked_another_way_does_not_take_over(of):
    other = {'system_sha': 'p1', 'system_name': 'terse', 'suite_run_id': 'later'}
    (row,) = _leaders(_rows('c1', 20), _rows('c2', 30), _rows('c3', of, of=of, at=5000, **other))
    assert (row['leader']['config_id'], row['next_best']['config_id']) == ('c2', 'c1')


def test_a_benchmark_nothing_was_graded_on_is_left_out():
    assert _leaders(_rows('c1', 0, outcome='skipped')) == []


class _Row:
    def __init__(self, **fields):
        self.__dict__.update(fields)


@pytest.fixture
def stored(monkeypatch):
    """Every source `recent` and `leaders_for` read, answering with a few rows."""
    runs = [
        {'suite_run_id': 'now', 'ended_at': 900, 'model': 'm', 'tier': 'smoke', 'harness_sha': None},
        {'suite_run_id': 'bare', 'ended_at': 400, 'model': 'm', 'tier': 'smoke', 'harness_sha': None},
        {'suite_run_id': 'cloud', 'ended_at': 100, 'model': 'x/y', 'tier': 'smoke', 'harness_sha': 'sha-cloud'},
    ]
    asked = {}

    def answers(name, value):
        async def read(*_args, **kwargs):
            asked[name] = kwargs
            return value

        return read

    monkeypatch.setattr(
        BenchmarkResults, 'suite_runs', answers('runs', [{**r, 'passed': 1, 'attempted': 2} for r in runs])
    )
    monkeypatch.setattr(BenchmarkHarnesses, 'specs', answers('specs', SPECS))
    sweep = _Row(sweep_id='T', ended_at=300, profile='ling3', tier='smoke', verdict=None, ended_reason='stopped')
    monkeypatch.setattr(BenchmarkTuneSweeps, 'list_sweeps', answers('tune', [sweep]))
    screen = _Row(sweep_id='P', ended_at=200, profile='qwen4', status='done')
    monkeypatch.setattr(BenchmarkPrescreenSweeps, 'list_sweeps', answers('prescreen', [screen]))
    done = {'batch_id': 'R', 'question': {'dataset': 'scifact'}, 'status': 'done'}
    batch = [
        _Row(ended_at=500, scores={'recall_at_5': 0.8}, **done),
        _Row(ended_at=450, scores={'recall_at_5': 0.9}, **done),
        _Row(ended_at=440, scores=None, **{**done, 'status': 'failed'}),
    ]
    monkeypatch.setattr(BenchmarkRetrievals, 'runs', answers('retrieval', batch))
    return asked


def test_recent_orders_every_kind_by_when_it_ended_without_the_run_going_on(stored):
    found = asyncio.run(overview.recent(10, 'now'))
    assert [(r['kind'], r['id']) for r in found] == [
        ('retrieval', 'R'),
        ('tests', 'bare'),
        ('tune', 'T'),
        ('prescreen', 'P'),
        ('tests', 'cloud'),
    ]
    tests = [(r['subject'], r['group']) for r in found if r['kind'] == 'tests']
    assert tests == [('m', 'bare'), ('Cloud coder', 'cloud')]
    assert found[2]['result'] == 'stopped'
    assert stored['runs']['tune'] is False
    assert all(stored[kind]['ended'] is True for kind in ('tune', 'prescreen', 'retrieval'))


def test_a_resumed_sweep_is_left_out_while_it_runs(stored):
    assert 'T' not in [r['id'] for r in asyncio.run(overview.recent(10, None, 'T'))]


def test_one_retrieval_start_is_one_entry_with_its_best_setup(stored):
    (entry,) = [r for r in asyncio.run(overview.recent(10)) if r['kind'] == 'retrieval']
    assert (entry['subject'], entry['setups'], entry['best_recall_at_5']) == ('scifact', 3, 0.9)
    assert (entry['result'], entry['ended_at']) == ('done', 500)


def test_a_retrieval_start_still_scoring_setups_is_left_out(stored):
    assert 'R' not in [r['id'] for r in asyncio.run(overview.recent(10, running_batch='R'))]


def test_recent_reads_enough_rows_for_starts_of_the_most_setups(stored):
    asyncio.run(overview.recent(10))
    assert stored['retrieval']['limit'] == 11 * MAX_SETUPS


def test_recent_keeps_to_its_limit(stored):
    assert [r['id'] for r in asyncio.run(overview.recent(2, None))] == ['now', 'R']


def test_the_run_going_on_does_not_lead(monkeypatch):
    async def fetch(tier):
        assert tier == 'standard'
        return setups.label([*_rows('c1', 20), *_rows('c2', 40)], CONFIGS, SPECS)

    monkeypatch.setattr(compare, 'fetch_results', fetch)
    (row,) = asyncio.run(overview.leaders_for('standard', 'run-c2'))
    assert row['leader']['config_id'] == 'c1'


def test_working_out_the_leaders_does_not_hold_up_the_event_loop(monkeypatch):
    async def fetch(tier):
        return []

    worked_on = []
    monkeypatch.setattr(compare, 'fetch_results', fetch)
    monkeypatch.setattr(overview, 'leaders', lambda _records: worked_on.append(threading.get_ident()))
    asyncio.run(overview.leaders_for('standard'))
    assert worked_on and worked_on[0] != threading.get_ident()
