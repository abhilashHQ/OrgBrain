"""sync connections, lanes and raw documents

Revision ID: 0006
Revises: 0005
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision = "0006"
down_revision = "0005"
branch_labels = None
depends_on = None

NOW = sa.func.now()
TIMESTAMP = sa.DateTime(timezone=True)


def upgrade() -> None:
    op.create_table(
        "connections",
        sa.Column("id", sa.String(32), primary_key=True),
        sa.Column("workspace_id", sa.String(64), sa.ForeignKey("workspaces.id"), nullable=False),
        sa.Column("kind", sa.String(32), nullable=False),
        sa.Column("scope", sa.String(16), nullable=False),
        sa.Column("owner_user_id", sa.String(64), sa.ForeignKey("users.id")),
        sa.Column("account_label", sa.Text, nullable=False),
        sa.Column("creds_ciphertext", sa.LargeBinary, nullable=False),
        sa.Column("status", sa.String(16), server_default="active", nullable=False),
        sa.Column("last_error", sa.Text),
        sa.Column("created_by", sa.String(64), sa.ForeignKey("users.id")),
        sa.Column("created_at", TIMESTAMP, server_default=NOW, nullable=False),
        sa.CheckConstraint("scope IN ('workspace', 'personal')"),
        sa.CheckConstraint("(scope = 'personal') = (owner_user_id IS NOT NULL)"),
        sa.CheckConstraint("status IN ('active', 'needs_auth', 'paused', 'error')"),
    )
    op.create_index("ix_connections_workspace_id", "connections", ["workspace_id"])
    op.create_table(
        "sync_state",
        sa.Column("connection_id", sa.String(32), sa.ForeignKey("connections.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("lane", sa.String(16), primary_key=True),
        sa.Column("cursor", sa.JSON().with_variant(postgresql.JSONB(), "postgresql"),
                  server_default=sa.text("'{}'"), nullable=False),
        sa.Column("next_run_at", TIMESTAMP),
        sa.Column("lease_owner", sa.String(32)),
        sa.Column("lease_expires_at", TIMESTAMP),
        sa.Column("last_ok_at", TIMESTAMP),
        sa.Column("docs_seen", sa.BigInteger, server_default="0", nullable=False),
        sa.CheckConstraint("lane IN ('backfill', 'incremental')"),
    )
    op.create_index("ix_sync_state_next_run_at", "sync_state", ["next_run_at"])
    op.create_table(
        "documents",
        sa.Column("id", sa.String(512), primary_key=True),
        sa.Column("workspace_id", sa.String(64), sa.ForeignKey("workspaces.id"), nullable=False),
        sa.Column("connection_id", sa.String(32), sa.ForeignKey("connections.id", ondelete="SET NULL")),
        sa.Column("source", sa.String(32), nullable=False),
        sa.Column("external_id", sa.Text, nullable=False),
        sa.Column("title", sa.Text, nullable=False),
        sa.Column("body", sa.Text, nullable=False),
        sa.Column("url", sa.Text),
        sa.Column("author", sa.Text),
        sa.Column("updated_at", TIMESTAMP, server_default=NOW, nullable=False),
        sa.Column("content_hash", sa.String(64), nullable=False),
        sa.Column("visibility", sa.String(16), nullable=False),
        sa.Column("principals", sa.JSON().with_variant(postgresql.ARRAY(sa.Text), "postgresql"), nullable=False),
        sa.Column("deleted_at", TIMESTAMP),
        sa.Column("indexed_hash", sa.String(64)),
        sa.UniqueConstraint("connection_id", "external_id"),
        sa.CheckConstraint("visibility IN ('workspace', 'owner', 'acl')"),
    )
    op.create_index("ix_documents_workspace_id", "documents", ["workspace_id"])
    op.create_index("ix_documents_connection_deleted", "documents", ["connection_id", "deleted_at"])
    op.create_table(
        "sync_errors",
        sa.Column("connection_id", sa.String(32), sa.ForeignKey("connections.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("external_id", sa.Text, primary_key=True),
        sa.Column("message", sa.Text, nullable=False),
        sa.Column("updated_at", TIMESTAMP, server_default=NOW, nullable=False),
    )


def downgrade() -> None:
    for table in ("sync_errors", "documents", "sync_state", "connections"):
        op.drop_table(table)
