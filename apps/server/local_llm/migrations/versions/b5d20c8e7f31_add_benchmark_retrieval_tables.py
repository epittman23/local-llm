"""add the retrieval benchmark's tables

Revision ID: b5d20c8e7f31
Revises: 7c3e5a9d1f46
Create Date: 2027-01-01

`benchmark_retrieval_run` holds one setup asked one question, and
`benchmark_retrieval_answer` what each query got back (docs/plans/benchmarks.md,
phase 5). They stand apart from benchmark_run and benchmark_result: no
language model answers, so nothing there changes and config_id is unchanged.
"""

import sqlalchemy as sa
from alembic import op

revision: str = 'b5d20c8e7f31'
down_revision: str | None = '7c3e5a9d1f46'
branch_labels = None
depends_on = None


def upgrade():
    if sa.inspect(op.get_bind()).has_table('benchmark_retrieval_run'):
        return
    op.create_table(
        'benchmark_retrieval_run',
        sa.Column('run_id', sa.Text, primary_key=True),
        sa.Column('batch_id', sa.Text, nullable=False),
        sa.Column('started_at', sa.BigInteger, nullable=False),
        sa.Column('ended_at', sa.BigInteger),
        sa.Column('status', sa.Text, nullable=False),
        sa.Column('status_reason', sa.Text),
        sa.Column('pid', sa.Integer),
        sa.Column('label', sa.Text),
        sa.Column('setup', sa.JSON, nullable=False),
        sa.Column('setup_sha', sa.Text, nullable=False),
        sa.Column('question', sa.JSON, nullable=False),
        sa.Column('question_sha', sa.Text, nullable=False),
        sa.Column('collection', sa.Text, nullable=False),
        sa.Column('depth', sa.Integer, nullable=False),
        sa.Column('chunks', sa.Integer),
        sa.Column('index_seconds', sa.Float),
        sa.Column('scores', sa.JSON),
        sa.Column('query_ms_median', sa.Float),
        sa.Column('query_ms_p95', sa.Float),
        sa.Column('environment', sa.JSON),
        sa.Column('cpu_turbo_off', sa.Boolean),
        sa.CheckConstraint(
            "status IN ('running', 'done', 'cancelled', 'failed', 'stale')", name='benchmark_retrieval_run_status_check'
        ),
    )
    op.create_index('benchmark_retrieval_run_started_idx', 'benchmark_retrieval_run', ['started_at'])
    op.create_index('benchmark_retrieval_run_question_idx', 'benchmark_retrieval_run', ['question_sha', 'setup_sha'])
    op.create_table(
        'benchmark_retrieval_answer',
        sa.Column(
            'run_id',
            sa.Text,
            sa.ForeignKey('benchmark_retrieval_run.run_id', ondelete='CASCADE'),
            primary_key=True,
        ),
        sa.Column('query_id', sa.Text, primary_key=True),
        sa.Column('documents', sa.JSON, nullable=False),
        sa.Column('chunks', sa.Integer, nullable=False),
        sa.Column('query_ms', sa.Float, nullable=False),
        sa.Column('scores', sa.JSON, nullable=False),
    )


def downgrade():
    op.drop_table('benchmark_retrieval_answer')
    op.drop_table('benchmark_retrieval_run')
