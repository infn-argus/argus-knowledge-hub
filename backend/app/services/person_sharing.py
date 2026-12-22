"""Sharing assets with named people and groups (docs/sites.md, "Sharing with people"): somebody with no role in the workspace, or
in any, looks at the records shared with them.

Visibility everywhere else is decided by workspace, and stays so: these shares open nothing there. What a person was
given is read through its own few calls (routers/sharing, `/v1/shared-with-me`), which know only what is here. So
nothing shared with a person appears in a list, a search, the map or an answer of a workspace.

A share names an e-mail address. It counts for whoever signs in with it, once the identity provider says the address
is verified (as for groups by e-mail domain), also when they had never signed in when it was made. Or it names a group, and counts for whoever is in it now, as a
role given to the group does; a group of another site never counts."""
from __future__ import annotations

import re
from typing import Optional

from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.models.asset import Asset
from app.models.group import Group, GroupMember
from app.models.sharing import AssetPersonShare
from app.models.user import User
from app.services import domain_groups, sharing
from app.services.visibility import NONE, redacted_attributes, restricted_class

EMAIL = re.compile(r"^[^@\s,;<>]+@[^@\s,;<>]+\.[^@\s,;<>]+$")


def addresses(raw: list[str]) -> list[str]:
    out = []
    for r in raw:
        e = (r or "").strip().lower()
        if not EMAIL.match(e):
            raise sharing.SharingProblem(f"“{r}” is not an e-mail address")
        if e not in out:
            out.append(e)
    return out


def group_usable(group: Optional[Group], site: Optional[str]) -> bool:
    """Whether a workspace at this site may share with the group: an active one, of the installation or of the site."""
    return group is not None and bool(group.active) and group.home_site_id in (None, site)


def share(db: Session, workspace_id: str, records: list[Asset], *, emails: list[str], group_uids: list[str],
          everything_inside: bool, actor: Optional[str]) -> tuple[list[AssetPersonShare], int]:
    """Share these records (or what is inside them) with these people and groups. What is already shared so is left as
    it is. Returns the new shares, and how many were there."""
    site = sharing.site_and_audience(db, workspace_id)[0]
    if site is None:
        raise sharing.SharingProblem("this workspace is at no site: assets are shared from a workspace of a site")
    group_uids = list(dict.fromkeys(group_uids))
    to = [(e, None) for e in addresses(emails)] + [(None, g) for g in group_uids]
    if not to:
        raise sharing.SharingProblem("say who to share with")
    for uid in group_uids:
        if not group_usable(db.get(Group, uid), site):
            raise sharing.SharingProblem("that group is not one to share with here: it is another site's, or no longer active")
    made, there = [], 0
    for a in records:
        if not everything_inside and a.workspace_id != workspace_id:
            raise sharing.SharingProblem(f"{a.name} belongs to another workspace: only its own can share it")
        for email, group_uid in to:
            same = select(AssetPersonShare.id).where(
                AssetPersonShare.workspace_id == workspace_id, AssetPersonShare.record_uid == a.uid,
                AssetPersonShare.everything_inside.is_(everything_inside),
                AssetPersonShare.email == email if email else AssetPersonShare.group_uid == group_uid)
            if db.scalar(same) is not None:
                there += 1
                continue
            s = AssetPersonShare(workspace_id=workspace_id, record_uid=a.uid, everything_inside=everything_inside,
                                 email=email, group_uid=group_uid, created_by=actor)
            db.add(s)
            db.flush()
            made.append(s)
    return made, there


def covered(db: Session, s: AssetPersonShare) -> set[str]:
    """The records a share opens now: this workspace's own, while it is at a site (the group's, if it has one)."""
    site = sharing.site_and_audience(db, s.workspace_id)[0]
    if site is None or (s.group_uid and not group_usable(db.get(Group, s.group_uid), site)):
        return set()
    uids = {s.record_uid} | (sharing.inside(db, s.record_uid) if s.everything_inside else set())
    return sharing._own(db, uids, s.workspace_id)


def shares_on(db: Session, workspace_id: str, asset: Asset) -> list[tuple[AssetPersonShare, bool]]:
    """This workspace's shares with people that cover a record: (share, whether it is said on the record itself)."""
    out = []
    for s in db.scalars(select(AssetPersonShare).where(AssetPersonShare.workspace_id == workspace_id)
                        .order_by(AssetPersonShare.id)):
        if s.record_uid == asset.uid:
            out.append((s, True))
        elif s.everything_inside and asset.workspace_id == workspace_id and asset.uid in sharing.inside(db, s.record_uid):
            out.append((s, False))
    return out


def said_to(db: Session, s: AssetPersonShare) -> str:
    """The name it is recorded under: the address, or the group's name."""
    group = db.get(Group, s.group_uid) if s.group_uid else None
    return s.email or (f"the group {group.name}" if group else s.group_uid)


def reaches(db: Session, s: AssetPersonShare) -> int:
    """How many people it opens something for now: those who sign in with the address, verified, or the group's."""
    if s.group_uid:
        return db.scalar(select(func.count()).select_from(GroupMember).join(User, User.id == GroupMember.user_id).where(
            GroupMember.group_uid == s.group_uid, User.active.is_(True), User.removed_at.is_(None))) or 0
    return sum(domain_groups.counts(u) for u in db.scalars(select(User).where(func.lower(User.email) == s.email)))


def with_me(db: Session, user: User) -> dict[str, AssetPersonShare]:
    """What is shared with this person, by address or through a group: record -> the first share that opens it. Never
    a restricted record."""
    from app.services.permissions import user_group_uids
    if not user.active or user.removed_at is not None:
        return {}
    mine = [AssetPersonShare.group_uid.in_(user_group_uids(db, user.id))]
    if domain_groups.counts(user) and user.email:
        mine.append(AssetPersonShare.email == user.email.strip().lower())
    found: dict[str, AssetPersonShare] = {}
    for s in db.scalars(select(AssetPersonShare).where(or_(*mine)).order_by(AssetPersonShare.id)):
        for uid in covered(db, s):
            found.setdefault(uid, s)
    if not found:
        return {}
    rows = db.scalars(select(Asset).where(Asset.uid.in_(found), Asset.deleted_at.is_(None)))
    return {a.uid: found[a.uid] for a in rows if restricted_class(a) is None}


def fields(db: Session, asset: Asset, mine: dict) -> list[dict]:
    """The record's filled fields, by the names its type gives them. A field of a restricted class is left out, and a
    reference to a record, a person or a group is named only when that record is shared with them too."""
    from app.models.schema import Schema
    defs: dict[str, dict] = {}
    seen: set[str] = set()
    schema = db.get(Schema, asset.schema_uid) if asset.schema_uid else None
    while schema is not None and schema.uid not in seen:
        seen.add(schema.uid)
        for d in schema.attributes or []:
            key = d.get("key") or d.get("name")
            if key:
                defs.setdefault(key, d)
        schema = db.get(Schema, schema.parent_schema_uid) if schema.parent_schema_uid else None
    out = []
    for key, value in redacted_attributes(db, asset, NONE).items():
        d = defs.get(key)
        # Not a field of its type: nothing says what it is, so it is not shown to somebody outside.
        if d is None or value in (None, "", []):
            continue
        kind, records = d.get("type"), []
        if kind in ("user", "group"):
            continue
        if kind == "reference":
            uids = [v for v in (value if isinstance(value, list) else [value]) if isinstance(v, str) and v in mine]
            records = [{"uid": a.uid, "name": a.name} for a in (db.get(Asset, u) for u in uids) if a is not None]
            if not records:
                continue
            value = None
        out.append({"key": key, "name": d.get("name") or key, "type": kind, "unit": d.get("unit"), "value": value,
                    "records": records})
    return out
