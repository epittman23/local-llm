"""record the CPU turbo cap: two sweep columns and a fingerprint note

Revision ID: e7eba052c49c
Revises: d7fe6097411c
Create Date: 2026-12-09

The host's power caps (infra/power-cap/, which replaced infra/gpu-cap/ the
same day) now also turn CPU turbo off. A run served with turbo off carries
the line `cpu turbo: off` last, after any GPU clock cap line, so its config_id
differs from the same configuration served with turbo on; the schema note
says so. Configurations with turbo on keep their ids.

`cpu_turbo_off` on `benchmark_prescreen_sweep` and `benchmark_tune_sweep`
records the CPU setting a sweep ran or started under, beside the GPU cap
column d7fe6097411c added. NULL means not recorded, which every row before
this revision was, with turbo on.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = 'e7eba052c49c'
down_revision: str | None = 'd7fe6097411c'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

TABLES = ('benchmark_prescreen_sweep', 'benchmark_tune_sweep')
COLUMN = 'cpu_turbo_off'

SCHEMA_NOTE = (
    'config_id now also covers CPU turbo: a run served while turbo was off (part of the '
    'host power caps, infra/power-cap/) carries the line "cpu turbo: off" last, after any '
    'GPU clock cap line. The same configuration served with turbo on and off has two ids, and '
    'the two are not comparable. Configurations served with turbo on keep their ids.'
)


def upgrade() -> None:
    conn = op.get_bind()
    inspector = sa.inspect(conn)
    for table in TABLES:
        if COLUMN not in {c['name'] for c in inspector.get_columns(table)}:
            op.add_column(table, sa.Column(COLUMN, sa.Boolean(), nullable=True))

    note = sa.table('benchmark_schema_note', sa.column('noted_on', sa.Text), sa.column('note', sa.Text))
    exists = conn.execute(sa.select(sa.func.count()).select_from(note).where(note.c.note == SCHEMA_NOTE)).scalar()
    if not exists:
        conn.execute(note.insert().values(noted_on='2026-12-09', note=SCHEMA_NOTE))


def downgrade() -> None:
    conn = op.get_bind()
    note = sa.table('benchmark_schema_note', sa.column('note', sa.Text))
    conn.execute(note.delete().where(note.c.note == SCHEMA_NOTE))

    inspector = sa.inspect(conn)
    for table in TABLES:
        if COLUMN in {c['name'] for c in inspector.get_columns(table)}:
            op.drop_column(table, COLUMN)
