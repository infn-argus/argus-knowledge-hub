"""Geometry definitions: how a record, a product model or an asset type is drawn in 3D (docs/3d-architecture.md §3)

Revision ID: 6c9f2a4b8d13
Revises: 5b8e3f1a2c47
"""
import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "6c9f2a4b8d13"
down_revision = "5b8e3f1a2c47"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "geometry_definitions",
        sa.Column("uid", sa.String(), primary_key=True),
        sa.Column("workspace_id", sa.String(), sa.ForeignKey("workspaces.id", ondelete="CASCADE"), nullable=False),
        sa.Column("scope", sa.String(), nullable=False),
        sa.Column("target", sa.String(), nullable=False),
        sa.Column("representation", sa.String(), nullable=False, server_default="schematic"),
        sa.Column("version", sa.Integer(), nullable=False, server_default="1"),
        sa.Column("state", sa.String(), nullable=False, server_default="proposed"),
        sa.Column("body", postgresql.JSONB(), nullable=False),
        sa.Column("dims", postgresql.JSONB(), nullable=True),
        sa.Column("origin", sa.String(), nullable=True),
        sa.Column("materials", postgresql.JSONB(), nullable=True),
        sa.Column("points", postgresql.JSONB(), nullable=True),
        sa.Column("provenance", postgresql.JSONB(), nullable=True),
        sa.Column("created_by", sa.String(), nullable=True),
        sa.Column("confirmed_by", sa.String(), nullable=True),
        sa.Column("valid_from", sa.DateTime(timezone=True)),
        sa.Column("valid_until", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True)),
        sa.CheckConstraint("scope in ('asset', 'product_model', 'asset_type')", name="ck_geometry_scope"),
        sa.CheckConstraint("state in ('proposed', 'confirmed', 'superseded')", name="ck_geometry_state"),
    )
    for col in ("workspace_id", "target", "state"):
        op.create_index(f"ix_geometry_definitions_{col}", "geometry_definitions", [col])
    # One confirmed definition per workspace, scope, target and representation (a type's name is per workspace).
    op.create_index("uq_geometry_confirmed", "geometry_definitions", ["workspace_id", "scope", "target", "representation"],
                    unique=True, postgresql_where=sa.text("state = 'confirmed'"))


def downgrade() -> None:
    op.drop_table("geometry_definitions")
