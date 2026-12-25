"""The interface language a person chose (docs/languages.md)

Revision ID: c4e8a1d7f302
Revises: b7d2f0a4c613
"""
import sqlalchemy as sa
from alembic import op

revision = "c4e8a1d7f302"
down_revision = "b7d2f0a4c613"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("users", sa.Column("language", sa.String(), nullable=True))


def downgrade() -> None:
    op.drop_column("users", "language")
