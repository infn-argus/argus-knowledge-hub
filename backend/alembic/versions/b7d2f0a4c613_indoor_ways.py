"""The ways to walk on a floor plan (docs/3d-architecture.md, section 6)

Revision ID: b7d2f0a4c613
Revises: a1c4e7b9d250
"""
import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "b7d2f0a4c613"
down_revision = "a1c4e7b9d250"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "indoor_ways",
        sa.Column("uid", sa.String(), primary_key=True),
        sa.Column("workspace_id", sa.String(), sa.ForeignKey("workspaces.id", ondelete="CASCADE"), nullable=False),
        sa.Column("plan_uid", sa.String(), sa.ForeignKey("floor_plans.uid", ondelete="CASCADE"), nullable=False),
        sa.Column("nodes", JSONB(), nullable=False, server_default="[]"),
        sa.Column("edges", JSONB(), nullable=False, server_default="[]"),
        sa.Column("version", sa.Integer(), nullable=False, server_default="1"),
        sa.Column("state", sa.String(), nullable=False, server_default="confirmed"),
        sa.Column("confirmed_by", sa.String(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_indoor_ways_workspace_id", "indoor_ways", ["workspace_id"])
    op.create_index("ix_indoor_ways_plan_uid", "indoor_ways", ["plan_uid"])
    op.create_index("uq_indoor_ways_confirmed", "indoor_ways", ["plan_uid"], unique=True, postgresql_where=sa.text("state = 'confirmed'"))


def downgrade() -> None:
    op.drop_table("indoor_ways")
