"""Watch the upstream model requests and code runs that one call of the chat pipeline makes.

The benchmark harness (benchmarks/evaluation/harness.py) answers an item
through the app's chat pipeline, and nothing in the pipeline's result says
which connection answered it, what was actually sent, or how long the code
blocks ran. Inside `tracing()`, routers/openai.py notes each upstream request
(its URL and the exact body sent), and tools/builtin.py notes each code
run's duration and the key of each sandbox a call ran in; outside it, every note is a no-op, so
ordinary chats are untouched.

The ContextVar holds one Trace, appended to and never reassigned: asyncio
copies the context into tasks started inside the call, and a reassignment
there would never reach the caller, while an append to the shared Trace does.

`tracing(allow=...)` also stops a request before it is sent: the router
notes it first, and an URL the predicate refuses raises UpstreamRefused, so
the prompt never reaches that host. A redirect is not followed while tracing:
where it points is noted and checked the same way.

A request that failed is noted too (`failures`), whoever made it. A
sub-agent's failure reaches the item only as a tool's output, so without this
a provider's rate limit would be graded as the model's work.
"""

import json
from collections.abc import AsyncGenerator, Callable, Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass, field


class UpstreamRefused(RuntimeError):
    """An upstream request the tracing caller does not allow; raised before it is sent."""


@dataclass
class Trace:
    #: (request URL, JSON body), one per upstream request, in order; a
    #: refused one is noted too, so the caller sees where it would have gone.
    requests: list[tuple[str, str]] = field(default_factory=list)
    #: Milliseconds per code run.
    code_runs_ms: list[float] = field(default_factory=list)
    #: Code runs that failed in the code interpreter itself (the sandbox's own
    #: errors), as opposed to code that raised.
    code_run_failures: list[str] = field(default_factory=list)
    #: The keys of the sandboxes the calls ran in, distinct, in first-use
    #: order: more than one means the chat's sandbox was replaced between
    #: calls under a new key (evicted or reaped). A replacement under the
    #: same key (an eviction's destroy that failed or outlived its limit,
    #: then recreated empty) leaves one key, so it is not seen here.
    sandbox_keys: list[str] = field(default_factory=list)
    #: Requests the server did not answer properly, in its words: an error
    #: status, a lost connection, an error inside the stream, a content filter.
    failures: list[str] = field(default_factory=list)
    allow: Callable[[str], bool] | None = None


_trace: ContextVar[Trace | None] = ContextVar('upstream_trace', default=None)


@contextmanager
def tracing(allow: Callable[[str], bool] | None = None) -> Iterator[Trace]:
    trace = Trace(allow=allow)
    token = _trace.set(trace)
    try:
        yield trace
    finally:
        _trace.reset(token)


def note_request(url: str, body: str) -> None:
    trace = _trace.get()
    if trace is None:
        return
    trace.requests.append((url, body))
    if trace.allow is not None and not trace.allow(url):
        raise UpstreamRefused(f'refused to send a request to {url}')


def note_code_run(ms: float, failure: str = '') -> None:
    trace = _trace.get()
    if trace is None:
        return
    trace.code_runs_ms.append(ms)
    if failure:
        trace.code_run_failures.append(failure)


def note_sandbox(key: str) -> None:
    trace = _trace.get()
    if trace is None:
        return
    if key not in trace.sandbox_keys:
        trace.sandbox_keys.append(key)


def is_tracing() -> bool:
    return _trace.get() is not None


def note_failure(failure: object) -> None:
    trace = _trace.get()
    if trace is None:
        return
    trace.failures.append(failure if isinstance(failure, str) else json.dumps(failure, default=str))


def failure_in(answer: object) -> object | None:
    """What an answer sent with a success status says went wrong, or None: an `error`, or a content filter."""
    if not isinstance(answer, dict):
        return None
    if answer.get('error'):
        return answer['error']
    choices = answer.get('choices')
    for choice in choices if isinstance(choices, list) else []:
        if isinstance(choice, dict) and choice.get('finish_reason') in ('content_filter', 'error'):
            return f'the answer ended with finish_reason {choice["finish_reason"]}'
    return None


def watched_stream(stream: AsyncGenerator[bytes]) -> AsyncGenerator[bytes]:
    """`stream` unchanged, with any failure it carries noted; the same object when nothing is tracing."""
    return stream if _trace.get() is None else _noting_failures(stream)


async def _noting_failures(stream: AsyncGenerator[bytes]) -> AsyncGenerator[bytes]:
    buffer = b''
    try:
        async for chunk in stream:
            *lines, buffer = (buffer + chunk).split(b'\n')
            for line in lines:
                _note_line(line)
            yield chunk
        _note_line(buffer)
    except Exception as exc:
        # Not a cancellation: an item stopped at its time limit is the model's.
        note_failure(f'the answer broke off ({type(exc).__name__}: {exc})')
        raise
    finally:
        # Whoever stops reading closes this generator; the connection is released by the one inside.
        await stream.aclose()


def _note_line(line: bytes) -> None:
    line = line.strip()
    if not line.startswith(b'data:') or not (b'"error"' in line or b'"content_filter"' in line):
        return
    try:
        failure = failure_in(json.loads(line.removeprefix(b'data:')))
    except ValueError:
        return
    if failure is not None:
        note_failure(failure)
