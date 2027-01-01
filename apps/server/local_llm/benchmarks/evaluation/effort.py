"""benchmarks/evaluation/effort.py - the reasoning effort an item was answered at.

Runs at different efforts never pool (owner decision 2026-12-18, #1264), so
every result says which one it used. A request can name an effort; without
one the server's own default applies, which is part of the serving
configuration (serving/fingerprint.py) and so known from its recorded text.
"""

from __future__ import annotations

from local_llm.benchmarks.serving.fingerprint import UNSET

#: The key a result's params carry the effort under. Not `reasoning_effort`, which is what a request itself sent.
EFFORT_USED = 'effort_used'
#: No effort was named by the request or the server, so the model's own template decided.
MODEL_DEFAULT = 'model default'
#: A cloud request that named none: the provider decided, and does not say.
PROVIDER_DEFAULT = 'provider default'

_LINE = 'reasoning effort: '


def server_effort(config_text: str | None) -> str | None:
    """The effort a recorded serving configuration defaults to, or None when it does not say."""
    for line in (config_text or '').splitlines():
        if line.startswith(_LINE):
            value = line.removeprefix(_LINE).strip()
            return MODEL_DEFAULT if value == UNSET else value
    return None


def requested_effort(params: dict | None) -> str | None:
    """The effort a request named: its top-level field, OpenRouter's `reasoning` object, or the template argument."""
    params = params or {}
    named = [params.get('reasoning_effort')]
    for key, field in (('reasoning', 'effort'), ('chat_template_kwargs', 'reasoning_effort')):
        nested = params.get(key)
        named.append(nested.get(field) if isinstance(nested, dict) else None)
    return next((str(value) for value in named if value), None)


def effort_used(params: dict | None, default: str | None) -> str | None:
    """What a result was answered at: recorded, else requested, else `default`; None is unknown.

    A result from before efforts were recorded still has its request's params
    and its configuration, so its effort is known whenever those are.
    """
    return (params or {}).get(EFFORT_USED) or requested_effort(params) or default


def with_effort(params: dict, default: str | None) -> dict:
    """`params` with the effort used added, when it is known."""
    used = effort_used(params, default)
    return {**params, EFFORT_USED: used} if used else params
