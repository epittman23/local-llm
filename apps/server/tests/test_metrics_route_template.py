"""The metrics middleware labels a request with its route's full template, prefixes included."""

from __future__ import annotations

from fastapi import APIRouter, FastAPI, Request
from fastapi.testclient import TestClient

from local_llm.utils.telemetry.metrics import route_template


def _app_recording_templates() -> tuple[FastAPI, list[str]]:
    files = APIRouter()

    @files.get('/{id}/content')
    def content(id: str) -> dict:
        return {}

    api = APIRouter()
    api.include_router(files, prefix='/files')

    app = FastAPI()
    app.include_router(api, prefix='/api/v1')

    @app.get('/health')
    def health() -> dict:
        return {}

    seen: list[str] = []

    @app.middleware('http')
    async def record(request: Request, call_next):
        response = await call_next(request)
        seen.append(route_template(request))
        return response

    return app, seen


def test_a_route_in_a_nested_router_keeps_every_prefix():
    app, seen = _app_recording_templates()
    TestClient(app).get('/api/v1/files/abc/content')
    assert seen == ['/api/v1/files/{id}/content']


def test_a_route_on_the_app_itself_is_its_own_path():
    app, seen = _app_recording_templates()
    TestClient(app).get('/health')
    assert seen == ['/health']


def test_an_unmatched_request_is_labelled_with_its_raw_path():
    app, seen = _app_recording_templates()
    TestClient(app).get('/no/such/route')
    assert seen == ['/no/such/route']
