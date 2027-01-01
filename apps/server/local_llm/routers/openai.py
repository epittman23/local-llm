from __future__ import annotations

import asyncio
import hashlib
import logging
import re
from urllib.parse import quote, urljoin, urlparse

import aiofiles
import aiohttp
from aiocache import cached
from azure.identity import DefaultAzureCredential, get_bearer_token_provider
from fastapi import APIRouter, Depends, HTTPException, Request, status
from fastapi.responses import (
    FileResponse,
    JSONResponse,
    PlainTextResponse,
    StreamingResponse,
)
from pydantic import BaseModel, ConfigDict

from local_llm.config import (
    CACHE_DIR,
)
from local_llm.constants import ERROR_MESSAGES
from local_llm.env import (
    AIOHTTP_CLIENT_SESSION_SSL,
    AIOHTTP_CLIENT_TIMEOUT_MODEL_LIST,
    BYPASS_MODEL_ACCESS_CONTROL,
    ENABLE_FORWARD_USER_INFO_HEADERS,
    ENABLE_OPENAI_API_PASSTHROUGH,
    FORWARD_SESSION_INFO_HEADER_CHAT_ID,
    MODELS_CACHE_TTL,
    REDIS_KEY_PREFIX,
)
from local_llm.events import EVENTS, publish_event, publish_model_provider_request_failed
from local_llm.models.access_grants import AccessGrants
from local_llm.models.config import Config
from local_llm.models.groups import Groups
from local_llm.models.models import Models
from local_llm.models.users import UserModel
from local_llm.utils.access_control import check_model_access, has_permission
from local_llm.utils.anthropic import ANTHROPIC_VERSION, get_anthropic_models, is_anthropic_url
from local_llm.utils.auth import get_admin_user, get_verified_user
from local_llm.utils.client_disconnect import ClientDisconnected, unless_client_leaves, watched_request
from local_llm.utils.context_compaction import model_takes_images
from local_llm.utils.headers import get_custom_headers, include_user_info_headers
from local_llm.utils.json_codec import JSONCodec
from local_llm.utils.misc import convert_logit_bias_input_to_json, has_images, url_host_matches, without_images
from local_llm.utils.model_ids import strip_provider_model_prefix
from local_llm.utils.payload import (
    apply_model_params_to_body_openai,
    apply_system_prompt_to_body,
)
from local_llm.utils.session_pool import (
    cleanup_response,
    get_client_timeout,
    get_session,
    stream_wrapper,
)
from local_llm.utils.upstream_trace import failure_in, is_tracing, note_failure, note_request, watched_stream

log = logging.getLogger(__name__)


##########################################
#
# Utility functions
# Let the responses returned through this gate be worth
# the question that summoned them.
#
##########################################

# Headers that become stale after aiohttp auto-decompresses the upstream
# response body.  Forwarding them verbatim causes desktop / programmatic
# clients to attempt decompression of an already-decoded payload, resulting
# in ZlibError.  See https://github.com/aio-libs/aiohttp/issues/4462.
_STRIP_PROXY_HEADERS = frozenset({'Content-Encoding', 'Content-Length', 'Transfer-Encoding'})
_MODEL_LIST_TIMEOUT = aiohttp.ClientTimeout(total=AIOHTTP_CLIENT_TIMEOUT_MODEL_LIST)
_UNSUPPORTED_OPENAI_MODEL_KEYWORDS = ('babbage', 'dall-e', 'davinci', 'embedding', 'tts', 'whisper')
BASE_MODELS_CACHE_KEY = f'{REDIS_KEY_PREFIX}:models:base'


def _upstream_error_status(r) -> int:
    """The status for an error raised while talking to an upstream provider.

    The upstream's own error status when it sent one; 502 when it answered
    with a success status but the answer couldn't be used (an error must
    never go out as a 200); 500 when there was no answer at all.
    """
    if r is None:
        return 500
    return r.status if r.status >= 400 else 502


def _clean_proxy_headers(raw_headers) -> dict:
    """Return a copy of *raw_headers* with stale encoding headers removed."""
    return {k: v for k, v in raw_headers.items() if k not in _STRIP_PROXY_HEADERS}


async def send_get_request(
    request: Request = None,
    url=None,
    key=None,
    user: UserModel = None,
    config=None,
):
    try:
        async with aiohttp.ClientSession(timeout=_MODEL_LIST_TIMEOUT, trust_env=True) as session:
            if request and config:
                headers, cookies = await get_headers_and_cookies(request, url, key, config, user=user)
            else:
                headers = {
                    **({'Authorization': f'Bearer {key}'} if key else {}),
                }
                cookies = None

                if ENABLE_FORWARD_USER_INFO_HEADERS and user:
                    headers = include_user_info_headers(headers, user)

            async with session.get(
                url,
                headers=headers,
                cookies=cookies,
                ssl=AIOHTTP_CLIENT_SESSION_SSL,
            ) as response:
                return await response.json(loads=JSONCodec.loads)
    except Exception as e:
        # Handle connection error here
        log.error(f'Connection error: {e}')
        return None


async def get_models_request(
    request: Request = None,
    url=None,
    key=None,
    user: UserModel = None,
    config=None,
):
    if is_anthropic_url(url):
        return await get_anthropic_models(url, key, user=user)
    return await send_get_request(request, f'{url}/models', key, user=user, config=config)


def openai_reasoning_model_handler(payload):
    """
    Handle reasoning model specific parameters
    """
    if 'max_tokens' in payload:
        # Convert "max_tokens" to "max_completion_tokens" for all reasoning models
        payload['max_completion_tokens'] = payload['max_tokens']
        del payload['max_tokens']

    # Handle system role conversion based on model type
    if payload['messages'][0]['role'] == 'system':
        model_lower = payload['model'].lower()
        # Legacy models use "user" role instead of "system"
        if model_lower.startswith('o1-mini') or model_lower.startswith('o1-preview'):
            payload['messages'][0]['role'] = 'user'
        else:
            payload['messages'][0]['role'] = 'developer'

    return payload


async def get_headers_and_cookies(
    request: Request,
    url,
    key=None,
    config=None,
    metadata: dict | None = None,
    user: UserModel = None,
):
    cookies = {}
    headers = {
        'Content-Type': 'application/json',
    }

    if ENABLE_FORWARD_USER_INFO_HEADERS and user:
        headers = include_user_info_headers(headers, user)
        if metadata and metadata.get('chat_id'):
            headers[FORWARD_SESSION_INFO_HEADER_CHAT_ID] = metadata.get('chat_id')

    token = None
    auth_type = config.get('auth_type')

    if auth_type == 'bearer' or auth_type is None:
        # Default to bearer if not specified
        token = f'{key}'
    elif auth_type == 'none':
        token = None
    elif auth_type == 'session':
        cookies = request.cookies
        token = request.state.token.credentials
    elif auth_type == 'system_oauth':
        cookies = request.cookies

        oauth_token = None
        try:
            if request.cookies.get('oauth_session_id', None):
                oauth_token = await request.app.state.oauth_manager.get_oauth_token(
                    user.id,
                    request.cookies.get('oauth_session_id', None),
                )
        except Exception as e:
            log.error(f'Error getting OAuth token: {e}')

        if oauth_token:
            token = f'{oauth_token.get("access_token", "")}'

    elif auth_type in ('azure_ad', 'microsoft_entra_id'):
        token = get_microsoft_entra_id_access_token()

    if token:
        headers['Authorization'] = f'Bearer {token}'

    if config.get('headers') and isinstance(config.get('headers'), dict):
        custom_headers = await get_custom_headers(config.get('headers'), user, metadata, request=request)
        headers.update(custom_headers)

    return headers, cookies


def get_microsoft_entra_id_access_token():
    """
    Get Microsoft Entra ID access token using DefaultAzureCredential for Azure OpenAI.
    Returns the token string or None if authentication fails.
    """
    try:
        token_provider = get_bearer_token_provider(
            DefaultAzureCredential(), 'https://cognitiveservices.azure.com/.default'
        )
        return token_provider()
    except Exception as e:
        log.error(f'Error getting Microsoft Entra ID access token: {e}')
        return None


##########################################
#
# API routes
#
##########################################

router = APIRouter()

LLAMACPP_LOADED_STATES = {'loaded', 'sleeping'}
LLAMACPP_UNLOADED_STATES = {'loading', 'unloaded'}
MODEL_MANAGEMENT_ENDPOINTS = {
    'llama.cpp': {
        'list': '/models',
        'download': '/models',
        'delete': '/models',
        'load': '/models/load',
        'unload': '/models/unload',
        'sse': '/models/sse',
    },
    'lmstudio': {
        'list': '/api/v1/models',
        'download': '/api/v1/models/download',
        'download_status': '/api/v1/models/download/status/{job_id}',
        'load': '/api/v1/models/load',
        'unload': '/api/v1/models/unload',
    },
}


def get_model_management_root_url(url: str, provider: str) -> str:
    root_url = url.rstrip('/')
    if provider in ('llama.cpp', 'lmstudio'):
        for suffix in ('/api/v1', '/api/v0', '/v1'):
            if root_url.endswith(suffix):
                return root_url.removesuffix(suffix)

    return root_url


def get_provider_model_loaded_state(model: dict, provider: str, manual_model_ids: bool = False) -> bool | None:
    if provider == 'lmstudio':
        if model.get('loaded_instances'):
            return True

        state = model.get('state')
        if state == 'loaded':
            return True
        if state == 'not-loaded':
            return False

        return None

    if provider != 'llama.cpp':
        return None

    status = model.get('status')
    if isinstance(status, dict):
        value = status.get('value')
        if value in LLAMACPP_LOADED_STATES:
            return True
        if value in LLAMACPP_UNLOADED_STATES:
            return False

    if not manual_model_ids and 'status' not in model:
        return True

    return None


OPENAI_CONFIG_KEYS = {
    'ENABLE_OPENAI_API': 'openai.enable',
    'OPENAI_API_BASE_URLS': 'openai.api_base_urls',
    'OPENAI_API_KEYS': 'openai.api_keys',
    'OPENAI_API_CONFIGS': 'openai.api_configs',
}


async def get_openai_config() -> dict:
    values = await Config.get_many(*OPENAI_CONFIG_KEYS.values())
    return {field: values[storage_key] for field, storage_key in OPENAI_CONFIG_KEYS.items() if storage_key in values}


async def get_openai_runtime_config() -> tuple[bool, list[str], list[str], dict]:
    values = await Config.get_many('openai.enable', 'openai.api_base_urls', 'openai.api_keys', 'openai.api_configs')
    return (
        values.get('openai.enable'),
        values.get('openai.api_base_urls') or [],
        values.get('openai.api_keys') or [],
        values.get('openai.api_configs') or {},
    )


async def normalize_openai_api_keys(api_base_urls: list[str], api_keys: list[str]) -> list[str]:
    if len(api_keys) > len(api_base_urls):
        api_keys = api_keys[: len(api_base_urls)]
    elif len(api_keys) < len(api_base_urls):
        api_keys = [*api_keys, *([''] * (len(api_base_urls) - len(api_keys)))]

    await Config.upsert({'openai.api_keys': api_keys})
    return api_keys


def resolve_api_config(api_configs: dict | None, idx: int, url: str) -> dict:
    """Look up the API config for a connection by numeric index, falling back to URL key (legacy).

    Every caller calls `.get(...)` on the result, so anything that is not an
    object reads as empty (#632): the whole setting stored as null (Config.get
    returns a stored null, not its default), or an entry stored as null or as
    another value by an API save or a config import. A null index entry falls
    back to a legacy URL entry, as the frontend's `normalizeConfigs` does.
    """
    if not isinstance(api_configs, dict):
        return {}
    for key in (str(idx), url):
        api_config = api_configs.get(key)
        if isinstance(api_config, dict):
            return api_config
    return {}


async def get_openai_connection(idx: int) -> tuple[str, str, dict]:
    _, api_base_urls, api_keys, api_configs = await get_openai_runtime_config()
    url = api_base_urls[idx]
    key = api_keys[idx]
    api_config = resolve_api_config(api_configs, idx, url)
    return url, key, api_config


async def clear_openai_model_cache(request: Request):
    await get_all_models.cache.clear()
    redis = getattr(request.app.state, 'redis', None)
    if redis is not None:
        await redis.delete(BASE_MODELS_CACHE_KEY)
    request.app.state.BASE_MODELS = []
    request.app.state.OPENAI_MODELS = {}
    models = getattr(request.app.state, 'MODELS', None)
    if hasattr(models, 'clear'):
        models.clear()
    else:
        request.app.state.MODELS = {}


async def get_model_management_connection(url_idx: int) -> tuple[str, str, dict, str]:
    if not await Config.get('openai.enable'):
        raise HTTPException(status_code=503, detail='OpenAI API is disabled')

    try:
        url, key, api_config = await get_openai_connection(url_idx)
    except IndexError:
        raise HTTPException(status_code=404, detail='Connection not found')

    provider = api_config.get('provider', '')
    if provider not in MODEL_MANAGEMENT_ENDPOINTS:
        raise HTTPException(
            status_code=400,
            detail=f'Provider "{provider or "default"}" does not support model management',
        )

    return get_model_management_root_url(url, provider), key, api_config, provider


def get_model_management_path(provider: str, operation: str, path_params: dict | None = None) -> str:
    try:
        path = MODEL_MANAGEMENT_ENDPOINTS[provider][operation]
    except KeyError:
        raise HTTPException(status_code=400, detail=f'Provider "{provider}" does not support {operation}')

    return path.format(**(path_params or {}))


def get_model_management_payload(provider: str, operation: str, payload: dict | None) -> dict | None:
    if provider == 'lmstudio' and operation == 'unload' and payload:
        return {'instance_id': payload.get('instance_id') or payload.get('model')}

    return payload


async def send_model_management_request(
    request: Request,
    url_idx: int,
    operation: str,
    method: str = 'GET',
    payload: dict | None = None,
    query: dict | None = None,
    path_params: dict | None = None,
    stream: bool = False,
    user: UserModel | None = None,
):
    root_url, key, api_config, provider = await get_model_management_connection(url_idx)
    path = get_model_management_path(provider, operation, path_params=path_params)
    payload = get_model_management_payload(provider, operation, payload)
    headers, cookies = await get_headers_and_cookies(request, root_url, key, api_config, user=user)

    response = None
    streaming = False
    try:
        session = await get_session()
        response = await session.request(
            method,
            f'{root_url}{path}',
            json=payload,
            params=query,
            headers=headers,
            cookies=cookies,
            ssl=AIOHTTP_CLIENT_SESSION_SSL,
            timeout=get_client_timeout(stream=stream),
        )

        if not response.ok:
            try:
                error = await response.json(loads=JSONCodec.loads)
            except Exception:
                error = await response.text()
            raise HTTPException(status_code=response.status, detail=error)

        if stream:
            streaming = True
            return StreamingResponse(
                stream_wrapper(response, passthrough=True),
                status_code=response.status,
                headers=_clean_proxy_headers(response.headers),
            )

        try:
            return await response.json(loads=JSONCodec.loads)
        except Exception:
            return {'success': True}
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=response.status if response else 500, detail=str(e))
    finally:
        if not streaming:
            await cleanup_response(response)


async def get_anthropic_request_target(request: Request, form_data: dict, user: UserModel):
    """Resolve the upstream connection, payload and auth headers for a native Anthropic request."""
    requested_model = form_data.get('model')
    if not requested_model:
        raise HTTPException(status_code=400, detail='model is required')

    payload = {**form_data}
    model_id = requested_model
    model_info = await Models.get_model_by_id(model_id)
    await check_model_access(user, model_info, BYPASS_MODEL_ACCESS_CONTROL)

    if model_info and model_info.base_model_id:
        model_id = model_info.base_model_id
        payload['model'] = model_id

    models = request.app.state.OPENAI_MODELS
    if not models or model_id not in models:
        await get_all_models(request, user=user)
        models = request.app.state.OPENAI_MODELS

    model = models.get(model_id)
    if not model or 'urlIdx' not in model:
        raise HTTPException(status_code=404, detail=ERROR_MESSAGES.MODEL_NOT_FOUND())

    url, key, api_config = await get_openai_connection(model['urlIdx'])
    prefix_id = api_config.get('prefix_id')
    payload['model'] = strip_provider_model_prefix(payload['model'], prefix_id)

    headers, cookies = await get_headers_and_cookies(request, url, key, api_config, user=user)

    # Anthropic's native endpoints reject bearer auth, the key belongs in x-api-key.
    if is_anthropic_url(url):
        headers.setdefault('anthropic-version', ANTHROPIC_VERSION)
        if api_config.get('auth_type') in (None, 'bearer'):
            headers.pop('Authorization', None)
            headers.setdefault('x-api-key', key)

    return requested_model, payload, url, key, headers, cookies


async def count_anthropic_tokens(request: Request, form_data: dict, user: UserModel) -> int:
    """Forward an Anthropic token-count request through an OpenAI-compatible connection."""
    requested_model, payload, url, key, headers, cookies = await get_anthropic_request_target(request, form_data, user)
    request_url = f'{url.rstrip("/")}/messages/count_tokens'
    response = None

    try:
        session = await get_session()
        response = await session.request(
            method='POST',
            url=request_url,
            data=JSONCodec.dumps(payload),
            headers=headers,
            cookies=cookies,
            ssl=AIOHTTP_CLIENT_SESSION_SSL,
            timeout=get_client_timeout(),
        )

        try:
            response_data = await response.json(loads=JSONCodec.loads)
        except Exception:
            response_data = await response.text()

        if response.status >= 400:
            await publish_model_provider_request_failed(
                request,
                actor=user,
                provider='openai-compatible',
                base_url=url,
                api_key=key,
                status=response.status,
                requested_model=requested_model,
                upstream_error=response_data,
            )
            raise HTTPException(status_code=response.status, detail=response_data)

        input_tokens = response_data.get('input_tokens') if isinstance(response_data, dict) else None
        if isinstance(input_tokens, bool) or not isinstance(input_tokens, int) or input_tokens < 0:
            raise HTTPException(status_code=502, detail='Invalid token-count response from upstream provider')

        return input_tokens
    except HTTPException:
        raise
    except Exception:
        log.exception('Failed to count Anthropic tokens for model %s', requested_model)
        raise HTTPException(status_code=502, detail=ERROR_MESSAGES.SERVER_CONNECTION_ERROR)
    finally:
        await cleanup_response(response)


@router.get('/config')
async def get_config(request: Request, user=Depends(get_admin_user)):
    return await get_openai_config()


class OpenAIConfigForm(BaseModel):
    ENABLE_OPENAI_API: bool | None = None
    OPENAI_API_BASE_URLS: list[str]
    OPENAI_API_KEYS: list[str]
    OPENAI_API_CONFIGS: dict


@router.post('/config/update')
async def update_config(request: Request, form_data: OpenAIConfigForm, user=Depends(get_admin_user)):
    api_keys = form_data.OPENAI_API_KEYS

    if len(api_keys) > len(form_data.OPENAI_API_BASE_URLS):
        api_keys = api_keys[: len(form_data.OPENAI_API_BASE_URLS)]
    elif len(api_keys) < len(form_data.OPENAI_API_BASE_URLS):
        api_keys = [*api_keys, *([''] * (len(form_data.OPENAI_API_BASE_URLS) - len(api_keys)))]

    valid_keys = set(map(str, range(len(form_data.OPENAI_API_BASE_URLS))))
    # An entry that is not an object is stored as {}: the connection's readers call .get on it (#632).
    api_configs = {
        key: value if isinstance(value, dict) else {}
        for key, value in form_data.OPENAI_API_CONFIGS.items()
        if key in valid_keys
    }

    await Config.upsert(
        {
            'openai.enable': form_data.ENABLE_OPENAI_API,
            'openai.api_base_urls': form_data.OPENAI_API_BASE_URLS,
            'openai.api_keys': api_keys,
            'openai.api_configs': api_configs,
        }
    )

    await clear_openai_model_cache(request)

    await publish_event(
        request,
        EVENTS.MODEL_PROVIDER_CONFIG_UPDATED,
        actor=user,
        subject_id='openai',
        subject_type='model.provider_config',
        data={
            'provider': 'openai',
            'enabled': form_data.ENABLE_OPENAI_API,
            'base_url_count': len(form_data.OPENAI_API_BASE_URLS),
        },
    )

    return {
        'ENABLE_OPENAI_API': form_data.ENABLE_OPENAI_API,
        'OPENAI_API_BASE_URLS': form_data.OPENAI_API_BASE_URLS,
        'OPENAI_API_KEYS': api_keys,
        'OPENAI_API_CONFIGS': api_configs,
    }


@router.post('/audio/speech')
async def speech(request: Request, user=Depends(get_verified_user)):
    if user.role != 'admin' and not await has_permission(user.id, 'chat.tts', await Config.get('user.permissions')):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=ERROR_MESSAGES.ACCESS_PROHIBITED,
        )

    idx = None
    try:
        _, api_base_urls, _, _ = await get_openai_runtime_config()
        idx = api_base_urls.index('https://api.openai.com/v1')

        body = await request.body()
        name = hashlib.sha256(body).hexdigest()

        SPEECH_CACHE_DIR = CACHE_DIR / 'audio' / 'speech'
        SPEECH_CACHE_DIR.mkdir(parents=True, exist_ok=True)
        file_path = SPEECH_CACHE_DIR.joinpath(f'{name}.mp3')
        file_body_path = SPEECH_CACHE_DIR.joinpath(f'{name}.json')

        # Check if the file already exists in the cache
        if file_path.is_file():
            return FileResponse(file_path)

        url, key, api_config = await get_openai_connection(idx)

        headers, cookies = await get_headers_and_cookies(request, url, key, api_config, user=user)

        r = None
        try:
            session = await get_session()
            r = await session.post(
                url=f'{url}/audio/speech',
                data=body,
                headers=headers,
                cookies=cookies,
                ssl=AIOHTTP_CLIENT_SESSION_SSL,
            )

            r.raise_for_status()

            async with aiofiles.open(file_path, 'wb') as f:
                async for chunk in r.content.iter_chunked(8192):
                    await f.write(chunk)

            async with aiofiles.open(file_body_path, 'w') as f:
                await f.write(JSONCodec.dumps(JSONCodec.loads(body.decode('utf-8'))))

            # Return the saved file
            return FileResponse(file_path)

        except Exception as e:
            log.exception(e)

            detail = None
            if r is not None:
                try:
                    res = await r.json(loads=JSONCodec.loads)
                    if 'error' in res:
                        detail = f'External: {res["error"]}'
                except Exception:
                    detail = f'External: {e}'

            raise HTTPException(
                status_code=_upstream_error_status(r),
                detail=detail if detail else ERROR_MESSAGES.SERVER_CONNECTION_ERROR,
            )

    except ValueError:
        # No api.openai.com connection: not found, with the message. The detail
        # was a function, which made every such call a 500 (and it said 401) (#300).
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=ERROR_MESSAGES.OPENAI_NOT_FOUND)


async def get_all_models_responses(request: Request, user: UserModel) -> list:
    enable_openai_api, api_base_urls, api_keys, api_configs = await get_openai_runtime_config()
    if not enable_openai_api:
        return []

    num_urls = len(api_base_urls)
    num_keys = len(api_keys)

    if num_keys != num_urls:
        api_keys = await normalize_openai_api_keys(api_base_urls, api_keys)

    request_tasks = []
    for idx, url in enumerate(api_base_urls):
        if (str(idx) not in api_configs) and (url not in api_configs):  # Legacy support
            request_tasks.append(get_models_request(request, url, api_keys[idx], user=user))
        else:
            api_config = resolve_api_config(api_configs, idx, url)

            enable = api_config.get('enable', True)
            model_ids = api_config.get('model_ids', [])

            if enable:
                if len(model_ids) == 0:
                    request_tasks.append(get_models_request(request, url, api_keys[idx], user=user, config=api_config))
                else:
                    model_list = {
                        'object': 'list',
                        'data': [
                            {
                                'id': model_id,
                                'name': model_id,
                                'owned_by': 'openai',
                                'openai': {'id': model_id},
                                'urlIdx': idx,
                            }
                            for model_id in model_ids
                        ],
                    }

                    request_tasks.append(asyncio.ensure_future(asyncio.sleep(0, model_list)))
            else:
                request_tasks.append(asyncio.ensure_future(asyncio.sleep(0, None)))

    responses = await asyncio.gather(*request_tasks)

    for idx, response in enumerate(responses):
        if response:
            url = api_base_urls[idx]
            api_config = resolve_api_config(api_configs, idx, url)

            connection_type = api_config.get('connection_type', 'external')
            prefix_id = api_config.get('prefix_id', None)
            tags = api_config.get('tags', [])
            provider = api_config.get('provider', '')

            model_list = response if isinstance(response, list) else response.get('data', [])
            if not isinstance(model_list, list):
                # Catch non-list responses
                model_list = []

            for model in model_list:
                # Remove name key if its value is None #16689
                if 'name' in model and model['name'] is None:
                    del model['name']

                if prefix_id:
                    model['id'] = f'{prefix_id}.{model.get("id", model.get("name", ""))}'
                    if model.get('name'):
                        model['name'] = f'{prefix_id}.{model["name"]}'

                if tags:
                    model['tags'] = tags

                if connection_type:
                    model['connection_type'] = connection_type

                if provider:
                    model['provider'] = provider

    log.debug('get_all_models:responses() %s', responses)
    return responses


async def get_filtered_models(models, user, db=None):
    # Filter models based on user access control
    model_ids = [model['id'] for model in models.get('data', [])]
    model_infos = {model_info.id: model_info for model_info in await Models.get_models_by_ids(model_ids, db=db)}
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
    for model in models.get('data', []):
        model_info = model_infos.get(model['id'])
        if model_info:
            if user.id == model_info.user_id or model_info.id in accessible_model_ids:
                filtered_models.append(model)
    return filtered_models


@cached(
    ttl=MODELS_CACHE_TTL,
    # key_builder (not key) is the per-call hook in aiocache 0.12; `key=` is a
    # static key, so a `key=lambda` collapsed every caller to one shared entry.
    key_builder=lambda _func, request, user=None: f'openai_all_models_{user.id}' if user else 'openai_all_models',
)
async def get_all_models(request: Request, user: UserModel) -> dict[str, list]:
    log.info('get_all_models()')

    enable_openai_api, api_base_urls, _, api_configs = await get_openai_runtime_config()
    if not enable_openai_api:
        request.app.state.OPENAI_MODELS = {}
        return {'data': []}

    responses = await get_all_models_responses(request, user=user)

    def extract_data(response):
        if response and 'data' in response:
            return response['data']
        if isinstance(response, list):
            return response
        return None

    def is_supported_openai_models(model_id):
        return not any(name in model_id for name in _UNSUPPORTED_OPENAI_MODEL_KEYWORDS)

    def get_merged_models(model_lists):
        log.debug('merge_models_lists %s', model_lists)
        models = {}

        for idx, model_list in enumerate(model_lists):
            if model_list is not None and 'error' not in model_list:
                base_url = api_base_urls[idx]
                hostname = urlparse(base_url).hostname if base_url else None
                api_config = resolve_api_config(api_configs, idx, base_url)

                for model in model_list:
                    model_id = model.get('id') or model.get('name')

                    if hostname == 'api.openai.com' and not is_supported_openai_models(model_id):
                        # Skip unwanted OpenAI models
                        continue

                    if model_id and model_id not in models:
                        provider = model.get('provider', '')
                        merged = {
                            **model,
                            'name': model.get('name', model_id),
                            'owned_by': 'openai',
                            'openai': model,
                            'connection_type': model.get('connection_type', 'external'),
                            'provider': provider,
                            'urlIdx': idx,
                        }

                        loaded = get_provider_model_loaded_state(
                            model,
                            provider,
                            manual_model_ids=bool(api_config.get('model_ids')),
                        )
                        if loaded is not None:
                            merged['loaded'] = loaded

                        models[model_id] = merged

        return models

    models = get_merged_models(map(extract_data, responses))
    log.debug('models: %s', models)

    request.app.state.OPENAI_MODELS = models
    return {'data': list(models.values())}


@router.get('/models')
@router.get('/models/{url_idx}', dependencies=[Depends(get_admin_user)])
async def get_models(request: Request, url_idx: int | None = None, user=Depends(get_verified_user)):
    if not await Config.get('openai.enable'):
        raise HTTPException(status_code=503, detail='OpenAI API is disabled')

    models = {
        'data': [],
    }

    if url_idx is None:
        models = await get_all_models(request, user=user)
    else:
        url, key, api_config = await get_openai_connection(url_idx)

        r = None
        async with aiohttp.ClientSession(
            trust_env=True,
            timeout=_MODEL_LIST_TIMEOUT,
        ) as session:
            try:
                headers, cookies = await get_headers_and_cookies(request, url, key, api_config, user=user)

                if api_config.get('azure') or api_config.get('provider') == 'azure':
                    models = {
                        'data': api_config.get('model_ids', []) or [],
                        'object': 'list',
                    }
                elif is_anthropic_url(url):
                    models = await get_anthropic_models(url, key, user=user)
                    if models is None:
                        raise Exception('Failed to connect to Anthropic API')
                else:
                    async with session.get(
                        f'{url}/models',
                        headers=headers,
                        cookies=cookies,
                        ssl=AIOHTTP_CLIENT_SESSION_SSL,
                    ) as r:
                        if r.status != 200:
                            error_detail = f'HTTP Error: {r.status}'
                            try:
                                res = await r.json(loads=JSONCodec.loads)
                                if 'error' in res:
                                    error_detail = f'External Error: {res["error"]}'
                            except Exception:
                                pass
                            raise Exception(error_detail)

                        response_data = await r.json(loads=JSONCodec.loads)

                        if url_host_matches(url, 'api.openai.com'):
                            response_data['data'] = [
                                model
                                for model in response_data.get('data', [])
                                if not any(name in model['id'] for name in _UNSUPPORTED_OPENAI_MODEL_KEYWORDS)
                            ]

                        models = response_data
            except aiohttp.ClientError as e:
                # ClientError covers all aiohttp requests issues
                log.exception(f'Client error: {str(e)}')
                raise HTTPException(status_code=500, detail=ERROR_MESSAGES.SERVER_CONNECTION_ERROR)
            except Exception as e:
                log.exception(f'Unexpected error: {e}')
                error_detail = f'Unexpected error: {str(e)}'
                raise HTTPException(status_code=500, detail=error_detail)

    if user.role == 'user' and not BYPASS_MODEL_ACCESS_CONTROL:
        models['data'] = await get_filtered_models(models, user)

    return models


class ProviderModelOperationForm(BaseModel):
    model: str
    model_config = ConfigDict(extra='allow')


@router.get('/models/{url_idx}/catalog')
async def get_provider_model_catalog(request: Request, url_idx: int, user=Depends(get_admin_user)):
    return await send_model_management_request(request, url_idx, 'list', user=user)


@router.post('/models/{url_idx}/download')
async def download_provider_model(
    request: Request,
    url_idx: int,
    form_data: ProviderModelOperationForm,
    user=Depends(get_admin_user),
):
    root_url, _, api_config, provider = await get_model_management_connection(url_idx)
    payload = form_data.model_dump(exclude_none=True)
    payload['model'] = strip_provider_model_prefix(payload['model'], api_config.get('prefix_id'))

    result = await send_model_management_request(request, url_idx, 'download', 'POST', payload, user=user)
    await clear_openai_model_cache(request)
    await publish_event(
        request,
        EVENTS.MODEL_PROVIDER_MODEL_CREATED,
        actor=user,
        subject_id=payload['model'],
        data={'provider': provider, 'url_idx': url_idx, 'base_url': root_url},
    )
    return result


@router.get('/models/{url_idx}/download/status/{job_id}')
async def get_provider_model_download_status(
    request: Request,
    url_idx: int,
    job_id: str,
    user=Depends(get_admin_user),
):
    return await send_model_management_request(
        request,
        url_idx,
        'download_status',
        path_params={'job_id': job_id},
        user=user,
    )


@router.post('/models/{url_idx}/load')
async def load_provider_model(
    request: Request,
    url_idx: int,
    form_data: ProviderModelOperationForm,
    user=Depends(get_admin_user),
):
    _, _, api_config, _ = await get_model_management_connection(url_idx)
    payload = form_data.model_dump(exclude_none=True)
    payload['model'] = strip_provider_model_prefix(payload['model'], api_config.get('prefix_id'))

    result = await send_model_management_request(request, url_idx, 'load', 'POST', payload, user=user)
    await clear_openai_model_cache(request)
    return result


@router.post('/models/{url_idx}/unload')
async def unload_provider_model(
    request: Request,
    url_idx: int,
    form_data: ProviderModelOperationForm,
    user=Depends(get_admin_user),
):
    _, _, api_config, _ = await get_model_management_connection(url_idx)
    payload = form_data.model_dump(exclude_none=True)
    payload['model'] = strip_provider_model_prefix(payload['model'], api_config.get('prefix_id'))

    result = await send_model_management_request(request, url_idx, 'unload', 'POST', payload, user=user)
    await clear_openai_model_cache(request)
    return result


@router.get('/models/{url_idx}/sse')
async def stream_provider_model_events(request: Request, url_idx: int, user=Depends(get_admin_user)):
    return await send_model_management_request(request, url_idx, 'sse', stream=True, user=user)


@router.delete('/models/{url_idx}')
async def delete_provider_model(
    request: Request,
    url_idx: int,
    model: str,
    user=Depends(get_admin_user),
):
    root_url, _, api_config, provider = await get_model_management_connection(url_idx)
    actual_model = strip_provider_model_prefix(model, api_config.get('prefix_id'))

    result = await send_model_management_request(
        request,
        url_idx,
        'delete',
        'DELETE',
        query={'model': actual_model},
        user=user,
    )
    await clear_openai_model_cache(request)
    await publish_event(
        request,
        EVENTS.MODEL_PROVIDER_MODEL_DELETED,
        actor=user,
        subject_id=actual_model,
        data={'provider': provider, 'url_idx': url_idx, 'base_url': root_url},
    )
    return result


class ConnectionVerificationForm(BaseModel):
    url: str
    key: str

    config: dict | None = None


def _verify_target(url: str) -> str:
    """`host:port` of `url`, for an error message: never the whole URL, which can carry a key."""
    parsed = urlparse(url)
    if not parsed.hostname:
        return url
    port = parsed.port or (443 if parsed.scheme == 'https' else 80)
    return f'{parsed.hostname}:{port}'


def _verify_failure(url: str, error: BaseException) -> str:
    """Why a connection test failed, in words the admin can act on (#1018)."""
    if isinstance(error, (aiohttp.InvalidURL, aiohttp.NonHttpUrlClientError)) or not urlparse(url).hostname:
        return 'This is not a web address. Enter one that starts with http:// or https://.'
    if isinstance(error, TimeoutError):
        seconds = AIOHTTP_CLIENT_TIMEOUT_MODEL_LIST
        return f'Timed out after {seconds} s waiting for {_verify_target(url)}.' if seconds else 'Timed out.'
    if isinstance(error, aiohttp.ClientConnectorDNSError):
        return f"Couldn't find the host {urlparse(url).hostname}. Check the address."
    if isinstance(error, aiohttp.ClientConnectorError):
        return f'Connection refused at {_verify_target(url)}. Check that the server is running.'
    if isinstance(error, aiohttp.ClientError):
        return f'Lost the connection to {_verify_target(url)} before it answered.'
    return f"Couldn't test the connection to {_verify_target(url)}."


def _verify_status(status: int, path: str) -> str:
    """An upstream's refusal of the model list, with what to check (#1018)."""
    hint = {
        401: 'check the API key',
        403: 'check the API key and what it is allowed to do',
        404: 'check the URL; an OpenAI-compatible base URL usually ends in /v1',
    }.get(status)
    return f'HTTP {status} from {path}: {hint}' if hint else f'HTTP {status} from {path}'


async def _verify_models_answer(r: aiohttp.ClientResponse, path: str):
    """The upstream's model list, or its refusal with the same status and the cause as `detail`."""
    try:
        response_data = await r.json(loads=JSONCodec.loads)
    except Exception:
        response_data = await r.text()
    if r.status != 200:
        return JSONResponse(status_code=r.status, content={'detail': _verify_status(r.status, path)})
    return response_data


@router.post('/verify')
async def verify_connection(
    request: Request,
    form_data: ConnectionVerificationForm,
    user=Depends(get_admin_user),
):
    """Tests a connection by fetching its model list. A failure keeps its status code
    (500 when nothing answered, the upstream's own otherwise) and says why in `detail`."""
    url = form_data.url
    key = form_data.key

    api_config = form_data.config or {}

    async with aiohttp.ClientSession(
        trust_env=True,
        timeout=_MODEL_LIST_TIMEOUT,
    ) as session:
        try:
            headers, cookies = await get_headers_and_cookies(request, url, key, api_config, user=user)

            if api_config.get('azure') or api_config.get('provider') == 'azure':
                # Only set api-key header if not using Azure Entra ID authentication
                auth_type = api_config.get('auth_type', 'bearer')
                if auth_type not in ('azure_ad', 'microsoft_entra_id'):
                    headers['api-key'] = key

                # Azure v1 format: base URL already ends with /openai/v1,
                # use standard /models endpoint without api-version.
                is_azure_v1 = bool(re.search(r'/openai/v1(?:/|$)', url))

                if is_azure_v1:
                    verify_url = f'{url.rstrip("/")}/models'
                else:
                    api_version = api_config.get('api_version', '') or '2023-03-15-preview'
                    verify_url = f'{url}/openai/models?api-version={api_version}'

                async with session.get(
                    url=verify_url,
                    headers=headers,
                    cookies=cookies,
                    ssl=AIOHTTP_CLIENT_SESSION_SSL,
                ) as r:
                    return await _verify_models_answer(r, '/models' if is_azure_v1 else '/openai/models')
            elif is_anthropic_url(url):
                result = await get_anthropic_models(url, key)
                if result is None:
                    raise HTTPException(
                        status_code=500, detail=f"Couldn't get a model list from {_verify_target(url)}."
                    )
                if 'error' in result:
                    raise HTTPException(status_code=500, detail=result['error'])
                return result
            else:
                async with session.get(
                    f'{url}/models',
                    headers=headers,
                    cookies=cookies,
                    ssl=AIOHTTP_CLIENT_SESSION_SSL,
                ) as r:
                    return await _verify_models_answer(r, '/models')

        except HTTPException:
            raise
        except Exception as e:
            log.exception('Connection test failed')
            raise HTTPException(status_code=500, detail=_verify_failure(url, e)) from e


def get_azure_allowed_params(api_version: str) -> set[str]:
    allowed_params = {
        'messages',
        'temperature',
        'role',
        'content',
        'contentPart',
        'contentPartImage',
        'enhancements',
        'dataSources',
        'n',
        'stream',
        'stop',
        'max_tokens',
        'presence_penalty',
        'frequency_penalty',
        'logit_bias',
        'user',
        'function_call',
        'functions',
        'tools',
        'tool_choice',
        'top_p',
        'log_probs',
        'top_logprobs',
        'response_format',
        'seed',
        'max_completion_tokens',
        'reasoning_effort',
    }

    try:
        if api_version >= '2024-09-01-preview':
            allowed_params.add('stream_options')
    except ValueError:
        log.debug('Invalid API version %s for Azure OpenAI. Defaulting to allowed parameters.', api_version)

    return allowed_params


def is_openai_new_model(model: str) -> bool:
    model_lower = model.lower()
    # o-series models (o1, o3, o4, o5, ...)
    if re.match(r'^o\d+', model_lower):
        return True
    # gpt-N where N >= 5 (gpt-5, gpt-5.2, gpt-6, ...)
    m = re.match(r'^gpt-(\d+)', model_lower)
    if m and int(m.group(1)) >= 5:
        return True
    return False


def _sanitize_model_for_url(model: str) -> str:
    """Sanitize a model name before interpolating it into a URL path.

    Rejects path traversal attempts (../, /, \\) and percent-encodes
    the name so it is safe to use as a single URL path segment
    (e.g. Azure deployment name).
    """
    if not model or '..' in model or '/' in model or '\\' in model:
        raise HTTPException(
            status_code=400,
            detail='Invalid model name: must not be empty or contain path separators or traversal sequences',
        )
    return quote(model, safe='')


def convert_to_azure_payload(url, payload: dict, api_version: str):
    model = payload.get('model', '')

    # Filter allowed parameters based on Azure OpenAI API
    allowed_params = get_azure_allowed_params(api_version)

    # Special handling for o-series models
    if is_openai_new_model(model):
        # Convert max_tokens to max_completion_tokens for o-series models
        if 'max_tokens' in payload:
            payload['max_completion_tokens'] = payload['max_tokens']
            del payload['max_tokens']

        # Remove temperature if not 1 for o-series models
        if 'temperature' in payload and payload['temperature'] != 1:
            log.debug(
                'Removing temperature parameter for o-series model %s as only default value (1) is supported', model
            )
            del payload['temperature']

    # Filter out unsupported parameters
    payload = {k: v for k, v in payload.items() if k in allowed_params}

    # Sanitize model name to prevent path traversal in the deployment URL
    model = _sanitize_model_for_url(model)

    url = f'{url}/openai/deployments/{model}'
    return url, payload


# Fields accepted by the Responses API for each input item type.
RESPONSES_ALLOWED_FIELDS: dict[str, set[str]] = {
    'message': {'type', 'role', 'content'},
    'function_call': {'type', 'call_id', 'name', 'arguments', 'id'},
    'function_call_output': {'type', 'call_id', 'output'},
}


def _normalize_stored_item(item: dict) -> dict:
    """Strip local-only fields from a stored output item before replaying it.

    Local LLM stores extra bookkeeping fields (``id``, ``status``,
    ``started_at``, ``ended_at``, ``duration``, ``_tag_type``,
    ``attributes``, ``summary``, etc.) that the Responses API does
    not accept.  This helper returns a copy containing only the
    fields the API understands.
    """
    item_type = item.get('type', '')
    allowed = RESPONSES_ALLOWED_FIELDS.get(item_type)
    if allowed is None:
        # Unknown type — pass through as-is (e.g. reasoning, extension items).
        return item
    return {k: v for k, v in item.items() if k in allowed}


def _joined_text(content: list) -> str:
    return '\n'.join(p.get('text', '') for p in content if p.get('type') == 'text')


def _assistant_tool_call_items(content, tool_calls: list) -> list[dict]:
    """An assistant message with tool calls: its text (if any) as a message, then one function_call per call."""
    items = []
    if content:
        text = content if isinstance(content, str) else _joined_text(content)
        if text.strip():
            items.append({'type': 'message', 'role': 'assistant', 'content': [{'type': 'output_text', 'text': text}]})
    for tool_call in tool_calls:
        func = tool_call.get('function', {})
        items.append(
            {
                'type': 'function_call',
                'call_id': tool_call.get('id', ''),
                'name': func.get('name', ''),
                'arguments': func.get('arguments', '{}'),
            }
        )
    return items


def _responses_image_part(part: dict) -> dict:
    url_data = part.get('image_url', {})
    if isinstance(url_data, dict):
        url = url_data.get('url', '')
        detail = url_data.get('detail') or 'auto'
    else:
        url = url_data if isinstance(url_data, str) else ''
        detail = 'auto'
    return {'type': 'input_image', 'image_url': url, 'detail': detail}


def _responses_file_part(part: dict) -> dict | None:
    # OpenAI-compatible proxy path only. Local LLM attachments are handled
    # separately via metadata.files/RAG and must not be converted here.
    file = part.get('file')
    if not isinstance(file, dict):
        return None
    file_part = {k: file[k] for k in ('file_id', 'file_data', 'filename') if k in file}
    if 'file_id' in file_part or 'file_data' in file_part:
        return {'type': 'input_file', **file_part}
    return None


def _responses_content_parts(content, text_type: str) -> list[dict]:
    """A Chat Completions message's content as Responses API content parts; unknown part types are dropped."""
    if isinstance(content, str):
        return [{'type': text_type, 'text': content}]
    if not isinstance(content, list):
        return [{'type': text_type, 'text': str(content)}]
    parts = []
    for part in content:
        if part.get('type') == 'text':
            parts.append({'type': text_type, 'text': part.get('text', '')})
        elif part.get('type') == 'image_url':
            parts.append(_responses_image_part(part))
        elif part.get('type') == 'file':
            file_part = _responses_file_part(part)
            if file_part is not None:
                parts.append(file_part)
    return parts


def _responses_input(messages: list) -> tuple[str, list[dict]]:
    """The system prompt (the last system message wins) and the Responses API input items for these messages."""
    system_content = ''
    input_items = []
    for msg in messages:
        role = msg.get('role', 'user')
        content = msg.get('content', '')

        # Stored output items from a previous Responses API turn are replayed as they are.
        stored_output = msg.get('output')
        if stored_output and isinstance(stored_output, list):
            input_items.extend(_normalize_stored_item(item) for item in stored_output)
        elif role == 'system':
            if isinstance(content, str):
                system_content = content
            elif isinstance(content, list):
                system_content = _joined_text(content)
        elif role == 'assistant' and msg.get('tool_calls'):
            # Assistant messages with tool_calls, as convert_output_to_messages writes them.
            input_items.extend(_assistant_tool_call_items(content, msg['tool_calls']))
        elif role == 'tool':
            input_items.append(
                {
                    'type': 'function_call_output',
                    'call_id': msg.get('tool_call_id', ''),
                    'output': msg.get('content', ''),
                }
            )
        else:
            text_type = 'output_text' if role == 'assistant' else 'input_text'
            input_items.append(
                {'type': 'message', 'role': role, 'content': _responses_content_parts(content, text_type)}
            )
    return system_content, input_items


def _responses_tool(tool):
    """A Chat Completions tool in Responses API form; anything else passes through.

    Chat Completions: {"type": "function", "function": {"name": ..., "description": ..., "parameters": ...}}
    Responses API:    {"type": "function", "name": ..., "description": ..., "parameters": ...}
    """
    if not (isinstance(tool, dict) and 'function' in tool):
        return tool
    func = tool['function']
    converted = {'type': tool.get('type', 'function')}
    if isinstance(func, dict):
        converted['name'] = func.get('name', '')
        for key in ('description', 'parameters', 'strict'):
            if key in func:
                converted[key] = func[key]
    return converted


def convert_to_responses_payload(payload: dict) -> dict:
    """
    Convert Chat Completions payload to Responses API format.

    Chat Completions: { messages: [{role, content}], ... }
    Responses API: { input: [{type: "message", role, content: [...]}], instructions: "system" }

    `messages` is popped from the payload passed in.
    """
    system_content, input_items = _responses_input(payload.pop('messages', []))
    responses_payload = {**payload, 'input': input_items}

    # Forward previous_response_id when the middleware has set it
    # (only used when ENABLE_RESPONSES_API_STATEFUL is enabled).
    previous_response_id = responses_payload.pop('previous_response_id', None)
    if previous_response_id:
        responses_payload['previous_response_id'] = previous_response_id

    if system_content:
        responses_payload['instructions'] = system_content

    for key in ('max_tokens', 'max_completion_tokens'):
        if key in responses_payload:
            responses_payload['max_output_tokens'] = responses_payload.pop(key)

    # Remove Chat Completions-only parameters not supported by the Responses API
    for unsupported_key in ('stream_options', 'logit_bias', 'frequency_penalty', 'presence_penalty', 'stop'):
        responses_payload.pop(unsupported_key, None)

    if 'tools' in responses_payload and isinstance(responses_payload['tools'], list):
        responses_payload['tools'] = [_responses_tool(tool) for tool in responses_payload['tools']]

    return responses_payload


def convert_responses_result(response: dict) -> dict:
    """
    Convert non-streaming Responses API result to Chat Completions format.

    Extracts text from message output items so all downstream consumers
    (frontend tasks, get_content_from_response) work without modification.
    """
    output_items = response.get('output', [])

    content = ''
    for item in output_items:
        if item.get('type') == 'message':
            for part in item.get('content', []):
                if part.get('type') == 'output_text':
                    content += part.get('text', '')

    return {
        'id': response.get('id', ''),
        'object': 'chat.completion',
        'model': response.get('model', ''),
        'choices': [
            {
                'index': 0,
                'message': {
                    'role': 'assistant',
                    'content': content,
                },
                'finish_reason': 'stop',
            }
        ],
        'usage': response.get('usage', {}),
    }


async def _apply_model_info(
    request: Request, payload: dict, metadata, user, bypass_filter: bool, *, system_prompt: bool = True
) -> tuple[dict, str]:
    """Apply a workspace model's base model, params and system prompt, and check access; returns (payload, model id).

    `system_prompt=False` leaves the system prompt out, for a text completion, which has no messages to put it in.
    """
    model_id = payload.get('model')
    model_info = await Models.get_model_by_id(model_id)
    if not model_info:
        await check_model_access(user, None, bypass_filter)
        return payload, model_id

    if model_info.base_model_id:
        # The request's own base_model_id wins when it has one.
        base_model_id = request.base_model_id if hasattr(request, 'base_model_id') else model_info.base_model_id
        payload['model'] = base_model_id
        model_id = base_model_id

    params = model_info.params.model_dump()
    if params:
        system = params.pop('system', None)
        payload = apply_model_params_to_body_openai(params, payload)
        if system_prompt and not getattr(request.state, 'bypass_system_prompt', False):
            payload = await apply_system_prompt_to_body(system, payload, metadata, user)

    await check_model_access(user, model_info, bypass_filter)
    return payload, model_id


async def _find_openai_model(request: Request, model_id: str, user) -> dict:
    """The model from the app's cache, refreshing it once if the model is missing; 404 if it still is."""
    models = request.app.state.OPENAI_MODELS
    if not models or model_id not in models:
        await get_all_models(request, user=user)
        models = request.app.state.OPENAI_MODELS
    model = models.get(model_id)
    if not model:
        raise HTTPException(status_code=404, detail=ERROR_MESSAGES.MODEL_NOT_FOUND())
    return model


def _adapt_payload_for_provider(payload: dict, model: dict, url: str, user) -> dict:
    """Provider-specific payload changes: pipeline user info, reasoning-model params, token limits, logit_bias."""
    # Add user info to the payload if the model is a pipeline
    if 'pipeline' in model and model.get('pipeline'):
        payload['user'] = {'name': user.name, 'id': user.id, 'email': user.email, 'role': user.role}

    if is_openai_new_model(payload['model']):
        payload = openai_reasoning_model_handler(payload)
    elif 'api.openai.com' not in url and 'max_completion_tokens' in payload:
        # Other providers take max_tokens, for backward compatibility
        payload['max_tokens'] = payload.pop('max_completion_tokens')

    if 'max_tokens' in payload and 'max_completion_tokens' in payload:
        del payload['max_tokens']

    return _decode_logit_bias(payload)


def _decode_logit_bias(payload: dict) -> dict:
    """A request's logit_bias as the provider takes it: an object of token ids to biases (400 if malformed)."""
    if 'logit_bias' in payload and payload['logit_bias']:
        try:
            logit_bias = convert_logit_bias_input_to_json(payload['logit_bias'])
        except (ValueError, AttributeError) as e:
            # A request's own malformed logit_bias is the client's error, not a server one.
            raise HTTPException(
                status_code=400,
                detail='Invalid logit_bias: expected an object of token ids to biases, '
                'or "token:bias" pairs separated by commas.',
            ) from e
        if logit_bias:
            payload['logit_bias'] = JSONCodec.loads(logit_bias)
    return payload


def _chat_request_target(url: str, key: str, api_config: dict, payload: dict, headers: dict) -> tuple[str, dict, bool]:
    """The upstream URL and payload for this connection, converting to the Responses API when it uses it.

    Sets Azure's api-key and api-version headers in `headers`. Returns
    (request URL, payload, whether it is a Responses API request).
    """
    is_responses = api_config.get('api_type') == 'responses'
    endpoint = 'responses' if is_responses else 'chat/completions'

    if not (api_config.get('azure') or api_config.get('provider') == 'azure'):
        if is_responses:
            payload = convert_to_responses_payload(payload)
        return f'{url}/{endpoint}', payload, is_responses

    # Only set the api-key header if not using Azure Entra ID authentication
    if api_config.get('auth_type', 'bearer') not in ('azure_ad', 'microsoft_entra_id'):
        headers['api-key'] = key

    # Azure v1 format: base URL already ends with /openai/v1,
    # model stays in the payload, no deployment URL rewriting.
    if re.search(r'/openai/v1(?:/|$)', url):
        if is_responses:
            payload = convert_to_responses_payload(payload)
        return f'{url.rstrip("/")}/{endpoint}', payload, is_responses

    api_version = api_config.get('api_version', '2023-03-15-preview')
    deployment_url, payload = convert_to_azure_payload(url, payload, api_version)
    headers['api-version'] = api_version
    if is_responses:
        payload = convert_to_responses_payload(payload)
    return f'{deployment_url}/{endpoint}?api-version={api_version}', payload, is_responses


def _strip_tool_message_images(payload: dict) -> None:
    """Chat Completions doesn't take images in tool content, so multimodal tool messages become their text."""
    for message in payload.get('messages', []):
        if message.get('role') == 'tool' and isinstance(message.get('content'), list):
            message['content'] = ''.join(
                part.get('text', '') for part in message['content'] if part.get('type') in ('input_text', 'text')
            )


async def _sse_error_response(r, report_failure) -> JSONResponse:
    """An error status sent with an SSE content type, read and returned as a proper error instead of streamed."""
    error_body = await r.text()
    log.error('Provider returned HTTP %d with SSE content-type: %s', r.status, error_body[:1000])
    try:
        error_json = JSONCodec.loads(error_body)
    except JSONCodec.JSONDecodeError:
        await report_failure(error_body)
        return JSONResponse(status_code=r.status, content={'error': {'message': error_body, 'code': r.status}})
    await report_failure(error_json)
    return JSONResponse(status_code=r.status, content=error_json)


async def _non_streaming_result(r, is_responses: bool, report_failure):
    """A non-SSE upstream response: an error response for an error status, else the body (Responses converted)."""
    try:
        response = await r.json(loads=JSONCodec.loads)
    except Exception as e:
        log.error(e)
        response = await r.text()

    if r.status >= 400:
        await report_failure(response)
        if isinstance(response, (dict, list)):
            return JSONResponse(status_code=r.status, content=response)
        return PlainTextResponse(status_code=r.status, content=response)

    # Convert Responses API result to simple format
    if is_responses and isinstance(response, dict):
        response = convert_responses_result(response)
    return response


@router.post('/chat/completions')
async def generate_chat_completion(
    request: Request,
    form_data: dict,
    user=Depends(get_verified_user),
):
    if not await Config.get('openai.enable'):
        raise HTTPException(status_code=503, detail='OpenAI API is disabled')

    # NOTE: We intentionally do NOT use Depends(get_async_session) here.
    # Database operations (get_model_by_id, AccessGrants.has_access) manage their own short-lived sessions.
    # This prevents holding a connection during the entire LLM call (30-60+ seconds),
    # which would exhaust the connection pool under concurrent load.

    # bypass_filter and bypass_system_prompt are read from request.state to prevent
    # external clients from setting them via query parameter. Only internal
    # server-side callers (e.g. utils/chat.py) should set
    # request.state.bypass_filter / request.state.bypass_system_prompt = True.
    bypass_filter = getattr(request.state, 'bypass_filter', False)
    if BYPASS_MODEL_ACCESS_CONTROL:
        bypass_filter = True

    # A one-level copy: the messages list is still the caller's, so the
    # in-place message changes below reach form_data too.
    payload = {**form_data}
    metadata = payload.pop('metadata', None)
    requested_model_id = payload.get('model')

    payload, model_id = await _apply_model_info(request, payload, metadata, user, bypass_filter)
    model = await _find_openai_model(request, model_id, user)
    if isinstance(payload.get('messages'), list) and has_images(payload['messages']):
        # A model served without image input (llama-server without --mmproj) refuses a request holding any image.
        entry = (getattr(request.app.state, 'MODELS', None) or {}).get(requested_model_id) or model
        if not await model_takes_images(request, entry):
            payload['messages'] = without_images(payload['messages'])

    url, key, api_config = await get_openai_connection(model['urlIdx'])
    payload['model'] = strip_provider_model_prefix(payload['model'], api_config.get('prefix_id', None))
    payload = _adapt_payload_for_provider(payload, model, url, user)

    headers, cookies = await get_headers_and_cookies(request, url, key, api_config, metadata, user=user)
    request_url, payload, is_responses = _chat_request_target(url, key, api_config, payload, headers)
    requested_model = payload.get('model')
    if not is_responses and 'messages' in payload:
        _strip_tool_message_images(payload)

    is_streaming_request = bool(payload.get('stream', False))
    if not is_streaming_request:
        payload.pop('stream_options', None)
    body = JSONCodec.dumps(payload)
    # A no-op unless the benchmark harness is tracing this call.
    note_request(request_url, body)

    async def report_failure(upstream_error):
        note_failure(upstream_error)
        await publish_model_provider_request_failed(
            request,
            actor=user,
            provider='openai-compatible',
            base_url=url,
            api_key=key,
            status=r.status,
            requested_model=requested_model,
            upstream_error=upstream_error,
        )

    r = None
    streaming = False
    # A client waiting on this call (the route itself, or a chat answered in
    # its request) cancels the upstream request by leaving before it answers (#614).
    watched = watched_request(request, generate_chat_completion)
    try:
        session = await get_session()
        r = await unless_client_leaves(
            watched,
            session.request(
                method='POST',
                url=request_url,
                data=body,
                headers=headers,
                cookies=cookies,
                ssl=AIOHTTP_CLIENT_SESSION_SSL,
                timeout=get_client_timeout(stream=is_streaming_request),
                # aiohttp would send the whole prompt on to wherever a redirect points, unseen by the tracing caller.
                allow_redirects=not is_tracing(),
            ),
        )
        if is_tracing() and 300 <= r.status < 400:
            note_request(urljoin(request_url, r.headers.get('Location', '')), body)
            raise RuntimeError(f'{url} answered with a redirect, which a traced request does not follow')

        if 'text/event-stream' not in r.headers.get('Content-Type', ''):
            result = await _non_streaming_result(r, is_responses, report_failure)
            if (failure := failure_in(result)) is not None:
                note_failure(failure)
            return result
        # An error status with an SSE content type is read and returned as an
        # error, rather than streamed back where it would be hidden from logs.
        if r.status >= 400:
            return await _sse_error_response(r, report_failure)
        streaming = True
        return StreamingResponse(
            watched_stream(stream_wrapper(r)), status_code=r.status, headers=_clean_proxy_headers(r.headers)
        )
    except ClientDisconnected:
        log.info('The client left before %s answered; its request was cancelled', url)
        raise HTTPException(status_code=499, detail='The client disconnected before the model answered')
    except Exception as e:
        note_failure(f'{type(e).__name__}: {e}')
        log.exception(e)
        raise HTTPException(
            status_code=_upstream_error_status(r),
            detail=ERROR_MESSAGES.SERVER_CONNECTION_ERROR,
        )
    finally:
        if not streaming:
            await cleanup_response(r)


@router.post('/completions')
async def generate_completion(
    request: Request,
    form_data: dict,
    user=Depends(get_verified_user),
):
    """A text completion: the model continues `prompt` (the connection's OpenAI-compatible `/completions`).

    The Playground's Completions tab uses it. Access is checked as for a chat
    completion. A workspace model's base model and parameters apply, but not
    its system prompt, which needs messages. The request's own parameters come
    under `params` and are applied first, so they win over the workspace
    model's, as a chat's do (#208). Only a model on an OpenAI-compatible
    connection can answer: any other model the app knows is a 400.
    """
    if not await Config.get('openai.enable'):
        raise HTTPException(status_code=503, detail='OpenAI API is disabled')
    if not isinstance(form_data.get('prompt'), str):
        raise HTTPException(status_code=400, detail='A text completion needs a prompt: the text to continue.')

    bypass_filter = getattr(request.state, 'bypass_filter', False) or BYPASS_MODEL_ACCESS_CONTROL
    payload = {**form_data}
    payload.pop('metadata', None)
    params = payload.pop('params', None)
    # Both steps only fill what is unset, so the request's own parameters go first.
    if isinstance(params, dict) and params:
        payload = apply_model_params_to_body_openai(dict(params), payload)

    payload, model_id = await _apply_model_info(request, payload, None, user, bypass_filter, system_prompt=False)
    try:
        model = await _find_openai_model(request, model_id, user)
    except HTTPException as e:
        # An Ollama, function or arena model: known to the app, but with no /completions to call.
        if e.status_code == 404 and model_id in (getattr(request.app.state, 'MODELS', None) or {}):
            raise HTTPException(
                status_code=400,
                detail="This model can't continue text: it isn't on an OpenAI-compatible connection. "
                "Choose a model from one, such as llama-server's.",
            ) from e
        raise

    url, key, api_config = await get_openai_connection(model['urlIdx'])
    if api_config.get('api_type') == 'responses' or api_config.get('azure') or api_config.get('provider') == 'azure':
        raise HTTPException(
            status_code=400,
            detail="This model's connection doesn't offer text completion: "
            "it needs an OpenAI-compatible /completions endpoint, such as llama-server's.",
        )
    payload['model'] = strip_provider_model_prefix(payload['model'], api_config.get('prefix_id', None))
    # What _adapt_payload_for_provider does for a chat, less the reasoning-model
    # changes, which need messages: a pipeline is told who is asking, and the
    # legacy /completions takes max_tokens, never max_completion_tokens.
    if model.get('pipeline'):
        payload['user'] = {'name': user.name, 'id': user.id, 'email': user.email, 'role': user.role}
    if 'max_completion_tokens' in payload:
        payload['max_tokens'] = payload.pop('max_completion_tokens')
    payload = _decode_logit_bias(payload)

    headers, cookies = await get_headers_and_cookies(request, url, key, api_config, None, user=user)
    request_url = f'{url}/completions'
    requested_model = payload.get('model')
    is_streaming_request = bool(payload.get('stream', False))
    if not is_streaming_request:
        payload.pop('stream_options', None)
    body = JSONCodec.dumps(payload)

    async def report_failure(upstream_error):
        await publish_model_provider_request_failed(
            request,
            actor=user,
            provider='openai-compatible',
            base_url=url,
            api_key=key,
            status=r.status if r is not None else 500,
            requested_model=requested_model,
            upstream_error=upstream_error,
        )

    r = None
    streaming = False
    watched = watched_request(request, generate_completion)
    try:
        session = await get_session()
        r = await unless_client_leaves(
            watched,
            session.request(
                method='POST',
                url=request_url,
                data=body,
                headers=headers,
                cookies=cookies,
                ssl=AIOHTTP_CLIENT_SESSION_SSL,
                timeout=get_client_timeout(stream=is_streaming_request),
            ),
        )
        if 'text/event-stream' not in r.headers.get('Content-Type', ''):
            return await _non_streaming_result(r, False, report_failure)
        if r.status >= 400:
            return await _sse_error_response(r, report_failure)
        streaming = True
        return StreamingResponse(stream_wrapper(r), status_code=r.status, headers=_clean_proxy_headers(r.headers))
    except ClientDisconnected:
        log.info('The client left before %s answered; its request was cancelled', url)
        raise HTTPException(status_code=499, detail='The client disconnected before the model answered')
    except Exception as e:
        log.exception(e)
        raise HTTPException(
            status_code=_upstream_error_status(r),
            detail=ERROR_MESSAGES.SERVER_CONNECTION_ERROR,
        )
    finally:
        if not streaming:
            await cleanup_response(r)


async def embeddings(request: Request, form_data: dict, user):
    """
    Calls the embeddings endpoint for OpenAI-compatible providers.

    Args:
        request (Request): The FastAPI request context.
        form_data (dict): OpenAI-compatible embeddings payload.
        user (UserModel): The authenticated user.

    Returns:
        dict: OpenAI-compatible embeddings response.
    """
    idx = 0
    # Prepare payload/body
    body = JSONCodec.dumps(form_data)
    # Find correct backend url/key based on model
    model_id = form_data.get('model')
    # Check if model is already in app state cache to avoid expensive get_all_models() call
    models = request.app.state.OPENAI_MODELS
    if not models or model_id not in models:
        await get_all_models(request, user=user)
        models = request.app.state.OPENAI_MODELS
    if model_id in models:
        idx = models[model_id]['urlIdx']

    url, key, api_config = await get_openai_connection(idx)

    r = None
    streaming = False

    headers, cookies = await get_headers_and_cookies(request, url, key, api_config, user=user)

    if api_config.get('azure') or api_config.get('provider') == 'azure':
        # Only set api-key header if not using Azure Entra ID authentication
        auth_type = api_config.get('auth_type', 'bearer')
        if auth_type not in ('azure_ad', 'microsoft_entra_id'):
            headers['api-key'] = key

        # Azure v1 format: base URL already ends with /openai/v1,
        # model stays in the payload, no deployment URL rewriting.
        is_azure_v1 = bool(re.search(r'/openai/v1(?:/|$)', url))

        if is_azure_v1:
            embeddings_url = f'{url.rstrip("/")}/embeddings'
        else:
            api_version = api_config.get('api_version', '2023-03-15-preview')
            model = _sanitize_model_for_url(form_data.get('model', ''))
            embeddings_url = f'{url}/openai/deployments/{model}/embeddings?api-version={api_version}'
            headers['api-version'] = api_version
    else:
        embeddings_url = f'{url}/embeddings'
    requested_model = form_data.get('model')

    try:
        session = await get_session()
        r = await session.request(
            method='POST',
            url=embeddings_url,
            data=body,
            headers=headers,
            cookies=cookies,
            timeout=get_client_timeout(),
            ssl=AIOHTTP_CLIENT_SESSION_SSL,
        )

        if 'text/event-stream' in r.headers.get('Content-Type', ''):
            streaming = True
            return StreamingResponse(
                stream_wrapper(r, passthrough=True),
                status_code=r.status,
                headers=_clean_proxy_headers(r.headers),
            )
        else:
            try:
                response_data = await r.json(loads=JSONCodec.loads)
            except Exception:
                response_data = await r.text()

            if r.status >= 400:
                await publish_model_provider_request_failed(
                    request,
                    actor=user,
                    provider='openai-compatible',
                    base_url=url,
                    api_key=key,
                    status=r.status,
                    requested_model=requested_model,
                    upstream_error=response_data,
                )
                if isinstance(response_data, (dict, list)):
                    return JSONResponse(status_code=r.status, content=response_data)
                else:
                    return PlainTextResponse(status_code=r.status, content=response_data)

            return response_data
    except Exception as e:
        log.exception(e)
        raise HTTPException(
            status_code=_upstream_error_status(r),
            detail=ERROR_MESSAGES.SERVER_CONNECTION_ERROR,
        )
    finally:
        if not streaming:
            await cleanup_response(r)


class ResponsesForm(BaseModel):
    model_config = ConfigDict(extra='allow')

    model: str
    input: list | str | None = None
    instructions: str | None = None
    stream: bool | None = None
    temperature: float | None = None
    max_output_tokens: int | None = None
    top_p: float | None = None
    tools: list | None = None
    tool_choice: str | dict | None = None
    text: dict | None = None
    truncation: str | None = None
    metadata: dict | None = None
    store: bool | None = None
    reasoning: dict | None = None
    previous_response_id: str | None = None


@router.post('/responses')
async def responses(
    request: Request,
    form_data: ResponsesForm,
    user=Depends(get_verified_user),
):
    """
    Forward requests to the OpenAI Responses API endpoint.
    Routes to the correct upstream backend based on the model field.
    """
    payload = form_data.model_dump(exclude_none=True)
    is_streaming_request = bool(payload.get('stream', False))

    idx = 0
    model_id = form_data.model

    # Enforce per-model access control
    await check_model_access(user, await Models.get_model_by_id(model_id), BYPASS_MODEL_ACCESS_CONTROL)

    if model_id:
        models = request.app.state.OPENAI_MODELS
        if not models or model_id not in models:
            await get_all_models(request, user=user)
            models = request.app.state.OPENAI_MODELS
        if model_id in models:
            idx = models[model_id]['urlIdx']

    url, key, api_config = await get_openai_connection(idx)

    payload['model'] = strip_provider_model_prefix(payload['model'], api_config.get('prefix_id'))
    body = JSONCodec.dumps(payload)

    r = None
    streaming = False

    try:
        headers, cookies = await get_headers_and_cookies(request, url, key, api_config, user=user)

        if api_config.get('azure') or api_config.get('provider') == 'azure':
            auth_type = api_config.get('auth_type', 'bearer')
            if auth_type not in ('azure_ad', 'microsoft_entra_id'):
                headers['api-key'] = key

            is_azure_v1 = bool(re.search(r'/openai/v1(?:/|$)', url))

            if is_azure_v1:
                request_url = f'{url.rstrip("/")}/responses'
            else:
                api_version = api_config.get('api_version', '2023-03-15-preview')
                headers['api-version'] = api_version
                model = _sanitize_model_for_url(payload.get('model', ''))
                request_url = f'{url}/openai/deployments/{model}/responses?api-version={api_version}'
        else:
            request_url = f'{url}/responses'

        session = await get_session()
        r = await session.request(
            method='POST',
            url=request_url,
            data=body,
            headers=headers,
            cookies=cookies,
            ssl=AIOHTTP_CLIENT_SESSION_SSL,
            timeout=get_client_timeout(stream=is_streaming_request),
        )

        # Check if response is SSE
        if 'text/event-stream' in r.headers.get('Content-Type', ''):
            streaming = True
            return StreamingResponse(
                stream_wrapper(r, passthrough=True),
                status_code=r.status,
                headers=_clean_proxy_headers(r.headers),
            )
        else:
            try:
                response_data = await r.json(loads=JSONCodec.loads)
            except Exception:
                response_data = await r.text()

            if r.status >= 400:
                await publish_model_provider_request_failed(
                    request,
                    actor=user,
                    provider='openai-compatible',
                    base_url=url,
                    api_key=key,
                    status=r.status,
                    requested_model=payload.get('model'),
                    upstream_error=response_data,
                )
                if isinstance(response_data, (dict, list)):
                    return JSONResponse(status_code=r.status, content=response_data)
                else:
                    return PlainTextResponse(status_code=r.status, content=response_data)

            return response_data

    except HTTPException:
        raise
    except Exception as e:
        log.exception(e)
        raise HTTPException(
            status_code=_upstream_error_status(r),
            detail=ERROR_MESSAGES.SERVER_CONNECTION_ERROR,
        )
    finally:
        if not streaming:
            await cleanup_response(r)


@router.api_route('/{path:path}', methods=['GET', 'POST', 'PUT', 'DELETE'])
async def proxy(path: str, request: Request, user=Depends(get_verified_user)):
    """
    Deprecated: proxy all requests to OpenAI API.
    Disabled by default. Set ENABLE_OPENAI_API_PASSTHROUGH=True to enable.
    """

    if not ENABLE_OPENAI_API_PASSTHROUGH:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail='Direct API passthrough is disabled. Set ENABLE_OPENAI_API_PASSTHROUGH=True to enable.',
        )

    body = await request.body()

    # Parse JSON body to resolve model-based routing
    payload = None
    if body:
        try:
            payload = JSONCodec.loads(body)
        except (JSONCodec.JSONDecodeError, ValueError):
            payload = None
    is_streaming_request = bool(payload.get('stream', False)) if isinstance(payload, dict) else False

    idx = 0
    model_id = payload.get('model') if isinstance(payload, dict) else None
    if model_id:
        models = request.app.state.OPENAI_MODELS
        if not models or model_id not in models:
            await get_all_models(request, user=user)
            models = request.app.state.OPENAI_MODELS
        if model_id in models:
            idx = models[model_id]['urlIdx']

    url, key, api_config = await get_openai_connection(idx)
    base_url = url

    r = None
    streaming = False

    try:
        headers, cookies = await get_headers_and_cookies(request, url, key, api_config, user=user)

        if api_config.get('azure') or api_config.get('provider') == 'azure':
            # Only set api-key header if not using Azure Entra ID authentication
            auth_type = api_config.get('auth_type', 'bearer')
            if auth_type not in ('azure_ad', 'microsoft_entra_id'):
                headers['api-key'] = key

            is_azure_v1 = bool(re.search(r'/openai/v1(?:/|$)', url))

            if is_azure_v1:
                qs = request.url.query
                request_url = f'{url.rstrip("/")}/{path}' + (f'?{qs}' if qs else '')
            else:
                api_version = api_config.get('api_version', '2023-03-15-preview')
                headers['api-version'] = api_version

                payload = JSONCodec.loads(body)
                url, payload = convert_to_azure_payload(url, payload, api_version)
                body = JSONCodec.dumps(payload).encode()

                request_url = f'{url}/{path}?api-version={api_version}'
        else:
            request_url = f'{url}/{path}'

        session = await get_session()
        r = await session.request(
            method=request.method,
            url=request_url,
            data=body,
            headers=headers,
            cookies=cookies,
            ssl=AIOHTTP_CLIENT_SESSION_SSL,
            timeout=get_client_timeout(stream=is_streaming_request),
        )

        # Check if response is SSE
        if 'text/event-stream' in r.headers.get('Content-Type', ''):
            streaming = True
            return StreamingResponse(
                stream_wrapper(r, passthrough=True),
                status_code=r.status,
                headers=_clean_proxy_headers(r.headers),
            )
        else:
            try:
                response_data = await r.json(loads=JSONCodec.loads)
            except Exception:
                response_data = await r.text()

            if r.status >= 400:
                await publish_model_provider_request_failed(
                    request,
                    actor=user,
                    provider='openai-compatible',
                    base_url=base_url,
                    api_key=key,
                    status=r.status,
                    requested_model=model_id,
                    upstream_error=response_data,
                )
                if isinstance(response_data, (dict, list)):
                    return JSONResponse(status_code=r.status, content=response_data)
                else:
                    return PlainTextResponse(status_code=r.status, content=response_data)

            return response_data

    except HTTPException:
        raise
    except Exception as e:
        log.exception(e)
        raise HTTPException(
            status_code=_upstream_error_status(r),
            detail=ERROR_MESSAGES.SERVER_CONNECTION_ERROR,
        )
    finally:
        if not streaming:
            await cleanup_response(r)
