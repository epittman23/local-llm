"""The Overview's reads against the test run's migrated database: what ended, and whose answers are a sweep's."""

import asyncio
import importlib
import uuid

from local_llm.benchmarks.analysis import overview
from local_llm.models.benchmarks.tests import BenchmarkResults
from local_llm.models.benchmarks.tune import BenchmarkTuneCandidates, BenchmarkTuneSweeps
from local_llm.routers.benchmarks import tune as tune_router

# Importing the config runs the migrations on the test run's database.
importlib.import_module('local_llm.config')

SWEEP = {
    'profile': 'p',
    'tier': 'smoke',
    'grid_path': 'g',
    'grid_sha': 'g',
    'item_order_sha': 'i',
    'item_count': 1,
    'budget_mode': 'interactive',
    'eta': 2,
    'round_items': 1,
    'candidates': 1,
    'objective': 'o',
    'alpha': 0.05,
    'on_drift': 'stop',
    'seed': 0,
}


def _record(run: str, tier: str, outcome: str = 'pass') -> dict:
    return {
        'suite_run_id': run,
        'config_id': None,
        'at': 4_100_000_000,
        'model': 'm-overview',
        'benchmark': 'mbpp',
        'item_id': '1',
        'tier': tier,
        'outcome': outcome,
    }


def test_a_sweep_is_one_recent_entry_and_its_answers_do_not_lead_while_it_runs(monkeypatch):
    tag = uuid.uuid4().hex[:8]
    sweep, candidate, own, tier = f'sweep-{tag}', f'cand-{tag}', f'own-{tag}', f'tier-{tag}'

    async def scenario():
        await BenchmarkTuneSweeps.open_sweep(sweep, **SWEEP)
        await BenchmarkTuneCandidates.add_candidates(
            sweep,
            [
                {
                    'candidate_sha': 's',
                    'stage': 'explore',
                    'overrides': {},
                    'suite_run_id': candidate,
                    'status': 'pending',
                }
            ],
        )
        await BenchmarkResults.add_result(_record(candidate, tier))
        await BenchmarkResults.add_result(_record(own, tier, 'fail_assert'))
        open_ids = [r['id'] for r in await overview.recent(50)]
        during = await overview.leaders_for(tier, None, sweep)
        await BenchmarkTuneSweeps.close_sweep(sweep, reason='stopped', verdict='incomplete')
        closed_ids = [r['id'] for r in await overview.recent(50)]
        # A resumed sweep: its row ended before, and it is going on again.
        monkeypatch.setattr(tune_router, 'running', lambda: True)
        monkeypatch.setattr(tune_router.tune, '_latest_here', sweep)
        resumed = [r['id'] for r in await overview.recent(50, None, tune_router.running_sweep())]
        return open_ids, during, closed_ids, resumed

    open_ids, during, closed_ids, resumed = asyncio.run(scenario())

    assert own in open_ids and candidate not in open_ids and sweep not in open_ids
    assert during[0]['leader']['pass_rate'] == 0.0
    assert sweep in closed_ids and candidate not in closed_ids
    assert sweep not in resumed
