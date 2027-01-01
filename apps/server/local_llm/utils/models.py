import asyncio
import copy
import logging
import sys
from types import SimpleNamespace
from typing import NamedTuple

from fastapi import Request

from local_llm.config import (
    BYPASS_ADMIN_ACCESS_CONTROL,
    DEFAULT_ARENA_MODEL,
)
from local_llm.env import BYPASS_MODEL_ACCESS_CONTROL, ENABLE_PLUGINS, GLOBAL_LOG_LEVEL, REDIS_KEY_PREFIX
from local_llm.functions import get_function_models
from local_llm.models.access_grants import AccessGrants
from local_llm.models.config import Config
from local_llm.models.functions import Functions
from local_llm.models.groups import Groups
from local_llm.models.models import Models
from local_llm.models.users import UserModel
from local_llm.routers import ollama, openai
from local_llm.socket.utils import RedisDict
from local_llm.utils.access_control import has_access, has_base_model_access
from local_llm.utils.benchmark_account import is_benchmark_user
from local_llm.utils.chat_variables import get_chat_variables_schema
from local_llm.utils.json_codec import JSONCodec
from local_llm.utils.plugin import (
    get_function_module_from_cache,
    get_functions_cache,
)

logging.basicConfig(stream=sys.stdout, level=GLOBAL_LOG_LEVEL)
log = logging.getLogger(__name__)

BASE_MODELS_CACHE_KEY = f'{REDIS_KEY_PREFIX}:models:base'


async def fetch_ollama_models(request: Request, user: UserModel = None):
    raw_ollama_models = await ollama.get_all_models(request, user=user)
    return [
        {
            'id': model['model'],
            'name': model['name'],
            'object': 'model',
            'created': 0,
            'owned_by': 'ollama',
            'ollama': model,
            'loaded': 'expires_at' in model,
            'connection_type': model.get('connection_type', 'local'),
            'tags': model.get('tags', []),
        }
        for model in raw_ollama_models['models']
    ]


async def fetch_openai_models(request: Request, user: UserModel = None):
    openai_response = await openai.get_all_models(request, user=user)
    return openai_response['data']


async def get_all_base_models(request: Request, user: UserModel = None):
    config = await Config.get_many('openai.enable', 'ollama.enable')
    openai_task = fetch_openai_models(request, user) if config.get('openai.enable') else asyncio.sleep(0, result=[])
    ollama_task = fetch_ollama_models(request, user) if config.get('ollama.enable') else asyncio.sleep(0, result=[])
    function_task = get_function_models(request)

    openai_models, ollama_models, function_models = await asyncio.gather(openai_task, ollama_task, function_task)

    return function_models + openai_models + ollama_models


async def _load_base_models(request, config: dict, refresh: bool, user: UserModel = None) -> list:
    """The base models: from the Redis or in-process cache when enabled, else fetched (and cached) again.

    A refresh clears the provider caches and the stored copy first. When a
    fetch returns nothing, the previous base models are kept.
    """
    if refresh:
        await openai.get_all_models.cache.clear()
        await ollama.get_all_models.cache.clear()
        redis = getattr(request.app.state, 'redis', None)
        if redis is not None:
            await redis.delete(BASE_MODELS_CACHE_KEY)
        request.app.state.BASE_MODELS = []

    redis = getattr(request.app.state, 'redis', None)
    use_cache = config.get('models.base_models_cache') and not refresh

    if use_cache and redis is not None:
        cached_base_models = await redis.get(BASE_MODELS_CACHE_KEY)
        if cached_base_models:
            base_models = JSONCodec.loads(cached_base_models)
            request.app.state.BASE_MODELS = base_models
            return base_models
        await openai.get_all_models.cache.clear()
        await ollama.get_all_models.cache.clear()
    elif use_cache and request.app.state.MODELS and request.app.state.BASE_MODELS:
        return request.app.state.BASE_MODELS

    base_models = await get_all_base_models(request, user=user)
    if not base_models:
        return request.app.state.BASE_MODELS
    request.app.state.BASE_MODELS = base_models
    if config.get('models.base_models_cache') and redis is not None:
        await redis.set(BASE_MODELS_CACHE_KEY, JSONCodec.dumps(base_models))
    return base_models


def _arena_models(config: dict) -> list[dict]:
    """The configured arena models, or the default one."""
    arena_config = config.get('evaluation.arena.models') or []
    return [
        {
            'id': model['id'],
            'name': model['name'],
            'info': {'meta': model['meta']},
            'object': 'model',
            'created': 0,
            'owned_by': 'arena',
            'arena': True,
        }
        for model in (arena_config if len(arena_config) > 0 else [DEFAULT_ARENA_MODEL])
    ]


class _PluginIds(NamedTuple):
    global_action_ids: set
    enabled_action_ids: set
    global_filter_ids: set
    enabled_filter_ids: set


async def _plugin_function_ids() -> _PluginIds:
    """Active and global action and filter ids; all empty with plugins disabled.

    One query per type: the global sets are subsets of the active sets, so
    deriving them from the same rows halves the function-table queries.
    """
    if not ENABLE_PLUGINS:
        return _PluginIds(set(), set(), set(), set())
    active_actions = await Functions.get_active_function_ids_by_type('action')
    active_filters = await Functions.get_active_function_ids_by_type('filter')
    return _PluginIds(
        global_action_ids={function_id for function_id, is_global in active_actions if is_global},
        enabled_action_ids={function_id for function_id, _ in active_actions},
        global_filter_ids={function_id for function_id, is_global in active_filters if is_global},
        enabled_filter_ids={function_id for function_id, _ in active_filters},
    )


def _apply_base_override(model: dict, custom_model) -> None:
    """A workspace model sharing a base model's id: its name, info and plugin ids replace the base model's."""
    model['name'] = custom_model.name
    model['info'] = custom_model.model_dump()
    schema = get_chat_variables_schema(custom_model.params.model_dump().get('system'))
    if schema:
        model['info'].setdefault('meta', {})['chat_variables_schema'] = schema

    action_ids = []
    filter_ids = []
    if 'info' in model:
        if 'meta' in model['info'] and ENABLE_PLUGINS:
            action_ids.extend(model['info']['meta'].get('actionIds', []))
            filter_ids.extend(model['info']['meta'].get('filterIds', []))
        if 'params' in model['info']:
            del model['info']['params']
    model['action_ids'] = action_ids
    model['filter_ids'] = filter_ids


def _preset_model(custom_model, base_model_lookup: dict) -> dict:
    """A workspace model built on a base model (a preset), carrying over what it can from that base."""
    owned_by = 'openai'
    connection_type = None
    pipe = None
    base_model = base_model_lookup.get(custom_model.base_model_id)
    if base_model is None:
        base_model = base_model_lookup.get(custom_model.base_model_id.split(':')[0])
    if base_model:
        owned_by = base_model.get('owned_by', 'unknown')
        if 'pipe' in base_model:
            pipe = base_model['pipe']
        connection_type = base_model.get('connection_type', None)

    model = {
        'id': f'{custom_model.id}',
        'name': custom_model.name,
        'object': 'model',
        'created': custom_model.created_at,
        'owned_by': owned_by,
        'connection_type': connection_type,
        'preset': True,
        **({'pipe': pipe} if pipe is not None else {}),
        **({'provider': base_model.get('provider')} if base_model and base_model.get('provider') else {}),
        **({'loaded': base_model.get('loaded')} if base_model and base_model.get('loaded') is not None else {}),
    }

    info = custom_model.model_dump()
    schema = get_chat_variables_schema(custom_model.params.model_dump().get('system'))
    if schema:
        info.setdefault('meta', {})['chat_variables_schema'] = schema
    if 'params' in info:
        # Remove params to avoid exposing sensitive info
        del info['params']
    model['info'] = info

    meta = custom_model.meta.model_dump() if custom_model.meta else {}
    model['action_ids'] = list(meta['actionIds']) if ENABLE_PLUGINS and 'actionIds' in meta else []
    model['filter_ids'] = list(meta['filterIds']) if ENABLE_PLUGINS and 'filterIds' in meta else []
    return model


def _apply_workspace_models(models: list[dict], custom_models: list) -> list[dict]:
    """Workspace models: overrides of base models (an inactive one hides its base model), and active presets."""
    # Single O(1) lookup: Ollama base names first, then exact IDs (exact wins).
    base_model_lookup = {}
    for model in models:
        if model.get('owned_by') == 'ollama':
            base_model_lookup.setdefault(model['id'].split(':')[0], model)
        base_model_lookup[model['id']] = model
    existing_ids = {m['id'] for m in models}

    for custom_model in custom_models:
        if custom_model.base_model_id is None:
            # Override applied directly to a base model (shares the same ID)
            model = base_model_lookup.get(custom_model.id)
            if model and custom_model.is_active:
                _apply_base_override(model, custom_model)
            elif model:
                models = [m for m in models if m is not model]
        elif custom_model.is_active and custom_model.id not in existing_ids:
            models.append(_preset_model(custom_model, base_model_lookup))
    return models


def _action_items_from_module(function, module) -> list[dict]:
    """A function's action items: one per entry in its module's `actions`, or one for the function itself."""
    if not hasattr(module, 'actions'):
        return [
            {
                'id': function.id,
                'name': function.name,
                'description': function.meta.description,
                'icon': function.meta.manifest.get('icon_url', None)
                or getattr(module, 'icon_url', None)
                or getattr(module, 'icon', None),
            }
        ]
    return [
        {
            'id': f'{function.id}.{action["id"]}',
            'name': action.get('name', f'{function.name} ({action["id"]})'),
            'description': function.meta.description,
            'icon': action.get(
                'icon_url',
                function.meta.manifest.get('icon_url', None)
                or getattr(module, 'icon_url', None)
                or getattr(module, 'icon', None),
            ),
        }
        for action in module.actions
    ]


def _filter_items_from_module(function, module) -> list[dict]:
    return [
        {
            'id': function.id,
            'name': function.name,
            'description': function.meta.description,
            'icon': function.meta.manifest.get('icon_url', None)
            or getattr(module, 'icon_url', None)
            or getattr(module, 'icon', None),
            'has_user_valves': hasattr(module, 'UserValves'),
        }
    ]


async def _warm_function_modules(request, functions_by_id: dict) -> None:
    """Loads each referenced function's module once, so its DB freshness check runs once per function.

    Only functions that exist locally are loaded: imported or custom model
    configs may reference plugins the user hasn't installed, and trying to
    load those would log "Failed to load function module" on every refresh.
    """
    for function_id, function in functions_by_id.items():
        try:
            await get_function_module_from_cache(request, function_id, function=function)
        except Exception as e:
            log.debug('Failed to load function module for %s: %s', function_id, e)


def _apply_default_metadata(models: list[dict], default_metadata: dict) -> None:
    """Global model defaults; per-model values win, and capabilities merge with the model's overriding."""
    if not default_metadata:
        return
    for model in models:
        info = model.get('info')
        if info is None:
            model['info'] = {'meta': copy.deepcopy(default_metadata)}
            continue
        meta = info.setdefault('meta', {})
        for key, value in default_metadata.items():
            if key == 'capabilities':
                existing = meta.get('capabilities') or {}
                meta['capabilities'] = {**value, **existing}
            elif meta.get(key) is None:
                meta[key] = copy.deepcopy(value)


class _PluginItems:
    """Each model's action and filter items, memoized across models (global ones appear in every model)."""

    def __init__(self, functions_by_id: dict, functions_cache, all_function_valves: dict):
        self.functions_by_id = functions_by_id
        self.functions_cache = functions_cache
        self.all_function_valves = all_function_valves
        self.action_priorities = {}
        self.action_items_by_id = {}
        self.filter_items_by_id = {}

    def action_priority(self, action_id) -> int:
        if action_id in self.action_priorities:
            return self.action_priorities[action_id]
        priority = 0
        try:
            function_module = self.functions_cache.get(action_id)
            if function_module and hasattr(function_module, 'Valves'):
                valves_db = self.all_function_valves.get(action_id)
                valves = function_module.Valves(**(valves_db if valves_db else {}))
                priority = getattr(valves, 'priority', 0)
        except Exception:
            priority = 0
        self.action_priorities[action_id] = priority
        return priority

    def _loaded(self, kind: str, function_id):
        """The function and its module, or None (logged) when either is missing."""
        function = self.functions_by_id.get(function_id)
        if function is None:
            log.info('%s not found: %s', kind.capitalize(), function_id)
            return None
        module = self.functions_cache.get(function_id)
        if module is None:
            log.info('Failed to load %s module: %s', kind, function_id)
            return None
        return function, module

    def actions(self, action_id) -> list[dict]:
        if action_id not in self.action_items_by_id:
            loaded = self._loaded('action', action_id)
            self.action_items_by_id[action_id] = _action_items_from_module(*loaded) if loaded else []
        return self.action_items_by_id[action_id]

    def filters(self, filter_id) -> list[dict]:
        if filter_id not in self.filter_items_by_id:
            loaded = self._loaded('filter', filter_id)
            # Only filters that can be toggled are listed.
            if loaded and getattr(loaded[1], 'toggle', None):
                self.filter_items_by_id[filter_id] = _filter_items_from_module(*loaded)
            else:
                self.filter_items_by_id[filter_id] = []
        return self.filter_items_by_id[filter_id]


def _attach_plugins(models: list[dict], plugin_ids: _PluginIds, items: _PluginItems) -> None:
    """Replaces each model's action_ids and filter_ids with its enabled actions (by priority) and filters."""
    for model in models:
        action_ids = [
            action_id
            for action_id in set(model.pop('action_ids', [])) | plugin_ids.global_action_ids
            if action_id in plugin_ids.enabled_action_ids
        ]
        action_ids.sort(key=lambda aid: (items.action_priority(aid), aid))
        filter_ids = [
            filter_id
            for filter_id in set(model.pop('filter_ids', [])) | plugin_ids.global_filter_ids
            if filter_id in plugin_ids.enabled_filter_ids
        ]
        # Set order varies per process, and an unstable order defeats the RedisDict content signature.
        filter_ids.sort()

        # Shallow copies keep per-model item dicts independent
        model['actions'] = [{**item} for action_id in action_ids for item in items.actions(action_id)]
        model['filters'] = [{**item} for filter_id in filter_ids for item in items.filters(filter_id)]


def _publish_models(request, models: list[dict]) -> None:
    """Stores the models by id in the app's model cache (Redis-backed when configured)."""
    models_dict = {model['id']: model for model in models}
    if isinstance(request.app.state.MODELS, RedisDict):
        try:
            request.app.state.MODELS.set(models_dict)
        except Exception as e:
            log.warning(f'Failed to update Redis model cache, using in-process cache: {e}')
            request.app.state.MODELS = models_dict
    else:
        request.app.state.MODELS = models_dict


async def get_all_models(request, refresh: bool = False, user: UserModel = None):
    config = await Config.get_many(
        'models.base_models_cache',
        'evaluation.arena.enable',
        'evaluation.arena.models',
        'models.default_metadata',
    )
    base_models = await _load_base_models(request, config, refresh, user)

    # Copy the base models to avoid modifying the original list
    models = [model.copy() for model in base_models]
    if len(models) == 0:
        return []
    if config.get('evaluation.arena.enable'):
        models = models + _arena_models(config)

    plugin_ids = await _plugin_function_ids()
    models = _apply_workspace_models(models, await Models.get_all_models())

    # Batch-prefetch every referenced function record to avoid N+1 queries
    all_function_ids = set()
    for model in models:
        all_function_ids.update(model.get('action_ids', []))
        all_function_ids.update(model.get('filter_ids', []))
    all_function_ids.update(plugin_ids.global_action_ids)
    all_function_ids.update(plugin_ids.global_filter_ids)
    functions_by_id = {f.id: f for f in await Functions.get_functions_by_ids(list(all_function_ids))}
    await _warm_function_modules(request, functions_by_id)

    _apply_default_metadata(models, config.get('models.default_metadata') or {})

    # Batch-fetch all function valves in one query, for the action priorities
    all_function_valves = await Functions.get_function_valves_by_ids(list(all_function_ids))
    _attach_plugins(
        models, plugin_ids, _PluginItems(functions_by_id, get_functions_cache(request), all_function_valves)
    )

    log.debug('get_all_models() returned %s models', len(models))
    _publish_models(request, models)
    return models


async def check_model_access(user, model, model_info=None, db=None):
    if is_benchmark_user(user.id):
        return
    if model.get('arena'):
        meta = model.get('info', {}).get('meta', {})
        access_grants = meta.get('access_grants', [])
        if not await has_access(
            user.id,
            permission='read',
            access_grants=access_grants,
            db=db,
        ):
            raise Exception('Model not found')
    else:
        # Callers that already fetched the row (chat completion entry) pass it in
        if model_info is None or model_info.id != model.get('id'):
            model_info = await Models.get_model_by_id(model.get('id'), db=db)
        if not model_info:
            # No workspace row means no access control configured yet: the
            # admins' to use, as get_filtered_models lists it to them (#603).
            if user.role == 'admin':
                return
            raise Exception('Model not found')

        # One group-membership fetch shared by the direct check and every
        # base-model hop; skipped when no check below needs it.
        user_group_ids = None
        if user.id != model_info.user_id or model_info.base_model_id:
            user_group_ids = {group.id for group in await Groups.get_groups_by_member_id(user.id, db=db)}

        if not (
            user.id == model_info.user_id
            or await AccessGrants.has_access(
                user_id=user.id,
                resource_type='model',
                resource_id=model_info.id,
                permission='read',
                user_group_ids=user_group_ids,
                db=db,
            )
        ):
            raise Exception('Model not found')

        # Enforce access on chained base models
        if not await has_base_model_access(
            user.id, model_info, user_role=user.role, user_group_ids=user_group_ids, db=db
        ):
            raise Exception('Model not found')


async def get_filtered_models(models, user, db=None):
    # Filter out models that the user does not have access to
    if (
        user.role == 'user' or (user.role == 'admin' and not BYPASS_ADMIN_ACCESS_CONTROL)
    ) and not BYPASS_MODEL_ACCESS_CONTROL:
        model_infos = {}
        for model in models:
            if model.get('arena'):
                continue
            # A workspace row's info is that row, carrying its id. Default model
            # metadata gives an unconfigured model info too, but no id, so it
            # stays unconfigured: visible to admins only (#272).
            info = model.get('info')
            if isinstance(info, dict) and info.get('id') == model['id']:
                model_infos[model['id']] = info

        user_group_ids = {group.id for group in await Groups.get_groups_by_member_id(user.id, db=db)}

        # Batch-fetch accessible resource IDs in a single query instead of N has_access calls
        accessible_model_ids = await AccessGrants.get_accessible_resource_ids(
            user_id=user.id,
            resource_type='model',
            resource_ids=list(model_infos.keys()),
            permission='read',
            user_group_ids=user_group_ids,
            db=db,
        )

        filtered_models = []
        for model in models:
            if model.get('arena'):
                meta = model.get('info', {}).get('meta', {})
                access_grants = meta.get('access_grants', [])
                if await has_access(
                    user.id,
                    permission='read',
                    access_grants=access_grants,
                    user_group_ids=user_group_ids,
                ):
                    filtered_models.append(model)
                continue

            model_info = model_infos.get(model['id'])
            if model_info:
                if (
                    (user.role == 'admin' and BYPASS_ADMIN_ACCESS_CONTROL)
                    or user.id == model_info.get('user_id')
                    or model['id'] in accessible_model_ids
                ):
                    # List only what the chat check will let this user run: a
                    # preset whose base chain they cannot use is refused there
                    # (#835). Only presets pay for the walk.
                    if (user.role == 'admin' and BYPASS_ADMIN_ACCESS_CONTROL) or not model_info.get('base_model_id'):
                        filtered_models.append(model)
                    elif await has_base_model_access(
                        user.id,
                        SimpleNamespace(id=model_info['id'], base_model_id=model_info['base_model_id']),
                        user_role=user.role,
                        user_group_ids=user_group_ids,
                        db=db,
                    ):
                        filtered_models.append(model)
            elif user.role == 'admin':
                # No DB entry means no access control configured yet;
                # only admins can see unconfigured models.
                filtered_models.append(model)

        return filtered_models
    else:
        return models
