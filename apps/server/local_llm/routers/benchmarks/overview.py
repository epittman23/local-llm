"""routers/benchmarks/overview.py - the Overview page's two lists. What is running comes from the jobs' own status."""

from __future__ import annotations

from fastapi import APIRouter, Depends, Query

from local_llm.benchmarks.analysis import overview
from local_llm.routers.benchmarks import retrieval, tests, tune
from local_llm.utils.auth import get_admin_user

router = APIRouter()


@router.get('/leaders')
async def get_leaders(tier: str = Query('standard'), user=Depends(get_admin_user)):
    """The best setup per benchmark and kind of answer. It compares a whole tier, so it is not for polling."""
    return {'tier': tier, 'leaders': await overview.leaders_for(tier, tests.running_run(), await tune.running_sweep())}


@router.get('/recent')
async def get_recent(limit: int = Query(10, ge=1, le=50), user=Depends(get_admin_user)):
    running = (tests.running_run(), await tune.running_sweep(), retrieval.running_batch())
    return {'recent': await overview.recent(limit, *running)}
