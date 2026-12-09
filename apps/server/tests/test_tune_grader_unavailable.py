"""A grading environment that cannot grade ends a Tune sweep as `incomplete`, resumable.

MATH-500 raises GraderUnavailable when the grading interpreter lacks math-verify
or has other versions of it than the adapter's. Like a dead server it aborts
the visit, but a retry in the next round would fail the same way, so the sweep
stops: the round stays open (nobody eliminated), the verdict is `incomplete`
with the message as its reason, and a resume re-enters the round once the
environment is fixed. The visit's server is stopped as for every visit.

Run from apps/server:

    python -m pytest tests/test_tune_grader_unavailable.py
"""

from __future__ import annotations

import asyncio
from types import SimpleNamespace
from typing import Any

from local_llm.benchmarks.evaluation import grading
from local_llm.benchmarks.tuning import tune
from local_llm.benchmarks.tuning.tune_schedule import Budget, Candidate

CAND = Candidate('p', {'LLAMA_THREADS': '4'}, stage='explore')
OTHER = Candidate('q', {'LLAMA_THREADS': '8'}, stage='explore')
WHY = 'math_verify cannot be imported by the grading interpreter /x/python; MATH-500 cannot be graded.'


def _sweep(visits: int | None = None) -> tune.Sweep:
    no_session: Any = None  # the sweep only hands it to what these tests replace
    sweep = tune.Sweep(tune.SweepOptions(), session=no_session)
    sweep.sweep_id = 'sweep-grader'
    sweep.suite = {'id': 'tier', 'seed': 0}
    sweep.budget = Budget('trials', seconds=None, visits=visits, candidates=2, round_items=1)
    return sweep


def test_a_visit_the_grader_cannot_grade_closes_aborted_stops_the_server_and_ends_the_sweep(monkeypatch):
    events: list[str] = []
    closed: list[tuple] = []

    class FakeServer:
        def __init__(self, *args, **kwargs):
            self.n_gen = 0
            self.tokens_per_second = None

        async def start(self):
            events.append('start')

        async def wait(self):
            return 10.0

        def pgid(self):
            return None

        async def stop(self):
            events.append('stop')

    async def context(*args, **kwargs):
        return {'config_id': None, 'run_id': 1}

    async def run_items(*args, results, **kwargs):
        results.append({'outcome': 'pass'})
        raise grading.GraderUnavailable(WHY)

    async def rows_for(lo, hi, cand):
        return [{'benchmark': 'math500', 'item_id': 'i'}]

    async def open_visit(*args, **kwargs):
        return 7

    async def set_visit(*args, **kwargs):
        return None

    async def close_visit(visit_id, **kwargs):
        closed.append((visit_id, kwargs))

    monkeypatch.setattr(tune, 'Server', FakeServer)
    monkeypatch.setattr(tune.runner, 'context', context)
    monkeypatch.setattr(tune.runner, 'run_items', run_items)
    monkeypatch.setattr(tune.BenchmarkTuneVisits, 'open_visit', staticmethod(open_visit))
    monkeypatch.setattr(tune.BenchmarkTuneVisits, 'set_visit', staticmethod(set_visit))
    monkeypatch.setattr(tune.BenchmarkTuneVisits, 'close_visit', staticmethod(close_visit))
    sweep = _sweep()
    sweep.rows_for = rows_for

    summary = asyncio.run(sweep.visit(CAND, 1, 0, 1))

    assert summary == {'status': 'aborted', 'items': 1, 'drift': None}
    assert events == ['start', 'stop']
    assert closed == [(7, {'status': 'aborted', 'reason': WHY, 'items_done': 1, 'counts_toward_round': False})]
    assert sweep.sweep_id not in tune._current_visits
    assert (sweep.ended_reason, sweep.grader_reason) == ('grader', WHY)
    assert sweep.stopped()
    assert sweep.verdict_for(blocked=[], winner=None) == (
        'incomplete',
        f'the grading environment cannot grade: {WHY}',
    )


def test_the_round_stops_with_nobody_eliminated_and_visits_no_one_else(monkeypatch):
    sweep = _sweep()
    visited: list[str] = []

    async def open_round(*args, **kwargs):
        return None

    async def sweep_visits(*args, **kwargs):
        return []

    async def close_round(*args, **kwargs):
        raise AssertionError('a round the grader stopped must stay open for a resume')

    async def visit(cand, rnd, lo, hi, attempt=1):
        visited.append(cand.sha)
        sweep.ended_reason, sweep.grader_reason = 'grader', WHY
        return {'status': 'aborted', 'items': 0, 'drift': None}

    monkeypatch.setattr(tune.BenchmarkTuneRounds, 'open_round', staticmethod(open_round))
    monkeypatch.setattr(tune.BenchmarkTuneRounds, 'close_round', staticmethod(close_round))
    monkeypatch.setattr(tune.BenchmarkTuneVisits, 'sweep_visits', staticmethod(sweep_visits))
    monkeypatch.setattr(sweep, 'visit', visit)

    alive = asyncio.run(sweep.run_round(1, 'explore', [CAND, OTHER], 0, 1))

    assert len(visited) == 1  # the other candidate was never visited
    assert alive == [CAND, OTHER]
    assert sweep.ended_reason == 'grader'


def test_a_last_candidate_the_grader_could_not_grade_does_not_close_the_round(monkeypatch):
    sweep = _sweep()

    async def open_round(*args, **kwargs):
        return None

    async def sweep_visits(*args, **kwargs):
        return []

    async def close_round(*args, **kwargs):
        raise AssertionError('a round the grader stopped must stay open for a resume')

    async def visit(cand, rnd, lo, hi, attempt=1):
        sweep.ended_reason, sweep.grader_reason = 'grader', WHY
        return {'status': 'aborted', 'items': 0, 'drift': None}

    monkeypatch.setattr(tune.BenchmarkTuneRounds, 'open_round', staticmethod(open_round))
    monkeypatch.setattr(tune.BenchmarkTuneRounds, 'close_round', staticmethod(close_round))
    monkeypatch.setattr(tune.BenchmarkTuneVisits, 'sweep_visits', staticmethod(sweep_visits))
    monkeypatch.setattr(sweep, 'visit', visit)

    assert asyncio.run(sweep.run_round(1, 'explore', [CAND], 0, 1)) == [CAND]


def _round_without_db(monkeypatch, sweep: tune.Sweep, earlier_visits: list) -> None:
    async def open_round(*args, **kwargs):
        return None

    async def sweep_visits(*args, **kwargs):
        return earlier_visits

    async def close_round(*args, **kwargs):
        raise AssertionError('a round the grader stopped must stay open for a resume')

    monkeypatch.setattr(tune.BenchmarkTuneRounds, 'open_round', staticmethod(open_round))
    monkeypatch.setattr(tune.BenchmarkTuneRounds, 'close_round', staticmethod(close_round))
    monkeypatch.setattr(tune.BenchmarkTuneVisits, 'sweep_visits', staticmethod(sweep_visits))


def test_the_grader_reason_survives_a_visit_that_also_spent_the_budget(monkeypatch):
    sweep = _sweep(visits=1)
    _round_without_db(monkeypatch, sweep, [])

    async def visit(cand, rnd, lo, hi, attempt=1):
        sweep.ended_reason, sweep.grader_reason = 'grader', WHY
        return {'status': 'aborted', 'items': 0, 'drift': None}

    monkeypatch.setattr(sweep, 'visit', visit)

    asyncio.run(sweep.run_round(1, 'explore', [CAND, OTHER], 0, 1))

    assert sweep.spent() == 'visits'
    assert sweep.ended_reason == 'grader'
    assert sweep.verdict_for(blocked=[], winner=None) == (
        'incomplete',
        f'the grading environment cannot grade: {WHY}',
    )


def test_a_resume_revisits_the_aborted_candidate_under_the_next_attempt_number(monkeypatch):
    sweep = _sweep()
    aborted = SimpleNamespace(candidate_sha=CAND.sha, status='aborted', counts_toward_round=False, attempt=1)
    _round_without_db(monkeypatch, sweep, [aborted])
    attempts: list[tuple[str, int]] = []

    async def visit(cand, rnd, lo, hi, attempt=1):
        attempts.append((cand.sha, attempt))
        sweep.ended_reason, sweep.grader_reason = 'grader', WHY
        return {'status': 'aborted', 'items': 0, 'drift': None}

    monkeypatch.setattr(sweep, 'visit', visit)

    # Round 2 of two candidates is not rotated, so CAND, aborted at attempt 1
    # before the resume, is visited first: under attempt 2, since attempt 1's
    # row is still there and (sweep, candidate, round, attempt) is unique.
    asyncio.run(sweep.run_round(2, 'explore', [CAND, OTHER], 0, 1))

    assert attempts == [(CAND.sha, 2)]
