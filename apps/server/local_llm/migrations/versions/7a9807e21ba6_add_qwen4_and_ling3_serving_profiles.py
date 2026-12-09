"""add the qwen4 and ling3 serving profiles

Seeds two serving profiles as version 1 each, for models downloaded on
2026-12-08 and load-checked that day with llama.cpp build 13085 on the
RTX 3060 Laptop (6 GB):

  qwen4  Qwen4 35B-A3B, unsloth's UD-Q4_K_XL (two split files, 33.75 GiB).
  ling3  Ling 3.0 Tiny, inclusionAI's own Q4_K_M (4.49 GiB), the second
         profile after qwen25c whose weights fit in VRAM outright.

The definitions are a frozen literal copy, like 5a1f0c3e9b27's seed: a
migration must produce the same rows forever. A profile of the same name that
already exists (one created from the Serve page, say) is left as it is and
gets no second version from here, and a re-run inserts nothing.

No config_id changes: the profiles add rows, not launch flags, so there is no
benchmark_schema_note. downgrade() removes each profile only while it is as
this migration left it: one version, not the default, not archived, its
display name unchanged, and no row anywhere referencing its version. Once a
run has served it, or the owner has changed it, it stays.

Revision ID: 7a9807e21ba6
Revises: c17c2aeb2577
Create Date: 2026-12-08
"""

import time

import sqlalchemy as sa
from alembic import op

revision: str = '7a9807e21ba6'
down_revision: str | None = 'c17c2aeb2577'
branch_labels = None
depends_on = None


SEED_NOTE = 'Seeded by migration 7a9807e21ba6 on 2026-12-08, load-checked with llama.cpp build 13085.'

#: Frozen copy.
SEED = [
    {
        'name': 'qwen4',
        'display_name': 'Qwen4 35B-A3B (MoE)',
        'definition': {
            'arch': 'moe',
            'alias': 'qwen4-35b-a3b',
            'model_path': '{LLAMA_MODELS}/qwen4-35b-a3b/UD-Q4_K_XL/Qwen4-35B-A3B-UD-Q4_K_XL-00001-of-00002.gguf',
            'hf_repo': 'unsloth/Qwen4-35B-A3B-GGUF',
            'hf_pattern': '*UD-Q4_K_XL*',
            'ctx': 65536,
            'threads': 6,
            'ngl': 99,
            'moe': 40,
            'override_tensors': None,
            'parallel': 1,
            'cache_k': 'q8_0',
            'cache_v': 'q8_0',
            'batch': 512,
            'ubatch': 512,
            'spec': [],
            'samplers': [],
            'extra': [],
            'reasoning_effort_default': None,
            'notes': (
                'Sparse MoE, ~3B active of 35B (256 experts, 8 per token), and a thinking '
                'model. The weights are two split files; llama-server is pointed at the '
                'first and finds the second beside it.\n\n'
                'All layers are offloaded (-ngl 99) and the experts of all 40 main layers '
                'stay in system RAM (--n-cpu-moe 40). That is the safe starting point, not '
                'a tuned one: it loaded at this context on 2026-12-08 with 3,883 of 6,144 '
                'MiB of VRAM in use, so a lower --n-cpu-moe probably fits. The Pre-screen '
                'page is how to find it.\n\n'
                'Hybrid attention like qwen38: full attention on every fourth layer, linear '
                'attention with a fixed-size state on the rest, and 2 KV heads of 256. The '
                'q8_0 KV cache costs ~12 KiB/token, ~0.75 GiB at 65536. The model supports '
                '1,048,576, so the context can go well past this before the cache matters.\n\n'
                'No speculative decoding yet. The GGUF carries an MTP head (block 40, '
                'blk.40.nextn.*), which llama-server ignores unless asked to draft from it, '
                'and nothing here has tried --spec-type draft-mtp on it. No samplers or '
                "reasoning effort are set, so the GGUF's own chat template and "
                "llama-server's defaults apply."
            ),
        },
    },
    {
        'name': 'ling3',
        'display_name': 'Ling 3.0 Tiny (MoE, fits VRAM)',
        'definition': {
            'arch': 'moe',
            'alias': 'ling-3.0-tiny',
            'model_path': '{LLAMA_MODELS}/ling3-tiny/Ling-3.0-tiny-Q4_K_M.gguf',
            'hf_repo': 'inclusionAI/Ling-3.0-tiny-GGUF',
            'hf_pattern': '*Q4_K_M*',
            'ctx': 131072,
            'threads': 6,
            'ngl': 99,
            'moe': None,
            'override_tensors': None,
            'parallel': 1,
            'cache_k': 'q8_0',
            'cache_v': 'q8_0',
            'batch': 512,
            'ubatch': 512,
            'spec': [],
            'samplers': [],
            'extra': [],
            'reasoning_effort_default': None,
            'notes': (
                'Sparse MoE (128 experts, 8 per token) and a thinking model. At 4.49 '
                'GiB it is small enough that -ngl 99 puts every '
                'layer, experts included, on the GPU, so there is no --n-cpu-moe and '
                'nothing is read from system RAM.\n\n'
                "The context is the model's full 131072. Only 6 of its 24 layers have "
                'attention with a KV cache, and that cache is compressed (multi-head latent '
                'attention), so the whole window costs well under a GiB: on 2026-12-08 it '
                'loaded with 5,467 of 6,144 MiB of VRAM in use, above the 300 MiB headroom '
                'warning.\n\n'
                'Threads only assemble batches here; no layer runs on the CPU. No samplers '
                "or reasoning effort are set, so the GGUF's own chat template and "
                "llama-server's defaults apply."
            ),
        },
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
        sa.column('notes', sa.Text),
    )


def upgrade():
    conn = op.get_bind()
    if 'benchmark_profile' not in sa.inspect(conn).get_table_names():
        return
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
