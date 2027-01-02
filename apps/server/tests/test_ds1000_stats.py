"""DS-1000 SciPy/Sklearn: a second benchmark over the vendored DS-1000 file (#1260)."""

import textwrap
from collections import Counter

import pytest

from local_llm.benchmarks.evaluation import adapters, datasets, grading, runner, suites
from local_llm.benchmarks.evaluation.suites import build_suite, filter_items, load_suite

KNOWN = adapters.load_adapters()
ADAPTER, DS1000 = KNOWN['ds1000-stats'], KNOWN['ds1000']
KEPT, DROPPED = filter_items(ADAPTER, datasets.read_items('ds1000-stats'))
BY_ID = {datasets.item_id(ADAPTER, item): item for item in KEPT}


def test_it_holds_the_scipy_and_sklearn_problems_but_the_one_that_downloads():
    assert Counter(item['metadata']['library'] for item in KEPT) == {'Scipy': 106, 'Sklearn': 114}
    assert '819' not in BY_ID
    reasons = Counter(suites.filter_reason(ADAPTER, item) for item in DROPPED)
    assert reasons == {"outside the adapter's library filter": 779, 'downloads its data while it is graded': 1}


def test_no_problem_it_keeps_names_a_download():
    assert not [i for i, item in BY_ID.items() if 'fetch_' in item['code_context'] or 'urlopen' in item['code_context']]


def test_ds1000_itself_is_unchanged_and_shares_only_the_file():
    # Results recorded under this fingerprint must stay comparable.
    assert DS1000['_sha'] == '762f7f29df54'
    assert ADAPTER['_sha'] != DS1000['_sha']
    assert ADAPTER['source'] == DS1000['source']
    assert ADAPTER['item']['cluster_fields'] == DS1000['item']['cluster_fields']
    assert not set(ADAPTER['filter']['values']) & set(DS1000['filter']['values'])
    assert grading.calibration_path('ds1000-stats') != grading.calibration_path('ds1000')


def test_the_prompt_says_how_to_answer_inside_a_function():
    inside = [item for item in KEPT if 'return the solution in this function' in item['prompt']]
    assert len(inside) == 21
    assert 'reply with only the body of that function, indented by four spaces' in adapters.render_prompt(
        ADAPTER, inside[0]
    )


@pytest.mark.parametrize(
    ('problem', 'wrong'),
    [
        ('711', 'result = np.polyfit(x, y, 1)'),
        ('723', '    return sA'),
        ('772', 'prob = 0.0'),
        ('831', 'clf.steps.pop(-1); clf.steps.pop(-1)'),
    ],
)
def test_a_reference_passes_and_a_wrong_answer_that_runs_fails(problem, wrong):
    item = BY_ID[problem]
    answer = grading.ds1000.reference_answer(item)
    assert answer is not None
    assert grading.grade(ADAPTER, item, answer) == (grading.PASS, '')
    assert grading.grade(ADAPTER, item, f'```python\n{wrong}\n```')[0] == grading.FAIL_ASSERT


def test_the_one_left_out_is_skipped_by_a_suite_and_explained_for_a_single_item():
    _, skipped = build_suite(load_suite('full'), KNOWN, only='ds1000-stats')
    row = next(row for row in skipped if row['item_id'] == '819')
    assert row['kind'] == 'library_filter' and row['reason'] == 'downloads its data while it is graded'
    assert runner._find_item('ds1000-stats', '819')[2] == 'downloads its data while it is graded'
    assert runner._find_item('ds1000-stats', '711')[2] == ''


SOLVE = 'return sA.multiply(sB)'


@pytest.mark.parametrize(
    'reply',
    [
        f'    {SOLVE}',
        SOLVE,
        f'# elementwise\nif True:\n    {SOLVE}',
        f'def f(sA, sB):\n    {SOLVE}',
        f'import numpy as np\n\ndef f(sA=None, sB=None):\n    {SOLVE}',
    ],
)
def test_a_functions_body_is_graded_however_it_is_laid_out(reply):
    item, fenced = BY_ID['723'], f'```python\n{reply}\n```'
    assert grading.grade(ADAPTER, item, fenced) == (grading.PASS, '')
    wrong = fenced.replace('sA.multiply(sB)', 'sA')
    assert grading.grade(ADAPTER, item, wrong)[0] in grading.FAILURES


IN_FUNCTION = [i for i, item in BY_ID.items() if grading.ds1000.IN_FUNCTION.search(item['prompt'])]


@pytest.mark.parametrize('problem', [i for i in IN_FUNCTION if i != '795'])  # 795 fails on its own reference
def test_every_function_problem_passes_as_its_body_unindented_or_restated_as_the_prompt_shows_it(problem):
    item = BY_ID[problem]
    prompt, body = item['prompt'], item['reference_code']
    shown = prompt[prompt.rindex('\ndef ') + 1 : prompt.rindex('\n    ### BEGIN SOLUTION')]
    unindented = textwrap.dedent('\n'.join(line for line in body.split('\n') if not line.startswith('#')))
    for reply in (f'{shown}\n{body}', unindented):
        assert grading.grade(ADAPTER, item, f'```python\n{reply}\n```') == (grading.PASS, '')


def test_a_name_the_program_defines_is_not_replaced():
    laid_out = grading.ds1000.fit_function_body(BY_ID['723'], 'def f(sA=sA, sB=2, *, c=d.e):\n    return sA')
    assert laid_out.startswith("    pass\nsA = globals().get('sA')\ndef f(")
    assert grading.ds1000.fit_function_body(BY_ID['723'], 'def f(sA:\n') == '    pass\ndef f(sA:\n'


def test_only_this_benchmark_and_only_code_inside_a_function_is_laid_out():
    inside, outside = BY_ID['723'], BY_ID['711']
    laid_out = grading.ds1000.fit_function_body
    assert laid_out(outside, 'x = 1') == 'x = 1'
    assert laid_out(inside, 'x = 1') == '    x = 1'
    # An unfenced reply reaches the grader with only its first line stripped.
    assert laid_out(inside, 'x = 1\n    return x') == '    x = 1\n    return x'
    assert laid_out(inside, 'if a:\n    b()\nreturn x') == '    if a:\n        b()\n    return x'
    assert laid_out(inside, 'not ( python') == '    not ( python'
    # A function that has lines of its own before the solution.
    assert laid_out(BY_ID['739'], 'x = 1') == '    x = 1'
    # A finished function stands before the solution, which goes after it.
    assert laid_out(BY_ID['772'], 'x = 1') == 'x = 1'
    changed = [i for i, item in BY_ID.items() if laid_out(item, 'x = 1') != 'x = 1']
    assert len(changed) == 21
    assert all(laid_out(item, item['reference_code']) == item['reference_code'] for item in KEPT)
    assert 'fit_function_body' not in DS1000['check']
    assert grading.grade(DS1000, inside, f'```python\n{SOLVE}\n```')[0] == grading.FAIL_ERROR


def test_a_missing_library_skips_its_problems(monkeypatch):
    monkeypatch.setattr(grading, 'libraries_available', lambda names: {'scipy'})
    rows = [{'benchmark': 'ds1000-stats', 'item_id': i, 'item': BY_ID[i]} for i in ('711', '831')]
    assert suites.missing_libraries(rows) == {'ds1000-stats/831': 'sklearn is not installed in the grading environment'}


def test_the_tiers_gain_it_last_and_the_other_benchmarks_keep_their_items():
    for tier, n in {'smoke': 8, 'standard': 100, 'full': 0}.items():
        entries = [(entry['id'], entry['n']) for entry in load_suite(tier)['benchmark']]
        assert entries[-1] == ('ds1000-stats', n)
    suite = load_suite('smoke')
    before = {**suite, 'benchmark': suite['benchmark'][:-1]}
    with_it, without = build_suite(suite, KNOWN)[0], build_suite(before, KNOWN)[0]
    assert [row['item_id'] for row in with_it[: len(without)]] == [row['item_id'] for row in without]
    assert [row['benchmark'] for row in with_it[len(without) :]] == ['ds1000-stats'] * 8
