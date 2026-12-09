"""benchmarks/evaluation/grading/mathanswer_runtime.py - the program that compares two answers.

Read as text by mathanswer.py and run as `python -I -c <this file>` under the
grading interpreter, never imported by the backend. It reads one JSON object
on stdin, {"answer", "gold", "memory_limit"}, and writes one JSON object as
the last line of stdout:

    {"status": "match" | "differ" | "unreadable_answer" | "unreadable_gold",
     "versions": {"math-verify": "0.9.0", "sympy": "...", "antlr4-python3-runtime": "..."}}

The versions are the ones installed under this interpreter, sent with every
verdict so the parent can refuse to grade under packages other than the ones
the adapter was calibrated with, at no cost of a second process.

The answer text arrives as data and is only ever handed to Math-Verify's
parser, which reads LaTeX; nothing here evaluates it. Math-Verify's own
timeouts are switched off (a limit of 0 means none to it): they use SIGALRM,
and the deadline that counts is the parent's, which kills this whole process
group.

Exit status 97 means math_verify cannot be imported here, which the parent
turns into a stopped run rather than a verdict.
"""

import importlib.metadata
import json
import os
import sys

MISSING = 97
PACKAGES = ('math-verify', 'sympy', 'antlr4-python3-runtime')
NO_TIMEOUT = 0  # Math-Verify reads a timeout of None or <= 0 as "none"; parse() is typed int


def versions():
    found = {}
    for name in PACKAGES:
        try:
            found[name] = importlib.metadata.version(name)
        except importlib.metadata.PackageNotFoundError:
            found[name] = 'not installed'
    return found


def main():
    payload = json.loads(sys.stdin.read())
    try:
        import resource

        limit = int(payload.get('memory_limit') or 0)
        if limit:
            _, hard = resource.getrlimit(resource.RLIMIT_AS)
            limit = limit if hard == resource.RLIM_INFINITY else min(limit, hard)
            resource.setrlimit(resource.RLIMIT_AS, (limit, hard))
    except (ImportError, ValueError, OSError):
        pass
    try:
        from math_verify import parse, verify
    except ImportError as exc:
        sys.stderr.write(f'cannot import math_verify: {exc}\n')
        sys.exit(MISSING)

    # Math-Verify logs to stdout in places; the verdict goes out on the real one.
    out, sys.stdout = sys.stdout, sys.stderr
    gold = parse('\\boxed{' + payload['gold'] + '}', parsing_timeout=NO_TIMEOUT)
    answer = parse('\\boxed{' + payload['answer'] + '}', parsing_timeout=NO_TIMEOUT)
    if not gold:
        status = 'unreadable_gold'
    elif not answer:
        status = 'unreadable_answer'
    else:
        status = 'match' if verify(gold, answer, timeout_seconds=NO_TIMEOUT) else 'differ'
    sys.stdout = out
    os.write(1, (json.dumps({'status': status, 'versions': versions()}) + '\n').encode())


if __name__ == '__main__':
    main()
