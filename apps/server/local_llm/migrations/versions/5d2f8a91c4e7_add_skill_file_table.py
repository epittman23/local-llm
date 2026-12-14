"""add the skill_file table: a skill's files other than SKILL.md

Revision ID: 5d2f8a91c4e7
Revises: b3e9c4f17a26
Create Date: 2026-12-14

A skill becomes a folder (docs/plans/skills.md, Phase 2). `SKILL.md` stays in
`skill.content`; every other file is a row here under its relative,
`/`-separated path, with its size, sha256 and bytes. The rows go with their
skill (ON DELETE CASCADE). `config_id` is unaffected, so there is no
benchmark_schema_note.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = '5d2f8a91c4e7'
down_revision: str | None = 'b3e9c4f17a26'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    if 'skill_file' in sa.inspect(op.get_bind()).get_table_names():
        return
    op.create_table(
        'skill_file',
        sa.Column('skill_id', sa.String(), nullable=False),
        sa.Column('path', sa.Text(), nullable=False),
        sa.Column('size', sa.BigInteger(), nullable=False),
        sa.Column('sha256', sa.String(), nullable=False),
        sa.Column('data', sa.LargeBinary(), nullable=False),
        sa.Column('updated_at', sa.BigInteger(), nullable=False),
        sa.ForeignKeyConstraint(['skill_id'], ['skill.id'], ondelete='CASCADE'),
        sa.PrimaryKeyConstraint('skill_id', 'path'),
    )


def downgrade() -> None:
    op.drop_table('skill_file')
