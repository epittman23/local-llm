"""record the GPU clock cap: two sweep columns and a fingerprint note

Revision ID: d7fe6097411c
Revises: 7d2b9e4a1c58
Create Date: 2026-12-09

The host now caps the GPU at about 100 W with an SM clock ceiling, applied
at boot by infra/gpu-cap/ (docs/guides/llama-cpp.md, "GPU power cap"). A run
served under the cap carries a tenth config line, `gpu clock cap: <n> MHz`,
so its config_id differs from the same configuration served uncapped; the
schema note says so. Uncapped configurations keep their ids.

`benchmark_prescreen_sweep.gpu_clock_cap_mhz` records the cap a pre-screen
ran under, beside its other host facts, and
`benchmark_tune_sweep.gpu_clock_cap_mhz` the one a Tune sweep started under,
which a resume must match. NULL in both means uncapped, which every row
written before this revision was.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = 'd7fe6097411c'
down_revision: str | None = '7d2b9e4a1c58'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

TABLES = ('benchmark_prescreen_sweep', 'benchmark_tune_sweep')
COLUMN = 'gpu_clock_cap_mhz'

SCHEMA_NOTE = (
    'config_id now also covers the GPU clock cap: a run served while the host applied '
    'an SM clock ceiling (the ~100 W power cap, infra/gpu-cap/) carries a tenth line, '
    '"gpu clock cap: <n> MHz". The same configuration served capped and uncapped has '
    'two ids, and the two are not comparable. Uncapped configurations keep the ids '
    'they had before this note.'
)


def upgrade() -> None:
    conn = op.get_bind()
    inspector = sa.inspect(conn)
    for table in TABLES:
        if COLUMN not in {c['name'] for c in inspector.get_columns(table)}:
            op.add_column(table, sa.Column(COLUMN, sa.Integer(), nullable=True))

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
