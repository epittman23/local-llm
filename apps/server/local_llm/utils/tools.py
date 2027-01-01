from __future__ import annotations

import asyncio
import base64
import copy
import inspect
import logging
import math
import re
from collections.abc import Awaitable, Callable
from functools import cache, partial, update_wrapper
from typing import (
    Any,
    NamedTuple,
    get_args,
    get_type_hints,
)
from urllib.parse import quote, urlencode

import aiohttp
import yaml
from fastapi import Request
from langchain_core.utils.function_calling import (
    convert_to_openai_function as convert_pydantic_model_to_openai_function_spec,
)
from pydantic import BaseModel, Field, create_model

from local_llm.config import BYPASS_ADMIN_ACCESS_CONTROL, CODE_ENGINES
from local_llm.env import (
    AIOHTTP_CLIENT_ALLOW_REDIRECTS,
    AIOHTTP_CLIENT_SESSION_SSL,
    AIOHTTP_CLIENT_SESSION_TOOL_SERVER_SSL,
    AIOHTTP_CLIENT_TIMEOUT_TOOL_SERVER,
    AIOHTTP_CLIENT_TIMEOUT_TOOL_SERVER_DATA,
    ENABLE_FORWARD_USER_INFO_HEADERS,
    ENABLE_PLUGINS,
    FORWARD_SESSION_INFO_HEADER_CHAT_ID,
    FORWARD_SESSION_INFO_HEADER_MESSAGE_ID,
    FORWARD_USER_INFO_HEADER_JWT,
    FORWARD_USER_INFO_HEADER_USER_EMAIL,
    FORWARD_USER_INFO_HEADER_USER_ID,
    FORWARD_USER_INFO_HEADER_USER_NAME,
    FORWARD_USER_INFO_HEADER_USER_ROLE,
    REDIS_KEY_PREFIX,
)
from local_llm.models.access_grants import AccessGrants
from local_llm.models.config import Config
from local_llm.models.groups import Groups
from local_llm.models.tools import Tools
from local_llm.models.users import UserModel
from local_llm.tools.builtin import (
    add_memory,
    ask_user,
    bash,
    calculate_timestamp,
    create_automation,
    create_calendar_event,
    create_tasks,
    delegate_task,
    delete_automation,
    delete_calendar_event,
    delete_memory,
    edit_image,
    fetch_url,
    generate_image,
    get_current_timestamp,
    grep_chat_files,
    grep_knowledge_files,
    kb_exec,
    list_automations,
    list_chat_files,
    list_knowledge,
    list_knowledge_bases,
    list_memories,
    list_memory_paths,
    notify,
    query_chat_files,
    query_knowledge_bases,
    query_knowledge_files,
    read_memory_path,
    replace_memory_content,
    replace_note_content,
    search_calendar_events,
    search_channel_messages,
    search_channels,
    search_chats,
    search_knowledge_bases,
    search_knowledge_files,
    search_memories,
    search_notes,
    search_web,
    str_replace,
    timer,
    toggle_automation,
    update_automation,
    update_calendar_event,
    update_memory,
    update_task,
    view,
    view_channel_message,
    view_channel_thread,
    view_chat,
    view_file,
    view_knowledge_file,
    view_note,
    view_skill,
    write_file,
    write_note,
)
from local_llm.utils.access_control import has_connection_access, has_permission
from local_llm.utils.benchmark_account import is_benchmark_user
from local_llm.utils.chat_id import is_saved_chat_id
from local_llm.utils.headers import (
    bearer_auth_header,
    get_custom_headers,
    include_user_info_headers,
    normalize_bearer_token,
)
from local_llm.utils.json_codec import JSONCodec
from local_llm.utils.misc import is_string_allowed
from local_llm.utils.plugin import get_tool_contents_cache, get_tools_cache, load_tool_module_by_id
from local_llm.utils.terminals import (
    TERMINAL_CONTEXT_HEADER,
    get_terminal_server_url,
    terminal_context_available,
    terminal_context_config,
    terminal_context_id,
)

log = logging.getLogger(__name__)


async def build_tool_server_headers(
    connection: dict,
    request,
    user,
    server_id: str = '',
    metadata: dict | None = None,
    extra_params: dict | None = None,
) -> tuple[dict, dict]:
    """Build auth headers and cookies for a tool server connection.

    Handles bearer, session, system_oauth, and oauth_2.1 auth types plus
    custom header interpolation and user-info forwarding.
    Shared by MCP and OpenAPI paths.

    Returns (headers, cookies).
    """
    extra_params = extra_params or {}
    metadata = metadata or {}

    auth_type = connection.get('auth_type', 'bearer')
    headers = {}
    cookies = {}

    if auth_type == 'bearer':
        headers.update(bearer_auth_header(connection.get('key', '')))
    elif auth_type == 'session':
        cookies = request.cookies if hasattr(request, 'cookies') else {}
        headers.update(bearer_auth_header(request.state.token.credentials))
    elif auth_type == 'system_oauth':
        cookies = request.cookies if hasattr(request, 'cookies') else {}
        oauth_token = extra_params.get('__oauth_token__', None)
        if oauth_token:
            headers.update(bearer_auth_header(oauth_token.get('access_token', '')))
    elif auth_type in ('oauth_2.1', 'oauth_2.1_static'):
        try:
            splits = server_id.split(':')
            oauth_server_id = splits[-1] if len(splits) > 1 else server_id
            connection_type = connection.get('type', 'openapi')
            oauth_token = await request.app.state.oauth_client_manager.get_oauth_token(
                user.id, f'{connection_type}:{oauth_server_id}'
            )
            if oauth_token:
                headers.update(bearer_auth_header(oauth_token.get('access_token', '')))
        except Exception as e:
            log.error(f'Error getting OAuth token: {e}')

    # Interpolate template vars in custom connection headers
    connection_headers = connection.get('headers', None)
    if connection_headers and isinstance(connection_headers, dict):
        headers.update(await get_custom_headers(connection_headers, user, metadata))

    # Add user info headers if enabled
    if ENABLE_FORWARD_USER_INFO_HEADERS and user:
        headers = include_user_info_headers(headers, user)
        if metadata.get('chat_id'):
            headers[FORWARD_SESSION_INFO_HEADER_CHAT_ID] = metadata['chat_id']
        if metadata.get('message_id'):
            headers[FORWARD_SESSION_INFO_HEADER_MESSAGE_ID] = metadata['message_id']

    return headers, cookies


# Let no function be called without need, and let what
# it yields justify the cost of running it.
async def get_async_tool_function_and_apply_extra_params(
    function: Callable, extra_params: dict, function_introspection=None
) -> Callable[..., Awaitable]:
    if function_introspection is None:
        sig = inspect.signature(function)
        try:
            type_hints = get_type_hints(function)
        except Exception:
            type_hints = {}
    else:
        sig, type_hints = function_introspection

    def coerce_kwargs(kwargs):
        for name, value in kwargs.items():
            if name not in sig.parameters or value is None:
                continue

            annotation = type_hints.get(name, sig.parameters[name].annotation)
            args = set(get_args(annotation))
            if isinstance(value, str) and (annotation is int or args == {int, type(None)}):
                text = value.strip()
                if not text and type(None) in args:
                    kwargs[name] = None
                    continue
                try:
                    kwargs[name] = int(text)
                except ValueError:
                    # '5.0' reads as 5; 'nan', 'inf', '1.5' and words do not. A tool body never gets a string here.
                    try:
                        number = float(text)
                    except ValueError:
                        number = None
                    if number is None or not math.isfinite(number) or not number.is_integer():
                        raise ValueError(f'{name} must be a whole number, got {value!r}') from None
                    kwargs[name] = int(number)
            elif (
                isinstance(value, (int, float))
                and not isinstance(value, bool)
                and (annotation is str or args == {str, type(None)})
            ):
                kwargs[name] = str(value)
        return kwargs

    extra_params = {k: v for k, v in extra_params.items() if k in sig.parameters}
    partial_func = partial(function, **extra_params)

    # Remove the 'frozen' keyword arguments from the signature
    # python-genai uses the signature to infer the tool properties for native function calling
    parameters = []
    for name, parameter in sig.parameters.items():
        # Exclude keyword arguments that are frozen
        if name in extra_params:
            continue
        # Keep remaining parameters
        parameters.append(parameter)

    new_sig = inspect.Signature(parameters=parameters, return_annotation=sig.return_annotation)

    def call_kwargs(kwargs):
        # Bound context parameters take precedence over call-time arguments of the same name.
        return coerce_kwargs({k: v for k, v in kwargs.items() if k not in extra_params})

    if inspect.iscoroutinefunction(function):
        # wrap the functools.partial as python-genai has trouble with it
        # https://github.com/googleapis/python-genai/issues/907
        async def new_function(*args, **kwargs):
            return await partial_func(*args, **call_kwargs(kwargs))

    else:
        # Make it a coroutine function when it is not already
        async def new_function(*args, **kwargs):
            return partial_func(*args, **call_kwargs(kwargs))

    update_wrapper(new_function, function)
    new_function.__signature__ = new_sig

    new_function.__function__ = function  # type: ignore
    new_function.__extra_params__ = extra_params  # type: ignore

    return new_function


async def get_updated_tool_function(function: Callable, extra_params: dict):
    # Get the original function and merge updated params
    __function__ = getattr(function, '__function__', None)
    __extra_params__ = getattr(function, '__extra_params__', None)

    if __function__ is not None and __extra_params__ is not None:
        return await get_async_tool_function_and_apply_extra_params(
            __function__,
            {**__extra_params__, **extra_params},
        )

    return function


async def _can_use_tool(tool, user: UserModel, user_group_ids: set[str]) -> bool:
    if user.role == 'admin' and BYPASS_ADMIN_ACCESS_CONTROL:
        return True
    return tool.user_id == user.id or await AccessGrants.has_access(
        user_id=user.id,
        resource_type='tool',
        resource_id=tool.id,
        permission='read',
        user_group_ids=user_group_ids,
    )


async def _load_tool_module(request: Request, tool_id: str, tool):
    """The tool's module, from the cache unless its content changed since it was loaded."""
    tools_cache = get_tools_cache(request)
    tool_contents_cache = get_tool_contents_cache(request)
    module = tools_cache.get(tool_id)
    if module is None or tool_contents_cache.get(tool_id) != tool.content:
        module, _ = await load_tool_module_by_id(tool_id, content=tool.content)
        tools_cache[tool_id] = module
        tool_contents_cache[tool_id] = tool.content
    return module


async def _apply_tool_valves(module, tool_id: str, user: UserModel, extra_params: dict) -> dict:
    """Set the module's valves and return the __user__ its functions get, with the user's valves."""
    __user__ = {
        **extra_params['__user__'],
    }
    if hasattr(module, 'valves') and hasattr(module, 'Valves'):
        valves = await Tools.get_tool_valves_by_id(tool_id) or {}
        module.valves = module.Valves(**valves)
    if hasattr(module, 'UserValves'):
        __user__['valves'] = module.UserValves(  # type: ignore
            **await Tools.get_user_valves_by_id_and_user_id(tool_id, user.id)
        )
    return __user__


def _clean_tool_spec(spec: dict) -> None:
    # TODO: Fix hack for OpenAI API
    # Some times breaks OpenAI but others don't. Leaving the comment
    for val in spec.get('parameters', {}).get('properties', {}).values():
        if val.get('type') == 'str':
            val['type'] = 'string'

    # Remove internal reserved parameters (e.g. __id__, __user__)
    spec['parameters']['properties'] = {
        key: val for key, val in spec['parameters']['properties'].items() if not key.startswith('__')
    }


def _tool_description(tool_callable: Callable, function_name: str) -> str:
    # TODO: Support Pydantic models as parameters
    if tool_callable.__doc__ and tool_callable.__doc__.strip() != '':
        return re.split(':(param|return)', tool_callable.__doc__, maxsplit=1)[0]
    return function_name


async def _local_tool_entries(request: Request, tool_id: str, tool, user: UserModel, extra_params: dict) -> list:
    module = await _load_tool_module(request, tool_id, tool)
    __user__ = await _apply_tool_valves(module, tool_id, user, extra_params)

    entries = []
    for spec in tool.specs:
        _clean_tool_spec(spec)

        # convert to function that takes only model params and inserts custom params
        function_name = spec['name']
        tool_callable = await get_async_tool_function_and_apply_extra_params(
            getattr(module, function_name),
            {
                **extra_params,
                '__id__': tool_id,
                '__user__': __user__,
            },
        )
        spec['description'] = _tool_description(tool_callable, function_name)

        entries.append(
            (
                function_name,
                {
                    'tool_id': tool_id,
                    'callable': tool_callable,
                    'spec': spec,
                    # Misc info
                    'metadata': {
                        'file_handler': hasattr(module, 'file_handler') and module.file_handler,
                        'citation': hasattr(module, 'citation') and module.citation,
                    },
                },
            )
        )
    return entries


def _parse_server_tool_id(tool_id: str) -> tuple[str, str] | None:
    """A tool id's server type and id: server:<id> is OpenAPI, server:<type>:<id> names its type.
    None for any other shape."""
    splits = tool_id.split(':')
    if len(splits) == 2:
        server_type = 'openapi'
        server_id = splits[1]
    elif len(splits) == 3:
        server_type = splits[1]
        server_id = splits[2]
    else:
        return None

    server_id_splits = server_id.split('|')
    if len(server_id_splits) == 2:
        server_id = server_id_splits[0]
    return server_type, server_id


async def _openapi_server_connection(request: Request, server_id: str, user: UserModel, user_group_ids: set[str]):
    """The tool server's data and its connection, or (None, None) when it is missing or not the user's to use."""
    tool_server_data = next((server for server in await get_tool_servers(request) if server['id'] == server_id), None)
    if tool_server_data is None:
        log.warning(f'Tool server data not found for {server_id}')
        return None, None

    tool_server_idx = tool_server_data.get('idx', 0)
    connections = await Config.get('tool_server.connections', [])
    if tool_server_idx >= len(connections):
        log.warning(
            f'Tool server index {tool_server_idx} out of range '
            f'(have {len(connections)} connections), skipping server {server_id}'
        )
        return None, None
    tool_server_connection = connections[tool_server_idx]

    # Check access control for tool server
    if not await has_connection_access(user, tool_server_connection, user_group_ids):
        log.warning(f'Access denied to tool server {server_id} for user {user.id}')
        return None, None
    return tool_server_data, tool_server_connection


def _server_tool_function(function_name: str, tool_server_data: dict, headers: dict, cookies: dict):
    async def tool_function(**kwargs):
        return await execute_tool_server(
            url=tool_server_data['url'],
            headers=headers,
            cookies=cookies,
            name=function_name,
            params=kwargs,
            server_data=tool_server_data,
        )

    return tool_function


async def _openapi_server_tool_entries(
    request: Request, tool_id: str, server_id: str, user: UserModel, user_group_ids: set[str], extra_params: dict
) -> list:
    tool_server_data, tool_server_connection = await _openapi_server_connection(
        request, server_id, user, user_group_ids
    )
    if tool_server_data is None:
        return []

    function_name_filter_list = tool_server_connection.get('config', {}).get('function_name_filter_list', '')
    if isinstance(function_name_filter_list, str):
        function_name_filter_list = function_name_filter_list.split(',')

    entries = []
    for spec in tool_server_data.get('specs', []):
        function_name = spec['name']
        if function_name_filter_list and not is_string_allowed(function_name, function_name_filter_list):
            continue

        headers, cookies = await build_tool_server_headers(
            tool_server_connection,
            request,
            user,
            server_id=server_id,
            metadata=extra_params.get('__metadata__', {}),
            extra_params=extra_params,
        )
        headers.setdefault('Content-Type', 'application/json')

        tool_callable = await get_async_tool_function_and_apply_extra_params(
            _server_tool_function(function_name, tool_server_data, headers, cookies),
            {},
        )
        entries.append(
            (
                function_name,
                {
                    'tool_id': tool_id,
                    'callable': tool_callable,
                    'spec': clean_openai_tool_schema(spec),
                    # Misc info
                    'type': 'external',
                },
            )
        )
    return entries


def _add_tool(tools_dict: dict, function_name: str, prefix: str, tool_dict: dict) -> None:
    # Handle function name collisions by prepending the tool or server id
    while function_name in tools_dict:
        log.warning(f'Tool {function_name} already exists in another tools!')
        function_name = f'{prefix}_{function_name}'
    tools_dict[function_name] = tool_dict


async def get_tools(request: Request, tool_ids: list[str], user: UserModel, extra_params: dict) -> dict[str, dict]:
    """Load tools for the given tool_ids, checking access control."""
    if not ENABLE_PLUGINS:
        return {}

    if not tool_ids:
        return {}

    tools_dict = {}

    # Get user's group memberships for access control checks
    user_group_ids = {group.id for group in await Groups.get_groups_by_member_id(user.id)}

    # Batch-fetch all DB tools in one query instead of one per tool_id
    tool_models = await Tools.get_tools_by_ids(tool_ids)

    for tool_id in tool_ids:
        tool = tool_models.get(tool_id)
        if tool:
            if not await _can_use_tool(tool, user, user_group_ids):
                log.warning(f'Access denied to tool {tool_id} for user {user.id}')
                continue
            prefix = tool_id
            entries = await _local_tool_entries(request, tool_id, tool, user, extra_params)
        elif tool_id.startswith('server:'):
            parsed = _parse_server_tool_id(tool_id)
            if parsed is None:
                log.warning(f'Skipping malformed tool server id {tool_id}')
                continue
            server_type, server_id = parsed
            if server_type != 'openapi':
                continue
            prefix = server_id
            entries = await _openapi_server_tool_entries(
                request, tool_id, server_id, user, user_group_ids, extra_params
            )
        else:
            continue

        for function_name, tool_dict in entries:
            _add_tool(tools_dict, function_name, prefix, tool_dict)

    return tools_dict


def get_attached_knowledge(model: dict, metadata: dict) -> list[dict]:
    model_meta = model.get('info', {}).get('meta', {})
    knowledge = []
    seen = {}

    for source, items in (
        ('model', model_meta.get('knowledge') or []),
        ('folder', metadata.get('folder_knowledge') or []),
    ):
        for item in items:
            if not isinstance(item, dict):
                continue
            key = (item.get('type'), item.get('id'))
            if not all(key):
                continue
            if key in seen:
                # An entry the model and the folder both list is tagged as the folder's (#755).
                if source == 'folder':
                    seen[key]['source'] = 'folder'
                continue
            seen[key] = {**item, 'source': source}
            knowledge.append(seen[key])

    file_context_enabled = (model_meta.get('capabilities') or {}).get('file_context', True)
    if not file_context_enabled:
        for item in metadata.get('files') or []:
            if not isinstance(item, dict) or item.get('type') not in ('collection', 'note'):
                continue
            key = (item.get('type'), item.get('id'))
            if not all(key) or key in seen:
                continue
            knowledge.append(
                {
                    'type': item.get('type'),
                    'id': item.get('id'),
                    'name': item.get('name'),
                    'source': 'chat',
                }
            )
            seen[key] = knowledge[-1]

    return knowledge


#: What a benchmark item is not offered, of the tools a chat has (docs/plans/benchmarks.md, phase 2): the web, whose
#: answers change and may hold the item's solution; what waits for a person; and what reaches past the item, by
#: writing to a schedule or a calendar or sending a message. `timer` is one of those: it fires later, outside the
#: item and the check on where its requests go. The image tools call their own engine, which may be a cloud one, past
#: that check, and no item is graded on a picture.
BENCHMARK_EXCLUDED_TOOLS = frozenset(
    {
        'search_web',
        'fetch_url',
        'ask_user',
        'timer',
        'notify',
        'generate_image',
        'edit_image',
        'create_automation',
        'update_automation',
        'toggle_automation',
        'delete_automation',
        'list_automations',
        'search_calendar_events',
        'create_calendar_event',
        'update_calendar_event',
        'delete_calendar_event',
    }
)


class _BuiltinToolContext:
    """What decides a chat's built-in tools: the model, its features, global config and the user's permissions."""

    def __init__(self, request: Request, extra_params: dict, features: dict, model: dict, is_note_chat: bool, config):
        self.request = request
        self.extra_params = extra_params
        self.features = features
        self.model = model
        self.is_note_chat = is_note_chat
        self.config = config
        self.user = extra_params.get('__user__', {})
        self.metadata = extra_params.get('__metadata__') or {}
        self.chat_files = self.metadata.get('files') or extra_params.get('__files__') or []
        self.model_knowledge = get_attached_knowledge(model, self.metadata)

    def capability(self, name: str, default: bool = True) -> bool:
        # Model capabilities default to on when not specified
        return (self.model.get('info', {}).get('meta', {}).get('capabilities') or {}).get(name, default)

    def enabled(self, category: str, default: bool = True) -> bool:
        # A builtin tool category is on unless meta.builtinTools turns it off (backward compatible)
        builtin_tools = self.model.get('info', {}).get('meta', {}).get('builtinTools', {})
        return builtin_tools.get(category, default)

    async def permitted(self, permission: str) -> bool:
        """The user's permission for features.<permission> or a chat.<...> key; admins always pass.

        So does the benchmark account, which stands in for an admin's chat.
        """
        if self.user.get('role') == 'admin' or is_benchmark_user(self.user.get('id')):
            return True
        return await has_permission(
            self.user.get('id', ''),
            permission,
            await Config.get('user.permissions'),
        )

    def is_benchmark_chat(self) -> bool:
        """A benchmark item's own request: a chat in all but name. Its sub-agents' requests are not."""
        return getattr(getattr(self.request, 'state', None), 'benchmark_chat', False) is True

    def is_benchmark(self) -> bool:
        """A benchmark item's request, or one of its sub-agents'."""
        return getattr(getattr(self.request, 'state', None), 'benchmark_harness', False) is True

    def is_internal(self) -> bool:
        return getattr(self.request.state, 'internal', False) is True

    def is_direct(self) -> bool:
        return getattr(self.request.state, 'direct', False) is True


def _gated_tools(
    category: str,
    functions: list[Callable],
    config_key: str | None = None,
    capability: str | None = None,
    feature: str | None = None,
    permission: str | None = None,
):
    """A selector for a tool category that needs, in order, its config switch, model capability,
    chat feature and user permission (each only when named)."""

    async def select(ctx: _BuiltinToolContext) -> list[Callable]:
        if (
            ctx.enabled(category)
            and (config_key is None or ctx.config.get(config_key))
            and (capability is None or ctx.capability(capability))
            and (feature is None or ctx.features.get(feature))
            and (permission is None or await ctx.permitted(f'features.{permission}'))
        ):
            return list(functions)
        return []

    return select


def _has_chat_files(chat_files: list) -> bool:
    # Uploaded files only: remote URLs and inline data aren't readable by the file tools.
    return any(
        isinstance(item, dict)
        and item.get('type', 'file') == 'file'
        and (item.get('id') or item.get('url'))
        and not str(item.get('id') or item.get('url')).startswith(('http://', 'https://', 'data:'))
        for item in chat_files
    )


async def _chat_file_tools(ctx: _BuiltinToolContext) -> list[Callable]:
    if (
        ctx.enabled('files')
        and ctx.capability('file_upload')
        and not ctx.capability('file_context')
        and _has_chat_files(ctx.chat_files)
        and await ctx.permitted('chat.file_upload')
    ):
        return [list_chat_files, query_chat_files, grep_chat_files, view_file]
    return []


async def _knowledge_tools(ctx: _BuiltinToolContext) -> list[Callable]:
    # With knowledge attached (any type) the model gets tools for that knowledge;
    # otherwise it gets the tools to browse every knowledge base.
    if not ctx.enabled('knowledge'):
        return []
    from local_llm.env import ENABLE_KB_EXEC

    knowledge_types = {item.get('type') for item in ctx.model_knowledge}
    if ENABLE_KB_EXEC:
        functions = [kb_exec, query_knowledge_files]
        # Notes attached to the model need view_note since kb_exec is file-only
        if 'note' in knowledge_types:
            functions.append(view_note)
        if not ctx.model_knowledge:
            functions.extend([query_knowledge_bases, search_knowledge_bases])
        return functions

    if ctx.model_knowledge:
        functions = [list_knowledge, search_knowledge_files, grep_knowledge_files, query_knowledge_files]
        if 'file' in knowledge_types or 'collection' in knowledge_types:
            functions.extend([view_file, view_knowledge_file])
        if 'note' in knowledge_types:
            functions.append(view_note)
        return functions

    return [
        list_knowledge_bases,
        search_knowledge_bases,
        query_knowledge_bases,
        grep_knowledge_files,
        search_knowledge_files,
        query_knowledge_files,
        view_knowledge_file,
    ]


async def _subagent_tools(ctx: _BuiltinToolContext) -> list[Callable]:
    # Sub-agents and direct connections can't delegate further.
    if (
        ctx.enabled('subagents')
        and ctx.config.get('subagents.enable')
        and (not ctx.is_internal() or ctx.is_benchmark_chat())
        and not ctx.is_direct()
    ):
        return [delegate_task, timer]
    return []


async def _note_tools(ctx: _BuiltinToolContext) -> list[Callable]:
    # A note's own chat always gets them.
    if ctx.is_note_chat or (
        ctx.enabled('notes') and ctx.config.get('notes.enable') and await ctx.permitted('features.notes')
    ):
        return [search_notes, view_note, write_note, replace_note_content]
    return []


async def _skill_tools(ctx: _BuiltinToolContext) -> list[Callable]:
    # view_skill lets the model load full skill instructions on demand
    return [view_skill] if ctx.extra_params.get('__skill_ids__') else []


# The code interpreter's four gates, in front of the sandbox's four tools.
_code_interpreter_gates = _gated_tools(
    'code_interpreter',
    [bash, view, write_file, str_replace],
    config_key='code_interpreter.enable',
    capability='code_interpreter',
    feature='code_interpreter',
    permission='code_interpreter',
)


async def _code_interpreter_tools(ctx: _BuiltinToolContext) -> list[Callable]:
    # Only a live engine (the sandbox) has tools. A stored value outside CODE_ENGINES (only possible by editing the
    # row by hand: the form, the import and the migration all write `sandbox`) offers none.
    if ctx.config.get('code_interpreter.engine', 'sandbox') not in CODE_ENGINES:
        return []
    return await _code_interpreter_gates(ctx)


async def _task_tools(ctx: _BuiltinToolContext) -> list[Callable]:
    # Task state is stored on the chats row; local/channel IDs do not have one.
    if ctx.enabled('tasks') and is_saved_chat_id(ctx.metadata.get('chat_id')):
        return [create_tasks, update_task]
    return []


# In the order the tools are offered.
_BUILTIN_TOOL_SELECTORS = [
    _gated_tools('time', [get_current_timestamp, calculate_timestamp]),
    _gated_tools('user_input', [ask_user]),
    _chat_file_tools,
    _knowledge_tools,
    _gated_tools('chats', [search_chats, view_chat]),
    _subagent_tools,
    _gated_tools(
        'memory',
        [
            search_memories,
            list_memory_paths,
            read_memory_path,
            list_memories,
            update_memory,
            add_memory,
            replace_memory_content,
            delete_memory,
        ],
        feature='memory',
        capability='memory',
        permission='memories',
    ),
    _gated_tools(
        'web_search',
        [search_web, fetch_url],
        config_key='web.search.enable',
        capability='web_search',
        feature='web_search',
        permission='web_search',
    ),
    _gated_tools(
        'image_generation',
        [generate_image],
        config_key='image_generation.enable',
        capability='image_generation',
        feature='image_generation',
        permission='image_generation',
    ),
    _gated_tools(
        'image_generation',
        [edit_image],
        config_key='images.edit.enable',
        capability='image_generation',
        feature='image_generation',
        permission='image_generation',
    ),
    _code_interpreter_tools,
    _note_tools,
    _gated_tools(
        'channels',
        [search_channels, search_channel_messages, view_channel_thread, view_channel_message],
        config_key='channels.enable',
        permission='channels',
    ),
    _skill_tools,
    _task_tools,
    _gated_tools(
        'automations',
        [create_automation, update_automation, list_automations, toggle_automation, delete_automation],
        config_key='automations.enable',
        permission='automations',
    ),
    _gated_tools(
        'calendar',
        [search_calendar_events, create_calendar_event, update_calendar_event, delete_calendar_event],
        config_key='calendar.enable',
        permission='calendar',
    ),
    _gated_tools('notifications', [notify], config_key='ui.enable_user_webhooks', permission='webhooks'),
]


# Arguments the schema tells the model to give although the function has a default for them: models leave out
# optional arguments far more often, and a call that lacks one should still run rather than fail. The server does
# not enforce these; a missing one takes the function's default.
_SCHEMA_REQUIRED = {'bash': ('description',)}


def _builtin_tool_spec(func: Callable, ctx: _BuiltinToolContext) -> dict:
    spec = get_builtin_tool_spec(func)
    if func.__name__ in _SCHEMA_REQUIRED:
        parameters = spec.setdefault('parameters', {})
        required = parameters.get('required') if isinstance(parameters.get('required'), list) else []
        named = [
            n for n in _SCHEMA_REQUIRED[func.__name__] if n in parameters.get('properties', {}) and n not in required
        ]
        parameters['required'] = [*required, *named]
    if func.__name__ == 'delegate_task' and not ctx.config.get('subagents.background_enabled'):
        parameters = spec.get('parameters', {})
        parameters.get('properties', {}).pop('background', None)
        if isinstance(parameters.get('required'), list):
            parameters['required'] = [name for name in parameters['required'] if name != 'background']
    return spec


async def get_builtin_tools(
    request: Request, extra_params: dict, features: dict = None, model: dict = None, is_note_chat: bool = False
) -> dict[str, dict]:
    """
    Get built-in tools for native function calling.
    Only returns tools when BOTH the global config is enabled AND the model capability allows it.
    """
    config = await Config.get_many(
        'web.search.enable',
        'image_generation.enable',
        'images.edit.enable',
        'code_interpreter.enable',
        'code_interpreter.engine',
        'notes.enable',
        'channels.enable',
        'automations.enable',
        'calendar.enable',
        'ui.enable_user_webhooks',
        'subagents.enable',
        'subagents.background_enabled',
    )
    ctx = _BuiltinToolContext(request, extra_params, features or {}, model or {}, is_note_chat, config)

    builtin_functions = []
    for select in _BUILTIN_TOOL_SELECTORS:
        builtin_functions.extend(await select(ctx))

    if ctx.is_benchmark():
        builtin_functions = [func for func in builtin_functions if func.__name__ not in BENCHMARK_EXCLUDED_TOOLS]

    if ctx.is_internal() and not ctx.is_benchmark_chat():
        from local_llm.utils.subagents import MUTATING_MEMORY_TOOLS

        builtin_functions = [func for func in builtin_functions if func.__name__ not in MUTATING_MEMORY_TOOLS]

    bound_params = {
        '__request__': request,
        '__user__': extra_params.get('__user__', {}),
        '__event_emitter__': extra_params.get('__event_emitter__'),
        '__event_call__': extra_params.get('__event_call__'),
        '__metadata__': extra_params.get('__metadata__'),
        '__files__': ctx.chat_files,
        '__chat_id__': extra_params.get('__chat_id__'),
        '__message_id__': extra_params.get('__message_id__'),
        '__model_knowledge__': ctx.model_knowledge,
        # view_skill: the skills this request offers, and whether the sandbox's tools are offered too, so the
        # skills are copied into /workspace/skills (sandbox/skills.py).
        '__skill_ids__': extra_params.get('__skill_ids__') or [],
        '__sandbox_tools__': bash in builtin_functions,
    }
    tools_dict = {}
    for func in builtin_functions:
        tools_dict[func.__name__] = {
            'tool_id': f'builtin:{func.__name__}',
            'callable': await get_async_tool_function_and_apply_extra_params(
                func, bound_params, get_builtin_function_introspection(func)
            ),
            'spec': _builtin_tool_spec(func, ctx),
            'type': 'builtin',
        }

    return tools_dict


def parse_description(docstring: str | None) -> str:
    """
    Parse a function's docstring to extract the description.

    Args:
        docstring (str): The docstring to parse.

    Returns:
        str: The description.
    """

    if not docstring:
        return ''

    lines = [line.strip() for line in docstring.strip().split('\n')]
    description_lines: list[str] = []

    for line in lines:
        if re.match(r':param', line) or re.match(r':return', line):
            break

        description_lines.append(line)

    return '\n'.join(description_lines)


def parse_docstring(docstring):
    """
    Parse a function's docstring to extract parameter descriptions in reST format.

    Args:
        docstring (str): The docstring to parse.

    Returns:
        dict: A dictionary where keys are parameter names and values are descriptions.
    """
    if not docstring:
        return {}

    # Regex to match `:param name: description` format
    param_pattern = re.compile(r':param (\w+):\s*(.*)')
    param_descriptions = {}
    current_param = None

    for line in docstring.splitlines():
        line = line.strip()
        match = param_pattern.match(line)
        if match:
            param_name, param_description = match.groups()
            current_param = None if param_name.startswith('__') else param_name
            if current_param:
                param_descriptions[current_param] = param_description
            continue

        if line.startswith(':'):
            current_param = None
            continue

        if current_param and line:
            param_descriptions[current_param] = '\n'.join(filter(None, [param_descriptions[current_param], line]))

    return param_descriptions


def convert_function_to_pydantic_model(func: Callable, function_introspection=None) -> type[BaseModel]:
    """
    Converts a Python function's type hints and docstring to a Pydantic model,
    including support for nested types, default values, and descriptions.

    Args:
        func: The function whose type hints and docstring should be converted.
        model_name: The name of the generated Pydantic model.

    Returns:
        A Pydantic model class.
    """
    if function_introspection is None:
        type_hints = get_type_hints(func)
        signature = inspect.signature(func)
    else:
        signature, type_hints = function_introspection
    parameters = signature.parameters

    docstring = func.__doc__

    function_description = parse_description(docstring)
    function_param_descriptions = parse_docstring(docstring)

    field_defs = {}
    for name, param in parameters.items():
        type_hint = type_hints.get(name, Any)
        default_value = param.default if param.default is not param.empty else ...

        param_description = function_param_descriptions.get(name, None)

        if param_description:
            field_defs[name] = (
                type_hint,
                Field(default_value, description=param_description),
            )
        else:
            field_defs[name] = type_hint, default_value

    model = create_model(func.__name__, **field_defs)
    model.__doc__ = function_description

    return model


def clean_properties(schema: dict):
    if not isinstance(schema, dict):
        return

    if 'anyOf' in schema:
        non_null_types = [t for t in schema['anyOf'] if t.get('type') != 'null']
        if len(non_null_types) == 1:
            schema.update(non_null_types[0])
            del schema['anyOf']
        else:
            schema['anyOf'] = non_null_types

    if 'default' in schema and schema['default'] is None:
        del schema['default']

    # fix missing type
    if 'type' not in schema and 'anyOf' not in schema and 'properties' not in schema:
        schema['type'] = 'string'

    if 'properties' in schema:
        for prop_schema in schema['properties'].values():
            clean_properties(prop_schema)

    if 'items' in schema:
        clean_properties(schema['items'])


def clean_openai_tool_schema(spec: dict) -> dict:

    cleaned_spec = copy.deepcopy(spec)

    if 'parameters' in cleaned_spec:
        clean_properties(cleaned_spec['parameters'])

    return cleaned_spec


def add_terminal_display_file_inline_param(spec: dict) -> dict:
    spec = copy.deepcopy(spec)
    if spec.get('name') != 'display_file':
        return spec

    spec['description'] = (
        f'{spec.get("description", "")} '
        'Set inline=true when the file should be shown inline in the chat message instead of opening the file viewer. '
        'Set page for PDF, DOCX, and PPTX files when you want the preview to open at a specific 1-based page or slide. '
        'After display_file succeeds, do not display the same file again or emit Markdown for it.'
    ).strip()
    parameters = spec.setdefault('parameters', {'type': 'object', 'properties': {}, 'required': []})
    parameters.setdefault('type', 'object')
    properties = parameters.setdefault('properties', {})
    properties['inline'] = {
        'type': 'boolean',
        'description': 'Show the file inline in the chat message instead of opening the file viewer.',
    }
    properties['page'] = {
        'type': 'integer',
        'minimum': 1,
        'description': 'For PDF, DOCX, and PPTX files, open the preview at this 1-based page or slide number.',
    }
    return spec


@cache
def get_builtin_function_introspection(func: Callable):
    try:
        type_hints = get_type_hints(func)
    except Exception:
        type_hints = {}
    return inspect.signature(func), type_hints


@cache
def build_builtin_tool_spec_json(func: Callable) -> str:
    pydantic_model = convert_function_to_pydantic_model(func, get_builtin_function_introspection(func))
    spec = convert_pydantic_model_to_openai_function_spec(pydantic_model)
    return JSONCodec.dumps(clean_openai_tool_schema(spec))


def get_builtin_tool_spec(func: Callable) -> dict:
    # callers mutate the spec, so parse a fresh copy out of the cached JSON
    return JSONCodec.loads(build_builtin_tool_spec_json(func))


def get_functions_from_tool(tool: object) -> list[Callable]:
    return [
        getattr(tool, func)
        for func in dir(tool)
        if callable(getattr(tool, func))  # checks if the attribute is callable (a method or function).
        and not func.startswith('_')  # filters out internal methods (starting with _) and special (dunder) methods.
        and not inspect.isclass(
            getattr(tool, func)
        )  # ensures that the callable is not a class itself, just a method or function.
    ]


def get_tool_specs(tool_module: object) -> list[dict]:
    function_models = map(convert_function_to_pydantic_model, get_functions_from_tool(tool_module))

    specs = [
        clean_openai_tool_schema(convert_pydantic_model_to_openai_function_spec(function_model))
        for function_model in function_models
    ]

    return specs


# Valid HTTP methods per OpenAPI 3.x – used to skip extension keys (x-*)
# and non-operation path-item fields (summary, description, servers, parameters).
OPENAPI_HTTP_METHODS = {'get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'}


def resolve_schema(schema, components, resolved_schemas=None):
    """
    Recursively resolves a JSON schema using OpenAPI components.
    """
    if not schema:
        return {}

    if resolved_schemas is None:
        resolved_schemas = set()

    if '$ref' in schema:
        ref_path = schema['$ref']
        schema_name = ref_path.split('/')[-1]

        if schema_name in resolved_schemas:
            # Avoid infinite recursion on circular references
            return {}

        ref_parts = ref_path.strip('#/').split('/')
        resolved = components
        for part in ref_parts[1:]:  # Skip the initial 'components'
            resolved = resolved.get(part, {})
        # Per-path visited set so sibling refs to the same schema still resolve
        return resolve_schema(resolved, components, resolved_schemas | {schema_name})

    resolved_schema = copy.deepcopy(schema)

    # Recursively resolve inner schemas
    if 'properties' in resolved_schema:
        for prop, prop_schema in resolved_schema['properties'].items():
            resolved_schema['properties'][prop] = resolve_schema(prop_schema, components, resolved_schemas)

    if 'items' in resolved_schema:
        resolved_schema['items'] = resolve_schema(resolved_schema['items'], components, resolved_schemas)

    # Resolve composition keywords (oneOf, anyOf, allOf) which may contain $ref
    for keyword in ('oneOf', 'anyOf', 'allOf'):
        if keyword in resolved_schema and isinstance(resolved_schema[keyword], list):
            resolved_schema[keyword] = [
                resolve_schema(inner, components, resolved_schemas) for inner in resolved_schema[keyword]
            ]

    return resolved_schema


def convert_openapi_to_tool_payload(openapi_spec):
    """
    Converts an OpenAPI specification into a custom tool payload structure.

    Args:
        openapi_spec (dict): The OpenAPI specification as a Python dict.

    Returns:
        list: A list of tool payloads.
    """
    tool_payload = []

    for methods in openapi_spec.get('paths', {}).values():
        if not isinstance(methods, dict):
            continue

        for method, operation in methods.items():
            if method not in OPENAPI_HTTP_METHODS:
                continue
            if not isinstance(operation, dict):
                continue
            if operation.get('operationId'):
                tool = {
                    'name': operation.get('operationId'),
                    'description': operation.get(
                        'description',
                        operation.get('summary', 'No description available.'),
                    ),
                    'parameters': {'type': 'object', 'properties': {}, 'required': []},
                }

                # Path-level and operation-level parameters, the operation's
                # winning on the same (name, in) pair per the OpenAPI spec.
                parameters = _operation_parameters(methods, operation)

                for param in parameters:
                    param_name = param.get('name')
                    if not param_name or _is_reserved_header(param):
                        continue
                    param_schema = param.get('schema', {})
                    description = param_schema.get('description', '')
                    if not description:
                        description = param.get('description') or ''
                    if param_schema.get('enum') and isinstance(param_schema.get('enum'), list):
                        description += f'. Possible values: {", ".join(str(v) for v in param_schema.get("enum"))}'
                    param_property = {
                        'type': param_schema.get('type') or 'string',
                        'description': description,
                    }

                    # Include items property for array types (required by OpenAI)
                    if param_schema.get('type') == 'array' and 'items' in param_schema:
                        param_property['items'] = param_schema['items']

                    # Filter out None values to prevent schema validation errors
                    param_property = {k: v for k, v in param_property.items() if v is not None}

                    tool['parameters']['properties'][param_name] = param_property
                    if param.get('required'):
                        tool['parameters']['required'].append(param_name)

                # The JSON request body's fields join the parameters; an array
                # body is one property of its own (#191).
                resolved_schema = _json_body_schema(operation, openapi_spec.get('components', {}))
                if resolved_schema.get('properties'):
                    tool['parameters']['properties'].update(resolved_schema['properties'])
                    if 'required' in resolved_schema:
                        tool['parameters']['required'] = list(
                            set(tool['parameters']['required'] + resolved_schema['required'])
                        )
                elif (array_body := _array_body_schema(resolved_schema)) is not None:
                    body_property = _array_body_property(parameters)
                    tool['parameters']['properties'][body_property] = array_body
                    if operation['requestBody'].get('required'):
                        tool['parameters']['required'].append(body_property)

                tool_payload.append(tool)

    return tool_payload


async def set_tool_servers(request: Request):
    try:
        request.app.state.TOOL_SERVERS = await get_tool_servers_data(await Config.get('tool_server.connections', []))
    except Exception as e:
        log.error(f'Error fetching tool server data: {e}')
        request.app.state.TOOL_SERVERS = getattr(request.app.state, 'TOOL_SERVERS', None) or []

    try:
        if request.app.state.redis is not None:
            await request.app.state.redis.set(
                f'{REDIS_KEY_PREFIX}:tool_servers', JSONCodec.dumps(request.app.state.TOOL_SERVERS)
            )
    except Exception as e:
        log.error(f'Error caching tool_servers to Redis: {e}')

    return request.app.state.TOOL_SERVERS


async def get_tool_servers(request: Request):
    try:
        tool_servers = None
        if request.app.state.redis is not None:
            try:
                data = await request.app.state.redis.get(f'{REDIS_KEY_PREFIX}:tool_servers')
                if data is not None:
                    tool_servers = JSONCodec.loads(data)
                    request.app.state.TOOL_SERVERS = tool_servers
            except Exception as e:
                log.error(f'Error fetching tool_servers from Redis: {e}')

        if tool_servers is None:
            tool_servers = await set_tool_servers(request)

        return tool_servers
    except Exception as e:
        log.error(f'Failed to load tool servers, skipping: {e}')
        return getattr(request.app.state, 'TOOL_SERVERS', None) or []


async def get_terminal_cwd(
    base_url: str,
    headers: dict,
    cookies: dict | None = None,
) -> str | None:
    """Fetch the current working directory from a terminal server."""
    try:
        cwd_url = f'{base_url.rstrip("/")}/files/cwd'
        async with aiohttp.ClientSession(
            timeout=aiohttp.ClientTimeout(total=5),
            trust_env=True,
        ) as session:
            async with session.get(
                cwd_url, headers=headers, cookies=cookies or {}, ssl=AIOHTTP_CLIENT_SESSION_SSL
            ) as resp:
                if resp.status == 200:
                    data = await resp.json()
                    return data.get('cwd')
    except Exception as e:
        log.debug('Failed to fetch terminal CWD: %s', e)
    return None


async def get_terminal_system_prompt(
    base_url: str,
    headers: dict,
    cookies: dict | None = None,
) -> str | None:
    """Fetch the system prompt from a terminal server.

    Checks ``/api/config`` for the ``system`` feature flag first;
    only fetches ``/system`` if the flag is present.  Returns *None*
    silently when the server doesn't support the endpoint.
    """
    base = base_url.rstrip('/')
    try:
        async with aiohttp.ClientSession(
            timeout=aiohttp.ClientTimeout(total=3),
            trust_env=True,
        ) as session:
            # 1. Check feature flag
            async with session.get(
                f'{base}/api/config', headers=headers, cookies=cookies or {}, ssl=AIOHTTP_CLIENT_SESSION_SSL
            ) as resp:
                if resp.status != 200:
                    return None
                config = await resp.json()
                if not config.get('features', {}).get('system'):
                    return None

            # 2. Fetch system prompt
            async with session.get(
                f'{base}/system', headers=headers, cookies=cookies or {}, ssl=AIOHTTP_CLIENT_SESSION_SSL
            ) as resp:
                if resp.status == 200:
                    data = await resp.json()
                    return data.get('prompt')
    except Exception as e:
        log.debug('Failed to fetch terminal system prompt: %s', e)
    return None


async def set_terminal_servers(request: Request):
    """Load and cache OpenAPI specs from all TERMINAL_SERVER_CONNECTIONS."""
    connections = await Config.get('terminal_server.connections', []) or []

    # Build server configs compatible with get_tool_servers_data
    # Terminal connections store id/name at top level; translate to info dict
    server_configs = []
    for connection in connections:
        if not connection.get('url'):
            continue

        enabled = connection.get('enabled', True)

        base_url = get_terminal_server_url(connection)

        server_configs.append(
            {
                'url': base_url,
                'key': normalize_bearer_token(connection.get('key', '')),
                'auth_type': connection.get('auth_type', 'bearer'),
                'path': connection.get('path', '/openapi.json'),
                'spec_type': 'url',
                # get_tool_servers_data reads config.enable to filter active servers
                'config': {'enable': enabled},
                'info': {
                    'id': connection.get('id', ''),
                    'name': connection.get('name', ''),
                },
            }
        )

    request.app.state.TERMINAL_SERVERS = await get_tool_servers_data(server_configs)

    # Fetch system prompts concurrently (runs at cache time, not per-request)
    connections_by_id = {c.get('id'): c for c in connections if c.get('id')}

    async def _fetch_system_prompt(server):
        connection = connections_by_id.get(server.get('id'))
        if not connection:
            return
        headers = {}
        if connection.get('auth_type', 'bearer') == 'bearer':
            headers.update(bearer_auth_header(connection.get('key', '')))
        if connection.get('policy_id'):
            headers['X-User-Id'] = 'system'
        prompt = await get_terminal_system_prompt(server['url'], headers)
        if prompt:
            server['system_prompt'] = prompt

    await asyncio.gather(
        *[_fetch_system_prompt(s) for s in request.app.state.TERMINAL_SERVERS],
        return_exceptions=True,
    )

    if request.app.state.redis is not None:
        await request.app.state.redis.set(
            f'{REDIS_KEY_PREFIX}:terminal_servers', JSONCodec.dumps(request.app.state.TERMINAL_SERVERS)
        )

    return request.app.state.TERMINAL_SERVERS


async def get_terminal_servers(request: Request):
    """Return cached terminal server specs, loading if needed."""
    terminal_servers = None
    if request.app.state.redis is not None:
        try:
            data = await request.app.state.redis.get(f'{REDIS_KEY_PREFIX}:terminal_servers')
            if data is not None:
                terminal_servers = JSONCodec.loads(data)
                connections = await Config.get('terminal_server.connections', []) or []
                if terminal_servers or not any(
                    connection.get('url') and connection.get('enabled', True) for connection in connections
                ):
                    request.app.state.TERMINAL_SERVERS = terminal_servers
                else:
                    terminal_servers = None
        except Exception as e:
            log.error(f'Error fetching terminal_servers from Redis: {e}')

    if terminal_servers is None:
        terminal_servers = await set_terminal_servers(request)

    return terminal_servers


def _terminal_tool_function(fn_name: str, srv_data: dict, hdrs: dict, cks: Any) -> Callable:
    """A callable that runs terminal tool fn_name on the terminal server srv_data."""

    async def tool_function(**kwargs):
        params = dict(kwargs)
        if fn_name == 'display_file':
            params.pop('page', None)
        return await execute_tool_server(
            url=srv_data['url'],
            headers=hdrs,
            cookies=cks,
            name=fn_name,
            params=params,
            server_data=srv_data,
        )

    return tool_function


async def get_terminal_tools(
    request: Request,
    terminal_id: str,
    user: UserModel,
    extra_params: dict,
) -> dict[str, dict] | tuple[dict[str, dict], str | None]:
    """Resolve tools for a terminal server identified by terminal_id.

    - Finds the connection in TERMINAL_SERVER_CONNECTIONS
    - Checks access_grants
    - Loads specs from cache
    - Builds callables that route through the terminal proxy
    """
    connections = await Config.get('terminal_server.connections', []) or []
    connection = next(
        (terminal_connection for terminal_connection in connections if terminal_connection.get('id') == terminal_id),
        None,
    )
    if connection is None:
        raise RuntimeError(f"Terminal server '{terminal_id}' not found")
    if not connection.get('enabled', True):
        raise RuntimeError(f"Terminal server '{terminal_id}' is disabled")

    user_group_ids = {group.id for group in await Groups.get_groups_by_member_id(user.id)}
    if not await has_connection_access(user, connection, user_group_ids):
        raise RuntimeError(f'Access denied to terminal {terminal_id}')

    # Find the cached spec data for this terminal
    terminal_servers = await get_terminal_servers(request)
    server_data = next((server for server in terminal_servers if server.get('id') == terminal_id), None)
    if server_data is None:
        raise RuntimeError(f"Terminal server '{terminal_id}' is unavailable")

    specs = server_data.get('specs', [])
    if not specs:
        raise RuntimeError(f"Terminal server '{terminal_id}' has no available tools")

    # Build auth headers
    auth_type = connection.get('auth_type', 'bearer')
    cookies = {}
    headers = {'Content-Type': 'application/json', 'X-User-Id': user.id}

    if auth_type == 'bearer':
        headers.update(bearer_auth_header(connection.get('key', '')))
    elif auth_type == 'session':
        cookies = request.cookies
        headers.update(bearer_auth_header(request.state.token.credentials))
    elif auth_type == 'system_oauth':
        cookies = request.cookies
        oauth_token = extra_params.get('__oauth_token__', None)
        if oauth_token:
            headers.update(bearer_auth_header(oauth_token.get('access_token', '')))
    # auth_type == "none": no Authorization header

    # Use chat_id as the per-session key for cwd tracking
    metadata = extra_params.get('__metadata__', {})
    terminal_context = 'automation' if metadata.get('automation_id') else 'chat'
    if not terminal_context_available(connection, terminal_context):
        raise RuntimeError(f"Terminal server '{terminal_id}' is not available for {terminal_context}")

    session_id = metadata.get('chat_id')
    if session_id:
        headers['X-Session-Id'] = session_id

    context_id = terminal_context_id(connection, metadata, terminal_context)
    config = terminal_context_config(connection, terminal_context)
    if isinstance(config, dict) and config.get('context_id') in {'chat_id', 'automation_id'} and not context_id:
        raise RuntimeError(f"Terminal server '{terminal_id}' requires a saved {terminal_context} context")
    if context_id:
        headers[TERMINAL_CONTEXT_HEADER] = context_id

    # Fetch live with the user's credentials so prompt changes apply without a restart
    terminal_cwd, system_prompt = await asyncio.gather(
        get_terminal_cwd(server_data['url'], headers, cookies),
        get_terminal_system_prompt(server_data['url'], headers, cookies),
    )
    if not system_prompt:
        system_prompt = server_data.get('system_prompt')

    tools_dict = {}
    for spec in specs:
        function_name = spec['name']
        tool_spec = clean_openai_tool_schema(add_terminal_display_file_inline_param(spec))

        if function_name == 'run_command' and terminal_cwd:
            tool_spec['description'] = (
                tool_spec.get('description', '') + f'\n\nThe current working directory is: {terminal_cwd}'
            )

        callable = await get_async_tool_function_and_apply_extra_params(
            _terminal_tool_function(function_name, server_data, headers, cookies), {}
        )

        tools_dict[function_name] = {
            'tool_id': f'terminal:{terminal_id}',
            'callable': callable,
            'spec': tool_spec,
            'type': 'terminal',
        }

    return tools_dict, system_prompt


async def get_tool_server_data(url: str, headers: dict | None) -> dict[str, Any]:
    _headers = {
        'Accept': 'application/json',
        'Content-Type': 'application/json',
    }

    if headers:
        _headers.update(headers)

    error = None
    try:
        timeout = aiohttp.ClientTimeout(total=AIOHTTP_CLIENT_TIMEOUT_TOOL_SERVER_DATA)
        async with aiohttp.ClientSession(timeout=timeout, trust_env=True) as session:
            async with session.get(url, headers=_headers, ssl=AIOHTTP_CLIENT_SESSION_TOOL_SERVER_SSL) as response:
                if response.status != 200:
                    error_body = await response.json()
                    raise Exception(error_body)

                text_content = await response.text()

                # Check if URL ends with .yaml or .yml to determine format
                if url.lower().endswith(('.yaml', '.yml')):
                    res = yaml.safe_load(text_content)
                else:
                    try:
                        res = JSONCodec.loads(text_content)
                    except JSONCodec.JSONDecodeError:
                        # Fall back to YAML for non-.yml URLs that aren't valid JSON
                        res = yaml.safe_load(text_content)

    except (aiohttp.ClientConnectionError, TimeoutError) as err:
        error = str(err) or type(err).__name__
        log.error(f'Could not fetch tool server spec from {url}: {error}')
        # Chained, so a caller can still say why (a refused connection, a timeout).
        raise Exception(error) from err
    except Exception as err:
        log.exception(f'Could not fetch tool server spec from {url}')
        if isinstance(err, dict) and 'detail' in err:
            error = err['detail']
        else:
            error = str(err)
        raise Exception(error)

    log.debug('Fetched data: %s', res)
    return res


async def get_tool_servers_data(servers: list[dict[str, Any]]) -> list[dict[str, Any]]:
    # Prepare list of enabled servers along with their original index

    tasks = []
    server_entries = []
    for idx, server in enumerate(servers):
        if server.get('config', {}).get('enable') and server.get('type', 'openapi') == 'openapi':
            info = server.get('info', {})

            auth_type = server.get('auth_type', 'bearer')
            token = None

            if auth_type == 'bearer':
                token = server.get('key', '')
            elif auth_type == 'none':
                # No authentication
                pass

            id = info.get('id')
            if not id:
                id = str(idx)

            server_url = server.get('url')
            spec_type = server.get('spec_type', 'url')

            # Create async tasks to fetch data
            task = None
            if spec_type == 'url':
                # Path (to OpenAPI spec URL) can be either a full URL or a path to append to the base URL
                openapi_path = server.get('path', 'openapi.json')
                spec_url = get_tool_server_url(server_url, openapi_path)
                # Fetch from URL
                task = get_tool_server_data(
                    spec_url,
                    {'Authorization': f'Bearer {token}'} if token else None,
                )
            elif spec_type == 'json' and server.get('spec', ''):
                # Use provided JSON spec
                spec_json = None
                try:
                    spec_json = JSONCodec.loads(server.get('spec', ''))
                except Exception as e:
                    log.error(f'Error parsing JSON spec for tool server {id}: {e}')

                if spec_json:
                    task = asyncio.sleep(
                        0,
                        result=spec_json,
                    )

            if task:
                tasks.append(task)
                server_entries.append((id, idx, server, server_url, info, token))

    # Execute tasks concurrently
    responses = await asyncio.gather(*tasks, return_exceptions=True)

    # Build final results with index and server metadata
    results = []
    for (id, idx, server, url, info, _), response in zip(server_entries, responses, strict=True):
        if isinstance(response, Exception):
            log.error(f'Failed to connect to {url} OpenAPI tool server')
            continue

        # Guard against invalid or non-OpenAPI specs (e.g., MCP-style configs)
        if not isinstance(response, dict) or 'paths' not in response:
            log.warning(f"Invalid OpenAPI spec from {url}: missing 'paths'")
            continue

        response = {
            'openapi': response,
            'info': response.get('info', {}),
            'specs': [
                add_terminal_display_file_inline_param(spec) for spec in convert_openapi_to_tool_payload(response)
            ],
        }

        openapi_data = response.get('openapi', {})
        if info and isinstance(openapi_data, dict):
            openapi_data['info'] = openapi_data.get('info', {})

            # A name left empty keeps the spec's own title (#618).
            if str(info.get('name') or '').strip():
                openapi_data['info']['title'] = info['name']

            if 'description' in info:
                openapi_data['info']['description'] = info.get('description', '')

        results.append(
            {
                'id': str(id),
                'idx': idx,
                'url': (server.get('url') or '').rstrip('/'),
                'openapi': openapi_data,
                'info': response.get('info'),
                'specs': response.get('specs'),
            }
        )

    return results


def _find_openapi_operation(paths: dict, name: str):
    """The (route path, path item, method, operation) whose operationId is name, or None."""
    for route_path, methods in paths.items():
        if not isinstance(methods, dict):
            continue
        for http_method, operation in methods.items():
            if http_method not in OPENAPI_HTTP_METHODS:
                continue
            if isinstance(operation, dict) and operation.get('operationId') == name:
                return route_path, methods, http_method.lower(), operation
    return None


def _operation_parameters(methods: dict, operation: dict) -> list[dict]:
    """Path-level and operation-level parameters, the operation's winning on the same (name, in)."""
    merged_params = {}
    for params in (methods.get('parameters', []), operation.get('parameters', [])):
        if not isinstance(params, list):
            continue
        for param in params:
            if isinstance(param, dict) and param.get('name'):
                merged_params[(param['name'], param.get('in', ''))] = param
    return list(merged_params.values())


# Header parameters never taken from the model's arguments, nor offered to it
# (#190), lowercased. OpenAPI says Accept, Content-Type and Authorization "SHALL
# be ignored"; the rest frame the request or are headers this app sends itself
# (identity, session, terminal context), which a call may simply not carry, so
# "the connection's own value wins" alone would not keep them out.
_RESERVED_HEADER_PARAMETERS = frozenset(
    name.lower()
    for name in (
        'Accept',
        'Content-Type',
        'Authorization',
        'Host',
        'Content-Length',
        'Transfer-Encoding',
        'Connection',
        'Cookie',
        'X-User-Id',
        'X-Session-Id',
        TERMINAL_CONTEXT_HEADER,
        FORWARD_USER_INFO_HEADER_USER_NAME,
        FORWARD_USER_INFO_HEADER_USER_ID,
        FORWARD_USER_INFO_HEADER_USER_EMAIL,
        FORWARD_USER_INFO_HEADER_USER_ROLE,
        FORWARD_USER_INFO_HEADER_JWT,
        FORWARD_SESSION_INFO_HEADER_CHAT_ID,
        FORWARD_SESSION_INFO_HEADER_MESSAGE_ID,
    )
)


def _is_reserved_header(param: dict) -> bool:
    return param.get('in') == 'header' and str(param.get('name', '')).lower() in _RESERVED_HEADER_PARAMETERS


class _RoutedParams(NamedTuple):
    path: dict
    query: dict
    header: dict[str, str]
    cookie: dict[str, str]


def _parameter_text(value: Any) -> str:
    """A header or cookie value as text, in OpenAPI's default "simple" style.

    An array joins its values with commas, skipping nulls; an object joins its
    keys and values the same way (`{'a': 1, 'b': 2}` is `a,1,b,2`).
    """
    if isinstance(value, dict):
        value = [part for key, item in value.items() if item is not None for part in (key, item)]
    if isinstance(value, list | tuple):
        return ','.join(_parameter_text(item) for item in value if item is not None)
    if isinstance(value, bool):
        return 'true' if value else 'false'
    return str(value)


def _route_params(parameters: list[dict], params: dict) -> _RoutedParams:
    """The call's arguments that fill the route's path, query, header and cookie parameters."""
    routed = _RoutedParams({}, {}, {}, {})
    for param in parameters:
        param_name = param['name']
        if param_name not in params:
            continue
        param_in = param.get('in')
        value = params[param_name]
        if param_in == 'path':
            routed.path[param_name] = value
            continue
        # Skip empty values for optional params (LLMs sometimes
        # pass "" instead of omitting optional parameters).
        if value is None or (value == '' and not param.get('required')):
            continue
        if param_in == 'query':
            routed.query[param_name] = value
        elif param_in == 'header' and not _is_reserved_header(param):
            routed.header[param_name] = _parameter_text(value)
        elif param_in == 'cookie':
            routed.cookie[param_name] = _parameter_text(value)
    return routed


def _with_parameters(own: dict[str, str], parameters: dict[str, str], *, fold_case: bool) -> dict[str, str]:
    """The connection's headers or cookies plus the call's, the connection's own winning a clash (#190)."""
    taken = {name.lower() if fold_case else name for name in own}
    merged = dict(own)
    for name, value in parameters.items():
        if (name.lower() if fold_case else name) not in taken:
            merged[name] = value
    return merged


def _operation_url(url: str, route_path: str, path_params: dict, query_params: dict) -> str:
    final_url = f'{url.rstrip("/")}{route_path}'
    for key, value in path_params.items():
        final_url = final_url.replace(f'{{{key}}}', quote(str(value), safe=''))
    if query_params:
        # A list goes as one key per value (OpenAPI's default form style, exploded).
        final_url = f'{final_url}?{urlencode(query_params, doseq=True)}'
    return final_url


async def _tool_server_response_data(response):
    """The reply as JSON, else as text (text/* or untyped), else as a data URL of its bytes."""
    try:
        return await response.json()
    except Exception:
        content_type = response.headers.get('Content-Type', '').split(';')[0].strip()
        if content_type.startswith('text/') or not content_type:
            return await response.text()
        raw = await response.read()
        b64 = base64.b64encode(raw).decode()
        return f'data:{content_type};base64,{b64}'


def _json_body_schema(operation: dict, components: dict) -> dict:
    """An operation's JSON request body schema, its $refs resolved; empty if it has none."""
    schema = operation.get('requestBody')
    for key in ('content', 'application/json', 'schema'):
        schema = schema.get(key) if isinstance(schema, dict) else None
    if not isinstance(schema, dict) or not schema:
        return {}
    return resolve_schema(schema, components or {})


def _body_field_names(operation: dict, components: dict) -> set[str]:
    """The property names of an operation's JSON request body, its $refs resolved; empty if it has none."""
    properties = _json_body_schema(operation, components).get('properties')
    return set(properties) if isinstance(properties, dict) else set()


def _array_body_schema(schema: dict) -> dict | None:
    """The array a request body schema describes, as the tool offers it; None if it is not one (#191).

    An optional array counts too: an `anyOf` or `oneOf` of one array and null,
    as FastAPI writes `list[str] | None`, or a type list such as
    `['array', 'null']`. The argument can simply be left out, so the array is
    offered as a plain array. A schema with properties is read as an object, as
    before. OpenAI refuses an array schema without `items`, so a missing one is
    `{}` (any item).
    """
    if schema.get('properties'):
        return None
    kind = schema.get('type')
    if kind == 'array' or (isinstance(kind, list) and 'array' in kind and set(kind) <= {'array', 'null'}):
        array = {**schema, 'type': 'array'}
    else:
        array = None
        for keyword in ('anyOf', 'oneOf'):
            branches = schema.get(keyword)
            if not isinstance(branches, list):
                continue
            rest = [branch for branch in branches if not (isinstance(branch, dict) and branch.get('type') == 'null')]
            if len(rest) == 1 and isinstance(rest[0], dict) and rest[0].get('type') == 'array':
                outer = {key: value for key, value in schema.items() if key not in ('anyOf', 'oneOf')}
                array = {**outer, **rest[0]}
        if array is None:
            return None
    return array if 'items' in array else {**array, 'items': {}}


def _array_body_property(parameters: list[dict]) -> str:
    """The tool argument an array request body is offered as (#191).

    A tool's parameters must be an object, so the array is one property of it,
    `body`, beside the operation's parameters; `request_body` (and so on) if a
    parameter already has that name. The tool spec and the call both name it
    from the operation's parameters, so they agree.
    """
    taken = {param.get('name') for param in parameters}
    name = 'body'
    while name in taken:
        name = f'request_{name}'
    return name


async def execute_tool_server(
    url: str,
    headers: dict[str, str],
    cookies: dict[str, str],
    name: str,
    params: dict[str, Any],
    server_data: dict[str, Any],
) -> tuple[dict[str, Any], dict[str, Any | None]]:
    error = None
    try:
        openapi = server_data.get('openapi', {})
        matching_operation = _find_openapi_operation(openapi.get('paths', {}), name)
        if not matching_operation:
            raise Exception(f'No matching route found for operationId: {name}')
        route_path, methods, http_method, operation = matching_operation

        parameters = _operation_parameters(methods, operation)
        routed = _route_params(parameters, params)
        final_url = _operation_url(url, route_path, routed.path, routed.query)
        # Header names are case-insensitive; cookie names are not.
        headers = _with_parameters(headers, routed.header, fold_case=True)
        cookies = _with_parameters(cookies, routed.cookie, fold_case=False)

        # The JSON body: an object of the body's fields, or an array body's list (None: send none).
        body_params: dict | list | None = {}
        components = openapi.get('components', {})
        if _array_body_schema(_json_body_schema(operation, components)) is not None:
            # The array itself is the body, from its one argument (#191); omitted, no body.
            body_property = _array_body_property(parameters)
            body_params = params[body_property] if body_property in params else None
        elif operation.get('requestBody', {}).get('content'):
            # The tool's arguments flatten the body's fields together with the operation's
            # parameters. A parameter goes in the path, query, header or cookie and not in
            # the body too, unless the body schema has a field of that name: then it goes
            # in both (#189), as for PUT /users/{id} whose body also requires id.
            body_fields = _body_field_names(operation, components)
            parameter_names = {param['name'] for param in parameters} - body_fields
            body_params = {key: value for key, value in params.items() if key not in parameter_names}

        # Methods that may carry a body send one, empty when the operation takes none;
        # an array body whose argument was left out sends none.
        body = (
            {'json': body_params}
            if body_params is not None and http_method in ['post', 'put', 'patch', 'delete']
            else {}
        )

        async with aiohttp.ClientSession(
            trust_env=True, timeout=aiohttp.ClientTimeout(total=AIOHTTP_CLIENT_TIMEOUT_TOOL_SERVER)
        ) as session:
            request_method = getattr(session, http_method)
            async with request_method(
                final_url,
                **body,
                headers=headers,
                cookies=cookies,
                ssl=AIOHTTP_CLIENT_SESSION_TOOL_SERVER_SSL,
                allow_redirects=AIOHTTP_CLIENT_ALLOW_REDIRECTS,
            ) as response:
                if response.status >= 400:
                    text = await response.text()
                    raise Exception(f'HTTP error {response.status}: {text}')

                response_data = await _tool_server_response_data(response)
                response_headers = response.headers
                return (response_data, response_headers)

    except Exception as err:
        error = str(err)
        log.warning(f'API Request Error: {error}')
        return ({'error': error}, None)


def get_tool_server_url(url: str | None, path: str) -> str:
    """
    Build the full URL for a tool server, given a base url and a path.
    """
    if '://' in path:
        # If it contains "://", it's a full URL
        return path
    if url:
        url = url.rstrip('/')
    if not path.startswith('/'):
        # Ensure the path starts with a slash
        path = f'/{path}'
    return f'{url}{path}'
