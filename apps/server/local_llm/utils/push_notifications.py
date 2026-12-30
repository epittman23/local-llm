"""Telling a user's devices that a reply finished, failed or needs an answer (docs/plans/mobile-app.md, phase 3).

What is sent never holds a title, a prompt or a reply. Which devices are
told is decided here, on the server: iOS expects every push it delivers to
be shown, so a device cannot be left to decide for itself.
"""

from __future__ import annotations

import asyncio
import hashlib
import logging
import time
from typing import Any

from local_llm.models.push_subscriptions import PushSubscriptionModel, PushSubscriptions
from local_llm.models.users import Users
from local_llm.utils import web_push
from local_llm.utils.background import run_in_background

log = logging.getLogger(__name__)

#: A page reports every 5 s while it is on screen (lib/push/presence.ts). iOS can freeze it before its
#: "hidden" report leaves, so a report counts only this long.
ON_SCREEN_SECONDS = 12
#: The page that asked keeps the phone quiet only while someone is using it.
IN_USE_SECONDS = 3 * 60

MESSAGES = {
    'chat.finished': 'Your reply is ready',
    'chat.failed': 'Your reply failed',
    'chat.needs_answer': 'Your reply needs an answer from you',
}


def _on_screen(page: dict, now: float) -> bool:
    return bool(page.get('visible')) and now - page.get('at', 0) <= ON_SCREEN_SECONDS


def devices_to_tell(
    devices: list[PushSubscriptionModel], pages: dict[str, dict], asked_from: str | None, now: float
) -> list[PushSubscriptionModel]:
    """The devices to alert, given the user's open pages (by socket session) and the session that asked."""
    asking = pages.get(asked_from or '') or {}
    if _on_screen(asking, now) and now - asking.get('used_at', 0) <= IN_USE_SECONDS:
        return []
    showing = {page.get('device') for page in pages.values() if _on_screen(page, now)}
    return [device for device in devices if device.id not in showing]


async def _send(device: PushSubscriptionModel, message: dict, topic: str) -> int | None:
    """The push service's status, or None when it could not be reached. Removes a device it no longer knows."""
    try:
        status = await web_push.send(
            device.endpoint, device.p256dh, device.auth, message, contact=device.origin, topic=topic
        )
    except Exception as e:
        # The type only: an HTTP client's message holds the endpoint, which is a secret.
        log.warning('A push could not be sent: %s', type(e).__name__)
        return None
    if status in (404, 410):
        await PushSubscriptions.delete_for_user(device.user_id, device.id)
    elif status < 300:
        await PushSubscriptions.mark_sent(device.id)
    return status


async def notify_reply(app_name: str, event_name: str, user_id: str, chat_id: str, asked_from: str | None) -> None:
    from local_llm.socket.main import get_user_pages
    from local_llm.utils.auth import VERIFIED_USER_ROLES

    try:
        devices = await PushSubscriptions.list_for_user(user_id)
        if not devices:
            return
        user = await Users.get_user_by_id(user_id)
        if not user or user.role not in VERIFIED_USER_ROLES:
            return
        chosen = devices_to_tell(devices, get_user_pages(user_id), asked_from, time.time())
        message = {'title': app_name, 'body': MESSAGES[event_name], 'url': f'/c/{chat_id}', 'tag': f'chat:{chat_id}'}
        # At most 32 URL-safe characters (RFC 8030), and no chat id for the push service to read.
        topic = hashlib.sha256(f'{user_id}:{chat_id}'.encode()).hexdigest()[:32]
        await asyncio.gather(*(_send(device, message, topic) for device in chosen))
    except Exception:
        log.exception('Devices could not be told about a reply')


async def send_test(app_name: str, device: PushSubscriptionModel) -> int | None:
    message = {'title': app_name, 'body': 'Notifications work on this device', 'url': '/', 'tag': 'test'}
    return await _send(device, message, 'test')


def tell_devices(request: Any, event_name: str, user_id: str, metadata: dict) -> None:
    """Start telling the user's devices, in the background, so a slow push service never holds up a reply."""
    state = getattr(getattr(request, 'app', None), 'state', None)
    app_name = getattr(state, 'LLLM_NAME', 'local-llm')
    run_in_background(notify_reply(app_name, event_name, user_id, metadata['chat_id'], metadata.get('session_id')))
