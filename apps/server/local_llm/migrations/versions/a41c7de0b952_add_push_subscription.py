"""add push_subscription, the devices a user turned notifications on for

Revision ID: a41c7de0b952
Revises: 5d2f8a91c4e7
Create Date: 2026-12-29

Phase 3 of docs/plans/mobile-app.md: Web Push. One row per device, holding
the address its push service gave the browser and the browser's two keys. A
row goes when the push service says the address is dead, when the person
removes the device or signs out on it, and when the user's sessions are
revoked or the user is deleted. Nothing from `local_llm` is imported,
because the migrations run while its config is being imported. config_id is
unchanged, so no benchmark_schema_note row.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = 'a41c7de0b952'
down_revision: str | None = '5d2f8a91c4e7'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade():
    conn = op.get_bind()
    if 'push_subscription' in set(sa.inspect(conn).get_table_names()):
        return
    op.create_table(
        'push_subscription',
        sa.Column('id', sa.Text(), primary_key=True),
        sa.Column('user_id', sa.Text(), nullable=False),
        sa.Column('endpoint', sa.Text(), nullable=False),
        sa.Column('p256dh', sa.Text(), nullable=False),
        sa.Column('auth', sa.Text(), nullable=False),
        sa.Column('label', sa.Text(), nullable=False),
        sa.Column('origin', sa.Text(), nullable=False),
        sa.Column('created_at', sa.BigInteger(), nullable=False),
        sa.Column('last_sent_at', sa.BigInteger(), nullable=True),
    )
    op.create_index('ix_push_subscription_user_id', 'push_subscription', ['user_id'])
    op.create_index('ix_push_subscription_endpoint', 'push_subscription', ['endpoint'], unique=True)


def downgrade():
    op.drop_index('ix_push_subscription_endpoint', table_name='push_subscription')
    op.drop_index('ix_push_subscription_user_id', table_name='push_subscription')
    op.drop_table('push_subscription')
