"""Keep provider emails before their owners sign up."""

import sqlalchemy as sa
from alembic import op

revision = "0010"
down_revision = "0009"


def upgrade() -> None:
    with op.batch_alter_table("identities") as batch:
        batch.alter_column("user_id", existing_type=sa.String(64), nullable=True)


def downgrade() -> None:
    op.execute("DELETE FROM identities WHERE user_id IS NULL")
    with op.batch_alter_table("identities") as batch:
        batch.alter_column("user_id", existing_type=sa.String(64), nullable=False)
