"""benchmarks/analysis/setups.py - what each result was measured through.

Compare, Report and Tune's audit group results by these fields, so they are
worked out in one place: a reader that skipped this would split a result
recorded before they existed from a new one of the same setup, or pool two
setups.

Added to each record:

- `target`: `local` or `cloud`; `connection`: the cloud connection's host and any port, or ''.
- `model_entry`: the Workspace entry that answered, or '' for a bare result.
- `requested_effort`: the reasoning effort the request named, or ''.
- `effort`: the effort it was answered at, the server's default included; '' is unknown.
"""

from __future__ import annotations

from local_llm.benchmarks.evaluation.effort import (
    PROVIDER_DEFAULT,
    effort_used,
    requested_effort,
    server_effort,
)
from local_llm.benchmarks.evaluation.harness import CLOUD, LOCAL
from local_llm.models.benchmarks.configs import BenchmarkConfigs
from local_llm.models.benchmarks.tests import BenchmarkHarnesses, BenchmarkResultModel


def label(records: list[dict], config_texts: dict[str, str], specs: dict[str, dict]) -> list[dict]:
    """`records` with the fields above, from each one's recorded configuration and harness spec."""
    defaults = {config_id: server_effort(text) for config_id, text in config_texts.items()}
    out = []
    for r in records:
        spec = specs.get(r.get('harness_sha') or '') or {}
        target = spec.get('target') or LOCAL
        default = PROVIDER_DEFAULT if target == CLOUD else defaults.get(r.get('config_id') or '')
        params = r.get('params')
        out.append(
            {
                **r,
                'target': target,
                'connection': spec.get('connection') or '',
                'model_entry': spec.get('model_entry') or '',
                'requested_effort': requested_effort(params) or '',
                'effort': effort_used(params, default) or '',
            }
        )
    return out


async def described(rows: list[BenchmarkResultModel]) -> list[dict]:
    """Stored results as the labelled records the analysis modules read."""
    texts = {c.config_id: c.config_text for c in await BenchmarkConfigs.list_all()}
    specs = await BenchmarkHarnesses.specs({r.harness_sha for r in rows if r.harness_sha})
    return label([r.model_dump() for r in rows], texts, specs)


def name(
    model: str, config_id: str, *, harness_sha: str = '', model_entry: str = '', connection: str = '', effort: str = ''
) -> str:
    """One setup in words, unique within a block: 'm @ c1, through Coder (1a2b3c4d), effort high'."""
    words = f'{model} @ {connection or config_id}'
    if harness_sha:
        words += f', through {model_entry or "an unrecorded entry"} ({harness_sha[:8]})'
    if effort:
        words += f', effort {effort}'
    return words
