"""Assets shared with other workspaces of the same site, to look at (docs/sites.md, "Sharing assets").

- `GET /v1/assets/{uid}/shares` — who else sees a record and why, and who it can be shared with.
- `POST /v1/asset-shares` — share records, or everything inside them, with some workspaces or the whole site.
- `DELETE /v1/asset-shares/{id}` — stop; without `confirm`, a preview of the records elsewhere that are related to it.
"""
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.auth import get_grants, get_identity, require_permission
from app.db import get_db
from app.models.asset import Asset
from app.models.sharing import AssetShare
from app.models.workspace import Workspace
from app.services import access_log, sharing, sites
from app.services.visibility import asset_visible_in, restricted_class

router = APIRouter(prefix="/v1", tags=["sharing"])


def _record(db: Session, uid: str, workspace_id: str, grants) -> Asset:
    asset = db.get(Asset, uid)
    if asset is None or asset.deleted_at is not None or not asset_visible_in(asset, workspace_id, grants):
        raise HTTPException(status_code=404, detail="Asset not found")
    return asset


def _named(db: Session, uid: Optional[str]) -> Optional[dict]:
    ws = db.get(Workspace, uid) if uid else None
    return {"id": ws.id, "name": ws.name} if ws else None


@router.get("/assets/{uid}/shares")
def asset_shares(uid: str, workspace_id: str = Depends(require_permission("read")), grants=Depends(get_grants),
                 db: Session = Depends(get_db)):
    """Who else at the site sees this record, by which share, and who it can be shared with. On another workspace's
    place (a room of the laboratory), what this workspace shares of its own inside it. `null` when there is nothing
    to share here: the workspace is at no site, or the record is another's and holds nothing."""
    asset = _record(db, uid, workspace_id, grants)
    own = asset.workspace_id == workspace_id
    site, audience = sharing.site_and_audience(db, workspace_id)
    is_place = asset.schema_uid in sites.place_types(db)
    if site is None or not (own or is_place):
        return None
    shares = []
    for s, here in sharing.shares_on(db, workspace_id, asset):
        on = db.get(Asset, s.record_uid)
        covered, to = sharing.reach_of(db, s, audience)
        shares.append({"id": s.id, "everything_inside": s.everything_inside, "here": here,
                       "record": {"uid": on.uid, "key": on.key, "name": on.name},
                       "to": _named(db, s.to_workspace_id), "in_force": bool(to), "records": len(covered),
                       "created_at": s.created_at})
    return {"uid": uid, "own": own, "place": is_place, "restricted": restricted_class(asset) is not None,
            "everyone": bool(asset.is_global), "site_place": bool(asset.site_shared), "site": _named(db, site),
            "workspaces": [_named(db, w) for w in audience], "shares": shares}


class ShareIn(BaseModel):
    record_uids: list[str] = Field(min_length=1, max_length=1000)
    # The workspaces to share with; left out or null: every workspace at the site, also those that join it later.
    to: Optional[list[str]] = None
    everything_inside: bool = False


@router.post("/asset-shares", status_code=201)
def share_assets(body: ShareIn, workspace_id: str = Depends(require_permission("modify")), grants=Depends(get_grants),
                 identity=Depends(get_identity), db: Session = Depends(get_db)):
    """Let other workspaces of the site look at these records, or at everything of this workspace inside them."""
    records = [_record(db, u, workspace_id, grants) for u in dict.fromkeys(body.record_uids)]
    actor = access_log.actor_of(identity)
    try:
        made = sharing.share(db, workspace_id, records, to=body.to, everything_inside=body.everything_inside, actor=actor)
    except sharing.SharingProblem as e:
        db.rollback()
        raise HTTPException(status_code=422, detail={"error": str(e), "code": "sharing"})
    for s in made:
        access_log.record(db, "asset.shared", actor, workspace_id=workspace_id, record=s.record_uid, name=db.get(Asset, s.record_uid).name,
                          everything_inside=s.everything_inside, to=s.to_workspace_id or "the site")
    db.commit()
    return {"shared": len(made), "already": len(records) * (1 if body.to is None else len(set(body.to))) - len(made),
            "ids": [s.id for s in made]}


@router.delete("/asset-shares/{share_id}")
def stop_sharing(share_id: int, confirm: bool = Query(False), workspace_id: str = Depends(require_permission("modify")),
                 identity=Depends(get_identity), db: Session = Depends(get_db)):
    """Stop a share. When records of the others are related to what they would no longer see, the answer without
    `confirm` lists them and nothing changes."""
    s = db.get(AssetShare, share_id)
    if s is None or s.workspace_id != workspace_id:
        raise HTTPException(status_code=404, detail="Share not found")
    related = sharing.used_by(db, s)
    if related and not confirm:
        return {"id": share_id, "preview": True, "related": related}
    actor = access_log.actor_of(identity)
    access_log.record(db, "asset.unshared", actor, workspace_id=workspace_id, record=s.record_uid, name=db.get(Asset, s.record_uid).name,
                      everything_inside=s.everything_inside, to=s.to_workspace_id or "the site")
    db.delete(s)
    db.commit()
    return {"id": share_id, "stopped": True}
