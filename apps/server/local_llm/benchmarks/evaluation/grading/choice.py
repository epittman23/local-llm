"""benchmarks/evaluation/grading/choice.py - multiple-choice answers (harness name `choice`).

The prompt asks the model to end with `Answer: X`. The letter after the last
"Answer:" of the final message is compared with the dataset's `answer`, the
index of the correct choice:

- `no_answer`: no "Answer:", or the last one is not followed by the letter of
  one choice. Only the last one is looked at, as only MATH-500's last box is:
  a model that reconsiders answers last, and a reply cut off after "Answer:"
  is no reason to fall back on an earlier one.
- `fail_answer`: the letter of another choice.

Markdown and LaTeX around the letter are ignored (`**Answer:** (B)`,
`Answer: $\\boxed{B}$`), and the choice's text may follow it behind a mark
(`Answer: B) 0.05`). Anything less plain is not guessed at: in `Answer: a
larger sample`, the "a" is a word, and `Answer: B or C` names two.

No model code runs, and no subprocess is needed: nothing here can hang.
"""

from __future__ import annotations

import re

NAME = 'choice'
WANT_DEF = False
CALIBRATABLE = True

LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'

# A lookbehind, not \b: an underscore is a word character, and `__Answer:__` is markdown.
LABEL = re.compile(r'(?<![A-Za-z0-9])answer[\s*_`}]*[:\uff1a]', re.IGNORECASE)
# What may open before the letter: markdown, quotes, brackets, `\boxed{`, `\text{`, `\(`, "option".
LETTER = re.compile(
    r'(?:[\s*_`$(\[{}"\'\u201c\u2018]|\\[a-zA-Z]+\{|\\[(\[]|(?:option|choice)\s)*([A-Za-z])(?![A-Za-z0-9])',
    re.IGNORECASE,
)
# What may follow it on its line: nothing but punctuation, or a mark and then the choice's text or a reason.
ALONE = re.compile(r'[\W_]*')
MARKED = re.compile(r'[*_`$})\].:,]|\\[)\]]|\s+[(\u2013\u2014-]|\s+because\b', re.IGNORECASE)
# A second letter joined to the first: `B or C`, `(A), (B)`, `A, and C`.
# Up to H, since `C, P(t > 1.54)` and `D, I and II` are a choice and its text.
ANOTHER = re.compile(r'[\W_]*(?:(?:or|and)[\W_]+|[,/&][\W_]*(?:(?:or|and)[\W_]+)?)[A-H](?![A-Za-z0-9])', re.IGNORECASE)


def choice_lines(choices: list) -> str:
    """The choices as the prompt shows them: `A. ...`, one a line."""
    return '\n'.join(f'{letter}. {choice}' for letter, choice in zip(LETTERS, choices, strict=False))


def extract_letter(answer: str, n_choices: int) -> tuple[str | None, str]:
    """The letter the last "Answer:" gives, in upper case, or (None, why) when there is none to read."""
    labels = list(LABEL.finditer(answer))
    if not labels:
        return None, 'no "Answer:" in the response'
    rest = answer[labels[-1].end() :]
    found = LETTER.match(rest)
    if found is None:
        return None, 'the last "Answer:" is not followed by a letter'
    after = rest[found.end() :].split('\n', 1)[0]
    # Only the start: on a long run of commas ANOTHER takes quadratic time, holding the GIL.
    if ANOTHER.match(after[:40]) or not (ALONE.fullmatch(after) or MARKED.match(after)):
        return None, 'the last "Answer:" is not followed by one letter alone'
    letter = found[1].upper()
    if letter not in LETTERS[:n_choices]:
        return None, f'the last "Answer:" gives {letter}, which is not one of the choices'
    return letter, ''


def reference_answer(item: dict) -> str | None:
    """The dataset's own answer, dressed as if a model had answered it. None when the row names no choice."""
    answer, choices = item.get('answer'), item.get('choices') or []
    if not isinstance(answer, int) or not 0 <= answer < len(choices):
        return None
    return f'Comparing the choices, one fits.\n\nAnswer: {LETTERS[answer]}'


def grade(adapter: dict, item: dict, answer: str) -> tuple[str, str]:
    from local_llm.benchmarks.evaluation import grading

    letter, why = extract_letter(answer, len(item['choices']))
    if letter is None:
        return grading.NO_ANSWER, why
    expected = LETTERS[item['answer']]
    if letter == expected:
        return grading.PASS, ''
    return grading.FAIL_ANSWER, f'answered {letter}, expected {expected}'
