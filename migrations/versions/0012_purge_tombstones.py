"""Queue a delete for every tombstone written before the worker purged them, so their text is dropped too.

The worker's delete is idempotent: it removes any vectors that are still indexed, then deletes the row.
"""

from alembic import op

revision = "0012"
down_revision = "0011"


def upgrade() -> None:
    op.execute("INSERT INTO outbox (kind, doc_id) SELECT 'delete', id FROM documents WHERE deleted_at IS NOT NULL")


def downgrade() -> None:
    pass
