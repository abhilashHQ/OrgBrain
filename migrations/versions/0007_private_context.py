"""Preserve owner-only access on memories derived from restricted search results."""

import sqlalchemy as sa
from alembic import op

revision = "0007"
down_revision = "0006"
branch_labels = None
depends_on = None


def upgrade() -> None:
    for table in ("conversations", "memories"):
        op.add_column(table, sa.Column("private_context", sa.Boolean(), nullable=False, server_default=sa.false()))


def downgrade() -> None:
    for table in ("conversations", "memories"):
        op.drop_column(table, "private_context")
