"""Assets shared with other workspaces of the same site (docs/sites.md, "Sharing assets")

Revision ID: 8e2f4c6a0b35
Revises: 7d1e3b5f9a24
"""
import sqlalchemy as sa
from alembic import op

revision = "8e2f4c6a0b35"
down_revision = "7d1e3b5f9a24"
branch_labels = None
depends_on = None


def upgrade() -> None:
    def ref(name, target, **kw):
        return sa.Column(name, sa.String(), sa.ForeignKey(target, ondelete="CASCADE"), **kw)

    op.create_table(
        "asset_shares",
        sa.Column("id", sa.Integer(), primary_key=True, autoincrement=True),
        ref("workspace_id", "workspaces.id", nullable=False),
        ref("record_uid", "assets.uid", nullable=False),
        sa.Column("everything_inside", sa.Boolean(), nullable=False, server_default="false"),
        ref("to_workspace_id", "workspaces.id", nullable=True),
        sa.Column("created_by", sa.String(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    )
    for col in ("workspace_id", "record_uid", "to_workspace_id"):
        op.create_index(f"ix_asset_shares_{col}", "asset_shares", [col])
    op.create_index("uq_asset_shares", "asset_shares", ["workspace_id", "record_uid", "everything_inside",
                                                        sa.text("coalesce(to_workspace_id, '')")], unique=True)
    op.create_table(
        "asset_share_reach",
        ref("asset_uid", "assets.uid", primary_key=True),
        ref("to_workspace_id", "workspaces.id", primary_key=True),
        ref("workspace_id", "workspaces.id", nullable=False),
    )
    for col in ("workspace_id", "to_workspace_id"):
        op.create_index(f"ix_asset_share_reach_{col}", "asset_share_reach", [col])


def downgrade() -> None:
    op.drop_table("asset_share_reach")
    op.drop_table("asset_shares")
