"""benchmarks/evaluation/grading/mathanswer.py - the MATH-500 harness (harness name `math`).

The model's answer is the last `\\boxed{...}` of its final message. It is
compared with the dataset's `answer` by Math-Verify (Hugging Face, Apache-2.0),
which reads both as LaTeX and asks SymPy whether they are equal, so
`\\frac{1}{2}`, `1/2` and `0.5` agree. Three outcomes beyond a pass:

- `no_answer`: no `\\boxed{}` to read, or the last one is empty or was never
  closed (a reply cut off by the answer budget).
- `fail_answer`: a box was found and it is not the dataset's answer.
- `fail_timeout` / `fail_error`: the comparison ran past its limit, ran out of
  memory (`memory_limit_gib`), or died. Math-Verify and SymPy swallow a
  MemoryError and call the answer unequal, so the comparison program watches
  for one itself and the grade is `fail_error`, never `fail_answer`.

No model code runs. The comparison still happens in a subprocess under
grader_python() with a timeout: SymPy can hang or exhaust memory on hostile
LaTeX, and Math-Verify's own timeout needs SIGALRM, which does not work in the
worker threads grading runs in. The answer travels to the subprocess as JSON
on stdin, never inside source text.

Only the final message's content is graded (the caller passes `ans.content`,
never the reasoning), so a model that works out the answer and never states it
gets `no_answer`.

This module is named `mathanswer`, not `math`, so that it cannot shadow the
standard library inside the package (`from . import math` would bind the name
in grading/__init__.py). The harness name an adapter uses, and the REGISTRY
key, is still `math`.

Math-Verify, SymPy and the ANTLR runtime decide verdicts, and none of them is
covered by `env_fingerprint()`. The adapter's `[check.versions]` names the
exact versions it was calibrated with, which puts them in `adapter_sha`, and a
test fails when the ones in the backend's venv differ. The grading interpreter
(LLAMA_GRADER_PYTHON) may be another environment, so the comparison program
reports its own versions with every verdict and a difference stops the run
(GraderUnavailable) instead of grading under other packages.
"""

from __future__ import annotations

import json
import re
import subprocess
import tempfile
from pathlib import Path

NAME = 'math'
WANT_DEF = False
CALIBRATABLE = True

RUNTIME = Path(__file__).with_name('mathanswer_runtime.py').read_text()

# The exit status mathanswer_runtime.py uses for "math_verify does not import".
MISSING = 97

# `\boxed{` and `\fbox{`, the two Math-Verify itself reads (latex2sympy2_extended's
# extract_boxed). `\boxed 5` and `\boxed {5}` are not boxes to it, so not here.
BOX = re.compile(r'\\(?:boxed|fbox)\{')

# Cut when quoted in a reason, so one huge answer cannot swamp the row.
QUOTE = 70


def extract_boxed(answer: str) -> tuple[str | None, str]:
    """The content of the last `\\boxed{...}`, or (None, why) when there is none to read.

    Braces nest, and a backslash escapes the next character, so `\\{` and `\\}`
    in a set do not count. Only the last box is looked at: a model that
    reconsiders puts its final answer last, and a box that was never closed
    is a reply cut off, not an earlier box to fall back on.
    """
    starts = [m.end() for m in BOX.finditer(answer)]
    if not starts:
        return None, 'no \\boxed{} answer in the response'
    i, depth = starts[-1], 1
    while i < len(answer):
        char = answer[i]
        if char == '\\':
            i += 1
        elif char == '{':
            depth += 1
        elif char == '}':
            depth -= 1
            if depth == 0:
                content = re.sub(r'\s+', ' ', answer[starts[-1] : i]).strip()
                if not content:
                    return None, 'the last \\boxed{} is empty'
                return content, ''
        i += 1
    return None, 'the last \\boxed{} is never closed (a reply cut off?)'


def reference_answer(item: dict) -> str | None:
    """The dataset's own answer, dressed as if a model had answered it.

    A boxed answer inside a sentence and math mode, so calibration exercises
    the extraction as well as the comparison. None when the item has no answer.
    """
    answer = item.get('answer')
    return f'The answer is $\\boxed{{{answer}}}$.' if answer else None


def _quote(text: str) -> str:
    return text if len(text) <= QUOTE else text[: QUOTE - 3] + '...'


def grade(adapter: dict, item: dict, answer: str) -> tuple[str, str]:
    from local_llm.benchmarks.evaluation import grading

    boxed, why = extract_boxed(answer)
    if boxed is None:
        return grading.NO_ANSWER, why
    check = adapter['check']
    gold = str(item['answer'])
    status = _compare(
        boxed,
        gold,
        float(check.get('timeout', 30)),
        int(float(check.get('memory_limit_gib', 0)) * 2**30),
        check.get('versions') or {},
    )
    if status == 'match':
        return grading.PASS, ''
    if status == 'differ':
        return grading.FAIL_ANSWER, f'answered {_quote(boxed)}, expected {_quote(gold)}'
    if status == 'unreadable_answer':
        return grading.FAIL_ANSWER, f'could not read the answer {_quote(boxed)} (expected {_quote(gold)})'
    if status == 'timeout':
        return grading.FAIL_TIMEOUT, f'no verdict within {check.get("timeout", 30)}s for {_quote(boxed)}'
    # None of these is the model's fault: a resource limit, the dataset's own answer
    # unreadable, or the comparison dying.
    if status == 'memory':
        limit = float(check.get('memory_limit_gib', 0))
        return grading.FAIL_ERROR, f'the comparison ran out of memory (limit {limit:g} GiB) for {_quote(boxed)}'
    if status == 'unreadable_gold':
        return grading.FAIL_ERROR, f'could not read the dataset answer {_quote(gold)}'
    return grading.FAIL_ERROR, status


def _compare(answer: str, gold: str, timeout: float, memory_limit: int, pins: dict[str, str]) -> str:
    """'match', 'differ', 'unreadable_answer', 'unreadable_gold', 'memory', 'timeout', or a description of a failure.

    Raises GraderUnavailable when the grading interpreter cannot start, cannot
    import math_verify, or has a package at a version other than `pins`.
    """
    from local_llm.benchmarks.evaluation import grading

    payload = json.dumps({'answer': answer, 'gold': gold, 'memory_limit': memory_limit})
    with tempfile.TemporaryDirectory(prefix='llama-grade.') as tmp:
        try:
            proc = subprocess.Popen(
                [grading.grader_python(), '-I', '-c', RUNTIME],
                cwd=tmp,
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                env=grading.grader_env(tmp),
                text=True,
                start_new_session=True,
            )
        except OSError as exc:
            raise grading.GraderUnavailable(
                f'cannot run the grading interpreter {grading.grader_python()}: {exc}'
            ) from exc
        try:
            stdout, stderr = proc.communicate(payload, timeout=timeout)
        except subprocess.TimeoutExpired:
            grading.kill_group(proc)
            try:
                proc.communicate(timeout=5)
            except subprocess.TimeoutExpired:
                pass
            return 'timeout'
        finally:
            grading.kill_group(proc)

    if proc.returncode == MISSING:
        raise grading.GraderUnavailable(
            f'math_verify cannot be imported by the grading interpreter {grading.grader_python()}; '
            'MATH-500 cannot be graded. Install it there (math-verify[antlr4_13_2]) '
            'or point LLAMA_GRADER_PYTHON at an interpreter that has it.'
        )
    lines = (stdout or '').strip().splitlines()
    try:
        reply = json.loads(lines[-1])
        status, found = str(reply['status']), reply['versions']
    except (IndexError, ValueError, KeyError, TypeError):
        err = (stderr or '').strip()
        tail = err.splitlines()[-1] if err else f'exit {proc.returncode} without a verdict'
        return f'the comparison died: {tail}'
    for name, pinned in pins.items():
        if found.get(name) != pinned:
            raise grading.GraderUnavailable(
                f'the grading interpreter {grading.grader_python()} has {name} {found.get(name, "not reported")}, '
                f'but the adapter was calibrated with {pinned}; MATH-500 is not graded under other versions. '
                'Use an environment with the pinned versions, or recalibrate and update [check.versions] in '
                'data/adapters/math500.toml.'
            )
    return status
