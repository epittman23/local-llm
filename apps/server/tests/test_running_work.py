"""GET /api/running: what restarting the backend would end, for the desktop app's update dialog."""

from __future__ import annotations

import asyncio
from types import SimpleNamespace

from local_llm import main
from local_llm import tasks as registry
from local_llm.routers import benchmarks
from local_llm.utils.auth import get_admin_user


def test_counts_replies_uploads_and_jobs_and_names_the_served_model(monkeypatch):
    async def uploads():
        return 1

    monkeypatch.setattr(main.Files, 'count_processing', uploads)
    monkeypatch.setattr(benchmarks, 'running_jobs', lambda: ['tests'])
    monkeypatch.setattr(benchmarks, 'served', lambda: 'ling3')

    async def scenario():
        reply = asyncio.create_task(asyncio.sleep(10))
        finished = asyncio.create_task(asyncio.sleep(0))
        await finished
        monkeypatch.setattr(registry, 'tasks', {'a': reply, 'b': finished})
        work = await main.get_running_work(user=SimpleNamespace(role='admin'))
        reply.cancel()
        return work

    assert asyncio.run(scenario()) == {'replies': 1, 'jobs': ['tests'], 'uploads': 1, 'served': 'ling3'}


def test_only_an_admin_may_ask():
    [route] = [r for r in main.app.routes if getattr(r, 'path', None) == '/api/running']
    assert get_admin_user in [d.call for d in route.dependant.dependencies]


def test_each_backend_process_has_an_id():
    assert asyncio.run(main.get_app_version())['boot_id']
