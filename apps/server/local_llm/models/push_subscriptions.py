"""The devices a user turned notifications on for (docs/plans/mobile-app.md, phase 3)."""

import time
import uuid

from pydantic import BaseModel, ConfigDict
from sqlalchemy import BigInteger, Column, Text, delete, select, update
from sqlalchemy.exc import IntegrityError

from local_llm.internal.db import Base, get_async_db_context

#: A user's oldest devices make room beyond this, so rows cannot pile up.
MAX_DEVICES_PER_USER = 20


class PushSubscription(Base):
    """One device. `endpoint` is a secret: whoever holds it and the keys can address the device."""

    __tablename__ = 'push_subscription'

    id = Column(Text, primary_key=True)
    user_id = Column(Text, nullable=False, index=True)
    endpoint = Column(Text, nullable=False, unique=True, index=True)
    p256dh = Column(Text, nullable=False)
    auth = Column(Text, nullable=False)
    label = Column(Text, nullable=False)
    # The app's address on that device, which the server names as its contact.
    origin = Column(Text, nullable=False)
    created_at = Column(BigInteger, nullable=False)
    last_sent_at = Column(BigInteger, nullable=True)


class PushSubscriptionModel(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    user_id: str
    endpoint: str
    p256dh: str
    auth: str
    label: str
    origin: str
    created_at: int
    last_sent_at: int | None = None


class PushSubscriptionTable:
    async def save(
        self, user_id: str, *, endpoint: str, p256dh: str, auth: str, label: str, origin: str
    ) -> PushSubscriptionModel:
        """Record a device. The same endpoint again replaces its row, whoever had it: one browser, one user."""
        values = {'endpoint': endpoint, 'p256dh': p256dh, 'auth': auth, 'label': label, 'origin': origin}
        try:
            return await self._replace(user_id, values)
        except IntegrityError:
            # The same browser asked twice at once, and the other request's row is in: replace that one.
            return await self._replace(user_id, values)

    async def _replace(self, user_id: str, values: dict[str, str]) -> PushSubscriptionModel:
        async with get_async_db_context() as db:
            await db.execute(delete(PushSubscription).where(PushSubscription.endpoint == values['endpoint']))
            row = PushSubscription(
                id=str(uuid.uuid4()),
                user_id=user_id,
                created_at=int(time.time()),
                **values,
            )
            db.add(row)
            await db.flush()
            saved = PushSubscriptionModel.model_validate(row)
            ids = (
                await db.execute(
                    select(PushSubscription.id)
                    .where(PushSubscription.user_id == user_id, PushSubscription.id != row.id)
                    .order_by(PushSubscription.created_at.desc())
                    .offset(MAX_DEVICES_PER_USER - 1)
                )
            ).scalars()
            if stale := list(ids.all()):
                await db.execute(delete(PushSubscription).where(PushSubscription.id.in_(stale)))
            await db.commit()
            return saved

    async def list_for_user(self, user_id: str) -> list[PushSubscriptionModel]:
        async with get_async_db_context() as db:
            rows = await db.execute(
                select(PushSubscription)
                .where(PushSubscription.user_id == user_id)
                .order_by(PushSubscription.created_at.desc())
            )
            return [PushSubscriptionModel.model_validate(row) for row in rows.scalars().all()]

    async def delete_for_user(self, user_id: str, subscription_id: str) -> bool:
        async with get_async_db_context() as db:
            result = await db.execute(
                delete(PushSubscription)
                .where(PushSubscription.id == subscription_id, PushSubscription.user_id == user_id)
                .returning(PushSubscription.id)
            )
            removed = result.scalar_one_or_none() is not None
            await db.commit()
            return removed

    async def delete_all_for_user(self, user_id: str) -> None:
        async with get_async_db_context() as db:
            await db.execute(delete(PushSubscription).where(PushSubscription.user_id == user_id))
            await db.commit()

    async def mark_sent(self, subscription_id: str) -> None:
        async with get_async_db_context() as db:
            await db.execute(
                update(PushSubscription)
                .where(PushSubscription.id == subscription_id)
                .values(last_sent_at=int(time.time()))
            )
            await db.commit()


PushSubscriptions = PushSubscriptionTable()
