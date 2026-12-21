"""Ask evaluation: further model servers, and vision models (docs/ask-eval.md)

Revision ID: 7d1e3b5f9a24
Revises: 6c9f2a4b8d13
"""
import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "7d1e3b5f9a24"
down_revision = "6c9f2a4b8d13"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("ask_eval_settings", sa.Column("vision_models", postgresql.JSONB(), nullable=False,
                                                 server_default=sa.text("'[]'::jsonb")))
    op.add_column("ask_eval_settings", sa.Column("endpoints", postgresql.JSONB(), nullable=False,
                                                 server_default=sa.text("'[]'::jsonb")))


def downgrade() -> None:
    op.drop_column("ask_eval_settings", "endpoints")
    op.drop_column("ask_eval_settings", "vision_models")
