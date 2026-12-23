"""Facility tours (docs/3d-architecture.md §16): ordered stops through the 3D scenes of one or more plans."""
from typing import Optional

from sqlalchemy import DateTime, Integer, String, Text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.db import Base
from app.models.mixins import WorkspaceScopedMixin, utcnow


class FacilityTour(Base, WorkspaceScopedMixin):
    __tablename__ = "facility_tours"

    uid: Mapped[str] = mapped_column(String, primary_key=True)
    name: Mapped[str] = mapped_column(String)
    description: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    # A draft is seen by those who may change it; a published one by whoever reads the workspace.
    published: Mapped[bool] = mapped_column(default=False)
    # [{"id", "title", "text", "plan_uid", "record_uid", "mode", "camera": {"t", "target"}, "dwell_s"}], metres in the
    # frame of the stop's plan (`plan:<uid>`, the scene contract's).
    stops: Mapped[list] = mapped_column(JSONB, default=list)
    version: Mapped[int] = mapped_column(Integer, default=1)
    created_by: Mapped[Optional[str]] = mapped_column(String, nullable=True)
    updated_by: Mapped[Optional[str]] = mapped_column(String, nullable=True)
    created_at = mapped_column(DateTime(timezone=True), default=utcnow)
    updated_at = mapped_column(DateTime(timezone=True), default=utcnow, onupdate=utcnow)
