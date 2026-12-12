"""Images left out of requests to a model that cannot take them.

llama-server started without a multimodal projector reports `vision: false`
in `/props` and refuses any request holding an image ("image input is not
supported"). A tool result's image (the `view` tool on a rendered page) or an
attached one then ends the reply, and every later request that replays it.
"""

import asyncio
import copy
from types import SimpleNamespace

import pytest
from aiohttp import web

from local_llm.routers import openai as openai_router
from local_llm.utils import context_compaction as cc
from local_llm.utils.misc import (
    IMAGE_LEFT_OUT,
    TOOL_IMAGES_PREFACE,
    convert_output_to_messages,
    has_images,
    without_images,
)

PNG = 'data:image/png;base64,iVBORw0KGgo='


def view_result(call_id):
    return {
        'type': 'function_call_output',
        'id': f'out_{call_id}',
        'call_id': call_id,
        'output': [
            {'type': 'input_text', 'text': 'view: Image file read successfully.'},
            {'type': 'input_image', 'image_url': PNG},
        ],
        'status': 'completed',
    }


def view_call(call_id):
    return {
        'type': 'function_call',
        'id': call_id,
        'call_id': call_id,
        'name': 'view',
        'arguments': '{"path": "/workspace/page-01.png"}',
        'status': 'completed',
    }


# --- the messages ------------------------------------------------------------------------


def test_a_replayed_tool_image_becomes_one_note():
    messages = convert_output_to_messages(
        [view_call('c1'), view_call('c2'), view_result('c1'), view_result('c2')], flatten_tool_images=True
    )
    assert messages[-1]['content'][0]['text'] == TOOL_IMAGES_PREFACE
    assert has_images(messages)

    stripped = without_images(messages)

    assert not has_images(stripped)
    note = stripped[-1]
    assert note['role'] == 'user'
    assert len(note['content']) == 1
    assert note['content'][0]['type'] == 'text'
    assert 'held 2 images' in note['content'][0]['text']
    assert 'Please analyze' not in note['content'][0]['text']
    # The tool messages themselves keep their text.
    assert [m['content'] for m in stripped if m['role'] == 'tool'] == ['view: Image file read successfully.'] * 2


def test_one_tool_image_is_counted_in_the_singular():
    stripped = without_images(
        [{'role': 'user', 'content': [{'type': 'text', 'text': TOOL_IMAGES_PREFACE}, {'type': 'image_url'}]}]
    )
    assert 'held 1 image,' in stripped[0]['content'][0]['text']


def test_an_attached_image_is_replaced_in_place_and_the_text_kept():
    messages = [
        {'role': 'system', 'content': 'Be brief.'},
        {
            'role': 'user',
            'content': [
                {'type': 'text', 'text': 'What is in this chart?'},
                {'type': 'image_url', 'image_url': {'url': PNG}},
            ],
        },
        {'role': 'tool', 'tool_call_id': 't', 'content': [{'type': 'input_image', 'image_url': PNG}]},
    ]
    original = copy.deepcopy(messages)

    stripped = without_images(messages)

    assert messages == original
    assert stripped[0] is messages[0]
    assert stripped[1]['content'] == [
        {'type': 'text', 'text': 'What is in this chart?'},
        {'type': 'text', 'text': IMAGE_LEFT_OUT},
    ]
    assert stripped[2]['content'] == [{'type': 'text', 'text': IMAGE_LEFT_OUT}]


@pytest.mark.parametrize(
    'messages',
    [
        [],
        [{'role': 'user', 'content': 'hi'}],
        [{'role': 'user', 'content': [{'type': 'text', 'text': 'hi'}]}],
        ['not a message', {'role': 'assistant', 'content': None}],
    ],
)
def test_messages_without_images_pass_through(messages):
    assert not has_images(messages)
    assert without_images(messages) == messages


# --- what the served model takes ------------------------------------------------------------


@pytest.mark.parametrize(
    ('props', 'vision'),
    [
        ({'modalities': {'vision': False, 'audio': False}}, False),
        ({'modalities': {'vision': True}}, True),
        ({'modalities': {'vision': 'no'}}, None),
        ({'modalities': []}, None),
        ({'default_generation_settings': {'n_ctx': 4096}}, None),
        ([], None),
    ],
)
def test_vision_is_read_from_props(props, vision):
    assert cc._vision_from_props(props) is vision


def _request(models):
    return SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(MODELS=models, OPENAI_MODELS={})))


def _serve_props(monkeypatch, body, status=200):
    hits = []

    async def handler(request):
        hits.append(request.path)
        return web.json_response(body, status=status)

    async def ask(model):
        app = web.Application()
        app.router.add_get('/props', handler)
        runner = web.AppRunner(app)
        await runner.setup()
        site = web.TCPSite(runner, '127.0.0.1', 0)
        await site.start()
        port = site._server.sockets[0].getsockname()[1]

        async def connection(idx):
            return f'http://127.0.0.1:{port}/v1', '', {}

        monkeypatch.setattr(openai_router, 'get_openai_connection', connection)
        try:
            request = _request({'m': model})
            return (
                await cc.served_vision(request, model),
                await cc.model_takes_images(request, model),
                await cc.served_context_length(request, model),
            )
        finally:
            await runner.cleanup()

    monkeypatch.setattr(cc, '_served_windows', {})
    monkeypatch.setattr(cc, '_served_vision', {})
    return ask, hits


def test_a_llama_server_without_a_projector_takes_no_images(monkeypatch):
    ask, hits = _serve_props(
        monkeypatch, {'default_generation_settings': {'n_ctx': 131072}, 'modalities': {'vision': False}}
    )

    vision, takes, window = asyncio.run(ask({'id': 'm', 'urlIdx': 0}))

    assert (vision, takes, window) == (False, False, 131072)
    # One /props answer serves the window and the vision check.
    assert hits == ['/props']


def test_a_llama_server_with_a_projector_takes_images(monkeypatch):
    ask, _ = _serve_props(monkeypatch, {'default_generation_settings': {'n_ctx': 8192}, 'modalities': {'vision': True}})

    assert asyncio.run(ask({'id': 'm', 'urlIdx': 0}))[:2] == (True, True)


def test_a_connection_without_props_is_taken_to_take_images(monkeypatch):
    ask, _ = _serve_props(monkeypatch, {'error': 'not found'}, status=404)

    assert asyncio.run(ask({'id': 'm', 'urlIdx': 0}))[:2] == (None, True)


def test_vision_turned_off_in_the_entry_wins_without_asking(monkeypatch):
    async def connection(idx):
        raise AssertionError('asked the connection')

    monkeypatch.setattr(openai_router, 'get_openai_connection', connection)
    entry = {'id': 'm', 'urlIdx': 0, 'info': {'meta': {'capabilities': {'vision': False}}}}

    assert asyncio.run(cc.model_takes_images(_request({}), entry)) is False


def test_no_connection_takes_images(monkeypatch):
    assert asyncio.run(cc.model_takes_images(_request({}), {'id': 'pipe'})) is True
    assert asyncio.run(cc.model_takes_images(SimpleNamespace(), None)) is True


# --- the request sent upstream ------------------------------------------------------------------


class _Response:
    status = 200
    headers = {'Content-Type': 'application/json'}

    async def json(self, **kwargs):
        return {'id': 'c1', 'choices': [{'message': {'content': 'ok'}}]}

    async def text(self):
        return ''

    def release(self):
        pass


def _send(monkeypatch, form_data, *, takes_images, models=None, model_info=None):
    """Runs one chat completion; `takes_images=None` keeps the real `model_takes_images`."""
    sent, asked = [], []

    class Session:
        async def request(self, method, url, data=None, **kwargs):
            sent.append(openai_router.JSONCodec.loads(data))
            return _Response()

    async def config_get(key, default=None):
        return True

    async def none(*args, **kwargs):
        return None

    async def get_model_by_id(model_id):
        return model_info if model_info and model_info.id == model_id else None

    async def connection(idx):
        return 'http://llama/v1', '', {}

    async def headers(request, url, key, api_config, metadata, user=None):
        return {}, {}

    async def session():
        return Session()

    async def model_takes_images(request, model):
        asked.append(model)
        return takes_images

    monkeypatch.setattr(openai_router.Config, 'get', config_get)
    monkeypatch.setattr(openai_router.Models, 'get_model_by_id', get_model_by_id)
    monkeypatch.setattr(openai_router, 'check_model_access', none)
    monkeypatch.setattr(openai_router, 'get_openai_connection', connection)
    monkeypatch.setattr(openai_router, 'get_headers_and_cookies', headers)
    monkeypatch.setattr(openai_router, 'get_session', session)
    monkeypatch.setattr(openai_router, 'cleanup_response', none)
    if takes_images is not None:
        monkeypatch.setattr(openai_router, 'model_takes_images', model_takes_images)
    request = SimpleNamespace(
        state=SimpleNamespace(),
        app=SimpleNamespace(state=SimpleNamespace(OPENAI_MODELS={'m': {'id': 'm', 'urlIdx': 0}}, MODELS=models or {})),
    )
    user = SimpleNamespace(id='u1', name='Ada', email='ada@example.invalid', role='user')
    asyncio.run(openai_router.generate_chat_completion(request, form_data, user=user))
    return sent[0], asked


IMAGE_MESSAGES = [
    {'role': 'user', 'content': 'Check the PDF.'},
    {
        'role': 'user',
        'content': [{'type': 'text', 'text': TOOL_IMAGES_PREFACE}, {'type': 'image_url', 'image_url': {'url': PNG}}],
    },
]


def test_a_text_only_model_is_sent_a_note_instead_of_the_image(monkeypatch):
    form_data = {'model': 'm', 'messages': copy.deepcopy(IMAGE_MESSAGES)}
    entry = {'id': 'm', 'info': {'meta': {'capabilities': {'vision': False}}}}

    body, asked = _send(monkeypatch, form_data, takes_images=False, models={'m': entry})

    assert not has_images(body['messages'])
    assert 'held 1 image' in body['messages'][1]['content'][0]['text']
    # The caller's messages are left as they were, and the entry (not the bare connection model) was asked.
    assert form_data['messages'] == IMAGE_MESSAGES
    assert asked == [entry]


def test_a_model_that_takes_images_gets_them(monkeypatch):
    body, _ = _send(monkeypatch, {'model': 'm', 'messages': copy.deepcopy(IMAGE_MESSAGES)}, takes_images=True)

    assert body['messages'] == IMAGE_MESSAGES


def test_a_request_without_images_asks_nothing(monkeypatch):
    body, asked = _send(
        monkeypatch, {'model': 'm', 'messages': [{'role': 'user', 'content': 'hi'}]}, takes_images=False
    )

    assert body['messages'] == [{'role': 'user', 'content': 'hi'}]
    assert asked == []


def _preset(capabilities):
    """A workspace preset `preset` on base model `m`, as `MODELS` and the database hold it."""
    entry = {'id': 'preset', 'info': {'base_model_id': 'm', 'meta': {'capabilities': capabilities}}}
    info = SimpleNamespace(
        id='preset', base_model_id='m', params=SimpleNamespace(model_dump=lambda: {'temperature': 0.1})
    )
    return {'preset': entry}, info


def test_a_preset_with_vision_off_gets_notes_without_asking_its_server(monkeypatch):
    async def read_props(props_url, key):
        raise AssertionError('asked /props')

    monkeypatch.setattr(cc, '_read_props', read_props)
    models, info = _preset({'vision': False})

    body, _ = _send(
        monkeypatch,
        {'model': 'preset', 'messages': copy.deepcopy(IMAGE_MESSAGES)},
        takes_images=None,
        models=models,
        model_info=info,
    )

    assert body['model'] == 'm'
    assert not has_images(body['messages'])


def test_a_preset_asks_its_base_models_server(monkeypatch):
    asked = []

    async def read_props(props_url, key):
        asked.append(props_url)
        cc._served_vision[props_url] = False
        return 131072

    monkeypatch.setattr(cc, '_read_props', read_props)
    monkeypatch.setattr(cc, '_served_vision', {})
    models, info = _preset({'vision': True})

    body, _ = _send(
        monkeypatch,
        {'model': 'preset', 'messages': copy.deepcopy(IMAGE_MESSAGES)},
        takes_images=None,
        models=models,
        model_info=info,
    )

    # The preset has no connection of its own: its base model's llama-server answers.
    assert asked == ['http://llama/props']
    assert body['model'] == 'm'
    assert not has_images(body['messages'])
