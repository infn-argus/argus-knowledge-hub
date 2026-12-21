"""Geometry definitions (docs/3d-architecture.md §3): how a record, a product model or an asset type is drawn in 3D.

A definition is resolved for an entity in the order asset → product model (`instance of`) → asset type (up the type
tree) → built-in parametric template → generic box (services in app/scene/library.py). Only `confirmed` definitions
reach scenes; a new version supersedes the previous one, which stays as history, like a placement.
"""
from typing import Optional

from sqlalchemy import DateTime, Integer, String
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.db import Base
from app.models.mixins import WorkspaceScopedMixin, utcnow

SCOPES = ("asset", "product_model", "asset_type")
STATES = ("proposed", "confirmed", "superseded")


class GeometryDefinition(Base, WorkspaceScopedMixin):
    __tablename__ = "geometry_definitions"

    uid: Mapped[str] = mapped_column(String, primary_key=True)
    scope: Mapped[str] = mapped_column(String)                       # asset | product_model | asset_type
    target: Mapped[str] = mapped_column(String, index=True)          # an asset uid, or a type's name
    representation: Mapped[str] = mapped_column(String, default="schematic")
    version: Mapped[int] = mapped_column(Integer, default=1)
    state: Mapped[str] = mapped_column(String, default="proposed", index=True)
    # {"template": id, "params": {...}} (params may read the record: "=record.attributes.x") or {"parts": [...]}
    body: Mapped[dict] = mapped_column(JSONB)
    dims: Mapped[Optional[dict]] = mapped_column(JSONB, nullable=True)        # {w, h, d, tolerance_m}
    origin: Mapped[Optional[str]] = mapped_column(String, nullable=True)
    materials: Mapped[Optional[dict]] = mapped_column(JSONB, nullable=True)
    points: Mapped[Optional[list]] = mapped_column(JSONB, nullable=True)      # mount / connect / access points
    provenance: Mapped[Optional[dict]] = mapped_column(JSONB, nullable=True)
    created_by: Mapped[Optional[str]] = mapped_column(String, nullable=True)
    confirmed_by: Mapped[Optional[str]] = mapped_column(String, nullable=True)
    valid_from = mapped_column(DateTime(timezone=True), default=utcnow)
    valid_until = mapped_column(DateTime(timezone=True), nullable=True)
    created_at = mapped_column(DateTime(timezone=True), default=utcnow)
