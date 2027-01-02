"""benchmarks/evaluation/grading/ds1000.py - the DS-1000 harness.

Each item carries `code_context`, which defines test_execution(solution). This
module only arranges for the dataset's own verdict to be reached; it never
states an answer.
"""

from __future__ import annotations

import ast
import json
import re
import textwrap

NAME = 'ds1000'

# DS-1000 solutions are graded whole (not required to be a def), so the last
# fenced block wins outright rather than the last one containing a def.
WANT_DEF = False


# How the prompt ends when the solution goes inside a function: the marker has
# the body's indentation. The program around the reply does not say it, since a
# finished function may stand right before the place (problem 772).
IN_FUNCTION = re.compile(r'\n[ \t]+### BEGIN SOLUTION\s*\Z')
DEF = re.compile(r'^def\s+(\w+)\s*\(', re.M)


def fit_function_body(item: dict, code: str) -> str:
    """The reply, laid out so that it can be spliced in as a function's body.

    Some problems end inside a function, and upstream splices the reply in as
    it is, so one without the body's indentation fails to compile whatever it
    computes. Such a reply is indented; one that restates the whole function
    follows a `pass`, and its definition is the one that is called. Any other
    reply, and any problem outside a function, is left alone.
    """
    if not IN_FUNCTION.search(item['prompt']):
        return code
    lines = (line for line in code.splitlines() if line.strip() and not line.lstrip().startswith('#'))
    if next(lines, ' ')[0].isspace():
        return code
    function = DEF.findall(item['code_context'].split('[insert]')[0])[-1]
    if function in DEF.findall(code):
        return f'    pass\n{_example_names(code, function)}{code}'
    # extract_code() strips an unfenced reply, which takes the indentation off its first line alone.
    whole, first_line = textwrap.indent(code, '    '), f'    {code}'
    return first_line if not _is_body(whole) and _is_body(first_line) else whole


def _example_names(code: str, function: str) -> str:
    """Definitions of the names a restated function's defaults use and nothing defines.

    A prompt shows `def f(sA = example_sA):` with the example above it, which
    the program around the reply leaves out: it passes every argument. A name
    that is defined keeps its value.
    """
    try:
        tree = ast.parse(code)
    except (SyntaxError, ValueError, RecursionError, MemoryError):
        return ''
    names = {
        default.id
        for node in tree.body
        if isinstance(node, ast.FunctionDef) and node.name == function
        for default in node.args.defaults
        if isinstance(default, ast.Name)
    }
    return ''.join(f'{name} = globals().get({name!r})\n' for name in sorted(names))


def _is_body(code: str) -> bool:
    try:
        ast.parse(f'def f():\n{code}\n')
    except (SyntaxError, ValueError, RecursionError, MemoryError):
        return False
    return True


def build_program(item: dict, code: str, check: dict | None = None) -> str | None:
    """The full program to execute, or None when the answer has no usable code."""
    if not code.strip():
        return None
    if (check or {}).get('fit_function_body'):
        code = fit_function_body(item, code)
    # json.dumps emits a valid Python string literal, which keeps the model's
    # quotes, backslashes and newlines out of the program's syntax.
    solution = json.dumps(code)
    parts = [item['code_context'], '', f'__solution = {solution}', 'test_execution(__solution)']
    # Some items additionally constrain the surface form (a required API, a
    # banned keyword). The upstream runner calls it when present, so so do we.
    if re.search(r'^def\s+test_string\s*\(', item['code_context'], re.M):
        parts.append('test_string(__solution)')
    return '\n'.join(parts) + '\n'


def reference_answer(item: dict) -> str | None:
    """The dataset's own solution, dressed as if a model had answered it.

    Returns None when the item ships no reference_code.
    """
    code = item.get('reference_code')
    return f'```python\n{code}\n```\n' if code else None
