"""benchmarks/analysis/overview.py - what the Overview page shows: who leads, and what ran lately.

Both are read from what Compare and the searches already record. A leader is
judged by Compare's own block comparison. A run still going on is left out here
and not there, so the two can differ until it ends.
"""

from __future__ import annotations

import asyncio

from local_llm.benchmarks.analysis import compare
from local_llm.benchmarks.evaluation.harness import CLOUD
from local_llm.models.benchmarks.prescreen import BenchmarkPrescreenSweeps
from local_llm.models.benchmarks.retrieval import MAX_SETUPS, BenchmarkRetrievals
from local_llm.models.benchmarks.tests import BenchmarkHarnesses, BenchmarkResults
from local_llm.models.benchmarks.tune import BenchmarkTuneSweeps

#: The share of the most-answered setup a setup must have answered to lead or
#: be next best, and a block's fullest setup must have for the block to be
#: shown. A cancelled run or a slice answered too few; a run that lost a
#: question or two to a server error did not.
FULL_SHARE = 0.95

#: The three kinds of answer that are never compared, in the order shown.
GROUPS = ('chat', 'bare', 'cloud')


def group_of(harness_sha: str | None, target: str | None) -> str:
    """`chat` and `bare` are local models; `cloud` is one answering as a chat on a cloud connection."""
    if target == CLOUD:
        return 'cloud'
    return 'chat' if harness_sha else 'bare'


def _setup(g: compare.Group) -> dict:
    s = g.summary()
    return {
        'setup': g.level,
        'model': g.model,
        'model_entry': g.model_entry or None,
        'config_id': None if g.target == CLOUD else g.config_id,
        'effort': g.effort or None,
        'n_problems': s.rate.n,
        'pass_rate': compare._round(s.rate.mean),
        'pass_rate_ci': compare._pair(s.ci),
        'last_run': g.when(),
    }


def _fullest(members: list[compare.Group]) -> int:
    return max(g.summary().rate.n for g in members)


def leaders(records: list[dict]) -> list[dict]:
    """The best setup on each benchmark, one per kind of answer, with its test against the next best.

    A benchmark can have been asked in several ways (another prompt, budget,
    date window or version), which are never compared: the way asked last is
    the one shown, once some setup has answered nearly as many items that way
    as any did another way. Until then a slice or a cancelled run would lead
    alone. The comparison covers every setup of that block, because
    its correction depends on how many were compared.
    """
    asked: dict[tuple[str, str], list[list[compare.Group]]] = {}
    for members in compare.blocks_of(compare.group_records(records)).values():
        if not any(g.summary().rate.n for g in members):
            continue
        g = members[0]
        asked.setdefault((g.benchmark, group_of(g.harness_sha, g.target)), []).append(members)

    names = compare._benchmark_names()
    out = []
    for (benchmark, group), ways in asked.items():
        most = max(_fullest(members) for members in ways)
        members = max(
            (m for m in ways if _fullest(m) >= FULL_SHARE * most),
            key=lambda m: max(g.when() for g in m),
        )
        block = compare.compare_block(members)
        fullest = _fullest(members)
        full = [g for g in sorted(members, key=compare._sort_key) if g.summary().rate.n >= FULL_SHARE * fullest]
        leader, second = full[0], full[1] if len(full) > 1 else None
        pair = second and next((p for p in block['pairs'] if {p['a'], p['b']} == {leader.level, second.level}), None)
        out.append(
            {
                'benchmark': benchmark,
                'name': names.get(benchmark, benchmark),
                'group': group,
                'block': block['key'],
                'system': block['system'],
                'item_window': block['item_window'],
                'leader': _setup(leader),
                'next_best': _setup(second) if second else None,
                'pair': pair or None,
                'partial': len(members) - len(full),
            }
        )
    return sorted(out, key=lambda r: (r['name'].lower(), GROUPS.index(r['group'])))


async def leaders_for(tier: str, running_run: str | None = None, running_sweep: str | None = None) -> list[dict]:
    """`leaders` over a tier's stored results, without the run or sweep that is still adding to them."""
    skip = {running_run} if running_run else set()
    if running_sweep:
        skip |= await BenchmarkResults.tune_runs(running_sweep)
    records = [r for r in await compare.fetch_results(tier=tier) if r['suite_run_id'] not in skip]
    # The intervals are resampled, about a second of work that would hold up every open chat.
    return await asyncio.to_thread(leaders, records)


def _retrieval_entry(runs: list) -> dict:
    """One start of the retrieval benchmark: every setup it scored, and the best share found in the top 5."""
    last = max(runs, key=lambda r: r.ended_at)
    found = [top for r in runs if r.status == 'done' and (top := (r.scores or {}).get('recall_at_5')) is not None]
    return {
        'kind': 'retrieval',
        'id': last.batch_id,
        'ended_at': last.ended_at,
        'subject': last.question.get('dataset') or 'unrecorded',
        'setups': len(runs),
        'best_recall_at_5': max(found) if found else None,
        'result': 'done' if any(r.status == 'done' for r in runs) else last.status,
    }


async def recent(
    limit: int,
    running_run: str | None = None,
    running_sweep: str | None = None,
    running_batch: str | None = None,
) -> list[dict]:
    """Finished test runs, searches and retrieval runs, latest end first.

    A tune sweep is one entry, not one per candidate it ran, and so is a
    retrieval start, however many setups it scored. What has no end
    is left out: it is running now, or a backend died with it open.
    """
    runs = [
        r for r in await BenchmarkResults.suite_runs(limit=limit + 1, tune=False) if r['suite_run_id'] != running_run
    ]
    specs = await BenchmarkHarnesses.specs({r['harness_sha'] for r in runs if r['harness_sha']})
    out = []
    for r in runs:
        spec = specs.get(r['harness_sha'] or '') or {}
        out.append(
            {
                'kind': 'tests',
                'id': r['suite_run_id'],
                'ended_at': r['ended_at'],
                'subject': spec.get('model_entry') or r['model'],
                'group': group_of(r['harness_sha'], spec.get('target')),
                'tier': r['tier'],
                'passed': r['passed'],
                'attempted': r['attempted'],
            }
        )
    for s in await BenchmarkTuneSweeps.list_sweeps(limit=limit + 1, ended=True):
        if s.sweep_id == running_sweep:
            continue
        out.append(
            {
                'kind': 'tune',
                'id': s.sweep_id,
                'ended_at': s.ended_at,
                'subject': s.profile,
                'tier': s.tier,
                'result': s.verdict or s.ended_reason,
            }
        )
    for p in await BenchmarkPrescreenSweeps.list_sweeps(limit=limit, ended=True):
        out.append(
            {'kind': 'prescreen', 'id': p.sweep_id, 'ended_at': p.ended_at, 'subject': p.profile, 'result': p.status}
        )
    batches: dict[str, list] = {}
    # Enough rows for `limit` whole starts beside the one going on, at the most setups a start may have.
    for q in await BenchmarkRetrievals.runs(limit=(limit + 1) * MAX_SETUPS, ended=True):
        if q.batch_id != running_batch:
            batches.setdefault(q.batch_id, []).append(q)
    out += [_retrieval_entry(batch) for batch in batches.values()]
    return sorted(out, key=lambda r: r['ended_at'], reverse=True)[:limit]
