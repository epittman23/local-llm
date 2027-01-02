from __future__ import annotations

import asyncio
import contextlib
import copy
import logging
import mimetypes
import os
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager
from uuid import uuid4

import aiohttp
import anyio.to_thread
from cryptography.fernet import InvalidToken
from fastapi import (
    Depends,
    FastAPI,
    HTTPException,
    Request,
    applications,
    status,
)
from fastapi.middleware.cors import CORSMiddleware
from fastapi.openapi.docs import get_swagger_ui_html
from fastapi.responses import FileResponse, JSONResponse
from fastapi.routing import iter_route_contexts
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.datastructures import Headers
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.middleware.sessions import SessionMiddleware
from starlette.responses import Response, StreamingResponse
from starlette_compress import CompressMiddleware
from starsessions import (
    SessionAutoloadMiddleware,
)
from starsessions import (
    SessionMiddleware as StarSessionsMiddleware,
)
from starsessions.stores.redis import RedisStore

from local_llm.config import (
    BYPASS_ADMIN_ACCESS_CONTROL,
    CACHE_DIR,
    CORS_ALLOW_ORIGIN,
    DEFAULT_LOCALE,
    ENABLE_ADMIN_ANALYTICS,
    # Admin
    ENABLE_ADMIN_EXPORT,
    ENABLE_ONEDRIVE_BUSINESS,
    ENABLE_ONEDRIVE_PERSONAL,
    # OpenAI
    ENV,
    FRONTEND_BUILD_DIR,
    GOOGLE_DRIVE_API_KEY,
    GOOGLE_DRIVE_CLIENT_ID,
    IFRAME_CSP,
    LLLM_AUTH,
    OAUTH_PROVIDERS,
    ONEDRIVE_CLIENT_ID_BUSINESS,
    ONEDRIVE_CLIENT_ID_PERSONAL,
    ONEDRIVE_SHAREPOINT_TENANT_ID,
    ONEDRIVE_SHAREPOINT_URL,
    STATIC_DIR,
    THREAD_POOL_SIZE,
    THREAD_POOL_THREAD_NAME_PREFIX,
    async_reset_config,
    import_legacy_config_json,
    seed_registered_defaults,
)
from local_llm.constants import ERROR_MESSAGES, TASKS
from local_llm.env import (
    AIOHTTP_CLIENT_SESSION_SSL,
    AUDIT_EXCLUDED_PATHS,
    AUDIT_INCLUDED_PATHS,
    AUDIT_LOG_LEVEL,
    BYPASS_MODEL_ACCESS_CONTROL,
    DATA_DIR,
    DEPLOYMENT_ID,
    ENABLE_ADMIN_CHAT_ACCESS,
    ENABLE_AUDIT_GET_REQUESTS,
    ENABLE_COMPRESSION_MIDDLEWARE,
    ENABLE_CUSTOM_MODEL_FALLBACK,
    ENABLE_EASTER_EGGS,
    ENABLE_OAUTH_BACKCHANNEL_LOGOUT,
    ENABLE_OTEL,
    ENABLE_PASSWORD_VALIDATION,
    ENABLE_PLUGINS,
    ENABLE_PUBLIC_ACTIVE_USERS_COUNT,
    ENABLE_SCIM,
    ENABLE_SIGNUP_PASSWORD_CONFIRMATION,
    ENABLE_STAR_SESSIONS_MIDDLEWARE,
    ENABLE_WEBSOCKET_SUPPORT,
    EXTERNAL_PWA_MANIFEST_URL,
    GLOBAL_LOG_LEVEL,
    INSTANCE_ID,
    LLLM_ADMIN_EMAIL,
    LLLM_ADMIN_NAME,
    LLLM_ADMIN_PASSWORD,
    LLLM_AGENT_ACCOUNT,
    LLLM_AUTH_TRUSTED_EMAIL_HEADER,
    LLLM_BUILD_HASH,
    LLLM_NAME,
    LLLM_SECRET_KEY,
    LLLM_SESSION_COOKIE_SAME_SITE,
    LLLM_SESSION_COOKIE_SECURE,
    LLLM_STOP_JOBS_ON_SHUTDOWN,
    LOG_FORMAT,
    MAX_BODY_LOG_SIZE,
    PASSWORD_VALIDATION_HINT,
    REDIS_KEY_PREFIX,
    REDIS_URL,
    RESET_CONFIG_ON_START,
    SAFE_MODE,
    SCIM_TOKEN,
    VERSION,
    WEBSOCKET_HEARTBEAT_INTERVAL,
)
from local_llm.events import (
    EVENTS,
    delete_event_webhook,
    get_event_webhooks,
    migrate_legacy_webhook_config,
    publish_event,
    upsert_event_webhook,
)
from local_llm.events import (
    get_event_catalog as get_event_catalog_items,
)
from local_llm.internal.db import engine, get_async_session
from local_llm.models.access_grants import AccessGrants
from local_llm.models.channels import Channels
from local_llm.models.chats import ChatForm, Chats, admin_reaches_other_chats
from local_llm.models.config import Config
from local_llm.models.files import Files
from local_llm.models.functions import Functions
from local_llm.models.messages import Messages
from local_llm.models.models import Models, normalize_model_tags
from local_llm.models.users import Users
from local_llm.retrieval.vector.factory import VECTOR_DB_CLIENT
from local_llm.routers import (
    analytics,
    audio,
    auths,
    automations,
    benchmarks,
    calendar,
    channels,
    chats,
    configs,
    evaluations,
    files,
    folders,
    functions,
    groups,
    images,
    knowledge,
    memories,
    models,
    notes,
    notifications,
    ollama,
    openai,
    pipelines,
    prompts,
    push,
    retrieval,
    sandbox,
    scim,
    skills,
    tasks,
    terminals,
    tools,
    users,
    utils,
)
from local_llm.routers.retrieval import (
    get_ef,
    get_embedding_function,
    get_reranking_function,
    get_rf,
)
from local_llm.sandbox import lifespan as sandbox_lifespan
from local_llm.sandbox.kata import KataDockerBackend
from local_llm.socket.main import (
    MODELS,
    get_event_emitter,
    get_models_in_use,
    get_user_id_from_session_pool,
    periodic_session_pool_cleanup,
    periodic_token_sweep,
    periodic_usage_pool_cleanup,
)
from local_llm.socket.main import (
    app as socket_app,
)
from local_llm.tasks import (
    cleanup_task,
    create_task,
    has_active_tasks,
    list_task_ids_by_item_id,
    list_tasks,
    redis_task_command_listener,
    running_task_count,
    stop_all_tasks,
    stop_item_tasks,
    stop_task,
)  # Import from tasks.py
from local_llm.utils import logger, refresh
from local_llm.utils.access_control import has_permission
from local_llm.utils.access_control.folders import has_folder_write_access
from local_llm.utils.actions import chat_action as chat_action_handler
from local_llm.utils.agent_account import AgentGuardMiddleware, token_allowed_for_user
from local_llm.utils.anthropic import (
    anthropic_error_for_openai_response,
    convert_anthropic_to_openai_payload,
    convert_openai_to_anthropic_response,
    is_anthropic_messages_passthrough,
    openai_stream_to_anthropic_stream,
)
from local_llm.utils.asgi_middleware import AppHTTPMiddleware
from local_llm.utils.audit import AuditLevel, AuditLoggingMiddleware
from local_llm.utils.auth import (
    create_admin_user,
    decode_token,
    get_admin_user,
    get_http_authorization_cred,
    get_verified_user,
    is_valid_token,
)
from local_llm.utils.background import run_in_background
from local_llm.utils.chat import (
    chat_completed as chat_completed_handler,
)
from local_llm.utils.chat import (
    generate_chat_completion as chat_completion_handler,
)
from local_llm.utils.chat_id import (
    get_temporary_chat_session_id,
    is_saved_chat_id,
    is_temporary_chat_id,
)
from local_llm.utils.chat_variables import (
    normalize_chat_variables,
)
from local_llm.utils.client_disconnect import client_waits
from local_llm.utils.embeddings import generate_embeddings
from local_llm.utils.json_codec import JSONCodec
from local_llm.utils.local_models import hidden_from, mark_local, profile_aliases
from local_llm.utils.logger import start_logger
from local_llm.utils.middleware import (
    background_tasks_handler,
    build_chat_response_context,
    drain_approved_tool_calls,
    process_chat_payload,
    process_chat_response,
    publish_chat_failed,
)
from local_llm.utils.misc import get_response_error_detail, merge_model_params
from local_llm.utils.model_ids import strip_provider_model_prefix
from local_llm.utils.models import (
    check_model_access,
    get_all_base_models,
    get_all_models,
    get_filtered_models,
)
from local_llm.utils.oauth import (
    OAuthClientInformationFull,
    OAuthClientManager,
    OAuthManager,
    apply_connection_oauth_options,
    decrypt_data,
    encrypt_data,
    get_oauth_client_info_with_dynamic_client_registration,
    get_oauth_client_info_with_static_credentials,
    recover_static_oauth_client_metadata,
    resolve_oauth_client_info,
)
from local_llm.utils.plugin import install_tool_and_function_dependencies
from local_llm.utils.redis import get_redis_client
from local_llm.utils.session_pool import cleanup_response, get_client_timeout, get_session, stream_wrapper
from local_llm.utils.tool_approval import (
    ResolveToolCallForm,
    build_tool_approval_resume_payload,
    resolve_tool_call_output,
)
from local_llm.utils.tools import set_terminal_servers, set_tool_servers

if SAFE_MODE:
    print('SAFE MODE ENABLED')
    # Functions are deactivated in lifespan, before its first published event

logging.basicConfig(stream=sys.stdout, level=GLOBAL_LOG_LEVEL)
log = logging.getLogger(__name__)


async def emit_chat_list_event(metadata: dict, chat_id: str):
    if not is_saved_chat_id(chat_id):
        return

    event_emitter = await get_event_emitter(metadata, update_db=False)
    if event_emitter:
        folder_id = metadata.get('folder_id') or await Chats.get_chat_folder_id(chat_id, metadata.get('user_id'))
        await event_emitter({'type': 'chat:list', 'data': {'chat_id': chat_id, 'folder_id': folder_id}})


def backend_path_segments(routes) -> frozenset[str]:
    """The first path segment of every route and mount the backend serves itself (`api`, `ollama`, `ws`, ...).

    Read from the app's own route table, so a router added under a new prefix is covered without a list to
    keep in step (#1131). The catch-all mount at `/` contributes nothing. Each `include_router` is one
    entry in the table (FastAPI 0.165), so the routes are read through `iter_route_contexts`, which gives
    every route its full prefixed path.
    """
    segments = set()
    for route in iter_route_contexts(routes):
        first = (route.path or '').lstrip('/').split('/', 1)[0]
        if first and '{' not in first:
            segments.add(first)
    return frozenset(segments)


class SPAStaticFiles(StaticFiles):
    """The built web app, with its page for any unknown path so client-side routes load on reload.

    An unknown path under one of the backend's own prefixes (`/api/...`, `/ollama/...`) is a missing route,
    not a page, so it stays a 404 (FastAPI's JSON `{"detail": "Not Found"}`), as does a missing `.js` file.

    Every file served says how long to keep it. Without that a browser guesses from the file's age, and opens an old
    build for hours after a new one. The build names what is in `_astro/` by its content, so those files never
    change; the page and the rest are checked each time, a 304 when nothing did.
    """

    async def get_response(self, path: str, scope):
        kept = path.startswith('_astro/')
        try:
            response = await super().get_response(path, scope)
        except (HTTPException, StarletteHTTPException) as ex:
            if ex.status_code != 404 or path.endswith('.js') or self._is_backend_path(path, scope):
                raise ex
            response = await super().get_response('index.html', scope)
            kept = False
        # A build with a `404.html` answers with it here, instead of raising.
        kept = kept and response.status_code != 404
        response.headers['Cache-Control'] = 'public, max-age=31536000, immutable' if kept else 'no-cache'
        return response

    @staticmethod
    def _is_backend_path(path: str, scope) -> bool:
        app = scope.get('app')
        routes = getattr(getattr(app, 'router', None), 'routes', None)
        if routes is None:
            return False
        # Routes are all registered before the app serves; the count only guards a test app built up later.
        cached = getattr(app.state, '_backend_path_segments', None)
        if cached is None or cached[0] != len(routes):
            cached = (len(routes), backend_path_segments(routes))
            app.state._backend_path_segments = cached
        return path.lstrip('/').split('/', 1)[0] in cached[1]


if LOG_FORMAT != 'json':
    print(f'Local LLM v{VERSION}{f" (commit {LLLM_BUILD_HASH})" if LLLM_BUILD_HASH != "dev-build" else ""}')


async def require_redis(client, attempts: int = 20, delay: float = 0.5):
    """The Redis client, reachable, or a startup failure saying why.

    Redis holds session revocation: signing out, changing a password and an
    admin's password reset all record there which tokens stop working, and
    without it every issued token stays valid until it expires (four weeks by
    default) while the UI says "please sign in again". So the backend refuses
    to start without it rather than run with revocation silently off.
    `make backend` starts it (infra/docker-compose.yml) and sets REDIS_URL;
    the retries cover the moment between the container starting and
    accepting connections.
    """
    if client is None:
        raise RuntimeError(
            'REDIS_URL is not set. Redis is required: it holds session revocation, without which signing out '
            'and password changes revoke nothing. `make backend` starts it and sets REDIS_URL; a backend '
            'started by hand needs REDIS_URL=redis://127.0.0.1:6379/0 and the redis service in '
            'infra/docker-compose.yml running.'
        )
    last_error = None
    for _ in range(attempts):
        try:
            await client.ping()
            return client
        except Exception as e:  # connection refused while Redis starts
            last_error = e
            await asyncio.sleep(delay)
    raise RuntimeError(f'Redis at REDIS_URL is not reachable: {last_error}')


async def _enter_safe_mode() -> None:
    """Deactivate every function, or refuse to start: SAFE_MODE with them still active would run them."""
    if await Functions.deactivate_all_functions() is not True:
        raise RuntimeError(
            'SAFE_MODE is set but the functions could not be deactivated, so startup stops rather than run them. '
            'Check the database, or start without SAFE_MODE.'
        )
    log.warning('SAFE_MODE: every function is deactivated')


@asynccontextmanager
async def lifespan(app: FastAPI):
    # Store reference to main event loop for sync->async calls (e.g., embedding generation)
    # This allows sync functions to schedule work on the main loop without blocking health checks
    app.state.main_loop = asyncio.get_running_loop()

    if THREAD_POOL_SIZE and THREAD_POOL_SIZE > 0:
        # asyncio offloads bypass AnyIO's limiter, so configure both before the first offload.
        anyio.to_thread.current_default_thread_limiter().total_tokens = THREAD_POOL_SIZE
        app.state.main_loop.set_default_executor(
            ThreadPoolExecutor(
                max_workers=THREAD_POOL_SIZE,
                thread_name_prefix=THREAD_POOL_THREAD_NAME_PREFIX,
            )
        )

    app.state.instance_id = INSTANCE_ID
    start_logger()

    if SAFE_MODE:
        # First, before any other startup step: publishing an event dispatches
        # event functions, which SAFE_MODE exists to keep from running (#361).
        # The migrations ran at import, so the table is there.
        await _enter_safe_mode()

    # The vector store's client is created lazily (retrieval/vector/factory.py);
    # connect it now so a misconfigured store fails startup, not the first upload.
    await asyncio.to_thread(VECTOR_DB_CLIENT.resolve)

    if RESET_CONFIG_ON_START:
        await async_reset_config()

    await import_legacy_config_json()
    await seed_registered_defaults()
    await initialize_runtime_config(app)
    await migrate_legacy_webhook_config()
    # Uploads a restart cut off mid-processing would show as uploading forever (#309).
    if interrupted := await Files.fail_interrupted_processing():
        log.warning('Marked %s upload(s) interrupted by the last restart as failed', interrupted)
    await publish_event(app, EVENTS.SYSTEM_STARTUP_STARTED, source='system')

    # Create admin account from env vars if specified and no users exist
    if LLLM_ADMIN_EMAIL and LLLM_ADMIN_PASSWORD:
        if await create_admin_user(LLLM_ADMIN_EMAIL, LLLM_ADMIN_PASSWORD, LLLM_ADMIN_NAME):
            # Disable signup since we now have an admin
            await Config.upsert({'ui.enable_signup': False})

    if LLLM_AGENT_ACCOUNT:
        from local_llm.utils.agent_account import ensure_agent_account

        await ensure_agent_account()

    # This should be blocking (sync) so functions are not deactivated on first /get_models calls
    # when the first user lands on the / route.
    log.info('Installing external dependencies of functions and tools...')
    await install_tool_and_function_dependencies()

    refresh.clear_marker()
    app.state.redis = await require_redis(get_redis_client(async_mode=True))

    if app.state.redis is not None:
        app.state.redis_task_command_listener = asyncio.create_task(redis_task_command_listener(app))

    app.state.periodic_usage_pool_cleanup = asyncio.create_task(periodic_usage_pool_cleanup())
    app.state.periodic_session_pool_cleanup = asyncio.create_task(periodic_session_pool_cleanup())
    app.state.periodic_token_sweep = asyncio.create_task(periodic_token_sweep())

    from local_llm.utils.automations import scheduler_worker_loop

    app.state.scheduler_worker_loop = asyncio.create_task(scheduler_worker_loop(app))

    if await Config.get('models.base_models_cache'):
        try:
            await get_all_models(
                Request(
                    # Creating a mock request object to pass to get_all_models
                    {
                        'type': 'http',
                        'asgi.version': '3.0',
                        'asgi.spec_version': '2.0',
                        'method': 'GET',
                        'path': '/internal',
                        'query_string': b'',
                        'headers': Headers({}).raw,
                        'client': ('127.0.0.1', 12345),
                        'server': ('127.0.0.1', 80),
                        'scheme': 'http',
                        'app': app,
                    }
                ),
                None,
            )
        except Exception as e:
            log.warning(f'Failed to pre-fetch models at startup: {e}')

    # Pre-fetch tool server specs so the first request doesn't pay the latency cost
    if len(await Config.get('tool_server.connections', []) or []) > 0:
        mock_request = Request(
            {
                'type': 'http',
                'asgi.version': '3.0',
                'asgi.spec_version': '2.0',
                'method': 'GET',
                'path': '/internal',
                'query_string': b'',
                'headers': Headers({}).raw,
                'client': ('127.0.0.1', 12345),
                'server': ('127.0.0.1', 80),
                'scheme': 'http',
                'app': app,
            }
        )

        log.info('Initializing tool servers...')
        try:
            await set_tool_servers(mock_request)
            log.info('Initialized %s tool server(s)', len(app.state.TOOL_SERVERS))
        except Exception as e:
            log.warning(f'Failed to initialize tool servers at startup: {e}')

        try:
            await set_terminal_servers(mock_request)
            log.info('Initialized %s terminal server(s)', len(app.state.TERMINAL_SERVERS))
        except Exception as e:
            log.warning(f'Failed to initialize terminal servers at startup: {e}')

    # A pre-screen a dead backend left open still holds the GPU through its
    # orphan; close it before Serve, Tune or Tests can start beside it.
    await benchmarks.startup()

    # The code sandbox (docs/guides/sandbox.md): the app starts whether or not
    # this host can run sandboxes; the admin page and each call say why not.
    await sandbox_lifespan.start(app, KataDockerBackend(DATA_DIR / 'sandbox' / 'volumes'), DATA_DIR / 'sandbox')

    # Mark application as ready to accept traffic from a startup perspective.
    app.state.startup_complete = True
    await publish_event(app, EVENTS.SYSTEM_STARTUP_COMPLETED, source='system')

    yield

    await _shutdown(app)


async def _shutdown(app) -> None:
    """The lifespan's teardown, in order."""
    await publish_event(app, EVENTS.SYSTEM_SHUTDOWN_STARTED, source='system')

    # A refresh replaces this process: all of it stops but the served model.
    refreshing = refresh.take_marker()

    # Running chat replies first, while the HTTP pool, the database and a
    # served model they may be streaming from are still up: cancelled, each
    # saves what arrived as stopped. Closing the pool under them broke their
    # streams instead (#362). Sub-agent runs are in the same registry; Tests
    # jobs and tune sweeps are tasks of their own, and a served model is a
    # process that outlives this unless LLLM_STOP_JOBS_ON_SHUTDOWN stops it next.
    await stop_all_tasks(wait_seconds=10)

    if LLLM_STOP_JOBS_ON_SHUTDOWN:
        await benchmarks.shutdown(keep_served=refreshing)
    else:
        await benchmarks.stop_in_process_jobs()

    # After the chat replies, whose commands each end with their kill; running
    # sandboxes outlive a restart unless LLLM_STOP_JOBS_ON_SHUTDOWN is set, and
    # the next start's sweep stops them.
    await sandbox_lifespan.stop(app, stop_running=LLLM_STOP_JOBS_ON_SHUTDOWN)

    # Shutdown: clean up shared resources
    from local_llm.utils.session_pool import close_session

    await close_session()

    if hasattr(app.state, 'redis_task_command_listener'):
        app.state.redis_task_command_listener.cancel()

    app.state.periodic_usage_pool_cleanup.cancel()
    app.state.periodic_session_pool_cleanup.cancel()
    app.state.periodic_token_sweep.cancel()
    app.state.scheduler_worker_loop.cancel()

    await publish_event(app, EVENTS.SYSTEM_SHUTDOWN_COMPLETED, source='system')


app = FastAPI(
    title='local-llm',
    docs_url='/docs' if ENV == 'dev' else None,
    openapi_url='/openapi.json' if ENV == 'dev' else None,
    redoc_url=None,
    lifespan=lifespan,
)

# Used by readiness checks to gate traffic until startup work is done.
app.state.startup_complete = False

# For OIDC/OAuth2
oauth_manager = OAuthManager(app)
app.state.oauth_manager = oauth_manager

# For Integrations
oauth_client_manager = OAuthClientManager(app)
app.state.oauth_client_manager = oauth_client_manager

app.state.instance_id = None
app.state.redis = None
# The code sandbox's manager, set by the lifespan when this process runs one.
app.state.sandbox = None

app.state.LLLM_NAME = LLLM_NAME
app.state.EXTERNAL_PWA_MANIFEST_URL = EXTERNAL_PWA_MANIFEST_URL


########################################
#
# OPENTELEMETRY
#
########################################

if ENABLE_OTEL:
    from local_llm.utils.telemetry.setup import setup as setup_opentelemetry

    setup_opentelemetry(app=app, db_engine=engine)


########################################
#
# OLLAMA
#
########################################


app.state.OLLAMA_MODELS = {}

########################################
#
# OPENAI
#
########################################


app.state.OPENAI_MODELS = {}

########################################
#
# TOOL SERVERS
#
########################################

app.state.TOOL_SERVERS = []

########################################
#
# TERMINAL SERVER
#
########################################

app.state.TERMINAL_SERVERS = []

########################################
#
# DIRECT CONNECTIONS
#
########################################


########################################
#
# SCIM
#
########################################

app.state.ENABLE_SCIM = ENABLE_SCIM
app.state.SCIM_TOKEN = SCIM_TOKEN

########################################
#
# MODELS
#
########################################

app.state.BASE_MODELS = []

########################################
#
# WEBUI
#
########################################


async def migrate_legacy_access_control() -> list[dict]:
    """Migrate legacy access_control to access_grants in tool servers and arena models; returns the connections.

    A connection's `config` or an arena model's `meta` stored as null is read
    as empty and stored back as `{}`. `c.get('config', {})` gave None for one,
    and `'access_control' in None` stopped the backend starting (#363); later
    readers of the stored value would meet the same None.
    """
    from local_llm.utils.access_control import migrate_access_control

    connections = await Config.get('tool_server.connections', []) or []
    repaired = False
    for connection in connections:
        if connection.get('config') is None:
            connection['config'] = {}
            repaired = True
    if repaired or any('access_control' in c['config'] for c in connections):
        for connection in connections:
            migrate_access_control(connection['config'])
        await Config.upsert({'tool_server.connections': connections})

    arena_models = await Config.get('evaluation.arena.models', []) or []
    repaired = False
    for model in arena_models:
        if model.get('meta') is None:
            model['meta'] = {}
            repaired = True
    if repaired or any('access_control' in m['meta'] for m in arena_models):
        for model in arena_models:
            migrate_access_control(model['meta'])
        await Config.upsert({'evaluation.arena.models': arena_models})

    return connections


async def initialize_runtime_config(app: FastAPI):
    # Migrate legacy access_control → access_grants on boot.
    connections = await migrate_legacy_access_control()

    for tool_server_connection in connections:
        if tool_server_connection.get('type', 'openapi') == 'mcp':
            server_id = (tool_server_connection.get('info') or {}).get('id')
            auth_type = tool_server_connection.get('auth_type', 'none')

            if server_id and auth_type in ('oauth_2.1', 'oauth_2.1_static'):
                try:
                    oauth_client_info = resolve_oauth_client_info(tool_server_connection)
                    oauth_client_info = await recover_static_oauth_client_metadata(
                        tool_server_connection, oauth_client_info
                    )
                    oauth_client_info = apply_connection_oauth_options(tool_server_connection, oauth_client_info)
                    app.state.oauth_client_manager.add_client(
                        f'mcp:{server_id}',
                        OAuthClientInformationFull(**oauth_client_info),
                    )
                except InvalidToken:
                    log.error(
                        'Error adding OAuth client for MCP tool server %s: InvalidToken. '
                        'Stored OAuth client data is invalid; reconnect this tool server.',
                        server_id,
                    )
                except Exception as e:
                    log.error(
                        'Error adding OAuth client for MCP tool server %s: %s',
                        server_id,
                        f'{type(e).__name__}: {e}' if str(e) else type(e).__name__,
                    )

    app.state.EMBEDDING_FUNCTION = None
    app.state.RERANKING_FUNCTION = None
    app.state.ef = None
    app.state.rf = None
    app.state.YOUTUBE_LOADER_TRANSLATION = None

    try:
        rag_config = await Config.get_many(
            'rag.embedding_engine',
            'rag.embedding_model',
            'rag.enable_hybrid_search',
            'rag.bypass_embedding_and_retrieval',
            'rag.reranking_engine',
            'rag.reranking_model',
            'rag.external_reranker_url',
            'rag.external_reranker_api_key',
            'rag.external_reranker_timeout',
        )
        app.state.ef = get_ef(rag_config.get('rag.embedding_engine'), rag_config.get('rag.embedding_model'))
        if rag_config.get('rag.enable_hybrid_search') and not rag_config.get('rag.bypass_embedding_and_retrieval'):
            app.state.rf = get_rf(
                rag_config.get('rag.reranking_engine'),
                rag_config.get('rag.reranking_model'),
                rag_config.get('rag.external_reranker_url'),
                rag_config.get('rag.external_reranker_api_key'),
                rag_config.get('rag.external_reranker_timeout'),
            )
        else:
            app.state.rf = None
    except Exception as e:
        log.error(f'Error updating models: {e}')
        app.state.rf = None

    rag_config = await Config.get_many(
        'rag.embedding_engine',
        'rag.embedding_model',
        'rag.openai.api_base_url',
        'rag.ollama.base_url',
        'rag.azure_openai.base_url',
        'rag.openai.api_key',
        'rag.ollama.api_key',
        'rag.azure_openai.api_key',
        'rag.embedding_batch_size',
        'rag.azure_openai.api_version',
        'rag.enable_async_embedding',
        'rag.embedding_concurrent_requests',
        'rag.reranking_engine',
        'rag.reranking_model',
        'rag.reranking_batch_size',
    )
    embedding_engine = rag_config.get('rag.embedding_engine')
    app.state.EMBEDDING_FUNCTION = get_embedding_function(
        embedding_engine,
        rag_config.get('rag.embedding_model'),
        embedding_function=app.state.ef,
        url=(
            rag_config.get('rag.openai.api_base_url')
            if embedding_engine == 'openai'
            else (
                rag_config.get('rag.ollama.base_url')
                if embedding_engine == 'ollama'
                else rag_config.get('rag.azure_openai.base_url')
            )
        ),
        key=(
            rag_config.get('rag.openai.api_key')
            if embedding_engine == 'openai'
            else (
                rag_config.get('rag.ollama.api_key')
                if embedding_engine == 'ollama'
                else rag_config.get('rag.azure_openai.api_key')
            )
        ),
        embedding_batch_size=rag_config.get('rag.embedding_batch_size'),
        azure_api_version=(
            rag_config.get('rag.azure_openai.api_version') if embedding_engine == 'azure_openai' else None
        ),
        enable_async=rag_config.get('rag.enable_async_embedding'),
        concurrent_requests=rag_config.get('rag.embedding_concurrent_requests'),
    )

    app.state.RERANKING_FUNCTION = get_reranking_function(
        rag_config.get('rag.reranking_engine'),
        rag_config.get('rag.reranking_model'),
        reranking_function=app.state.rf,
        reranking_batch_size=rag_config.get('rag.reranking_batch_size'),
    )


########################################
#
# CODE EXECUTION
#
########################################


########################################
#
# IMAGES
#
########################################


########################################
#
# AUDIO
#
########################################


app.state.faster_whisper_model = None
app.state.speech_synthesiser = None
app.state.speech_speaker_embeddings_dataset = None


########################################
#
# TASKS
#
########################################


########################################
#
# WEBUI
#
########################################

app.state.MODELS = MODELS

# Add the middleware to the app
try:
    audit_level = AuditLevel(AUDIT_LOG_LEVEL)
except ValueError as e:
    logger.error(f'Invalid audit level: {AUDIT_LOG_LEVEL}. Error: {e}')
    audit_level = AuditLevel.NONE

# Innermost of the HTTP middlewares, so it reads response bodies before audit
# and compression do: the settings the test agent account reads come back with
# their secrets blanked. Its writes to settings and users are refused earlier,
# in get_current_user (utils/agent_account.py).
app.add_middleware(AgentGuardMiddleware)

# Added before CompressMiddleware so audit sits inside compression and
# captures response bodies before they are compressed (last added runs
# outermost).
if audit_level != AuditLevel.NONE:
    app.add_middleware(
        AuditLoggingMiddleware,
        audit_level=audit_level,
        excluded_paths=AUDIT_EXCLUDED_PATHS,
        included_paths=AUDIT_INCLUDED_PATHS,
        audit_get_requests=ENABLE_AUDIT_GET_REQUESTS,
        max_body_size=MAX_BODY_LOG_SIZE,
    )

if ENABLE_COMPRESSION_MIDDLEWARE:
    app.add_middleware(CompressMiddleware)


# All HTTP middlewares below are pure-ASGI implementations. The previous
# `BaseHTTPMiddleware` / `@app.middleware('http')` versions wrapped the
# downstream app in an anyio task group whose cancel scope cancelled
# in-flight DB calls (and any other awaits) on client disconnect /
# response completion — which surfaced as noisy SQLAlchemy
# `terminate_force_close` tracebacks under aiosqlite and as random
# CancelledError storms across the request path. See
# `local_llm.utils.asgi_middleware` for the rationale.
app.add_middleware(AppHTTPMiddleware)


app.add_middleware(
    CORSMiddleware,
    allow_origins=CORS_ALLOW_ORIGIN,
    # Never with '*': Starlette answers a credentialed request from any origin
    # by echoing that origin back, which is the same as trusting all of them.
    # And not with no origins either, which would only add a stray header.
    allow_credentials=bool(CORS_ALLOW_ORIGIN) and CORS_ALLOW_ORIGIN != ['*'],
    allow_methods=['*'],
    allow_headers=['*'],
)


app.mount('/ws', socket_app)


app.include_router(ollama.router, prefix='/ollama', tags=['ollama'])
app.include_router(openai.router, prefix='/openai', tags=['openai'])


app.include_router(pipelines.router, prefix='/api/v1/pipelines', tags=['pipelines'])
app.include_router(tasks.router, prefix='/api/v1/tasks', tags=['tasks'])
app.include_router(images.router, prefix='/api/v1/images', tags=['images'])

app.include_router(audio.router, prefix='/api/v1/audio', tags=['audio'])
app.include_router(retrieval.router, prefix='/api/v1/retrieval', tags=['retrieval'])

app.include_router(configs.router, prefix='/api/v1/configs', tags=['configs'])

app.include_router(auths.router, prefix='/api/v1/auths', tags=['auths'])
app.include_router(users.router, prefix='/api/v1/users', tags=['users'])


app.include_router(channels.router, prefix='/api/v1/channels', tags=['channels'])
app.include_router(chats.router, prefix='/api/v1/chats', tags=['chats'])
app.include_router(notes.router, prefix='/api/v1/notes', tags=['notes'])


app.include_router(models.router, prefix='/api/v1/models', tags=['models'])
app.include_router(notifications.router, prefix='/api/v1/notifications', tags=['notifications'])
app.include_router(push.router, prefix='/api/v1/push', tags=['push'])
app.include_router(knowledge.router, prefix='/api/v1/knowledge', tags=['knowledge'])
app.include_router(prompts.router, prefix='/api/v1/prompts', tags=['prompts'])
app.include_router(tools.router, prefix='/api/v1/tools', tags=['tools'])
app.include_router(skills.router, prefix='/api/v1/skills', tags=['skills'])

app.include_router(memories.router, prefix='/api/v1/memories', tags=['memories'])
app.include_router(folders.router, prefix='/api/v1/folders', tags=['folders'])
app.include_router(groups.router, prefix='/api/v1/groups', tags=['groups'])
app.include_router(files.router, prefix='/api/v1/files', tags=['files'])
app.include_router(functions.router, prefix='/api/v1/functions', tags=['functions'])
app.include_router(evaluations.router, prefix='/api/v1/evaluations', tags=['evaluations'])
if ENABLE_ADMIN_ANALYTICS:
    app.include_router(analytics.router, prefix='/api/v1/analytics', tags=['analytics'])
app.include_router(utils.router, prefix='/api/v1/utils', tags=['utils'])
app.include_router(terminals.router, prefix='/api/v1/terminals', tags=['terminals'])
app.include_router(automations.router, prefix='/api/v1/automations', tags=['automations'])
app.include_router(sandbox.router, prefix='/api/v1/sandbox', tags=['sandbox'])
app.include_router(benchmarks.router, prefix='/api/v1/benchmarks', tags=['benchmarks'])
app.include_router(calendar.router, prefix='/api/v1/calendars', tags=['calendars'])

# SCIM 2.0 API for identity management
if ENABLE_SCIM:
    app.include_router(scim.router, prefix='/api/v1/scim/v2', tags=['scim'])


##################################
#
# Chat Endpoints
#
##################################


@app.get('/api/models')
@app.get('/api/v1/models')  # Experimental: Compatibility with OpenAI API
async def get_models(request: Request, refresh: bool = False, user=Depends(get_verified_user)):
    all_models = await get_all_models(request, refresh=refresh, user=user)

    # Filter out filter pipelines
    models = [
        model for model in all_models if not ('pipeline' in model and model['pipeline'].get('type', None) == 'filter')
    ]

    # Chat requests resolve models by ID from request.app.state.MODELS, where
    # duplicate IDs collapse to the last model. Return the same effective list.
    models = list({model['id']: model for model in models}.values())

    # Local models carry whether they are being served; only an admin can
    # serve one, so nobody else is shown one that is not (#1240).
    mark_local(models, await profile_aliases())

    # Access-filter first so the per-model payload work below only runs for
    # models the caller can actually see.
    models = await get_filtered_models(models, user)
    models = [model for model in models if not hidden_from(model, user)]

    for model in models:
        info = model.get('info') if isinstance(model.get('info'), dict) else {}
        meta = info.get('meta') if isinstance(info.get('meta'), dict) else {}

        # Remove profile image URL to reduce payload size
        meta.pop('profile_image_url', None)

        if 'tags' in meta:
            meta['tags'] = normalize_model_tags(meta['tags'])

        tags = normalize_model_tags(meta.get('tags')) + normalize_model_tags(model.get('tags'))
        model['tags'] = list({tag['name']: tag for tag in tags}.values())

    model_order_list = await Config.get('ui.model_order_list')
    if model_order_list:
        model_order_dict = {model_id: i for i, model_id in enumerate(model_order_list)}
        # Sort models by order list priority, with fallback for those not in the list
        models.sort(
            key=lambda model: (
                model_order_dict.get(model.get('id', ''), float('inf')),
                (model.get('name', '') or ''),
            )
        )

    if log.isEnabledFor(logging.DEBUG):
        log.debug(
            '/api/models returned filtered models accessible to the user: '
            f'{JSONCodec.dumps([model.get("id") for model in models])}'
        )
    return {'data': models}


@app.get('/api/models/base')
async def get_base_models(request: Request, user=Depends(get_admin_user)):
    models = await get_all_base_models(request, user=user)
    return {'data': models}


class ModelUnloadForm(BaseModel):
    model: str


@app.post('/api/models/unload')
async def unload_model(request: Request, form_data: ModelUnloadForm, user=Depends(get_admin_user)):
    """
    Unified model unload endpoint.
    Resolves the provider that owns the model and calls its native unload mechanism.
    Supports: Ollama (keep_alive=0) and llama.cpp (/models/unload).
    """
    model_id = form_data.model

    ollama_models = getattr(request.app.state, 'OLLAMA_MODELS', None) or {}
    openai_models = getattr(request.app.state, 'OPENAI_MODELS', None) or {}

    seen = set()
    while model_id not in ollama_models and model_id not in openai_models and model_id not in seen:
        seen.add(model_id)
        model_info = await Models.get_model_by_id(model_id)
        if not model_info or not model_info.base_model_id:
            break
        model_id = model_info.base_model_id

    # --- Ollama provider ---
    if model_id in ollama_models:
        ollama_config = await Config.get_many('ollama.base_urls', 'ollama.api_configs')
        ollama_base_urls = ollama_config.get('ollama.base_urls') or []
        ollama_api_configs = ollama_config.get('ollama.api_configs') or {}
        url_indices = ollama_models[model_id].get('urls', [])
        errors = []
        for idx in url_indices:
            url = ollama_base_urls[idx]
            api_config = ollama.resolve_api_config(ollama_api_configs, idx, url)  # a null entry reads as empty (#632)
            key = api_config.get('key', None)

            prefix_id = api_config.get('prefix_id', None)
            actual_model = strip_provider_model_prefix(model_id, prefix_id)

            payload = JSONCodec.dumps({'model': actual_model, 'keep_alive': 0, 'prompt': ''})

            try:
                timeout = aiohttp.ClientTimeout(total=30)
                async with aiohttp.ClientSession(timeout=timeout, trust_env=True) as session:
                    headers = {
                        'Content-Type': 'application/json',
                        **({'Authorization': f'Bearer {key}'} if key else {}),
                    }
                    async with session.post(
                        f'{url}/api/generate',
                        data=payload,
                        headers=headers,
                    ) as r:
                        if not r.ok:
                            errors.append({'url_idx': idx, 'error': await r.text()})
            except Exception as e:
                log.exception(f'Failed to unload model on Ollama node {idx}: {e}')
                errors.append({'url_idx': idx, 'error': str(e)})

        if errors:
            raise HTTPException(
                status_code=500,
                detail=f'Failed to unload model on {len(errors)} node(s): {errors}',
            )
        return {'status': True}

    # --- OpenAI-compatible providers ---
    if model_id in openai_models:
        openai_config = await Config.get_many('openai.api_configs', 'openai.api_base_urls', 'openai.api_keys')
        openai_api_configs = openai_config.get('openai.api_configs') or {}
        openai_base_urls = openai_config.get('openai.api_base_urls') or []
        openai_api_keys = openai_config.get('openai.api_keys') or []
        model_info = openai_models[model_id]
        idx = model_info.get('urlIdx')
        base_url = openai_base_urls[idx]
        api_config = openai.resolve_api_config(openai_api_configs, idx, base_url)  # a null entry reads as empty (#632)
        provider = api_config.get('provider', '')
        key = openai_api_keys[idx] if idx < len(openai_api_keys) else ''

        if provider == 'llama.cpp':
            root_url = base_url.rstrip('/').removesuffix('/v1')
            actual_model = strip_provider_model_prefix(model_id, api_config.get('prefix_id'))
            try:
                timeout = aiohttp.ClientTimeout(total=30)
                async with aiohttp.ClientSession(timeout=timeout, trust_env=True) as session:
                    headers = {
                        'Content-Type': 'application/json',
                        **({'Authorization': f'Bearer {key}'} if key else {}),
                    }
                    async with session.post(
                        f'{root_url}/models/unload',
                        json={'model': actual_model},
                        headers=headers,
                    ) as r:
                        if not r.ok:
                            detail = await r.text()
                            raise HTTPException(status_code=r.status, detail=detail)
                        return await r.json()
            except HTTPException:
                raise
            except Exception as e:
                log.exception(f'Failed to unload model via llama.cpp: {e}')
                raise HTTPException(status_code=500, detail=str(e))
        else:
            raise HTTPException(
                status_code=400,
                detail=f'Provider "{provider or "default"}" does not support model unloading',
            )

    raise HTTPException(status_code=404, detail=f'Model "{model_id}" not found')


##################################
# Embeddings
##################################


@app.post('/api/embeddings')
@app.post('/api/v1/embeddings')  # Experimental: Compatibility with OpenAI API
async def embeddings(request: Request, form_data: dict, user=Depends(get_verified_user)):
    """
    OpenAI-compatible embeddings endpoint.

    This handler:
      - Performs user/model checks and dispatches to the correct backend.
      - Supports OpenAI, Ollama, arena models, pipelines, and any compatible provider.

    Args:
        request (Request): Request context.
        form_data (dict): OpenAI-like payload (e.g., {"model": "...", "input": [...]})
        user (UserModel): Authenticated user.

    Returns:
        dict: OpenAI-compatible embeddings response.
    """
    # Make sure models are loaded in app state
    if not request.app.state.MODELS:
        await get_all_models(request, user=user)
    # Use generic dispatcher in utils.embeddings
    return await generate_embeddings(request, form_data, user)


async def _set_direct_model(request: Request, model_item: dict, user) -> None:
    model_meta = (model_item.get('info') or {}).get('meta') or {}
    knowledge_items = model_meta.get('knowledge')
    if knowledge_items:
        from local_llm.utils.access_control.files import get_accessible_folder_files

        model_meta['knowledge'] = await get_accessible_folder_files(knowledge_items, user)
    request.state.direct = True
    request.state.model = model_item


async def _default_fallback_model(request: Request) -> dict | None:
    """The first of the admin's default models, to stand in for a custom model whose base is gone."""
    fallback_model_id = next(
        (
            model_id.strip()
            for model_id in ((await Config.get('ui.default_models')) or '').split(',')
            if model_id.strip()
        ),
        None,
    )
    return request.app.state.MODELS.get(fallback_model_id) if fallback_model_id else None


async def _resolve_chat_model(request: Request, model_id: str, model_item: dict, user):
    """The model to run, its stored info, the fallback for a missing base model, and whether the base is missing."""
    if model_item.get('direct', False):
        await _set_direct_model(request, model_item, user)
        return model_item, None, None, False

    if model_id not in request.app.state.MODELS:
        raise Exception('Model not found')

    model = request.app.state.MODELS[model_id]
    model_info = await Models.get_model_by_id(model_id)
    missing_base_model = bool(
        model_info and model_info.base_model_id and model_info.base_model_id not in request.app.state.MODELS
    )
    fallback_model = None
    if missing_base_model and ENABLE_CUSTOM_MODEL_FALLBACK:
        fallback_model = await _default_fallback_model(request)

    # Check if user has access to the model
    if not BYPASS_MODEL_ACCESS_CONTROL and (user.role != 'admin' or not BYPASS_ADMIN_ACCESS_CONTROL):
        access_model_info = (
            model_info.model_copy(update={'base_model_id': None}) if fallback_model is not None else model_info
        )
        await check_model_access(user, model, model_info=access_model_info)
        if fallback_model is not None:
            await check_model_access(user, fallback_model)
    return model, model_info, fallback_model, missing_base_model


# The request fields a model's own settings change (_merge_chat_params, _chat_stream_params).
_MODEL_SET_FIELDS = ('params', 'stream', 'stream_options')


async def _merge_chat_params(form_data: dict, model_info) -> dict:
    """Merge global defaults, the model's own params and the request's into form_data; return the model's."""
    # Model params: global defaults as base, per-model overrides win
    default_model_params = copy.deepcopy(await Config.get('models.default_params', {}) or {})
    model_info_params = merge_model_params(
        default_model_params,
        model_info.params.model_dump() if model_info and model_info.params else {},
    )
    # "" is a cleared field (chat params saved before #200's fix still hold
    # it, and the tool-approval resume sends them as stored): not a value.
    request_params = {
        key: value for key, value in (form_data.get('params') or {}).items() if value is not None and value != ''
    }
    if model_info_params or request_params:
        form_data['params'] = merge_model_params(model_info_params, request_params)
    return model_info_params


def _chat_stream_params(form_data: dict, model_info_params: dict, model_capabilities: dict) -> dict:
    """Set the stream options form_data needs and return the chat params the response handler reads."""
    params = form_data.get('params', {})
    chat_params = {
        'stream_delta_chunk_size': params.get('stream_delta_chunk_size'),
        'reasoning_tags': params.get('reasoning_tags'),
        'compact_token_threshold': params.get('compact_token_threshold'),
    }

    if model_info_params.get('stream_response') is not None:
        form_data['stream'] = model_info_params.get('stream_response')

    # Providers only report token counts when asked, so ask on every caller's behalf.
    if form_data.get('stream') and model_capabilities.get('usage'):
        form_data['stream_options'] = {**(form_data.get('stream_options') or {}), 'include_usage': True}

    if model_info_params.get('stream_delta_chunk_size'):
        chat_params['stream_delta_chunk_size'] = model_info_params.get('stream_delta_chunk_size')
    for key in ('reasoning_tags', 'compact_token_threshold'):
        if model_info_params.get(key) is not None:
            chat_params[key] = model_info_params.get(key)
    return chat_params


def _metadata_params(form_data: dict, model_info_params: dict, chat_params: dict, tool_approval_mode: str) -> dict:
    """The params one model's reply carries in its metadata."""
    return {
        **chat_params,
        'function_calling': (
            form_data.get('params', {}).get('function_calling') or model_info_params.get('function_calling') or 'native'
        ),
        'tool_approval_mode': tool_approval_mode,
    }


def _pop_message_ids(form_data: dict, model_id: str) -> list[dict]:
    """The {model_id, message_id} entry for each model answering, from form_data."""
    # Supports both the new array format and legacy dict format for backward compat.
    message_ids = form_data.pop('message_ids', None)
    if isinstance(message_ids, list):
        # New format: [{"model_id": ..., "message_id": ...}, ...]
        form_data.pop('id', None)
        return message_ids
    if isinstance(message_ids, dict):
        # Legacy dict format: {model_id: message_id} — convert to list
        form_data.pop('id', None)
        return [{'model_id': k, 'message_id': v} for k, v in message_ids.items()]
    # Single-model fallback
    return [{'model_id': model_id, 'message_id': form_data.pop('id', None)}]


async def _chat_variables(chat_variables, chat_id: str) -> dict:
    if chat_variables is None:
        existing_chat = await Chats.get_chat_by_id(chat_id) if is_saved_chat_id(chat_id) else None
        chat_variables = existing_chat.variables if existing_chat else {}
    return normalize_chat_variables(chat_variables)


async def _allowed_tool_servers(tool_servers, user):
    # Drop tool_servers if caller lacks features.direct_tool_servers —
    # mirrors the storage-side strip in user/settings/update.
    if (
        tool_servers
        and user.role != 'admin'
        and not await has_permission(
            user.id,
            'features.direct_tool_servers',
            await Config.get('user.permissions'),
        )
    ):
        return None
    return tool_servers


async def _tool_approval_mode(form_data: dict, chat_id: str, automation_id) -> str:
    # Automations and channels have nobody to ask, so their tool calls always run.
    if automation_id or chat_id.startswith('channel:'):
        return 'full'
    if await Config.get('chat.tool_permissions.enable', False):
        return form_data.get('params', {}).get('tool_approval_mode') or 'full'
    return 'full'


async def _check_channel_write(chat_id: str, user, message_ids: list[dict]) -> None:
    """A channel: branch needs write access on the channel, and each message_id must be the caller's own there."""
    channel = await Channels.get_channel_by_id(chat_id.removeprefix('channel:'))
    if not channel:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=ERROR_MESSAGES.NOT_FOUND,
        )
    if user.role != 'admin':
        if channel.type in ['group', 'dm']:
            can_write = await Channels.is_user_channel_member(channel.id, user.id)
        else:
            can_write = await AccessGrants.has_access(
                user_id=user.id,
                resource_type='channel',
                resource_id=channel.id,
                permission='write',
            )
        if not can_write:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=ERROR_MESSAGES.DEFAULT(),
            )
    for entry in message_ids:
        target_message_id = entry.get('message_id')
        if not target_message_id:
            continue
        target_message = await Messages.get_message_by_id(target_message_id)
        if target_message and (
            target_message.channel_id != channel.id
            # Write access is not authorship — block cross-member edits.
            or (user.role != 'admin' and target_message.user_id != user.id)
        ):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=ERROR_MESSAGES.DEFAULT(),
            )


def _assistant_placeholder(target_model_id: str, assistant_message_id: str, entry: dict, user_message_id) -> dict:
    assistant_message = {
        'id': assistant_message_id,
        'parentId': user_message_id,
        'childrenIds': [],
        'role': 'assistant',
        'content': '',
        'done': False,
        'model': target_model_id,
        'timestamp': int(time.time()),
    }
    # Preserve the side-by-side column index so duplicate
    # models don't collapse into one another on reload.
    if entry.get('modelIdx') is not None:
        assistant_message['modelIdx'] = entry['modelIdx']
    return assistant_message


async def _insert_user_message_files(chat_id: str, message_id, user_message: dict, user_id: str) -> None:
    # Insert chat files from user message if any
    user_message_files = user_message.get('files', [])
    if user_message_files:
        try:
            await Chats.insert_chat_files(
                chat_id,
                message_id,
                [file_item.get('id') for file_item in user_message_files if file_item.get('type') == 'file'],
                user_id,
            )
        except Exception as e:
            log.debug('Error inserting chat files: %s', e)


async def _publish_message_created(request: Request, user, message_id: str, data: dict) -> None:
    await publish_event(
        request,
        EVENTS.MESSAGE_CREATED,
        actor=user,
        subject_id=message_id,
        data=data,
    )


async def _start_initial_title_generation(
    request: Request, form_data: dict, user, metadata: dict, message_id: str, task
) -> None:
    """Title a new chat in the background, from its first assistant message, as soon as it exists."""
    title_metadata = {
        **metadata,
        'message_id': message_id,
    }
    event_emitter = await get_event_emitter(title_metadata, update_db=False)
    title_ctx = {
        'request': request,
        'form_data': form_data,
        'user': user,
        'metadata': title_metadata,
        'tasks': {TASKS.TITLE_GENERATION: task},
        'event_emitter': event_emitter,
    }

    async def run_initial_title_generation():
        try:
            await background_tasks_handler(title_ctx)
        except Exception as e:
            log.debug('Error generating initial chat title: %s', e)

    run_in_background(run_initial_title_generation())


async def _create_chat(
    request: Request, form_data: dict, user, metadata: dict, message_ids: list[dict], chat_variables: dict, title_task
) -> None:
    """Persist a new chat with its user message and an assistant placeholder per model, and announce it."""
    chat_id = metadata['chat_id']

    # The chat created below is persisted with this folder_id.
    folder_id = metadata['folder_id']
    if folder_id is not None and not await has_folder_write_access(user.id, folder_id):
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=ERROR_MESSAGES.NOT_FOUND,
        )

    # Build the full history upfront with ALL assistant placeholders
    user_message = metadata.get('user_message') or {}
    user_message_id = user_message.get('id') if user_message else None

    history_messages = {}
    all_assistant_ids = [entry['message_id'] for entry in message_ids if entry.get('message_id')]

    if user_message_id and user_message:
        user_message['childrenIds'] = all_assistant_ids
        history_messages[user_message_id] = user_message

    for entry in message_ids:
        target_model_id = entry['model_id']
        assistant_message_id = entry['message_id']
        if assistant_message_id:
            history_messages[assistant_message_id] = _assistant_placeholder(
                target_model_id, assistant_message_id, entry, user_message_id
            )

    await Chats.insert_new_chat(
        chat_id,
        user.id,
        ChatForm(
            chat={
                'id': chat_id,
                'title': 'New Chat',
                'models': [entry['model_id'] for entry in message_ids],
                'history': {
                    'currentId': all_assistant_ids[0] if all_assistant_ids else user_message_id,
                    'messages': history_messages,
                },
                'messages': [
                    {'role': 'user', 'content': user_message.get('content', '')},
                ]
                if user_message_id
                else [],
                'files': metadata.get('files') or [],
                'tags': [],
                'timestamp': int(time.time() * 1000),
            },
            variables=chat_variables,
            folder_id=metadata.get('folder_id'),
        ),
    )
    await publish_event(
        request,
        EVENTS.CHAT_CREATED,
        actor=user,
        subject_id=chat_id,
        data={'title': 'New Chat'},
    )
    await emit_chat_list_event(metadata, chat_id)
    if user_message_id:
        await _publish_message_created(
            request,
            user,
            user_message_id,
            {'chat_id': chat_id, 'role': 'user', 'content_preview': user_message.get('content', '')[:300]},
        )
    for entry in message_ids:
        assistant_message_id = entry.get('message_id')
        if assistant_message_id:
            await _publish_message_created(
                request,
                user,
                assistant_message_id,
                {'chat_id': chat_id, 'role': 'assistant', 'model': entry.get('model_id')},
            )

    await _insert_user_message_files(chat_id, user_message_id, user_message, user.id)

    if title_task is not None and all_assistant_ids:
        await _start_initial_title_generation(request, form_data, user, metadata, all_assistant_ids[0], title_task)


async def _save_user_message(request: Request, user, metadata: dict, chat_id: str, user_message: dict) -> None:
    """Persist a follow-up's user message, announce it, and hang it under the message it replies to."""
    await Chats.upsert_message_to_chat_by_id_and_message_id(
        chat_id,
        user_message['id'],
        user_message,
    )
    await emit_chat_list_event({**metadata, 'message_id': user_message['id']}, chat_id)
    await _publish_message_created(
        request,
        user,
        user_message['id'],
        {
            'chat_id': chat_id,
            'role': user_message.get('role', 'user'),
            'content_preview': user_message.get('content', '')[:300],
        },
    )
    # A real user message cancels the chat's waiting timers; sub-agent and internal turns don't.
    if not getattr(request.state, 'internal', False) and not (user_message.get('meta') or {}).get('internal'):
        try:
            from local_llm.utils.timers import cancel_timers_for_chat

            await cancel_timers_for_chat(chat_id, 'chat.user_message', user.id)
        except Exception:
            log.exception('Failed to cancel chat.user_message timers for chat %s', chat_id)

    # Link grandparent → user message (childrenIds)
    grandparent_id = user_message.get('parentId')
    if grandparent_id:
        grandparent = await Chats.get_message_by_id_and_message_id(chat_id, grandparent_id)
        if grandparent:
            child_ids = grandparent.get('childrenIds', [])
            if user_message['id'] not in child_ids:
                child_ids.append(user_message['id'])
                await Chats.upsert_message_to_chat_by_id_and_message_id(
                    chat_id, grandparent_id, {'childrenIds': child_ids}
                )


async def _link_assistant_messages(chat_id: str, user_message_id, all_assistant_ids: list[str]) -> None:
    # Link user message → all assistant messages (childrenIds)
    if not (user_message_id and all_assistant_ids):
        return
    existing_user_message = await Chats.get_message_by_id_and_message_id(chat_id, user_message_id)
    if existing_user_message:
        child_ids = existing_user_message.get('childrenIds', [])
        for assistant_id in all_assistant_ids:
            if assistant_id not in child_ids:
                child_ids.append(assistant_id)
        await Chats.upsert_message_to_chat_by_id_and_message_id(
            chat_id,
            user_message_id,
            {'childrenIds': child_ids},
        )


async def _persist_follow_up(request: Request, user, metadata: dict, message_ids: list[dict], chat_variables: dict):
    """Save a follow-up in an existing chat: its fields, user message, files and assistant placeholders."""
    chat_id = metadata['chat_id']
    # Existing chat — verify ownership
    if not await Chats.is_chat_owner(chat_id, user.id) and not admin_reaches_other_chats(user):
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=ERROR_MESSAGES.DEFAULT(),
        )

    user_message = metadata.get('user_message') or {}
    selected_chat_models = user_message.get('models') if isinstance(user_message, dict) else None
    if not isinstance(selected_chat_models, list) or not selected_chat_models:
        selected_chat_models = [entry.get('model_id') for entry in message_ids if entry.get('model_id')]

    # Persist chat-level fields the frontend used to save on every message.
    # The old frontend saveChatHandler did this on every message;
    # now the backend owns persistence.
    chat_files = metadata.get('files')
    chat_fields = {}
    if chat_files is not None:
        chat_fields['files'] = chat_files
    if selected_chat_models:
        chat_fields['models'] = selected_chat_models
    if chat_fields:
        await Chats.update_chat_by_id(chat_id, chat_fields, touch=False)

    await Chats.update_chat_variables_by_id(chat_id, chat_variables)

    if user_message and user_message.get('id'):
        await _save_user_message(request, user, metadata, chat_id, user_message)

    await _insert_user_message_files(chat_id, user_message.get('id'), user_message, user.id)

    # Save ALL assistant placeholders
    user_message_id = metadata.get('user_message_id')
    all_assistant_ids = [entry['message_id'] for entry in message_ids if entry.get('message_id')]
    await _link_assistant_messages(chat_id, user_message_id, all_assistant_ids)

    # Save each assistant placeholder; the one this request answers into is the frontend's to write.
    for entry in message_ids:
        target_model_id = entry['model_id']
        assistant_message_id = entry['message_id']
        if not assistant_message_id or assistant_message_id == metadata.get('assistant_message_id'):
            continue
        await Chats.upsert_message_to_chat_by_id_and_message_id(
            chat_id,
            assistant_message_id,
            _assistant_placeholder(target_model_id, assistant_message_id, entry, user_message_id),
        )
        await _publish_message_created(
            request,
            user,
            assistant_message_id,
            {'chat_id': chat_id, 'role': 'assistant', 'model': target_model_id},
        )


async def _prepare_chat_record(
    request: Request,
    form_data: dict,
    user,
    metadata: dict,
    message_ids: list[dict],
    chat_variables: dict,
    is_new_chat: bool,
    title_task,
) -> None:
    """Gate a channel reply, then create the chat or record the follow-up when it is a saved chat."""
    chat_id = metadata['chat_id']
    if chat_id.startswith('channel:'):
        await _check_channel_write(chat_id, user, message_ids)

    if is_saved_chat_id(chat_id):
        if is_new_chat:
            await _create_chat(request, form_data, user, metadata, message_ids, chat_variables, title_task)
        else:
            await _persist_follow_up(request, user, metadata, message_ids, chat_variables)


async def _report_chat_error(request: Request, user, metadata: dict, error_detail: str) -> None:
    """Record a failed reply on its message and tell the open chat, so the frontend stops waiting."""
    try:
        if is_saved_chat_id(metadata.get('chat_id')):
            await Chats.upsert_message_to_chat_by_id_and_message_id(
                metadata['chat_id'],
                metadata['message_id'],
                {
                    'parentId': metadata.get('user_message_id', None),
                    'error': {'content': error_detail},
                },
            )

        event_emitter = await get_event_emitter(metadata)
        if event_emitter:
            await event_emitter(
                {
                    'type': 'chat:message:error',
                    'data': {'error': {'content': error_detail}},
                }
            )
            await event_emitter(
                {'type': 'chat:tasks:cancel'},
            )
    except Exception:
        pass
    try:
        await publish_chat_failed(request, user, metadata, str(error_detail))
    except Exception:
        log.exception('A failed reply could not be announced')


async def _disconnect_mcp_clients(metadata: dict) -> None:
    # Each client is isolated so one failure doesn't skip the rest.
    #
    # NOTE: asyncio.wait_for() / asyncio.shield() must NOT be used
    # here — they create new asyncio Tasks, which violate anyio
    # cancel-scope task-ownership rules when the MCPClient's
    # exit_stack contains anyio transport resources (streamable_http).
    # Exiting those cancel scopes from the wrong task raises
    # "Attempted to exit a cancel scope that isn't the current
    # task's current cancel scope", which propagates as a
    # BaseException through the finally block, discards the response
    # return value, and surfaces as a 500 "No response returned."
    # MCPClient.disconnect() suppresses known transport teardown errors
    # while still propagating real task cancellation.
    try:
        if mcp_clients := metadata.get('mcp_clients'):
            for client in reversed(list(mcp_clients.values())):
                try:
                    await client.disconnect()
                except BaseException as e:
                    log.debug('Error disconnecting MCP client: %s', e)
    except BaseException as e:
        log.debug('Error cleaning up MCP clients: %s', e)


async def _end_chat_task(request: Request, user, metadata: dict) -> None:
    # Deregister this task, then emit chat:active=false if no others remain
    try:
        chat_id = metadata.get('chat_id')
        task_id = metadata.get('task_id')
        if chat_id and task_id:
            await cleanup_task(request.app.state.redis, task_id, chat_id)
            if not await has_active_tasks(request.app.state.redis, chat_id):
                event_emitter = await get_event_emitter(metadata, update_db=False)
                if event_emitter:
                    try:
                        folder_id = metadata.get('folder_id') or await Chats.get_chat_folder_id(chat_id, user.id)
                        await asyncio.shield(
                            event_emitter(
                                {
                                    'type': 'chat:active',
                                    'data': {'active': False, 'folder_id': folder_id},
                                }
                            )
                        )
                    except asyncio.CancelledError:
                        pass
    except Exception:
        pass


async def _run_pending_internal_messages(request: Request, form_data: dict, user, metadata: dict) -> None:
    # Sub-agent results queued while the chat was busy run once nothing else is.
    try:
        chat_id = metadata.get('chat_id')
        if (
            chat_id
            and getattr(request.state, 'internal', False) is not True
            and not await has_active_tasks(request.app.state.redis, chat_id)
        ):
            from local_llm.utils.subagents import process_pending_internal_messages

            await process_pending_internal_messages(
                request,
                chat_id,
                user.id,
                {
                    'model_id': metadata.get('model_id') or form_data.get('model'),
                    'session_id': metadata.get('session_id'),
                    'tool_ids': metadata.get('tool_ids') or [],
                    'skill_ids': metadata.get('skill_ids') or [],
                    'system_prompt': metadata.get('system_prompt'),
                    'filter_ids': metadata.get('filter_ids') or [],
                    'terminal_id': metadata.get('terminal_id'),
                    'features': metadata.get('features') or {},
                    'variables': metadata.get('variables') or {},
                },
            )
    except Exception:
        log.exception('Failed to process pending internal messages for chat %s', metadata.get('chat_id'))


async def _emit_tasks_cancel(metadata: dict) -> None:
    event_emitter = await get_event_emitter(metadata)
    if event_emitter:
        await event_emitter({'type': 'chat:tasks:cancel'})


async def _process_chat(request: Request, form_data: dict, user, metadata: dict, model: dict, tasks=None):
    """Run one model's reply through the chat pipeline, reporting failures and cleaning up after it."""
    stopped = False
    try:
        form_data, metadata, events = await process_chat_payload(request, form_data, user, metadata, model)

        if await drain_approved_tool_calls(request, form_data, user, model, metadata):
            return {'status': True, 'chat_id': metadata.get('chat_id'), 'paused': True}

        response = await chat_completion_handler(request, form_data, user)

        # When the upstream provider returns an error (e.g. HTTP 400
        # content-filter, quota exceeded), generate_chat_completion
        # returns a JSONResponse instead of raising.  Detect this and
        # raise so the except-block below emits chat:message:error +
        # chat:tasks:cancel, unblocking the frontend.  The provider's status
        # is kept, so the direct API path can pass it on (#364).
        if isinstance(response, JSONResponse) and response.status_code >= 400:
            raise HTTPException(status_code=response.status_code, detail=get_response_error_detail(response))

        ctx = await build_chat_response_context(request, form_data, user, model, metadata, tasks, events)

        return await process_chat_response(response, ctx)
    except asyncio.CancelledError:
        log.info('Chat processing was cancelled')
        stopped = True
        try:
            await asyncio.shield(_emit_tasks_cancel(metadata))
        except Exception:
            pass
        raise  # re-raise to ensure proper task cancellation handling
    except Exception as e:
        if isinstance(e, HTTPException) and e.status_code == 499:
            # The client left before the model answered (#614): nobody to tell.
            log.info('Chat request ended: %s', e.detail)
            raise
        error_detail = e.detail if isinstance(e, HTTPException) else str(e)
        log.error('Error processing chat payload: %s', error_detail)
        if not (metadata.get('chat_id') and metadata.get('message_id')):
            # No chat_id/message_id → legacy/direct API path with no
            # WebSocket error channel.  We must surface the error as
            # a proper HTTP response; without this the function would
            # return None which FastAPI serializes as null.  #23924
            # A status the failure carries (the provider's 429, the router's
            # 404, a 502) is kept; anything else is a bad request (#364).
            raise HTTPException(
                status_code=e.status_code if isinstance(e, HTTPException) else status.HTTP_400_BAD_REQUEST,
                detail=error_detail,
            )
        await _report_chat_error(request, user, metadata, error_detail)
    finally:
        await _disconnect_mcp_clients(metadata)
        await _end_chat_task(request, user, metadata)
        # Sub-agent results queued while this reply ran start the next one, but not after Stop: that new reply
        # would take a task id the Stop never saw and run on. They wait for the chat's next reply to end.
        if not stopped:
            await _run_pending_internal_messages(request, form_data, user, metadata)


def _tasks_for_model(tasks, idx: int):
    # Only the first model runs chat-level background tasks;
    # subsequent models only run follow-ups.
    if idx == 0:
        return tasks
    return {k: v for k, v in (tasks or {}).items() if k not in (TASKS.TITLE_GENERATION, TASKS.TAGS_GENERATION)} or None


async def _model_request(
    form_data: dict, metadata: dict, model: dict, target_model_id: str, resolved_model: dict, request_fields: dict
) -> tuple[dict, dict]:
    """One answering model's own copy of form_data and metadata, set by that model's own params (#359).

    chat_completion merged the model it was asked for already; any other model
    merges its own workspace params, stream settings and capabilities onto the
    request's own, so params set on the chat apply to every model as before,
    and its metadata names that model.
    """
    # Copies, so a model's pipeline changing them (it pops params' system and
    # custom_params) leaves the others alone; the model object is the app's.
    # One memo keeps what form_data and metadata share (files, tool_ids) shared.
    memo = {}
    own_form_data = {
        key: value if key == 'metadata' else copy.deepcopy(value, memo) for key, value in form_data.items()
    }
    own_metadata = {key: value if key == 'model' else copy.deepcopy(value, memo) for key, value in metadata.items()}
    if target_model_id == model['id']:
        return own_form_data, own_metadata

    for key in _MODEL_SET_FIELDS:
        own_form_data.pop(key, None)
    own_form_data.update(copy.deepcopy(request_fields))
    model_info_params = await _merge_chat_params(own_form_data, await Models.get_model_by_id(target_model_id))
    capabilities = ((resolved_model.get('info') or {}).get('meta') or {}).get('capabilities') or {}
    chat_params = _chat_stream_params(own_form_data, model_info_params, capabilities)
    tool_approval_mode = await _tool_approval_mode(own_form_data, metadata['chat_id'], metadata.get('automation_id'))
    own_metadata['params'] = _metadata_params(own_form_data, model_info_params, chat_params, tool_approval_mode)
    own_metadata['model'] = resolved_model
    return own_form_data, own_metadata


async def _fan_out_chat(
    request: Request, form_data: dict, user, metadata: dict, model: dict, message_ids, tasks, request_fields: dict
):
    """Start one task per answering model (or, for an internal request, run them in turn) and mark the chat active."""
    task_ids = []
    subagent_results = []
    is_internal = getattr(request.state, 'internal', False) is True
    chat_id = metadata['chat_id']

    # Every model's request is built before any starts, so a failed lookup starts none.
    columns = []
    for idx, entry in enumerate(message_ids):
        if not entry['message_id']:
            continue
        # Resolve the model object for this specific model
        resolved_model = request.app.state.MODELS.get(entry['model_id'], model)
        own_form_data, own_metadata = await _model_request(
            form_data, metadata, model, entry['model_id'], resolved_model, request_fields
        )
        columns.append((idx, entry, resolved_model, own_form_data, own_metadata))

    for idx, entry, resolved_model, own_form_data, own_metadata in columns:
        target_model_id = entry['model_id']

        # Per-model metadata: own message_id + model
        per_model_metadata = {
            **own_metadata,
            'message_id': entry['message_id'],
            'task_id': str(uuid4()),
        }

        # Per-model form_data: own model
        model_form_data = {
            **own_form_data,
            'model': target_model_id,
            'metadata': per_model_metadata,
        }

        process = _process_chat(
            request, model_form_data, user, per_model_metadata, resolved_model, _tasks_for_model(tasks, idx)
        )
        if is_internal:
            subagent_results.append(await process)
            continue

        task_id, _ = await create_task(
            request.app.state.redis,
            process,
            id=chat_id,
            task_id=per_model_metadata['task_id'],
        )
        task_ids.append(task_id)

    if is_internal:
        return {
            'status': True,
            'task_ids': [],
            'chat_id': chat_id,
            'results': subagent_results,
        }

    # Emit chat:active=true
    if task_ids:
        event_emitter = await get_event_emitter(
            {**metadata, 'message_id': message_ids[0]['message_id']},
            update_db=False,
        )
        if event_emitter:
            folder_id = metadata.get('folder_id') or await Chats.get_chat_folder_id(chat_id, user.id)
            await event_emitter({'type': 'chat:active', 'data': {'active': True, 'folder_id': folder_id}})

    return {
        'status': True,
        'task_ids': task_ids,
        'chat_id': chat_id,
    }


@app.post('/api/chat/completions')
@app.post('/api/v1/chat/completions')  # Experimental: Compatibility with OpenAI API
async def chat_completion(
    request: Request,
    form_data: dict,
    user=Depends(get_verified_user),
):
    if not request.app.state.MODELS:
        await get_all_models(request, user=user)

    model_id = form_data.get('model', None)
    model_item = form_data.pop('model_item', {})
    tasks = form_data.pop('background_tasks', None)

    metadata = {}
    try:
        model, model_info, fallback_model, missing_base_model = await _resolve_chat_model(
            request, model_id, model_item, user
        )

        # Read before the fallback below can rebind model to a different one.
        model_capabilities = ((model.get('info') or {}).get('meta') or {}).get('capabilities') or {}
        # The request's own settings, before this model's are merged in: each
        # other model in a multi-model chat merges its own onto these (#359).
        request_fields = {key: copy.deepcopy(form_data[key]) for key in _MODEL_SET_FIELDS if key in form_data}
        model_info_params = await _merge_chat_params(form_data, model_info)

        # Check base model existence for custom models
        if missing_base_model:
            if fallback_model is None:
                raise Exception('Model not found')
            # Update model and form_data so routing uses the fallback model's type
            model = fallback_model
            form_data['model'] = fallback_model['id']

        chat_params = _chat_stream_params(form_data, model_info_params, model_capabilities)

        # parent_id signals intent:
        #   null   → new chat (root message, no parent)
        #   value  → follow-up (user message's parentId = prev assistant)
        #   absent → legacy caller, no chat management
        is_new_chat = 'parent_id' in form_data and form_data['parent_id'] is None and not form_data.get('chat_id')
        form_data.pop('parent_id', None)
        form_data.pop('new_chat', None)  # Legacy field

        # Multi-model message_ids: list of {model_id, message_id} entries.
        message_ids = _pop_message_ids(form_data, model_id)

        user_message = form_data.pop('user_message', None) or form_data.pop('parent_message', None)
        chat_id = form_data.pop('chat_id', None) or ''
        chat_variables = await _chat_variables(form_data.pop('chat_variables', None), chat_id)
        tool_servers = await _allowed_tool_servers(form_data.pop('tool_servers', None), user)
        automation_id = form_data.pop('automation_id', None)
        tool_approval_mode = await _tool_approval_mode(form_data, chat_id, automation_id)

        metadata = {
            'user_id': user.id,
            'user_agent': request.headers.get('user-agent', '') or '',
            'internal': getattr(request.state, 'internal', False) is True,
            'chat_id': chat_id,
            'user_message': user_message,
            'user_message_id': user_message.get('id') if user_message else None,
            'assistant_message_id': form_data.pop('assistant_message_id', None),
            'session_id': form_data.pop('session_id', None),
            'automation_id': automation_id,
            'folder_id': form_data.pop('folder_id', None),
            'filter_ids': form_data.pop('filter_ids', []),
            'tool_ids': form_data.get('tool_ids', None),
            'tool_servers': tool_servers,
            'files': form_data.get('files', None),
            'features': form_data.get('features', {}),
            'variables': form_data.get('variables', {}),
            'chat_variables': chat_variables,
            'model': model,
            'direct': model_item.get('direct', False),
            'params': _metadata_params(form_data, model_info_params, chat_params, tool_approval_mode),
        }

        if is_new_chat:
            metadata['chat_id'] = str(uuid4())

        initial_title_generation = None
        if is_new_chat and tasks and TASKS.TITLE_GENERATION in tasks:
            initial_title_generation = tasks.pop(TASKS.TITLE_GENERATION)

        if metadata.get('chat_id') and user:
            await _prepare_chat_record(
                request, form_data, user, metadata, message_ids, chat_variables, is_new_chat, initial_title_generation
            )

        request.state.metadata = metadata
        form_data['metadata'] = metadata

    except HTTPException:
        raise
    except Exception as e:
        log.warning(f'Error processing chat metadata: {e}')
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(e),
        )

    # Fan out: one task per model
    if metadata.get('session_id') and metadata.get('chat_id'):
        if missing_base_model and model_id:
            # The fallback chosen above, for the copy that asked for the broken
            # preset; the fan-out reads its models from message_ids, which still
            # name the preset (#360). The chat record above keeps the preset.
            message_ids = [
                {**entry, 'model_id': model['id']} if entry.get('model_id') == model_id else entry
                for entry in message_ids
            ]
        return await _fan_out_chat(request, form_data, user, metadata, model, message_ids, tasks, request_fields)

    # Legacy/direct: single model, synchronous. Without a chat, its client waits
    # on the answer in this request, so leaving before the upstream answers
    # cancels it (#614); a saved chat's reply is kept whether or not it stays.
    metadata['message_id'] = message_ids[0]['message_id']
    with client_waits() if not metadata.get('chat_id') else contextlib.nullcontext():
        return await _process_chat(request, form_data, user, metadata, model, tasks)


# Alias for chat_completion (Legacy)
generate_chat_completions = chat_completion
generate_chat_completion = chat_completion


@app.post('/api/v1/chats/{id}/messages/{message_id}/resolve')
async def resolve_chat_message_tool_call(
    request: Request,
    id: str,
    message_id: str,
    form_data: ResolveToolCallForm,
    user=Depends(get_verified_user),
    db: AsyncSession = Depends(get_async_session),
):
    resolution = await resolve_tool_call_output(id, message_id, form_data, user, db=db)
    payload = await build_tool_approval_resume_payload(id, message_id, chat=resolution['chat'])
    result = await chat_completion(request, payload, user)
    return {
        'status': True,
        'chat_id': id,
        'message_id': message_id,
        **(result if isinstance(result, dict) else {}),
    }


# Expose as app.state so internal callers (e.g. automations) can
# use the full pipeline without importing from main.py (avoids circular deps).
app.state.CHAT_COMPLETION_HANDLER = chat_completion


##################################
#
# Anthropic Messages API Compatible Endpoint
#
##################################


@app.post('/api/message/count_tokens')
@app.post('/api/v1/messages/count_tokens')  # Anthropic Messages token-count endpoint
async def count_message_tokens(
    request: Request,
    form_data: dict,
    user=Depends(get_verified_user),
):
    return {'input_tokens': await openai.count_anthropic_tokens(request, form_data, user)}


async def passthrough_anthropic_messages(request: Request, form_data: dict, user) -> Response | dict:
    requested_model, payload, url, key, headers, cookies = await openai.get_anthropic_request_target(
        request, form_data, user
    )
    request_url = f'{url.rstrip("/")}/messages'
    response = None
    streaming = False

    try:
        session = await get_session()
        response = await session.request(
            method='POST',
            url=request_url,
            data=JSONCodec.dumps(payload),
            headers=headers,
            cookies=cookies,
            ssl=AIOHTTP_CLIENT_SESSION_SSL,
            timeout=get_client_timeout(stream=bool(payload.get('stream'))),
        )

        if 'text/event-stream' in response.headers.get('Content-Type', ''):
            streaming = True
            return StreamingResponse(
                stream_wrapper(response),
                status_code=response.status,
                headers=openai._clean_proxy_headers(response.headers),
            )

        try:
            response_data = await response.json()
        except Exception:
            response_data = await response.text()

        if response.status >= 400:
            await openai.publish_model_provider_request_failed(
                request,
                actor=user,
                provider='openai-compatible',
                base_url=url,
                api_key=key,
                status=response.status,
                requested_model=requested_model,
                upstream_error=response_data,
            )
            if isinstance(response_data, (dict, list)):
                return JSONResponse(status_code=response.status, content=response_data)
            return Response(status_code=response.status, content=response_data)

        return response_data
    except HTTPException:
        raise
    except Exception:
        log.exception('Failed to passthrough Anthropic Messages request for model %s', requested_model)
        raise HTTPException(status_code=502, detail=ERROR_MESSAGES.SERVER_CONNECTION_ERROR)
    finally:
        if not streaming:
            await cleanup_response(response)


@app.post('/api/message')
@app.post('/api/v1/messages')  # Anthropic Messages API compatible endpoint
async def generate_messages(
    request: Request,
    form_data: dict,
    user=Depends(get_verified_user),
):
    """
    Anthropic Messages API compatible endpoint.

    Accepts the Anthropic Messages API format, converts internally to OpenAI
    Chat Completions format, routes through the existing chat completion
    pipeline, then converts the response back to Anthropic Messages format.

    Supports both streaming and non-streaming requests.
    All models configured in Local LLM are accessible via this endpoint.

    Authentication: Supports both standard Authorization header and
    Anthropic's x-api-key header (via middleware translation).
    """
    requested_model = form_data.get('model', '')
    input_tokens = None
    try:
        input_tokens = await openai.count_anthropic_tokens(request, form_data, user)
    except Exception:
        # Counting must not turn a compatible generation request into an outage.
        log.warning('Unable to count Anthropic input tokens for model %s', requested_model, exc_info=True)

    model_id = requested_model
    model_info = await Models.get_model_by_id(model_id)
    if model_info and model_info.base_model_id:
        model_id = model_info.base_model_id

    passthrough_params = []
    models = request.app.state.OPENAI_MODELS
    if not models or model_id not in models:
        await openai.get_all_models(request, user=user)
        models = request.app.state.OPENAI_MODELS
    model = models.get(model_id)
    if model:
        url, _, api_config = await openai.get_openai_connection(model['urlIdx'])
        if is_anthropic_messages_passthrough(url, api_config):
            return await passthrough_anthropic_messages(request, form_data, user)
        passthrough_params = api_config.get('passthrough_params') or []

    # Convert Anthropic payload to OpenAI format
    openai_payload = convert_anthropic_to_openai_payload(form_data, passthrough_params)

    # Route through the existing chat_completion handler
    response = await chat_completion(request, openai_payload, user)

    # Convert response back to Anthropic format
    if isinstance(response, StreamingResponse):
        # Streaming response: wrap the generator to convert SSE format
        return StreamingResponse(
            openai_stream_to_anthropic_stream(response.body_iterator, model=requested_model, input_tokens=input_tokens),
            media_type='text/event-stream',
            headers={
                'Cache-Control': 'no-cache',
                'Connection': 'keep-alive',
            },
        )
    elif isinstance(response, dict):
        upstream_error = anthropic_error_for_openai_response(response)
        if upstream_error:
            return JSONResponse(status_code=upstream_error[0], content=upstream_error[1])
        return convert_openai_to_anthropic_response(response, model=requested_model, input_tokens=input_tokens)
    else:
        # Passthrough for error responses (JSONResponse, PlainTextResponse, etc.)
        return response


async def verify_chat_ownership(chat_id: str | None, user) -> None:
    """Temporary chats are per-socket and unsaved, so they have no owner to check."""
    if not chat_id or is_temporary_chat_id(chat_id):
        return

    # Channel messages need the membership and write-access gate that only /api/chat/completions has.
    if chat_id.startswith('channel:'):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail='Channel chats are not supported on this endpoint',
        )

    if not admin_reaches_other_chats(user) and not await Chats.is_chat_owner(chat_id, user.id):
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=ERROR_MESSAGES.DEFAULT(),
        )


@app.post('/api/chat/completed')
async def chat_completed(request: Request, form_data: dict, user=Depends(get_verified_user)):
    """Deprecated: outlet filters now run inline during chat completion.
    Kept for backward compatibility with external integrations."""
    await verify_chat_ownership(form_data.get('chat_id'), user)

    try:
        model_item = form_data.pop('model_item', {})

        if model_item.get('direct', False):
            await _set_direct_model(request, model_item, user)

        return await chat_completed_handler(request, form_data, user)
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(e),
        )


@app.post('/api/chat/actions/{action_id}')
async def chat_action(request: Request, action_id: str, form_data: dict, user=Depends(get_verified_user)):
    await verify_chat_ownership(form_data.get('chat_id'), user)

    try:
        model_item = form_data.pop('model_item', {})

        if model_item.get('direct', False):
            await _set_direct_model(request, model_item, user)

        return await chat_action_handler(request, action_id, form_data, user)
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(e),
        )


@app.post('/api/tasks/stop/{task_id}')
async def stop_task_endpoint(request: Request, task_id: str, user=Depends(get_admin_user)):
    try:
        result = await stop_task(request.app.state.redis, task_id)
        return result
    except ValueError as e:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(e))


@app.get('/api/tasks')
async def list_tasks_endpoint(request: Request, user=Depends(get_admin_user)):
    return {'tasks': await list_tasks(request.app.state.redis)}


@app.get('/api/tasks/chat/{chat_id:path}')
async def list_tasks_by_chat_id_endpoint(request: Request, chat_id: str, user=Depends(get_verified_user)):
    socket_id = get_temporary_chat_session_id(chat_id)
    if socket_id:
        owner_id = get_user_id_from_session_pool(socket_id)
        if owner_id != user.id and not admin_reaches_other_chats(user):
            return {'task_ids': []}
    else:
        chat = await Chats.get_chat_by_id(chat_id)
        if chat is None or (chat.user_id != user.id and not admin_reaches_other_chats(user)):
            return {'task_ids': []}

    task_ids = await list_task_ids_by_item_id(request.app.state.redis, chat_id)

    log.debug('Task IDs for chat %s: %s', chat_id, task_ids)
    return {'task_ids': task_ids}


@app.post('/api/tasks/chat/{chat_id:path}/stop')
async def stop_tasks_by_chat_id_endpoint(request: Request, chat_id: str, user=Depends(get_verified_user)):
    socket_id = get_temporary_chat_session_id(chat_id)
    chat = None
    if socket_id:
        owner_id = get_user_id_from_session_pool(socket_id)
        if owner_id != user.id and not admin_reaches_other_chats(user):
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=ERROR_MESSAGES.NOT_FOUND)
    else:
        chat = await Chats.get_chat_by_id(chat_id)
        if chat is None or (chat.user_id != user.id and not admin_reaches_other_chats(user)):
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=ERROR_MESSAGES.NOT_FOUND)
    result = await stop_item_tasks(request.app.state.redis, chat_id)

    if not socket_id and str(result.get('message', '')).startswith('No tasks found'):
        messages_map = await Chats.get_messages_map_by_chat_id(chat_id) or {}
        for message_id, message in messages_map.items():
            if message.get('role') != 'assistant' or message.get('done') is not False:
                continue

            output = message.get('output')
            if isinstance(output, list):
                for item in output:
                    if item.get('type') == 'function_call' and item.get('status') in {
                        'pending',
                        'queued',
                        'requires_approval',
                    }:
                        item['status'] = 'rejected'
                        item.pop('approved', None)

            await Chats.upsert_message_to_chat_by_id_and_message_id(
                chat_id,
                message_id,
                {'done': True, **({'output': output} if isinstance(output, list) else {})},
                touch=False,
            )
            result = {
                'status': True,
                'message': 'Finalized pending approval message.',
            }

            event_emitter = await get_event_emitter(
                {
                    'user_id': chat.user_id,
                    'chat_id': chat_id,
                    'message_id': message_id,
                },
                update_db=False,
            )
            if event_emitter:
                await event_emitter({'type': 'chat:completion', 'data': {'done': True, 'output': output}})
                await event_emitter({'type': 'chat:tasks:cancel'})

    return result


##################################
#
# Config Endpoints
#
##################################


@app.get('/api/config')
async def get_app_config(request: Request):
    user = None
    token = None

    auth_header = request.headers.get('Authorization')
    if auth_header:
        cred = get_http_authorization_cred(auth_header)
        if cred:
            token = cred.credentials

    if not token and 'token' in request.cookies:
        token = request.cookies.get('token')

    if token:
        try:
            data = decode_token(token)
        except Exception as e:
            log.debug(e)
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail='Invalid token',
            )
        # The same checks as get_current_user: a revoked token, or an agent
        # token living longer than an hour, gets the signed-out config.
        if (
            data is not None
            and 'id' in data
            and token_allowed_for_user(data)
            and await is_valid_token(
                data, getattr(getattr(getattr(request, 'app', None), 'state', None), 'redis', None)
            )
        ):
            user = await Users.get_user_by_id(data['id'])

    onboarding = False
    if user is None:
        onboarding = not await Users.has_users()

    config = await Config.get_many(
        'oauth.enable',
        'oauth.auto_redirect',
        'ui.enable_signup',
        'ui.enable_login_form',
        'auth.enable_api_keys',
        'ui.enable_password_change_form',
        'direct.enable',
        'folders.enable',
        'folders.max_file_count',
        'channels.enable',
        'calendar.enable',
        'automations.enable',
        'notes.enable',
        'benchmarks.enable',
        'chat.context_compaction.enable',
        'chat.tool_permissions.enable',
        'web.search.enable',
        'web.search.confirmation.enable',
        'web.search.confirmation.content',
        'code_execution.enable',
        'code_interpreter.enable',
        'image_generation.enable',
        'task.autocomplete.enable',
        'ui.enable_message_rating',
        'ui.enable_user_webhooks',
        'users.enable_status',
        'google_drive.enable',
        'onedrive.enable',
        'memories.enable',
        'ui.default_models',
        'ui.default_pinned_models',
        'ui.default_interface_settings',
        'ui.prompt_suggestions',
        'code_execution.engine',
        'code_interpreter.engine',
        'audio.tts.engine',
        'audio.tts.voice',
        'audio.tts.split_on',
        'audio.stt.engine',
        'rag.file.max_size',
        'rag.file.max_count',
        'file.image_compression_width',
        'file.image_compression_height',
        'user.permissions',
        'ui.pending_user_overlay_title',
        'ui.pending_user_overlay_content',
        'ui.watermark',
    )

    return {
        **({'onboarding': True} if onboarding else {}),
        'status': True,
        'name': app.state.LLLM_NAME,
        'version': VERSION,
        'default_locale': str(DEFAULT_LOCALE),
        'oauth': {
            # Hide providers (and thus the login buttons / auto-redirect) when OAuth
            # is disabled, without clearing the admin's provider configuration.
            'providers': (
                {name: provider.get('name', name) for name, provider in OAUTH_PROVIDERS.items()}
                if config.get('oauth.enable', True)
                else {}
            ),
            'auto_redirect': config.get('oauth.auto_redirect'),
        },
        'features': {
            # --- Public: required by login/signup page pre-auth ---
            'auth': LLLM_AUTH,
            'auth_trusted_header': bool(LLLM_AUTH_TRUSTED_EMAIL_HEADER),
            'enable_signup_password_confirmation': ENABLE_SIGNUP_PASSWORD_CONFIRMATION,
            'enable_signup': config.get('ui.enable_signup'),
            'enable_login_form': config.get('ui.enable_login_form'),
            'enable_websocket': ENABLE_WEBSOCKET_SUPPORT,
            **(
                {'websocket_heartbeat_interval': WEBSOCKET_HEARTBEAT_INTERVAL}
                if WEBSOCKET_HEARTBEAT_INTERVAL is not None
                else {}
            ),
            # --- Authenticated: only consumed by logged-in frontend ---
            **(
                {
                    'enable_api_keys': config.get('auth.enable_api_keys'),
                    'enable_password_change_form': config.get('ui.enable_password_change_form'),
                    # The server's password rule, so Add User can show it (S5-D8).
                    'enable_password_validation': ENABLE_PASSWORD_VALIDATION,
                    'password_validation_hint': PASSWORD_VALIDATION_HINT,
                    'enable_public_active_users_count': ENABLE_PUBLIC_ACTIVE_USERS_COUNT,
                    'enable_easter_eggs': ENABLE_EASTER_EGGS,
                    'enable_direct_connections': config.get('direct.enable'),
                    'enable_plugins': ENABLE_PLUGINS,
                    'enable_folders': config.get('folders.enable'),
                    'folder_max_file_count': config.get('folders.max_file_count'),
                    'enable_channels': config.get('channels.enable'),
                    'enable_calendar': config.get('calendar.enable'),
                    'enable_automations': config.get('automations.enable'),
                    'enable_notes': config.get('notes.enable'),
                    'enable_benchmarks': config.get('benchmarks.enable'),
                    'enable_context_compaction': config.get('chat.context_compaction.enable'),
                    'enable_tool_permissions': config.get('chat.tool_permissions.enable'),
                    'enable_web_search': config.get('web.search.enable'),
                    'enable_web_search_confirmation': config.get('web.search.confirmation.enable'),
                    'web_search_confirmation_content': config.get('web.search.confirmation.content'),
                    'enable_code_execution': config.get('code_execution.enable'),
                    'enable_code_interpreter': config.get('code_interpreter.enable'),
                    'enable_image_generation': config.get('image_generation.enable'),
                    'enable_autocomplete_generation': config.get('task.autocomplete.enable'),
                    'enable_message_rating': config.get('ui.enable_message_rating'),
                    'enable_user_webhooks': config.get('ui.enable_user_webhooks'),
                    'enable_user_status': config.get('users.enable_status'),
                    'enable_admin_export': ENABLE_ADMIN_EXPORT,
                    'enable_admin_chat_access': ENABLE_ADMIN_CHAT_ACCESS,
                    'enable_admin_analytics': ENABLE_ADMIN_ANALYTICS,
                    'enable_google_drive_integration': config.get('google_drive.enable'),
                    'enable_onedrive_integration': config.get('onedrive.enable'),
                    'enable_memories': config.get('memories.enable'),
                    **(
                        {
                            'enable_onedrive_personal': ENABLE_ONEDRIVE_PERSONAL,
                            'enable_onedrive_business': ENABLE_ONEDRIVE_BUSINESS,
                        }
                        if config.get('onedrive.enable')
                        else {}
                    ),
                }
                if user is not None
                else {}
            ),
        },
        **(
            {
                'default_models': config.get('ui.default_models'),
                'default_pinned_models': config.get('ui.default_pinned_models'),
                'default_prompt_suggestions': config.get('ui.prompt_suggestions'),
                'code': {
                    'engine': config.get('code_execution.engine'),
                    'interpreter_engine': config.get('code_interpreter.engine'),
                },
                'audio': {
                    'tts': {
                        'engine': config.get('audio.tts.engine'),
                        'voice': config.get('audio.tts.voice'),
                        'split_on': config.get('audio.tts.split_on'),
                    },
                    'stt': {
                        'engine': config.get('audio.stt.engine'),
                    },
                },
                'file': {
                    'max_size': config.get('rag.file.max_size'),
                    'max_count': config.get('rag.file.max_count'),
                    'image_compression': {
                        'width': config.get('file.image_compression_width'),
                        'height': config.get('file.image_compression_height'),
                    },
                },
                'permissions': {**(config.get('user.permissions') or {})},
                'google_drive': {
                    'client_id': GOOGLE_DRIVE_CLIENT_ID,
                    'api_key': GOOGLE_DRIVE_API_KEY,
                },
                'onedrive': {
                    'client_id_personal': ONEDRIVE_CLIENT_ID_PERSONAL,
                    'client_id_business': ONEDRIVE_CLIENT_ID_BUSINESS,
                    'sharepoint_url': ONEDRIVE_SHAREPOINT_URL,
                    'sharepoint_tenant_id': ONEDRIVE_SHAREPOINT_TENANT_ID,
                },
                'ui': {
                    'default_interface_settings': config.get('ui.default_interface_settings'),
                    'pending_user_overlay_title': config.get('ui.pending_user_overlay_title'),
                    'pending_user_overlay_content': config.get('ui.pending_user_overlay_content'),
                    'response_watermark': config.get('ui.watermark'),
                    'iframe_csp': IFRAME_CSP,
                },
            }
            if user is not None and (user.role in ['admin', 'user'])
            else {
                **(
                    {
                        'ui': {
                            'pending_user_overlay_title': config.get('ui.pending_user_overlay_title'),
                            'pending_user_overlay_content': config.get('ui.pending_user_overlay_content'),
                        }
                    }
                    if user and user.role == 'pending'
                    else {}
                ),
            }
        ),
    }


class EventWebhookForm(BaseModel):
    name: str | None = None
    url: str
    enabled: bool = True
    events: list[str] | None = None
    targets: list[dict[str, str]] | None = None


class EventWebhookUpdateForm(BaseModel):
    name: str | None = None
    url: str | None = None
    enabled: bool | None = None
    events: list[str] | None = None
    targets: list[dict[str, str]] | None = None


@app.get('/api/events')
async def get_event_catalog(user=Depends(get_admin_user)):
    return {
        'schema': VERSION,
        'events': get_event_catalog_items(),
    }


@app.get('/api/events/webhooks')
async def get_event_webhooks_api(user=Depends(get_admin_user)):
    return await get_event_webhooks()


@app.post('/api/events/webhooks')
async def create_event_webhook(form_data: EventWebhookForm, user=Depends(get_admin_user)):
    try:
        webhook = await upsert_event_webhook(
            {
                'name': form_data.name,
                'url': form_data.url,
                'enabled': form_data.enabled,
                'events': form_data.events,
                'targets': form_data.targets,
            }
        )
    except ValueError as e:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e))

    await publish_event(
        app,
        EVENTS.CONFIG_WEBHOOK_UPDATED,
        actor=user,
        subject_id=webhook['id'],
        subject_type='config',
        data={
            'action': 'created',
            'enabled': webhook.get('enabled'),
            'events': webhook.get('events'),
            'targets': webhook.get('targets'),
        },
    )
    return webhook


@app.put('/api/events/webhooks/{webhook_id}')
async def update_event_webhook(webhook_id: str, form_data: EventWebhookUpdateForm, user=Depends(get_admin_user)):
    webhooks = await get_event_webhooks()
    existing = next((webhook for webhook in webhooks if webhook.get('id') == webhook_id), None)
    if not existing:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail='Webhook not found')

    try:
        webhook = await upsert_event_webhook(
            {
                **existing,
                **form_data.model_dump(exclude_unset=True),
                'id': webhook_id,
            }
        )
    except ValueError as e:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e))

    await publish_event(
        app,
        EVENTS.CONFIG_WEBHOOK_UPDATED,
        actor=user,
        subject_id=webhook_id,
        subject_type='config',
        data={
            'action': 'updated',
            'enabled': webhook.get('enabled'),
            'events': webhook.get('events'),
            'targets': webhook.get('targets'),
        },
    )
    return webhook


@app.delete('/api/events/webhooks/{webhook_id}')
async def delete_event_webhook_api(webhook_id: str, user=Depends(get_admin_user)):
    deleted = await delete_event_webhook(webhook_id)
    if not deleted:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail='Webhook not found')

    await publish_event(
        app,
        EVENTS.CONFIG_WEBHOOK_UPDATED,
        actor=user,
        subject_id=webhook_id,
        subject_type='config',
        data={'action': 'deleted'},
    )
    return {'status': True}


@app.get('/api/version')
async def get_app_version():
    return {
        'version': VERSION,
        'deployment_id': DEPLOYMENT_ID,
        'boot_id': refresh.BOOT_ID,
    }


@app.get('/api/running')
async def get_running_work(user=Depends(get_admin_user)):
    """What a restart of the backend would end, and the served model, which it need not."""
    return {
        'replies': running_task_count(),
        'jobs': benchmarks.running_jobs(),
        'uploads': await Files.count_processing(),
        'served': benchmarks.served(),
    }


@app.get('/api/usage')
async def get_current_usage(user=Depends(get_verified_user)):
    """
    Get current usage statistics for Local LLM.
    This is an experimental endpoint and subject to change.
    """
    try:
        # If public visibility is disabled, only allow admins to access this endpoint
        if not ENABLE_PUBLIC_ACTIVE_USERS_COUNT and user.role != 'admin':
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail='Access denied. Only administrators can view usage statistics.',
            )

        return {
            'model_ids': get_models_in_use(),
            'user_count': await Users.get_active_user_count(),
        }
    except HTTPException:
        raise
    except Exception as e:
        log.error(f'Error getting usage statistics: {e}')
        raise HTTPException(status_code=500, detail='Internal Server Error')


# --- OAuth Login & Callback ---


try:
    if ENABLE_STAR_SESSIONS_MIDDLEWARE:
        redis_session_store = RedisStore(
            url=REDIS_URL,
            prefix=(f'{REDIS_KEY_PREFIX}:session:' if REDIS_KEY_PREFIX else 'session:'),
        )

        app.add_middleware(SessionAutoloadMiddleware)
        app.add_middleware(
            StarSessionsMiddleware,
            store=redis_session_store,
            cookie_name='lllm-session',
            cookie_same_site=LLLM_SESSION_COOKIE_SAME_SITE,
            cookie_https_only=LLLM_SESSION_COOKIE_SECURE,
        )
        log.info('Using Redis for session')
    else:
        raise ValueError('No Redis URL provided')
except Exception:
    app.add_middleware(
        SessionMiddleware,
        secret_key=LLLM_SECRET_KEY,
        session_cookie='lllm-session',
        same_site=LLLM_SESSION_COOKIE_SAME_SITE,
        https_only=LLLM_SESSION_COOKIE_SECURE,
    )


async def register_client(request, client_id: str) -> bool:
    server_type, server_id = client_id.split(':', 1)

    connection = None
    connection_idx = None

    tool_server_connections = await Config.get('tool_server.connections', []) or []
    for idx, conn in enumerate(tool_server_connections):
        if conn.get('type', 'openapi') == server_type:
            info = conn.get('info') or {}
            if info.get('id') == server_id:
                connection = conn
                connection_idx = idx
                break

    if connection is None or connection_idx is None:
        log.warning(f'Unable to locate MCP tool server configuration for client {client_id} during re-registration')
        return False

    server_url = connection.get('url')
    auth_type = connection.get('auth_type', 'none')
    oauth_scope = (connection.get('info') or {}).get('oauth_scope') or (connection.get('config') or {}).get(
        'oauth_scope'
    )
    oauth_server_key = (connection.get('config') or {}).get('oauth_server_key')

    try:
        if auth_type == 'oauth_2.1_static':
            # Static credentials: rebuild from admin-provided credentials + fresh metadata
            info = connection.get('info') or {}
            oauth_client_id = info.get('oauth_client_id') or ''
            oauth_client_secret = info.get('oauth_client_secret') or ''
            if not oauth_client_id or not oauth_client_secret:
                # Fall back to blob for backward compatibility
                existing_client_info = info.get('oauth_client_info', '')
                if not existing_client_info:
                    log.error(f'No stored OAuth client info for static client {client_id}')
                    return False
                existing_data = decrypt_data(existing_client_info)
                oauth_client_id = oauth_client_id or existing_data.get('client_id', '')
                oauth_client_secret = oauth_client_secret or existing_data.get('client_secret', '')
            oauth_client_info = await get_oauth_client_info_with_static_credentials(
                request,
                client_id,
                server_url,
                oauth_client_id=oauth_client_id,
                oauth_client_secret=oauth_client_secret,
                oauth_scope=oauth_scope,
            )
        else:
            oauth_client_info = await get_oauth_client_info_with_dynamic_client_registration(
                request,
                client_id,
                server_url,
                oauth_server_key,
                oauth_scope=oauth_scope,
            )
    except InvalidToken:
        log.error(
            'OAuth client re-registration failed for %s: InvalidToken. '
            'Stored OAuth client data is invalid; reconnect this tool server.',
            client_id,
        )
        return False
    except Exception as e:
        log.error(
            'OAuth client re-registration failed for %s: %s',
            client_id,
            f'{type(e).__name__}: {e}' if str(e) else type(e).__name__,
        )
        return False

    try:
        connections = await Config.get('tool_server.connections', []) or []
        connections[connection_idx] = {
            **connection,
            'info': {
                **(connection.get('info') or {}),
                'oauth_client_info': encrypt_data(oauth_client_info.model_dump(mode='json')),
            },
        }
        await Config.upsert({'tool_server.connections': connections})
    except Exception as e:
        log.error(f'Failed to persist updated OAuth client info for tool server {client_id}: {e}')
        return False

    oauth_client_manager.remove_client(client_id)
    oauth_client_info = OAuthClientInformationFull(
        **apply_connection_oauth_options(connection, oauth_client_info.model_dump(mode='json'))
    )
    oauth_client_manager.add_client(client_id, oauth_client_info)
    log.info('Re-registered OAuth client %s for tool server', client_id)
    return True


@app.get('/oauth/clients/{client_id}/authorize')
async def oauth_client_authorize(
    client_id: str,
    request: Request,
    response: Response,
    user=Depends(get_verified_user),
):
    # ensure_valid_client_registration
    client = await oauth_client_manager.get_client(client_id)
    client_info = await oauth_client_manager.get_client_info(client_id)
    if client is None or client_info is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND)

    if not await oauth_client_manager._preflight_authorization_url(client, client_info):
        # Re-registration rewrites a client every user shares, so it is an
        # admin's action; anyone else is told to ask for it.
        if user.role != 'admin':
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail='This integration needs to be registered again. Ask an administrator to open it once.',
            )
        log.info(
            'Detected invalid OAuth client %s; attempting re-registration',
            client_id,
        )

        registered = await register_client(request, client_id)
        if not registered:
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail='Failed to re-register OAuth client',
            )

        client = await oauth_client_manager.get_client(client_id)
        client_info = await oauth_client_manager.get_client_info(client_id)
        if client is None or client_info is None:
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail='OAuth client unavailable after re-registration',
            )

        if not await oauth_client_manager._preflight_authorization_url(client, client_info):
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail='OAuth client registration is still invalid after re-registration',
            )

    return await oauth_client_manager.handle_authorize(request, client_id=client_id, user_id=user.id)


@app.get('/oauth/clients/{client_id}/callback')
async def oauth_client_callback(
    client_id: str,
    request: Request,
    response: Response,
):
    return await oauth_client_manager.handle_callback(
        request,
        client_id=client_id,
        response=response,
    )


@app.get('/oauth/{provider}/login')
async def oauth_login(provider: str, request: Request):
    return await oauth_manager.handle_login(request, provider)


@app.get('/oauth/{provider}/login/callback')
@app.get('/oauth/{provider}/callback')  # Legacy endpoint
async def oauth_login_callback(
    provider: str,
    request: Request,
    response: Response,
    db: AsyncSession = Depends(get_async_session),
):
    """Handle the OAuth provider callback.

    Resolution order:
    1. Match by subject ID bound to the provider.
    2. If ``OAUTH_MERGE_ACCOUNTS_BY_EMAIL`` is enabled, match by email
       (note: some providers do not verify email addresses).
    3. If no match and ``ENABLE_OAUTH_SIGNUP`` is enabled, create a new user
       (fails if the email is already registered).
    """
    return await oauth_manager.handle_callback(request, provider, response, db=db)


############################
# OIDC Back-Channel Logout
############################


@app.post('/oauth/backchannel-logout')
async def oauth_backchannel_logout(
    request: Request,
    db: AsyncSession = Depends(get_async_session),
):
    if not ENABLE_OAUTH_BACKCHANNEL_LOGOUT:
        raise HTTPException(status_code=404)
    return await oauth_manager.handle_backchannel_logout(request, db=db)


@app.get('/manifest.json')
async def get_manifest_json():
    external_pwa_manifest_url = getattr(app.state, 'EXTERNAL_PWA_MANIFEST_URL', None)
    if external_pwa_manifest_url:
        session = await get_session()
        async with session.get(
            external_pwa_manifest_url,
            ssl=AIOHTTP_CLIENT_SESSION_SSL,
        ) as r:
            r.raise_for_status()
            return await r.json()
    else:
        return {
            'name': app.state.LLLM_NAME,
            'short_name': app.state.LLLM_NAME,
            'description': f'{app.state.LLLM_NAME}: a private assistant for mathematics, statistics, data and code.',
            # `id` names the installed app: changing it makes every phone's copy a different app.
            'id': '/',
            'start_url': '/',
            'scope': '/',
            'display': 'standalone',
            # Android obeys this; iOS does not, so apps/web's UprightScreen asks there (LAY-11).
            'orientation': 'portrait',
            # The dark theme's page colour (--page), and the mark (decision D1, 2026-11-14),
            # which apps/web/public holds and the frontend build serves at the root.
            'background_color': '#1f1f1f',
            'theme_color': '#1f1f1f',
            'icons': [
                {
                    'src': '/icon-512.png',
                    'type': 'image/png',
                    'sizes': '512x512',
                    'purpose': 'any',
                },
                {
                    'src': '/apple-touch-icon.png',
                    'type': 'image/png',
                    'sizes': '180x180',
                    'purpose': 'any',
                },
            ],
            # Android only. AppHTTPMiddleware (utils/asgi_middleware.py) turns `shared` into a chat.
            'share_target': {
                'action': '/',
                'method': 'GET',
                'params': {'text': 'shared'},
            },
        }


@app.get('/opensearch.xml')
async def get_opensearch_xml():
    webui_url = await Config.get('webui.url')
    xml_content = rf"""
    <OpenSearchDescription xmlns="http://a9.com/-/spec/opensearch/1.1/" xmlns:moz="http://www.mozilla.org/2006/browser/search/">
    <ShortName>{app.state.LLLM_NAME}</ShortName>
    <Description>Search {app.state.LLLM_NAME}</Description>
    <InputEncoding>UTF-8</InputEncoding>
    <Image width="32" height="32" type="image/x-icon">{webui_url}/favicon.ico</Image>
    <Url type="text/html" method="get" template="{webui_url}/?q={'{searchTerms}'}"/>
    <moz:SearchForm>{webui_url}</moz:SearchForm>
    </OpenSearchDescription>
    """
    return Response(content=xml_content, media_type='application/xml')


def _sync_db_ping() -> None:
    """Verify the database is reachable with a simple SELECT 1.

    Uses a raw connection from the engine pool instead of the thread-local
    ScopedSession.  This is necessary because AppHTTPMiddleware
    deliberately skips healthcheck paths (/health, /ready, /health/db),
    so any ScopedSession opened on a healthcheck worker thread is never
    rolled back or removed.  If the session ever enters an invalid state
    (e.g. after a transient connection error), it stays broken on that
    thread permanently, causing PendingRollbackError on every subsequent
    probe — exactly the failure reported in #24605.

    A raw ``engine.connect()`` context manager obtains a fresh connection
    from the pool, executes the ping, and deterministically returns the
    connection regardless of success or failure.
    """
    with engine.connect() as conn:
        conn.execute(text('SELECT 1'))


async def async_db_ping() -> None:
    await asyncio.to_thread(_sync_db_ping)


@app.get('/health')
async def healthcheck():
    return {'status': True}


@app.get('/ready')
async def readiness_check():
    """
    Returns 200 only when the application is ready to accept traffic.
    """

    # Ensure application startup work has completed
    if not getattr(app.state, 'startup_complete', False):
        log.info('Readiness check failed: startup not complete')
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail='Startup not complete',
        )

    # Check database connectivity
    try:
        await async_db_ping()
    except Exception as e:
        log.warning(f'Readiness check DB ping failed: {e!r}')
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail='Database not ready',
        )

    # Check Redis connectivity if configured
    redis = app.state.redis
    if redis is not None:
        try:
            pong = await redis.ping()
            if pong is False:
                raise Exception('Redis PING returned False')
        except Exception as e:
            log.warning(f'Readiness check Redis ping failed: {e!r}')
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail='Redis not ready',
            )

    return {'status': True}


@app.get('/health/db')
async def check_db_health():
    """Verify database connectivity by issuing a lightweight ping."""
    await async_db_ping()
    return {'status': True}


# --- static assets & files ---
# Windows registry entries can override these with text/plain, which breaks module and wasm loading
mimetypes.add_type('text/javascript', '.js')
mimetypes.add_type('text/javascript', '.mjs')
mimetypes.add_type('application/wasm', '.wasm')

# Serve build-time static assets (CSS, JS, images, favicon, etc.)
app.mount('/static', StaticFiles(directory=STATIC_DIR), name='static')


def _cache_file_path(path: str) -> str | None:
    """The absolute path of a file under CACHE_DIR, or None if path leaves it or names no file."""
    file_path = os.path.abspath(os.path.join(CACHE_DIR, path))
    # trailing os.sep is required: without it, a path resolving to a sibling
    # whose name starts with the cache-dir basename (e.g. cache_backup) passes
    cache_root = os.path.abspath(CACHE_DIR) + os.sep
    if not file_path.startswith(cache_root):
        return None
    if not os.path.isfile(file_path):
        return None
    return file_path


@app.get('/cache/{path:path}')
async def serve_cache_file(
    path: str,
    user=Depends(get_verified_user),
):
    """Serve cached files (e.g. tool outputs) with path-traversal protection.

    Only ``image/*``, ``audio/*``, and ``video/*`` MIME types are served inline;
    everything else gets a ``Content-Disposition: attachment`` header to prevent
    XSS from user-generated HTML stored in the cache directory.
    """
    file_path = await asyncio.to_thread(_cache_file_path, path)
    if file_path is None:
        raise HTTPException(status_code=404, detail='File not found')

    mime, _ = mimetypes.guess_type(file_path)
    inline_safe = mime and mime.split('/', 1)[0] in {'image', 'audio', 'video'}
    headers = {'X-Content-Type-Options': 'nosniff'}
    if not inline_safe:
        headers['Content-Disposition'] = f'attachment; filename="{os.path.basename(file_path)}"'
    return FileResponse(file_path, headers=headers)


def swagger_ui_html(*args, **kwargs):
    return get_swagger_ui_html(
        *args,
        **kwargs,
        swagger_js_url='/static/swagger-ui/swagger-ui-bundle.js',
        swagger_css_url='/static/swagger-ui/swagger-ui.css',
        swagger_favicon_url='/static/swagger-ui/favicon.png',
    )


applications.get_swagger_ui_html = swagger_ui_html

if os.path.exists(FRONTEND_BUILD_DIR):
    app.mount(
        '/',
        SPAStaticFiles(directory=FRONTEND_BUILD_DIR, html=True),
        name='spa-static-files',
    )
else:
    log.warning(f"Frontend build directory not found at '{FRONTEND_BUILD_DIR}'. Serving API only.")
