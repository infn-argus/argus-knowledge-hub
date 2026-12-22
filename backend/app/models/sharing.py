"""Assets shared inside a site (docs/sites.md, "Sharing assets"): what a workspace shares with others at its site, to
look at only. `asset_shares` holds what people said; `asset_share_reach` what follows from it, record by record, kept
by services/sharing.refresh and read by services/visibility."""
from datetime import datetime, timezone
from typing import Optional

from sqlalchemy import Boolean, CheckConstraint, DateTime, ForeignKey, Index, String, text
from sqlalchemy.orm import Mapped, mapped_column

from app.db import Base


class AssetShare(Base):
    __tablename__ = "asset_shares"
    __table_args__ = (Index("uq_asset_shares", "workspace_id", "record_uid", "everything_inside",
                            text("coalesce(to_workspace_id, '')"), unique=True),)

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    # The workspace that shares: only its own records are ever shared, also in a place that is another's.
    workspace_id: Mapped[str] = mapped_column(String, ForeignKey("workspaces.id", ondelete="CASCADE"), index=True)
    record_uid: Mapped[str] = mapped_column(String, ForeignKey("assets.uid", ondelete="CASCADE"), index=True)
    # The record alone, or it (when this workspace's) and everything of this workspace inside it, now and later.
    everything_inside: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
    # One workspace at the site; null: all of them, also those that join it later.
    to_workspace_id: Mapped[Optional[str]] = mapped_column(String, ForeignKey("workspaces.id", ondelete="CASCADE"),
                                                           nullable=True, index=True)
    created_by: Mapped[Optional[str]] = mapped_column(String, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc))


class AssetShareReach(Base):
    __tablename__ = "asset_share_reach"

    asset_uid: Mapped[str] = mapped_column(String, ForeignKey("assets.uid", ondelete="CASCADE"), primary_key=True)
    to_workspace_id: Mapped[str] = mapped_column(String, ForeignKey("workspaces.id", ondelete="CASCADE"),
                                                 primary_key=True, index=True)
    # The workspace that shared it: a record moved to another one is no longer shared by it.
    workspace_id: Mapped[str] = mapped_column(String, ForeignKey("workspaces.id", ondelete="CASCADE"), index=True)


class AssetPersonShare(Base):
    """What a workspace shares with a named person, by e-mail address, or with a group of people. A table of its own:
    in `asset_shares` a row that names no workspace means the whole site, which one of these must never be read as."""
    __tablename__ = "asset_person_shares"
    __table_args__ = (Index("uq_asset_person_shares", "workspace_id", "record_uid", "everything_inside",
                            text("coalesce(email, '')"), text("coalesce(group_uid, '')"), unique=True),
                      CheckConstraint("(email IS NULL) <> (group_uid IS NULL)", name="ck_asset_person_shares_one"))

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    workspace_id: Mapped[str] = mapped_column(String, ForeignKey("workspaces.id", ondelete="CASCADE"), index=True)
    record_uid: Mapped[str] = mapped_column(String, ForeignKey("assets.uid", ondelete="CASCADE"), index=True)
    everything_inside: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
    # One of the two. In lower case: whoever signs in with it, once their identity provider says it is verified.
    email: Mapped[Optional[str]] = mapped_column(String, nullable=True, index=True)
    # Whoever is in the group now.
    group_uid: Mapped[Optional[str]] = mapped_column(String, ForeignKey("groups.uid", ondelete="CASCADE"), nullable=True, index=True)
    created_by: Mapped[Optional[str]] = mapped_column(String, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc))
