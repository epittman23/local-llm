"""allow the outcomes fail_answer and no_answer in benchmark_result

Revision ID: 7d2b9e4a1c58
Revises: c17c2aeb2577
Create Date: 2026-12-08

MATH-500 (docs/plans/math-stats-benchmarks.md) grades an answer, not code, so
`fail_assert` ("assert failed") and `no_code` ("no code") would put false
words on the page for it. Two outcomes are added, both failures: `fail_answer`
(a final answer was found and is not the dataset's) and `no_answer` (none could
be found). The check constraint `ck_benchmark_result_outcome` is replaced,
nothing else changes: `outcome` is a text column and every existing row keeps
its meaning. `config_id` is unaffected, so there is no benchmark_schema_note.

The downgrade restores the old list, which rows holding the new outcomes would
violate, so it refuses while any exist rather than rewriting or deleting
results. Remove them first (the Tests page's results are the record, so this is
the owner's call, not a migration's).
"""

import sqlalchemy as sa
from alembic import op

revision: str = '7d2b9e4a1c58'
down_revision: str | None = 'c17c2aeb2577'
branch_labels = None
depends_on = None

TABLE = 'benchmark_result'
CONSTRAINT = 'ck_benchmark_result_outcome'
BEFORE = ('pass', 'fail_assert', 'fail_error', 'fail_timeout', 'no_code', 'skipped')
AFTER = ('pass', 'fail_assert', 'fail_error', 'fail_timeout', 'fail_answer', 'no_code', 'no_answer', 'skipped')


def _replace(outcomes: tuple[str, ...]) -> None:
    conn = op.get_bind()
    inspector = sa.inspect(conn)
    if TABLE not in inspector.get_table_names():
        return
    present = any(c['name'] == CONSTRAINT for c in inspector.get_check_constraints(TABLE))
    listed = ','.join(f"'{o}'" for o in outcomes)
    # Batch mode, so SQLite (which cannot ALTER a constraint) copies the table
    # instead; on Postgres it is the plain DROP and ADD CONSTRAINT.
    with op.batch_alter_table(TABLE) as batch:
        if present:
            batch.drop_constraint(CONSTRAINT, type_='check')
        batch.create_check_constraint(CONSTRAINT, f'outcome IN ({listed})')


def upgrade():
    _replace(AFTER)


def downgrade():
    conn = op.get_bind()
    if TABLE in sa.inspect(conn).get_table_names():
        new = ','.join(f"'{o}'" for o in AFTER if o not in BEFORE)
        held = conn.execute(sa.text(f'SELECT count(*) FROM {TABLE} WHERE outcome IN ({new})')).scalar()
        if held:
            raise RuntimeError(
                f'{held} benchmark_result rows have the outcome fail_answer or no_answer, which the older '
                'constraint forbids; delete them before downgrading (this migration will not).'
            )
    _replace(BEFORE)
