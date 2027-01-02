"""add embedding serving profiles

Gives a serving profile a `kind` ('chat' or 'embedding') and its versions a
`pooling`, and seeds two embedding profiles as version 1 each, for the files
downloaded and load-checked on 2027-01-01 with llama.cpp build 13085:

  qwen3-embed-q8   Qwen3-Embedding-0.6B, Qwen's own Q8_0 (610 MiB).
  qwen3-embed-f16  The same model in f16 (1,142 MiB), closest to the copy the
                   app loads itself.

Every profile that exists is a chat one. The definitions are a frozen literal
copy, like 7a9807e21ba6's: a profile of the same name that already exists is
left as it is, and a re-run inserts nothing.

No config_id changes: only an embedding profile's configuration has the new
line, so there is no benchmark_schema_note. downgrade() removes the seeded
profiles and the columns. An embedding profile made by hand would read as a
chat one without them, so it is archived first.

Revision ID: d8e41f6a2c95
Revises: b5d20c8e7f31
Create Date: 2027-01-01
"""

import time

import sqlalchemy as sa
from alembic import op

revision: str = 'd8e41f6a2c95'
down_revision: str | None = 'b5d20c8e7f31'
branch_labels = None
depends_on = None


SEED_NOTE = 'Seeded by migration d8e41f6a2c95 on 2027-01-01, load-checked with llama.cpp build 13085.'

_NOTES = (
    'Served on the CPU only (-ngl 0 and no GPU device), so it takes no VRAM from the chat model. '
    'Qwen3-Embedding pools the last token, and its GGUF adds the end-of-text token itself. '
)


def _definition(alias, file, notes):
    return {
        'arch': 'dense',
        'alias': alias,
        'model_path': f'{{LLAMA_MODELS}}/qwen3-embedding-0.6b/{file}',
        'hf_repo': 'Qwen/Qwen3-Embedding-0.6B-GGUF',
        'hf_pattern': file,
        'ctx': 8192,
        'threads': 6,
        'ngl': 0,
        'moe': None,
        'override_tensors': None,
        'parallel': 1,
        'cache_k': 'f16',
        'cache_v': 'f16',
        'batch': 512,
        'ubatch': 512,
        'spec': [],
        'samplers': [],
        'extra': [],
        'reasoning_effort_default': None,
        'pooling': 'last',
        'notes': _NOTES + notes,
    }


#: Frozen copy.
SEED = [
    {
        'name': 'qwen3-embed-q8',
        'display_name': 'Qwen3 Embedding 0.6B (Q8)',
        'definition': _definition(
            'qwen3-embedding-0.6b-q8', 'Qwen3-Embedding-0.6B-Q8_0.gguf', 'The compressed file, for everyday use.'
        ),
    },
    {
        'name': 'qwen3-embed-f16',
        'display_name': 'Qwen3 Embedding 0.6B (f16)',
        'definition': _definition(
            'qwen3-embedding-0.6b-f16',
            'Qwen3-Embedding-0.6B-f16.gguf',
            'Uncompressed, to tell what the server changes from what the compression does.',
        ),
    },
]


def _profile_table():
    return sa.table(
        'benchmark_profile',
        sa.column('profile_id', sa.Integer),
        sa.column('name', sa.Text),
        sa.column('display_name', sa.Text),
        sa.column('is_default', sa.Boolean),
        sa.column('created_at', sa.BigInteger),
        sa.column('archived_at', sa.BigInteger),
        sa.column('kind', sa.Text),
    )


def _version_table():
    return sa.table(
        'benchmark_profile_version',
        sa.column('version_id', sa.Integer),
        sa.column('profile_id', sa.Integer),
        sa.column('version', sa.Integer),
        sa.column('created_at', sa.BigInteger),
        sa.column('created_by', sa.Text),
        sa.column('note', sa.Text),
        sa.column('arch', sa.Text),
        sa.column('alias', sa.Text),
        sa.column('model_path', sa.Text),
        sa.column('hf_repo', sa.Text),
        sa.column('hf_pattern', sa.Text),
        sa.column('ctx', sa.Integer),
        sa.column('threads', sa.Integer),
        sa.column('ngl', sa.Integer),
        sa.column('moe', sa.Integer),
        sa.column('override_tensors', sa.Text),
        sa.column('parallel', sa.Integer),
        sa.column('cache_k', sa.Text),
        sa.column('cache_v', sa.Text),
        sa.column('batch', sa.Integer),
        sa.column('ubatch', sa.Integer),
        sa.column('spec', sa.JSON),
        sa.column('samplers', sa.JSON),
        sa.column('extra', sa.JSON),
        sa.column('reasoning_effort_default', sa.Text),
        sa.column('pooling', sa.Text),
        sa.column('notes', sa.Text),
    )


def upgrade():
    conn = op.get_bind()
    inspector = sa.inspect(conn)
    if 'benchmark_profile' not in inspector.get_table_names():
        return
    if 'kind' not in {c['name'] for c in inspector.get_columns('benchmark_profile')}:
        op.add_column('benchmark_profile', sa.Column('kind', sa.Text, nullable=False, server_default='chat'))
    if 'pooling' not in {c['name'] for c in inspector.get_columns('benchmark_profile_version')}:
        op.add_column('benchmark_profile_version', sa.Column('pooling', sa.Text))
    profile, version = _profile_table(), _version_table()
    now = int(time.time())
    for entry in SEED:
        exists = conn.execute(
            sa.select(sa.func.count()).select_from(profile).where(profile.c.name == entry['name'])
        ).scalar()
        if exists:
            continue
        conn.execute(
            profile.insert().values(
                name=entry['name'],
                display_name=entry['display_name'],
                is_default=False,
                kind='embedding',
                created_at=now,
            )
        )
        profile_id = conn.execute(sa.select(profile.c.profile_id).where(profile.c.name == entry['name'])).scalar_one()
        conn.execute(
            version.insert().values(
                profile_id=profile_id,
                version=1,
                created_at=now,
                created_by=None,
                note=SEED_NOTE,
                **entry['definition'],
            )
        )


def _referencing_columns(inspector):
    """Every (table, column) with a foreign key to benchmark_profile_version.version_id."""
    found = []
    for table in inspector.get_table_names():
        for fk in inspector.get_foreign_keys(table):
            if fk['referred_table'] == 'benchmark_profile_version':
                found.extend((table, column) for column in fk['constrained_columns'])
    return found


def downgrade():
    conn = op.get_bind()
    inspector = sa.inspect(conn)
    if 'benchmark_profile' not in inspector.get_table_names():
        return
    profile, version = _profile_table(), _version_table()
    references = _referencing_columns(inspector)
    for entry in SEED:
        row = conn.execute(
            sa.select(profile.c.profile_id, profile.c.display_name, profile.c.is_default, profile.c.archived_at).where(
                profile.c.name == entry['name']
            )
        ).first()
        if row is None:
            continue
        profile_id, display_name, is_default, archived_at = row
        if is_default or archived_at is not None or display_name != entry['display_name']:
            continue
        version_ids = [
            row[0] for row in conn.execute(sa.select(version.c.version_id).where(version.c.profile_id == profile_id))
        ]
        # Only the profile this migration seeded: one version, carrying its note.
        seeded = conn.execute(
            sa.select(sa.func.count())
            .select_from(version)
            .where(version.c.profile_id == profile_id, version.c.note == SEED_NOTE)
        ).scalar()
        if len(version_ids) != 1 or not seeded:
            continue
        used = False
        for table, column in references:
            referring = sa.table(table, sa.column(column))
            count = conn.execute(
                sa.select(sa.func.count()).select_from(referring).where(referring.c[column].in_(version_ids))
            ).scalar()
            used = used or bool(count)
        if used:
            continue
        conn.execute(version.delete().where(version.c.profile_id == profile_id))
        conn.execute(profile.delete().where(profile.c.profile_id == profile_id))
    conn.execute(
        profile.update()
        .where(profile.c.kind == 'embedding', profile.c.archived_at.is_(None))
        .values(archived_at=int(time.time()))
    )
    op.drop_column('benchmark_profile_version', 'pooling')
    op.drop_column('benchmark_profile', 'kind')
