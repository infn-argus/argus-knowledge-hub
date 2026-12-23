"""The ways to walk on a floor plan (docs/3d-architecture.md §6), as a person confirmed them."""
from typing import Optional

from sqlalchemy import DateTime, ForeignKey, Index, Integer, String, text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.db import Base
from app.models.mixins import WorkspaceScopedMixin, utcnow


class IndoorWays(Base, WorkspaceScopedMixin):
    """One row per save: the last is `confirmed`, those before it `superseded` (the history)."""
    __tablename__ = "indoor_ways"
    __table_args__ = (Index("uq_indoor_ways_confirmed", "plan_uid", unique=True, postgresql_where=text("state = 'confirmed'")),)

    uid: Mapped[str] = mapped_column(String, primary_key=True)
    plan_uid: Mapped[str] = mapped_column(String, ForeignKey("floor_plans.uid", ondelete="CASCADE"), index=True)
    # [{"id", "kind", "x", "y", "name", "asset_uid", "to": {"plan_uid", "node"}, "closed", "closed_until"}], in the plan's
    # own pixels like the points of its records, so they stay right when its scale is corrected.
    nodes: Mapped[list] = mapped_column(JSONB, default=list)
    # [{"a", "b", "kind", "step_free", "one_way", "width_m", "closed", "closed_until", "note"}]
    edges: Mapped[list] = mapped_column(JSONB, default=list)
    version: Mapped[int] = mapped_column(Integer, default=1)
    state: Mapped[str] = mapped_column(String, default="confirmed")
    confirmed_by: Mapped[Optional[str]] = mapped_column(String, nullable=True)
    created_at = mapped_column(DateTime(timezone=True), default=utcnow)
