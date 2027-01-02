"""MMLU statistics: the `choice` grader, the lettered choices in the prompt, and the benchmark's wiring (#1259).

Nothing here asks a model; `ask` is stubbed where a whole item goes through run_item.
"""

import asyncio
from collections import Counter

import pytest
from test_math500 import NO_SESSION, Stub, _ctx

from local_llm.benchmarks.evaluation import adapters, datasets, grading, runner
from local_llm.benchmarks.evaluation.grading import choice
from local_llm.benchmarks.evaluation.suites import build_suite, load_suite

ADAPTER = adapters.load_adapters()['mmlu-stats']
ITEMS = datasets.read_items('mmlu-stats')
ITEM = {'id': 'x/test/0', 'question': 'Which?', 'choices': ['one', 'two', 'three', 'four'], 'answer': 1}


@pytest.mark.parametrize(
    ('answer', 'letter'),
    [
        ('So it is the second.\n\nAnswer: B', 'B'),
        ('Answer: A\nWait, no.\nAnswer: C', 'C'),
        ('answer: d.', 'D'),
        ('**Answer: B**', 'B'),
        ('**Answer:** B', 'B'),
        ('**Answer**: (B)', 'B'),
        ('Final answer: **B** because of the sample size', 'B'),
        ('Answer: $\\boxed{B}$', 'B'),
        ('Answer: \\(\\text{B}\\)', 'B'),
        ('Answer:\n\nB', 'B'),
        ('Answer: B) A 99% interval', 'B'),
        ('Answer: B. 0.05\nThat is all.', 'B'),
        ('Answer: B - 0.05', 'B'),
        ('Answer: "B"', 'B'),
        ('Answer: \u201cB\u201d', 'B'),
        ('__Answer:__ B', 'B'),
        ('__Answer__: B', 'B'),
        ('_Answer: B_', 'B'),
        ('\\textbf{Answer:} B', 'B'),
        ('Answer: \\(B\\) 0.05', 'B'),
        ('Answer: Option B', 'B'),
        ('Answer: B, because the sample is small', 'B'),
        ('Answer: B because the sample is small', 'B'),
        ('Answer: B, 2P(t > 1.54)', 'B'),
        ('Answer: C, P(t > 1.54) with df = 7', 'C'),
        ('Answer: D, I and II', 'D'),
        pytest.param('Answer: B' + ',' * 200_000, 'B', id='a long run of commas, which must not stall the backend'),
    ],
)
def test_the_last_answers_letter_is_read_through_its_formatting(answer, letter):
    assert choice.extract_letter(answer, 4) == (letter, '')


@pytest.mark.parametrize(
    ('answer', 'why'),
    [
        ('', 'no "Answer:"'),
        ('The correct choice is B.', 'no "Answer:"'),
        ('B', 'no "Answer:"'),
        ('Answer: B, I think.\nAnswer:', 'not followed by a letter'),
        ('Answer: 0.05', 'not followed by a letter'),
        ('Answer: because', 'not followed by a letter'),
        ('Answer: a larger sample', 'one letter alone'),
        ('Answer: B or C', 'one letter alone'),
        ('Answer: (B) or (C)', 'one letter alone'),
        ('Answer: **B** and **C**', 'one letter alone'),
        ('Answer: B, C', 'one letter alone'),
        ('Answer: (A), (B)', 'one letter alone'),
        ('Answer: **A**, **B**', 'one letter alone'),
        ('Answer: A), C)', 'one letter alone'),
        ('Answer: A, B, and C', 'one letter alone'),
        ('Answer: A/B', 'one letter alone'),
        ('Answer: E', 'gives E, which is not one of the choices'),
    ],
)
def test_an_answer_that_names_no_single_choice_is_not_guessed_at(answer, why):
    letter, reason = choice.extract_letter(answer, 4)
    assert letter is None and why in reason


def test_a_letter_is_graded_against_the_rows_answer():
    assert grading.grade(ADAPTER, ITEM, 'Answer: B') == (grading.PASS, '')
    assert grading.grade(ADAPTER, ITEM, 'Answer: A') == (grading.FAIL_ANSWER, 'answered A, expected B')
    assert grading.grade(ADAPTER, ITEM, 'It is B.')[0] == grading.NO_ANSWER


def test_the_prompt_letters_the_choices_and_leaves_braces_in_them_alone():
    item = {**ITEM, 'question': 'Is {choices} {x}?', 'choices': ['$\\frac{1}{2}$', '{prompt}', 'c', 'd']}
    assert adapters.render_prompt(ADAPTER, item) == (
        'Is {choices} {x}?\n\nA. $\\frac{1}{2}$\nB. {prompt}\nC. c\nD. d\n\n'
        'Think it through, then end with a line of the form "Answer: X", where X is the letter of the correct choice.'
    )


def test_the_dataset_is_the_330_test_questions_of_both_subjects():
    assert Counter(item['subject'] for item in ITEMS) == {'high_school_statistics': 216, 'econometrics': 114}
    assert len({datasets.item_id(ADAPTER, item) for item in ITEMS}) == 330
    assert all(len(set(item['choices'])) == 4 and item['answer'] in range(4) for item in ITEMS)
    identity = datasets.dataset_identity('mmlu-stats')
    assert identity is not None
    assert identity['revision'] == 'c30699e8@fb35812d1def' and identity['n_items'] == 330
    # What the adapter says a model gets by always answering D.
    assert Counter(item['answer'] for item in ITEMS)[3] == 129


def test_every_reference_answer_calibrates_clean():
    record = grading.calibrate('mmlu-stats', ADAPTER, ITEMS)
    assert (record['n_checked'], record['ungradeable']) == (330, {})


@pytest.mark.parametrize('answer', [None, 4, -1, 'B'])
def test_a_row_that_names_no_choice_has_no_reference(answer):
    assert choice.reference_answer({**ITEM, 'answer': answer}) is None


def test_the_tiers_gain_it_after_the_others_which_keep_their_items():
    for tier, n in {'smoke': 8, 'standard': 100, 'full': 0}.items():
        entries = [(entry['id'], entry['n']) for entry in load_suite(tier)['benchmark']]
        assert entries[5] == ('mmlu-stats', n)
    suite, known = load_suite('smoke'), adapters.load_adapters()
    suite['benchmark'] = suite['benchmark'][:6]
    before = {**suite, 'benchmark': suite['benchmark'][:-1]}
    with_it, without = build_suite(suite, known)[0], build_suite(before, known)[0]
    assert [row['item_id'] for row in with_it[: len(without)]] == [row['item_id'] for row in without]
    assert [row['benchmark'] for row in with_it[len(without) :]] == ['mmlu-stats'] * 8


@pytest.mark.parametrize(('content', 'outcome'), [('Answer: {}', grading.PASS), ('It is {}.', grading.NO_ANSWER)])
def test_an_item_is_asked_and_only_its_final_message_is_graded(monkeypatch, content, outcome):
    item = ITEMS[0]
    letter = choice.LETTERS[item['answer']]
    stub = Stub(monkeypatch, content=content.format(letter), reasoning=f'Answer: {letter}')
    row = {'benchmark': 'mmlu-stats', 'item_id': item['id'], 'adapter': ADAPTER, 'item': item}
    record = asyncio.run(runner.run_item(NO_SESSION, row, _ctx()))
    assert record['outcome'] == outcome and record['adapter_sha'] == ADAPTER['_sha']
    assert f'\nA. {item["choices"][0]}\n' in stub.prompts[0]
