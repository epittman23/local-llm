"""note the harness spec change: items are offered what a chat offers

Revision ID: 7c3e5a9d1f46
Revises: a41c7de0b952
Create Date: 2027-01-01

No schema change. An item answered through the app (benchmarks/evaluation/
harness.py) is now offered every tool a chat offers but a named few, every
skill, memory, sub-agents and both sandbox images, and runs as the
`lllm-benchmark` account, which owns nothing (docs/plans/benchmarks.md,
phase 2). Its spec says so in new keys, so its harness_sha never equals an
earlier one. This row says why, so the database explains the discontinuity.
config_id is unchanged.

The account is not created here: on a fresh install the first account becomes
the admin, so a row added by a migration would take that from the owner. The
first harness run creates it (utils/benchmark_account.py).
"""

import sqlalchemy as sa
from alembic import op

revision: str = '7c3e5a9d1f46'
down_revision: str | None = 'a41c7de0b952'
branch_labels = None
depends_on = None

SCHEMA_NOTE = (
    'benchmark_harness specs now describe items offered what a chat offers: tools lists '
    'every builtin tool offered (all but the web, image, ask_user, timer, notify, automation '
    'and calendar tools), features and skills (each id with a sha of its text and files) what the entry '
    'and the starting admin bring, sandbox_images both image digests in place of '
    'sandbox_image, user the account the items ran as (lllm-benchmark), file_context how the '
    'entry reads attached files, and subagents the prompt and limits of its sub-agents. Earlier sandbox-engine specs offered bash, view, '
    'write_file and str_replace on the data image alone, as the admin who started the run. '
    'Results with different harness_sha values are never pooled. config_id is unchanged.'
)


def upgrade():
    conn = op.get_bind()
    note = sa.table('benchmark_schema_note', sa.column('noted_on', sa.Text), sa.column('note', sa.Text))
    exists = conn.execute(sa.select(sa.func.count()).select_from(note).where(note.c.note == SCHEMA_NOTE)).scalar()
    if not exists:
        conn.execute(note.insert().values(noted_on='2027-01-01', note=SCHEMA_NOTE))


def downgrade():
    conn = op.get_bind()
    note = sa.table('benchmark_schema_note', sa.column('note', sa.Text))
    conn.execute(note.delete().where(note.c.note == SCHEMA_NOTE))
