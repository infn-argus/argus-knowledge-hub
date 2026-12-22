"""Sharing assets inside a site (docs/sites.md, "Sharing assets"): a workspace lets others at its site look at its
records. To look at only: editing stays with the workspace that owns them.

* A share names a record, or everything inside one (a room, a building, a rack), and one workspace or the whole site.
  Only records of the workspace that shares are shared: in a laboratory's room, a facility shares its own equipment.
* `asset_share_reach` is what follows, record by record. `refresh` derives it again before every commit that changed
  something it rests on: a share, where a record is, which workspace owns it, which site a workspace is at.
* A restricted record is never shared, whatever the shares say (services/visibility reads it so).
"""
from __future__ import annotations

from typing import Iterable, Optional

from sqlalchemy import delete, event, select
from sqlalchemy.orm import Session

from app.models.asset import Asset
from app.models.indoor import IndoorPlacement
from app.models.rack import RackMounting
from app.models.sharing import AssetShare, AssetShareReach
from app.models.workspace import Workspace


class SharingProblem(ValueError):
    pass


def site_and_audience(db: Session, workspace_id: str) -> tuple[Optional[str], list[str]]:
    """The site a workspace is at (itself, if it is one) and the other workspaces there."""
    from app.services import sites
    ws = db.get(Workspace, workspace_id)
    if ws is None:
        return None, []
    site = ws.id if ws.role == sites.ROLE else ws.site_id
    if not site:
        return None, []
    return site, [w for w in [site, *sites.facilities(db, site)] if w != workspace_id]


def inside(db: Session, uid: str, depth: int = 12) -> set[str]:
    """Every record inside this one, however deep: placed in it or in its rooms, mounted in the racks there."""
    found: set[str] = set()
    frontier = {uid}
    for _ in range(depth):
        rows = set(db.scalars(select(IndoorPlacement.asset_uid).where(
            IndoorPlacement.place_uid.in_(frontier), IndoorPlacement.state == "confirmed")))
        rows |= set(db.scalars(select(RackMounting.asset_uid).where(
            RackMounting.rack_uid.in_(frontier), RackMounting.state == "confirmed", RackMounting.asset_uid.is_not(None))))
        frontier = rows - found - {uid}
        if not frontier:
            break
        found |= frontier
    return found


def _own(db: Session, uids: Iterable[str], workspace_id: str) -> set[str]:
    uids = list(uids)
    return set(db.scalars(select(Asset.uid).where(Asset.uid.in_(uids), Asset.workspace_id == workspace_id))) if uids else set()


def reach_of(db: Session, share: AssetShare, audience: list[str]) -> tuple[set[str], list[str]]:
    """The records a share covers, and the workspaces it lets see them (none once either has left the site)."""
    to = audience if share.to_workspace_id is None else [w for w in audience if w == share.to_workspace_id]
    if not to:
        return set(), []
    uids = {share.record_uid} | (inside(db, share.record_uid) if share.everything_inside else set())
    return _own(db, uids, share.workspace_id), to


def refresh(db: Session) -> None:
    """Derive what is shared again, and write what differs."""
    db.flush()
    shares = list(db.scalars(select(AssetShare)))
    have = {(r.asset_uid, r.to_workspace_id): r for r in db.scalars(select(AssetShareReach))}
    if not shares and not have:
        return
    audiences: dict[str, list[str]] = {}
    want: dict[tuple[str, str], str] = {}
    for s in shares:
        if s.workspace_id not in audiences:
            audiences[s.workspace_id] = site_and_audience(db, s.workspace_id)[1]
        uids, to = reach_of(db, s, audiences[s.workspace_id])
        want.update({(u, w): s.workspace_id for u in uids for w in to})
    for key, row in have.items():
        if want.get(key) != row.workspace_id:
            db.execute(delete(AssetShareReach).where(AssetShareReach.asset_uid == key[0],
                                                     AssetShareReach.to_workspace_id == key[1])
                       .execution_options(synchronize_session="fetch"))
    db.add_all([AssetShareReach(asset_uid=u, to_workspace_id=w, workspace_id=owner)
                for (u, w), owner in want.items() if (u, w) not in have or have[(u, w)].workspace_id != owner])
    db.flush()


def share(db: Session, workspace_id: str, records: list[Asset], *, to: Optional[list[str]], everything_inside: bool,
          actor: Optional[str]) -> list[AssetShare]:
    """Share these records (or what is inside them) with workspaces at the site; `to` None is all of them. What is
    already shared so is left as it is. Returns the new shares."""
    site, audience = site_and_audience(db, workspace_id)
    if site is None:
        raise SharingProblem("this workspace is at no site: assets are shared between the workspaces of one site")
    if to is not None and not to:
        raise SharingProblem("say who to share with")
    away = sorted(set(to or []) - set(audience))
    if away:
        raise SharingProblem(f"not at this site: {', '.join(away)}")
    made = []
    for a in records:
        if not everything_inside and a.workspace_id != workspace_id:
            raise SharingProblem(f"{a.name} belongs to another workspace: only its own can share it")
        for target in ([None] if to is None else sorted(set(to))):
            same = select(AssetShare.id).where(
                AssetShare.workspace_id == workspace_id, AssetShare.record_uid == a.uid,
                AssetShare.everything_inside.is_(everything_inside),
                AssetShare.to_workspace_id.is_(None) if target is None else AssetShare.to_workspace_id == target)
            if db.scalar(same) is None:
                s = AssetShare(workspace_id=workspace_id, record_uid=a.uid, everything_inside=everything_inside,
                               to_workspace_id=target, created_by=actor)
                db.add(s)
                db.flush()
                made.append(s)
    return made


def shares_on(db: Session, workspace_id: str, asset: Asset) -> list[tuple[AssetShare, bool]]:
    """This workspace's shares that let others see a record: (share, whether it is said on the record itself). On a
    place, those of what is inside it are said on it."""
    out = []
    for s in db.scalars(select(AssetShare).where(AssetShare.workspace_id == workspace_id).order_by(AssetShare.id)):
        if s.record_uid == asset.uid:
            out.append((s, True))
        elif s.everything_inside and asset.workspace_id == workspace_id and asset.uid in inside(db, s.record_uid):
            out.append((s, False))
    return out


def used_by(db: Session, share_row: AssetShare) -> list[dict]:
    """The records of the workspaces that would stop seeing something, which are related to it: before unsharing."""
    from app.models.asset import Relation
    _, audience = site_and_audience(db, share_row.workspace_id)
    uids, to = reach_of(db, share_row, audience)
    if not uids:
        return []
    others = db.scalars(select(AssetShare).where(AssetShare.workspace_id == share_row.workspace_id,
                                                 AssetShare.id != share_row.id))
    still = {(u, w) for s in others for us, ws in [reach_of(db, s, audience)] for u in us for w in ws}
    rows = db.execute(select(Asset, Relation.to_asset_uid).join(Relation, Relation.from_asset_uid == Asset.uid).where(
        Relation.to_asset_uid.in_(uids), Asset.workspace_id.in_(to), Asset.deleted_at.is_(None)).order_by(Asset.key))
    seen: dict[str, dict] = {}
    for a, target in rows:
        if (target, a.workspace_id) not in still:
            seen.setdefault(a.uid, {"uid": a.uid, "key": a.key, "name": a.name, "workspace_id": a.workspace_id})
    return list(seen.values())


# --------------------------------------------------------------------------- keeping it right

_STALE = "asset_sharing_stale"


def _on_flush(session, flush_context, instances) -> None:
    """Something sharing rests on changes: derive it again before the commit."""
    from sqlalchemy import inspect as sa_inspect
    if session.info.get(_STALE):
        return
    for o in [*session.new, *session.dirty, *session.deleted]:
        if isinstance(o, (AssetShare, IndoorPlacement, RackMounting)):
            session.info[_STALE] = True
            return
        if isinstance(o, (Asset, Workspace)) and o not in session.new:
            st = sa_inspect(o)
            for name in (("workspace_id",) if isinstance(o, Asset) else ("site_id", "role")):
                if st.attrs[name].history.has_changes():
                    session.info[_STALE] = True
                    return


def _before_commit(session) -> None:
    session.flush()
    if session.info.pop(_STALE, False):
        refresh(session)
        session.info.pop(_STALE, None)


def _after_rollback(session) -> None:
    session.info.pop(_STALE, None)


def install_guard() -> None:
    if not event.contains(Session, "before_flush", _on_flush):
        event.listen(Session, "before_flush", _on_flush)
        event.listen(Session, "before_commit", _before_commit)
        event.listen(Session, "after_rollback", _after_rollback)


install_guard()
