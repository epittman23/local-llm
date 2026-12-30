"""A user's own devices for notifications: turn one on, list, test and remove (docs/plans/mobile-app.md, phase 3)."""

from urllib.parse import urlsplit

from fastapi import APIRouter, Depends, HTTPException, Request, status
from pydantic import BaseModel, Field

from local_llm.constants import ERROR_MESSAGES
from local_llm.models.push_subscriptions import PushSubscriptionModel, PushSubscriptions
from local_llm.utils import web_push
from local_llm.utils.auth import get_verified_user
from local_llm.utils.push_notifications import send_test

router = APIRouter()


class DeviceForm(BaseModel):
    endpoint: str = Field(max_length=2048)
    p256dh: str = Field(max_length=200)
    auth: str = Field(max_length=100)
    label: str = Field(default='', max_length=100)


class Device(BaseModel):
    """A device as its owner sees it: never its endpoint or keys."""

    id: str
    label: str
    created_at: int
    last_sent_at: int | None = None


def _shown(device: PushSubscriptionModel) -> Device:
    return Device(**device.model_dump(include=set(Device.model_fields)))


def _origin(request: Request) -> str:
    """The app's address in that browser. Only an https origin is used, as the server's contact."""
    parts = urlsplit(request.headers.get('origin') or '')
    return f'https://{parts.netloc}' if parts.scheme == 'https' and parts.netloc else ''


@router.get('/key')
async def get_public_key(user=Depends(get_verified_user)) -> dict[str, str]:
    return {'public_key': web_push.public_key()}


@router.get('/devices')
async def get_devices(user=Depends(get_verified_user)) -> list[Device]:
    return [_shown(device) for device in await PushSubscriptions.list_for_user(user.id)]


@router.post('/devices')
async def add_device(request: Request, form_data: DeviceForm, user=Depends(get_verified_user)) -> Device:
    try:
        web_push.check_endpoint(form_data.endpoint)
        web_push.check_keys(form_data.p256dh, form_data.auth)
    except ValueError:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="This browser's notification address was not accepted."
        ) from None
    saved = await PushSubscriptions.save(
        user.id,
        endpoint=form_data.endpoint,
        p256dh=form_data.p256dh,
        auth=form_data.auth,
        label=form_data.label.strip() or 'Unnamed device',
        origin=_origin(request),
    )
    return _shown(saved)


@router.delete('/devices/{device_id}')
async def remove_device(device_id: str, user=Depends(get_verified_user)) -> dict[str, bool]:
    if not await PushSubscriptions.delete_for_user(user.id, device_id):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=ERROR_MESSAGES.NOT_FOUND)
    return {'ok': True}


@router.post('/devices/{device_id}/test')
async def test_device(request: Request, device_id: str, user=Depends(get_verified_user)) -> dict[str, bool]:
    device = next((d for d in await PushSubscriptions.list_for_user(user.id) if d.id == device_id), None)
    if not device:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=ERROR_MESSAGES.NOT_FOUND)
    result = await send_test(request.app.state.LLLM_NAME, device)
    if result is None or result >= 300:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail='The push service no longer knows this device. Turn notifications off and on again there.'
            if result in (404, 410)
            else 'The push service did not take the test notification.',
        )
    return {'ok': True}
