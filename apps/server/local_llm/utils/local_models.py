"""Which models in the model list are local, and whether each is being served (#1240).

A model is local when its id, or its Workspace entry's `base_model_id`,
equals a serving profile's alias: the name `llama-server` lists it under
(`--alias`, benchmarks/serving/launcher.py). It is served when that alias is
in the list as a model of its own, which only happens while the local
connection lists it. No connection URL is consulted, so this holds wherever
the local connection points.

`/api/models` marks every local model with `local: {profile, alias,
served}`, so the picker can group and dim them, and removes the unserved
ones for anyone who is not an admin: only an admin can serve a model, so for
everyone else such an entry could only fail (docs/plans/local-models-in-picker.md).
"""

from __future__ import annotations

import logging

from local_llm.models.benchmarks.profiles import BenchmarkProfiles

log = logging.getLogger(__name__)


async def profile_aliases() -> dict[str, str]:
    """Each defined, non-archived profile's current alias, mapped to the profile's name.

    Two profiles may share an alias: the default profile then wins, else the
    first created. A database error resolves to {}: the list then shows every
    model as it would without this, rather than failing (the posture of
    env_profile.profile_names).
    """
    try:
        entries = await BenchmarkProfiles.list_profiles()
    except Exception:
        log.exception('could not list serving profiles for the model list')
        return {}
    aliases: dict[str, str] = {}
    for entry in sorted(entries, key=lambda e: (not e.profile.is_default, e.profile.profile_id)):
        if entry.version.alias:
            aliases.setdefault(entry.version.alias, entry.profile.name)
    return aliases


def _alias_of(model: dict, aliases: dict[str, str]) -> str | None:
    if model.get('id') in aliases:
        return model['id']
    info = model.get('info')
    base = info.get('base_model_id') if isinstance(info, dict) else None
    return base if base in aliases else None


def mark_local(models: list[dict], aliases: dict[str, str]) -> None:
    """Set `local` on every local model of `models`, in place.

    An alias counts as served when a model with that id, not itself a
    Workspace preset, is in the list.
    """
    if not aliases:
        return
    served = {m.get('id') for m in models if not m.get('preset')}
    for model in models:
        alias = _alias_of(model, aliases)
        if alias is not None:
            model['local'] = {'profile': aliases[alias], 'alias': alias, 'served': alias in served}


def hidden_from(model: dict, user) -> bool:
    """Whether the list leaves this model out for this user: a local model not served, for anyone but an admin."""
    local = model.get('local')
    return bool(local) and not local['served'] and getattr(user, 'role', None) != 'admin'
