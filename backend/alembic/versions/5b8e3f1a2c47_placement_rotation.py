"""A record placed on a plan faces a way: rotation_deg, degrees clockwise from the plan's up

A desk's front, a rack's door: the 3D view turns what it draws, and the plan its marker. None (every placement made
before): as drawn, facing up.

Revision ID: 5b8e3f1a2c47
Revises: 4a7d2c9e1b35
"""
import sqlalchemy as sa
from alembic import op

revision = "5b8e3f1a2c47"
down_revision = "4a7d2c9e1b35"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("indoor_placements", sa.Column("rotation_deg", sa.Float(), nullable=True))


def downgrade() -> None:
    op.drop_column("indoor_placements", "rotation_deg")
