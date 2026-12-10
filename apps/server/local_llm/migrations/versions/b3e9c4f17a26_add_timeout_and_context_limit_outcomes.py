"""allow the outcomes timeout and context_limit in benchmark_result

Revision ID: b3e9c4f17a26
Revises: e7eba052c49c
Create Date: 2026-12-10

A test answer is no longer capped at a token budget: it may use the whole
served context window (docs/plans/benchmarks-rework.md, Phase 1). Two outcomes
say why an item got no complete answer to grade, both failures: `timeout` (the
run's time limit per item ran out while the model was still answering) and
`context_limit` (the answer was cut off at the context window, or the prompt
alone did not fit). Before this, a timeout ended the whole run and a cut-off
answer was graded as it stood. The check constraint `ck_benchmark_result_outcome`
is replaced, nothing else changes. `config_id` is unaffected, so there is no
benchmark_schema_note.

The downgrade restores the old list, which rows holding the new outcomes would
violate, so it refuses while any exist rather than rewriting or deleting
results.
"""

import sqlalchemy as sa
from alembic import op

revision: str = 'b3e9c4f17a26'
down_revision: str | None = 'e7eba052c49c'
branch_labels = None
depends_on = None

TABLE = 'benchmark_result'
CONSTRAINT = 'ck_benchmark_result_outcome'
BEFORE = ('pass', 'fail_assert', 'fail_error', 'fail_timeout', 'fail_answer', 'no_code', 'no_answer', 'skipped')
AFTER = (
    'pass',
    'fail_assert',
    'fail_error',
    'fail_timeout',
    'fail_answer',
    'no_code',
    'no_answer',
    'timeout',
    'context_limit',
    'skipped',
)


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
                f'{held} benchmark_result rows have the outcome timeout or context_limit, which the older '
                'constraint forbids; delete them before downgrading (this migration will not).'
            )
    _replace(BEFORE)
