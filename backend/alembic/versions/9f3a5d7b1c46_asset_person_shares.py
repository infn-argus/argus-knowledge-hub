"""Assets shared with named people and groups (docs/sites.md, "Sharing with people")

Revision ID: 9f3a5d7b1c46
Revises: 8e2f4c6a0b35
"""
import sqlalchemy as sa
from alembic import op

revision = "9f3a5d7b1c46"
down_revision = "8e2f4c6a0b35"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "asset_person_shares",
        sa.Column("id", sa.Integer(), primary_key=True, autoincrement=True),
        sa.Column("workspace_id", sa.String(), sa.ForeignKey("workspaces.id", ondelete="CASCADE"), nullable=False),
        sa.Column("record_uid", sa.String(), sa.ForeignKey("assets.uid", ondelete="CASCADE"), nullable=False),
        sa.Column("everything_inside", sa.Boolean(), nullable=False, server_default="false"),
        sa.Column("email", sa.String(), nullable=True),
        sa.Column("group_uid", sa.String(), sa.ForeignKey("groups.uid", ondelete="CASCADE"), nullable=True),
        sa.Column("created_by", sa.String(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint("(email IS NULL) <> (group_uid IS NULL)", name="ck_asset_person_shares_one"),
    )
    for col in ("workspace_id", "record_uid", "email", "group_uid"):
        op.create_index(f"ix_asset_person_shares_{col}", "asset_person_shares", [col])
    op.create_index("uq_asset_person_shares", "asset_person_shares",
                    ["workspace_id", "record_uid", "everything_inside", sa.text("coalesce(email, '')"),
                     sa.text("coalesce(group_uid, '')")], unique=True)


def downgrade() -> None:
    op.drop_table("asset_person_shares")
