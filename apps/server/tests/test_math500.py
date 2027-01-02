"""MATH-500: the `math` grader, its pinned verifier, and the benchmark's wiring.

The comparison runs for real, in a subprocess under the grading interpreter,
as it does in a run; nothing here asks a model. `ask` is stubbed where a whole
item goes through run_item. A fake interpreter that cannot import math_verify
stands in for a misconfigured LLAMA_GRADER_PYTHON.

Run from apps/server:

    python -m pytest tests/test_math500.py
"""

from __future__ import annotations

import asyncio
import copy
import importlib.metadata
import io
import json
import resource
import runpy
import stat
import sys
import time
from typing import Any

import pytest

from local_llm.benchmarks.analysis import compare, estimators, report
from local_llm.benchmarks.evaluation import adapters, datasets, grading, runner
from local_llm.benchmarks.evaluation.grading import mathanswer
from local_llm.benchmarks.evaluation.grading import mathanswer_runtime as rt
from local_llm.benchmarks.evaluation.suites import build_suite, load_suite
from local_llm.models.benchmarks.tests import OUTCOMES
from local_llm.routers.benchmarks import answers as answers_router
from local_llm.routers.benchmarks import tests as tests_router

ADAPTER = adapters.load_adapters()['math500']
BOX = '\\boxed'
# run_item only hands the session to `ask`, which every test here replaces.
NO_SESSION: Any = None


def boxed(text: str) -> str:
    return f'So the answer is ${BOX}{{{text}}}$.'


def grade(answer: str, gold: str, **check) -> tuple[str, str]:
    adapter = {**ADAPTER, 'check': {**ADAPTER['check'], **check}}
    return grading.grade(adapter, {'answer': gold}, answer)


# --- extraction: no subprocess ------------------------------------------------------------------


@pytest.mark.parametrize(
    ('answer', 'content'),
    [
        ('so \\boxed{5}.', '5'),
        ('\\boxed{\\frac{\\sqrt{3}}{2}}', '\\frac{\\sqrt{3}}{2}'),
        ('first \\boxed{2}, on reflection \\boxed{3}', '3'),
        ('\\boxed{\\boxed{7}}', '7'),
        ('\\boxed{\\{1, 2\\}}', '\\{1, 2\\}'),
        ('\\boxed{\\}}', '\\}'),
        ('\\fbox{12}', '12'),
        ('\\boxed{1 +\n 2}', '1 + 2'),
    ],
)
def test_the_last_box_is_read_with_its_braces(answer, content):
    assert mathanswer.extract_boxed(answer) == (content, '')


@pytest.mark.parametrize(
    ('answer', 'why'),
    [
        ('the answer is 5', 'no \\boxed{} answer in the response'),
        ('', 'no \\boxed{} answer in the response'),
        ('\\boxed 5 and \\unboxed{5}', 'no \\boxed{} answer in the response'),
        ('\\boxed{5} then \\boxed{', 'never closed'),
        ('\\boxed{\\frac{1}{2', 'never closed'),
        ('put it in \\boxed{}', 'empty'),
        ('\\boxed{ \n }', 'empty'),
    ],
)
def test_an_answer_with_no_box_to_read_has_none(answer, why):
    content, reason = mathanswer.extract_boxed(answer)
    assert content is None
    assert why in reason


# --- grading: the subprocess ----------------------------------------------------------------------


@pytest.mark.parametrize('answer', ['\\frac{1}{2}', '\\dfrac{1}{2}', '1/2', '0.5', '\\frac12', '\\frac{2}{4}'])
def test_equivalent_forms_of_a_fraction_pass(answer):
    assert grade(boxed(answer), '\\frac12') == (grading.PASS, '')


def test_a_wrong_answer_is_fail_answer_and_the_reason_shows_both_sides():
    outcome, reason = grade(boxed('\\frac{1}{3}'), '\\frac12')
    assert outcome == grading.FAIL_ANSWER
    assert '\\frac{1}{3}' in reason and '\\frac12' in reason


def test_no_box_is_no_answer_even_when_the_number_is_right():
    outcome, reason = grade('The answer is 3.', '3')
    assert (outcome, reason) == (grading.NO_ANSWER, 'no \\boxed{} answer in the response')


def test_nested_braces_pass_against_the_same_answer():
    assert grade(boxed('\\frac{\\sqrt{3}}{2}'), '\\frac{\\sqrt{3}}{2}')[0] == grading.PASS
    assert grade(boxed('\\frac{\\sqrt{3}}{2}'), '\\frac{\\sqrt{2}}{2}')[0] == grading.FAIL_ANSWER


def test_the_last_box_wins():
    answer = 'First \\boxed{2}. Wait, no: \\boxed{3}.'
    assert grade(answer, '3')[0] == grading.PASS
    assert grade(answer, '2')[0] == grading.FAIL_ANSWER


def test_a_reply_cut_off_inside_its_box_is_no_answer():
    assert grade('so \\boxed{\\frac{1}{', '\\frac12')[0] == grading.NO_ANSWER


def test_an_answer_that_is_not_math_is_a_wrong_answer_not_an_error():
    outcome, reason = grade(boxed('\\notacommand'), '5')
    assert outcome == grading.FAIL_ANSWER
    assert 'expected 5' in reason


def test_an_answer_that_hangs_the_comparison_is_fail_timeout_and_the_child_is_gone():
    started = time.monotonic()
    outcome, reason = grade(boxed('9^{9^{9^{9^{9}}}}'), '7', timeout=4)
    assert outcome == grading.FAIL_TIMEOUT
    assert 'within 4s' in reason
    assert time.monotonic() - started < 20


def test_the_answer_is_data_not_code(tmp_path):
    marker = tmp_path / 'ran'
    attack = f'1}}$ __import__("pathlib").Path({str(marker)!r}).write_text("x") \\boxed{{1'
    grade(f'\\boxed{{{attack}}}', '1')
    grade(f'\\boxed{{"""; open({str(marker)!r}, "w").write("x"); """}}', '1')
    assert not marker.exists()


# --- the grading interpreter ------------------------------------------------------------------


@pytest.fixture
def without_math_verify(tmp_path, monkeypatch):
    """An interpreter that starts but has no site-packages, as a bare LLAMA_GRADER_PYTHON would."""
    script = tmp_path / 'bare-python'
    script.write_text(f'#!/bin/sh\nexec {sys.executable} -S "$@"\n')
    script.chmod(script.stat().st_mode | stat.S_IEXEC)
    monkeypatch.setenv('LLAMA_GRADER_PYTHON', str(script))
    return script


def test_an_interpreter_without_math_verify_stops_the_grade(without_math_verify):
    with pytest.raises(grading.GraderUnavailable, match='math_verify cannot be imported') as caught:
        grade(boxed('5'), '5')
    assert str(without_math_verify) in str(caught.value)
    assert 'LLAMA_GRADER_PYTHON' in str(caught.value)


def test_an_interpreter_that_cannot_start_stops_the_grade(tmp_path, monkeypatch):
    monkeypatch.setenv('LLAMA_GRADER_PYTHON', str(tmp_path / 'no-such-python'))
    with pytest.raises(grading.GraderUnavailable, match='cannot run the grading interpreter'):
        grade(boxed('5'), '5')


def test_the_interpreter_reports_the_versions_the_adapter_pins_and_the_grade_goes_ahead():
    pins = ADAPTER['check']['versions']
    assert grade(boxed('5'), '5', versions=pins) == (grading.PASS, '')


def test_a_package_at_another_version_in_the_grading_interpreter_stops_the_grade():
    pins = {**ADAPTER['check']['versions'], 'sympy': '0.0.1'}
    with pytest.raises(grading.GraderUnavailable) as caught:
        grade(boxed('5'), '5', versions=pins)
    message = str(caught.value)
    found = importlib.metadata.version('sympy')
    assert f'has sympy {found}' in message and 'calibrated with 0.0.1' in message


def fake_runtime(status: str = 'match', versions: dict | None = None) -> str:
    """A comparison program that ignores its input and sends a fixed reply."""
    reply = json.dumps({'status': status, 'versions': ADAPTER['check']['versions'] if versions is None else versions})
    return f'import os, sys\nsys.stdin.read()\nos.write(1, ({reply!r} + "\\n").encode())\n'


def test_versions_that_differ_or_are_missing_from_the_reply_stop_the_grade(monkeypatch):
    pins = ADAPTER['check']['versions']
    other = {**pins, 'math-verify': '9.9.9'}
    monkeypatch.setattr(mathanswer, 'RUNTIME', fake_runtime(versions=other))
    with pytest.raises(grading.GraderUnavailable, match=r'has math-verify 9\.9\.9.*calibrated with 0\.9\.0'):
        grade(boxed('5'), '5')
    gone = {k: v for k, v in pins.items() if k != 'antlr4-python3-runtime'}
    monkeypatch.setattr(mathanswer, 'RUNTIME', fake_runtime(versions=gone))
    with pytest.raises(grading.GraderUnavailable, match='antlr4-python3-runtime not reported'):
        grade(boxed('5'), '5')
    monkeypatch.setattr(mathanswer, 'RUNTIME', fake_runtime(versions=pins))
    assert grade(boxed('5'), '5') == (grading.PASS, '')


def test_a_reply_with_no_box_needs_no_interpreter(without_math_verify):
    assert grade('no box here', '5')[0] == grading.NO_ANSWER


# --- the comparison's other replies ---------------------------------------------------------------


@pytest.mark.parametrize(
    ('status', 'outcome', 'reason'),
    [
        ('unreadable_answer', grading.FAIL_ANSWER, 'could not read the answer 5 (expected 7)'),
        ('unreadable_gold', grading.FAIL_ERROR, 'could not read the dataset answer 7'),
        ('memory', grading.FAIL_ERROR, 'ran out of memory (limit 4 GiB) for 5'),
    ],
)
def test_the_other_statuses_of_the_comparison_map_to_their_outcomes(monkeypatch, status, outcome, reason):
    monkeypatch.setattr(mathanswer, 'RUNTIME', fake_runtime(status))
    got_outcome, got_reason = grade(boxed('5'), '7')
    assert got_outcome == outcome and reason in got_reason


def test_a_comparison_that_dies_without_a_verdict_is_fail_error_with_its_last_stderr_line(monkeypatch):
    monkeypatch.setattr(
        mathanswer, 'RUNTIME', 'import sys\nsys.stdin.read()\nsys.stderr.write("one\\nboom\\n")\nsys.exit(3)\n'
    )
    assert grade(boxed('5'), '7') == (grading.FAIL_ERROR, 'the comparison died: boom')
    monkeypatch.setattr(mathanswer, 'RUNTIME', 'import sys\nsys.stdin.read()\nsys.exit(3)\n')
    assert grade(boxed('5'), '7') == (grading.FAIL_ERROR, 'the comparison died: exit 3 without a verdict')


def test_a_child_in_its_own_session_cannot_hold_the_grade_past_the_bounded_drain(monkeypatch):
    # It outlives the process group kill and keeps the pipes open, so the second
    # communicate() times out too; the grade must still end as fail_timeout.
    code = (
        'import subprocess, sys, time\n'
        'sys.stdin.read()\n'
        "subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(9)'], start_new_session=True)\n"
        'time.sleep(60)\n'
    )
    monkeypatch.setattr(mathanswer, 'RUNTIME', code)
    started = time.monotonic()
    assert grade(boxed('5'), '7', timeout=1)[0] == grading.FAIL_TIMEOUT
    assert time.monotonic() - started < 20


def test_hitting_the_memory_limit_is_fail_error_not_a_wrong_answer():
    # Math-Verify and SymPy turn a MemoryError into "not equal"; the comparison program
    # watches for one itself. 2^(10^10) is a 1.25 GB integer, and the limit is 0.5 GiB.
    outcome, reason = grade(boxed('2^{10^{10}}'), '7', timeout=60, memory_limit_gib=0.5)
    assert outcome == grading.FAIL_ERROR
    assert reason == 'the comparison ran out of memory (limit 0.5 GiB) for 2^{10^{10}}'


# --- the comparison program, in process -------------------------------------------------------------


def free_monitoring_tool() -> None:
    """main() installs a sys.monitoring tool for MemoryErrors; a second one would be refused."""
    monitoring = sys.monitoring
    if monitoring.get_tool(monitoring.PROFILER_ID) is not None:
        monitoring.set_events(monitoring.PROFILER_ID, 0)
        monitoring.free_tool_id(monitoring.PROFILER_ID)


@pytest.fixture
def program(monkeypatch, capfd):
    """Run rt.main() on a payload and read its reply, leaving the test process as it was."""

    def run(answer: str, gold: str, memory_limit: int = 0) -> dict:
        payload = {'answer': answer, 'gold': gold, 'memory_limit': memory_limit}
        monkeypatch.setattr(sys, 'stdin', io.StringIO(json.dumps(payload)))
        capfd.readouterr()
        try:
            rt.main()
        finally:
            free_monitoring_tool()
        return json.loads(capfd.readouterr().out.strip().splitlines()[-1])

    return run


def test_the_program_says_match_or_differ(program):
    assert program('\\frac{1}{2}', '0.5')['status'] == 'match'
    assert program('3', '4')['status'] == 'differ'


def test_the_program_says_which_side_it_could_not_read(program):
    assert program('', '4')['status'] == 'unreadable_answer'
    assert program('4', '')['status'] == 'unreadable_gold'


def test_the_program_reports_the_installed_versions_with_every_verdict(program):
    expected = {name: importlib.metadata.version(name) for name in rt.PACKAGES}
    assert program('3', '3')['versions'] == expected
    assert program('3', '4')['versions'] == expected


def test_a_missing_package_is_reported_as_not_installed(monkeypatch):
    def gone(name):
        raise importlib.metadata.PackageNotFoundError(name)

    monkeypatch.setattr(importlib.metadata, 'version', gone)
    assert rt.versions() == dict.fromkeys(rt.PACKAGES, 'not installed')


def test_the_program_exits_97_when_math_verify_cannot_be_imported(monkeypatch, capfd):
    monkeypatch.setitem(sys.modules, 'math_verify', None)
    monkeypatch.setattr(sys, 'stdin', io.StringIO(json.dumps({'answer': '1', 'gold': '1'})))
    with pytest.raises(SystemExit) as caught:
        rt.main()
    assert caught.value.code == rt.MISSING == mathanswer.MISSING == 97
    assert 'cannot import math_verify' in capfd.readouterr().err


def test_the_program_sets_the_address_space_limit_it_is_given(program):
    soft, hard = resource.getrlimit(resource.RLIMIT_AS)
    try:
        assert program('3', '3', memory_limit=2**50)['status'] == 'match'
        assert resource.getrlimit(resource.RLIMIT_AS)[0] == (
            2**50 if hard == resource.RLIM_INFINITY else min(2**50, hard)
        )
    finally:
        resource.setrlimit(resource.RLIMIT_AS, (soft, hard))


def test_a_memory_error_turns_any_verdict_but_a_match_into_memory(program, monkeypatch):
    caught: list = []
    monkeypatch.setattr(rt, 'watch_memory_errors', lambda: caught)
    caught.append(MemoryError())
    assert program('3', '4')['status'] == 'memory'
    assert program('', '4')['status'] == 'memory'
    assert program('3', '3')['status'] == 'match'


def test_the_watcher_sees_a_memory_error_that_is_caught_and_nothing_else():
    seen = rt.watch_memory_errors()
    monitoring = sys.monitoring
    try:
        try:
            raise ValueError('not memory')
        except ValueError:
            pass
        assert seen == []
        try:
            raise MemoryError
        except MemoryError:
            pass
        assert len(seen) == 1
        # Coverage does not trace inside a monitoring callback, so call the registered one directly.
        callback = monitoring.register_callback(monitoring.PROFILER_ID, monitoring.events.RAISE, None)
        assert callback is not None
        callback(None, 0, ValueError())
        callback(None, 0, MemoryError())
        assert len(seen) == 2
    finally:
        free_monitoring_tool()


def test_a_limit_the_system_refuses_is_ignored_and_the_comparison_goes_ahead(program, monkeypatch):
    def refuse(*_args):
        raise ValueError('current limit exceeds maximum limit')

    monkeypatch.setattr(resource, 'setrlimit', refuse)
    assert program('3', '3', memory_limit=2**40)['status'] == 'match'


def test_the_file_runs_as_a_script_too(monkeypatch, capfd):
    monkeypatch.setattr(sys, 'stdin', io.StringIO(json.dumps({'answer': '3', 'gold': '4'})))
    try:
        runpy.run_path(rt.__file__, run_name='__main__')
    finally:
        free_monitoring_tool()
    assert json.loads(capfd.readouterr().out.strip().splitlines()[-1])['status'] == 'differ'


def test_the_watcher_does_nothing_where_there_is_no_sys_monitoring(monkeypatch):
    monkeypatch.delattr(sys, 'monitoring')
    assert rt.watch_memory_errors() == []


# --- a run -------------------------------------------------------------------------------------


def _ctx() -> dict:
    return {
        'suite_run_id': 's',
        'run_id': None,
        'model': 'm',
        'config_id': None,
        'profile': {},
        'port': 0,
        'stream': False,
        'revisions': {'math500': 'r'},
        'tier': 'smoke',
        'seed': 0,
        'params': {},
    }


def _row(item: dict) -> dict:
    return {'benchmark': 'math500', 'item_id': datasets.item_id(ADAPTER, item), 'adapter': ADAPTER, 'item': item}


class Stub:
    """Stands in for the model server and the database around run_item."""

    def __init__(self, monkeypatch, content='', reasoning=''):
        self.prompts: list[str] = []
        self.records: list[dict] = []
        self.answers: list[dict | None] = []
        self.content, self.reasoning = content, reasoning
        monkeypatch.setattr(runner, 'ask', self.ask)
        monkeypatch.setattr(runner.BenchmarkResults, 'add_result', self.add_result)

    async def ask(self, session, prompt, *_a, **_k):
        self.prompts.append(prompt)
        ans = runner.Answer()
        ans.content, ans.reasoning = self.content, self.reasoning
        return ans

    async def add_result(self, record, answer=None):
        self.records.append(record)
        self.answers.append(answer)
        return len(self.records)


ITEM = datasets.read_items('math500')[0]


def reference(item: dict) -> str:
    text = mathanswer.reference_answer(item)
    assert text is not None
    return text


def test_one_item_goes_through_run_item_and_is_recorded_as_a_pass(monkeypatch):
    stub = Stub(monkeypatch, content=f'Working it out.\n\n{reference(ITEM)}')
    record = asyncio.run(runner.run_item(NO_SESSION, _row(ITEM), _ctx()))
    assert record['outcome'] == grading.PASS
    assert record['adapter_sha'] == ADAPTER['_sha']
    assert stub.records == [record]
    assert stub.prompts[0].startswith(ITEM['problem'])
    assert stub.prompts[0].endswith('Please reason step by step, and put your final answer within \\boxed{}.')


def test_a_wrong_box_is_recorded_as_fail_answer(monkeypatch):
    Stub(monkeypatch, content=boxed('not-the-answer-12345'))
    record = asyncio.run(runner.run_item(NO_SESSION, _row(ITEM), _ctx()))
    assert record['outcome'] == grading.FAIL_ANSWER
    assert str(ITEM['answer']) in record['reason']


def test_only_the_final_message_is_graded_never_the_reasoning(monkeypatch):
    stub = Stub(monkeypatch, content='I worked it out but will not say.', reasoning=reference(ITEM))
    record = asyncio.run(runner.run_item(NO_SESSION, _row(ITEM), _ctx()))
    assert record['outcome'] == grading.NO_ANSWER
    stored = stub.answers[0]
    assert stored is not None and stored['reasoning'] == reference(ITEM)


def test_a_grader_that_cannot_run_ends_the_run_and_records_nothing(monkeypatch, without_math_verify):
    stub = Stub(monkeypatch, content=reference(ITEM))
    rows = [_row(item) for item in datasets.read_items('math500')[:3]]
    with pytest.raises(grading.GraderUnavailable, match='math_verify cannot be imported'):
        asyncio.run(runner.run_items(NO_SESSION, rows, _ctx()))
    assert stub.records == []
    assert len(stub.prompts) == 1  # the first item stopped it; the other two were never asked


def test_the_tests_job_reports_that_message_and_ends(monkeypatch, without_math_verify):
    stub = Stub(monkeypatch, content=reference(ITEM))

    async def prepare_suite(session, **_k):
        return _ctx(), [_row(ITEM)], []

    monkeypatch.setattr(runner, 'prepare_suite', prepare_suite)
    queue: asyncio.Queue = asyncio.Queue()
    asyncio.run(tests_router._run_suite(tests_router.TestsRunForm(suite='smoke'), queue))
    events = [queue.get_nowait() for _ in range(queue.qsize())]
    assert [e['type'] for e in events] == ['start', 'asking', 'error']
    assert 'math_verify cannot be imported' in events[-1]['message']
    assert stub.records == []


def test_a_version_mismatch_ends_a_run_and_records_nothing(monkeypatch):
    other = {**ADAPTER['check']['versions'], 'sympy': '9.9.9'}
    monkeypatch.setattr(mathanswer, 'RUNTIME', fake_runtime(versions=other))
    stub = Stub(monkeypatch, content=reference(ITEM))
    with pytest.raises(grading.GraderUnavailable, match='sympy 9.9.9'):
        asyncio.run(runner.run_items(NO_SESSION, [_row(ITEM)], _ctx()))
    assert stub.records == []


# --- the pinned verifier ------------------------------------------------------------------------


def test_the_installed_verifier_is_the_one_the_adapter_was_calibrated_with():
    pins = ADAPTER['check']['versions']
    assert set(pins) == {'math-verify', 'sympy', 'antlr4-python3-runtime'}
    installed = {name: importlib.metadata.version(name) for name in pins}
    assert installed == pins, (
        'math-verify, SymPy or the ANTLR runtime changed. They decide MATH-500 verdicts and nothing else '
        'fingerprints them, so update [check.versions] in data/adapters/math500.toml on purpose, '
        'after recalibrating (Tests > Datasets > Selfcheck); that starts a new Compare block.'
    )


def test_the_pinned_versions_are_part_of_the_adapter_fingerprint():
    bumped = copy.deepcopy(ADAPTER)
    bumped['check']['versions']['sympy'] = '0.0.0'
    assert adapters.adapter_sha(bumped) != adapters.adapter_sha(ADAPTER)
    assert adapters.adapter_sha(ADAPTER) == ADAPTER['_sha']


# --- the benchmark -----------------------------------------------------------------------------


def test_the_adapter_is_the_math_harness_over_the_vendored_file():
    assert ADAPTER['id'] == 'math500' and ADAPTER['name'] == 'MATH-500'
    assert ADAPTER['check']['harness'] == 'math'
    assert grading.REGISTRY['math'] is mathanswer
    assert ADAPTER['source']['sha256'] == '35dc41080a3680858b27fa7e0533d2d547825316fc5dafe5d316f4ccc5a06132'
    assert ADAPTER['item'] == {'id_field': 'unique_id', 'prompt_field': 'problem'}
    assert 'cluster_fields' not in ADAPTER['item']


def test_the_dataset_is_the_500_problems_and_its_hash_is_checked():
    items = datasets.read_items('math500')
    assert len(items) == 500
    assert len({datasets.item_id(ADAPTER, it) for it in items}) == 500
    assert all(it['answer'] and it['problem'] for it in items)
    identity = datasets.dataset_identity('math500')
    assert identity is not None
    assert identity['revision'] == '7ecc7947@35dc41080a36' and identity['n_items'] == 500


def test_the_prompt_asks_for_a_box_and_leaves_the_problems_braces_alone():
    item = {'problem': 'Compute $\\frac{1}{2}$ of {x}.', 'unique_id': 'u'}
    prompt = adapters.render_prompt(ADAPTER, item)
    assert prompt == (
        'Compute $\\frac{1}{2}$ of {x}.\n\nPlease reason step by step, and put your final answer within \\boxed{}.'
    )


def test_the_three_tiers_hold_math500_and_leave_the_others_alone():
    sizes = {'smoke': 8, 'standard': 100, 'full': 0}
    for tier, n in sizes.items():
        entries = {e['id']: e['n'] for e in load_suite(tier)['benchmark']}
        assert entries['math500'] == n
        assert list(entries)[:4] == ['humanevalplus', 'mbppplus', 'ds1000', 'livecodebench']
    smoke, _ = build_suite(load_suite('smoke'), adapters.load_adapters(), only='math500')
    assert len(smoke) == 8
    assert {r['benchmark'] for r in smoke} == {'math500'}


# --- calibration -------------------------------------------------------------------------------

# Answers of the shapes Math-Verify is most likely to trip on: tuples, intervals,
# \text, degrees, radicals, bases, equations, matrices, currency and decimals.
TRICKY = [
    'test/precalculus/807.json',  # \left( 3, \frac{\pi}{2} \right)
    'test/intermediate_algebra/956.json',  # (6,31,-1)
    'test/intermediate_algebra/183.json',  # (2,\infty)
    'test/precalculus/695.json',  # (-\infty, 0]
    'test/algebra/1349.json',  # \text{Evelyn}
    'test/prealgebra/105.json',  # \text{east}
    'test/precalculus/927.json',  # 90^\circ
    'test/geometry/183.json',  # 145^\circ
    'test/algebra/2036.json',  # 3\sqrt{13}
    'test/prealgebra/1302.json',  # 11\sqrt2
    'test/algebra/2584.json',  # \frac{14}{3}
    'test/intermediate_algebra/1388.json',  # 1,-2
    'test/intermediate_algebra/428.json',  # 3, 5, 7
    'test/precalculus/990.json',  # 6 - 5i
    'test/number_theory/864.json',  # 52_8
    'test/algebra/2193.json',  # x=5
    'test/precalculus/323.json',  # y = 2x + 3
    'test/intermediate_algebra/1217.json',  # x^5 - x^4 + x^3 - x^2 + x - 1
    'test/precalculus/1300.json',  # a pmatrix with fractions
    'test/algebra/2626.json',  # \$32,\!348
    'test/prealgebra/1558.json',  # 1.25
    'test/precalculus/1105.json',  # -\frac{\pi}{6}
]


def test_the_reference_answers_of_the_tricky_items_calibrate_clean():
    by_id = {datasets.item_id(ADAPTER, it): it for it in datasets.read_items('math500')}
    record = grading.calibrate('math500', ADAPTER, [by_id[i] for i in TRICKY])
    assert record['n_checked'] == len(TRICKY)
    assert record['ungradeable'] == {}


def test_a_reference_answer_is_a_sentence_with_the_answer_boxed():
    assert mathanswer.reference_answer({'answer': '\\frac12'}) == 'The answer is $\\boxed{\\frac12}$.'
    assert mathanswer.reference_answer({'answer': ''}) is None
    assert grading.calibratable(ADAPTER)


def test_calibration_records_an_item_whose_reference_does_not_match(monkeypatch):
    monkeypatch.setattr(mathanswer, 'reference_answer', lambda item: 'The answer is $\\boxed{\\notacommand}$.')
    record = grading.calibrate('math500', ADAPTER, [{'unique_id': 'u', 'problem': 'p', 'answer': '5'}])
    assert list(record['ungradeable']) == ['u']
    assert record['ungradeable']['u'].startswith('fail_answer')


# --- the new outcomes ----------------------------------------------------------------------------


def test_both_new_outcomes_are_failures_everywhere_an_outcome_is_listed():
    new = {'fail_answer', 'no_answer'}
    assert new <= grading.FAILURES and new <= grading.GRADED
    assert new <= estimators.GRADED
    assert new <= compare.FAILURES and new <= report.FAILURES
    assert new <= set(OUTCOMES)
    assert new <= set(answers_router._FILTER_OUTCOMES['failures'])
    assert 'skipped' not in grading.GRADED
