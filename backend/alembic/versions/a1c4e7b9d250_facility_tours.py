"""Facility tours (docs/3d-architecture.md, section 16)

Revision ID: a1c4e7b9d250
Revises: 9f3a5d7b1c46
"""
import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "a1c4e7b9d250"
down_revision = "9f3a5d7b1c46"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "facility_tours",
        sa.Column("uid", sa.String(), primary_key=True),
        sa.Column("workspace_id", sa.String(), sa.ForeignKey("workspaces.id", ondelete="CASCADE"), nullable=False),
        sa.Column("name", sa.String(), nullable=False),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("published", sa.Boolean(), nullable=False, server_default="false"),
        sa.Column("stops", JSONB(), nullable=False, server_default="[]"),
        sa.Column("version", sa.Integer(), nullable=False, server_default="1"),
        sa.Column("created_by", sa.String(), nullable=True),
        sa.Column("updated_by", sa.String(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_facility_tours_workspace_id", "facility_tours", ["workspace_id"])


def downgrade() -> None:
    op.drop_table("facility_tours")
