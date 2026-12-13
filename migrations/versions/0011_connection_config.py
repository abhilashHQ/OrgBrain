"""Store connector settings separately from credentials."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "0011"
down_revision = "0010"


def upgrade() -> None:
    config_type = sa.JSON().with_variant(JSONB(), "postgresql")
    op.add_column("connections", sa.Column("config", config_type, server_default=sa.text("'{}'"), nullable=False))


def downgrade() -> None:
    op.drop_column("connections", "config")
