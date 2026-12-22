"""Assets shared with other workspaces of the same site, to look at (docs/sites.md, "Sharing assets").

- `GET /v1/assets/{uid}/shares` — who else sees a record and why, and who it can be shared with.
- `POST /v1/asset-shares` — share records, or everything inside them, with some workspaces or the whole site.
- `DELETE /v1/asset-shares/{id}` — stop; without `confirm`, a preview of the records elsewhere that are related to it.
- `POST /v1/asset-shares/people`, `DELETE /v1/asset-shares/people/{id}` — the same with named people, by
  e-mail, and with groups.
- `GET /v1/shared-with-me`, `…/{uid}`, `…/files/{uid}` — what is shared with whoever signed in, in no workspace.
"""
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.auth import OidcIdentity, get_grants, get_identity, require_permission
from app.db import get_db
from app.models.asset import Asset
from app.models.attachment import Attachment
from app.models.group import Group
from app.models.sharing import AssetPersonShare, AssetShare
from app.models.user import User
from app.models.workspace import Workspace
from app.services import access_log, person_sharing, sharing, sites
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


def _group(db: Session, uid: Optional[str]) -> Optional[dict]:
    g = db.get(Group, uid) if uid else None
    return {"uid": g.uid, "name": g.name} if g else None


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
    people = []
    for p, here in person_sharing.shares_on(db, workspace_id, asset):
        on = db.get(Asset, p.record_uid)
        people.append({"id": p.id, "email": p.email, "group": _group(db, p.group_uid), "reaches": person_sharing.reaches(db, p),
                       "in_force": bool(person_sharing.covered(db, p)), "here": here,
                       "everything_inside": p.everything_inside, "records": len(person_sharing.covered(db, p)),
                       "record": {"uid": on.uid, "key": on.key, "name": on.name}, "created_at": p.created_at})
    return {"uid": uid, "people": people, "own": own, "place": is_place, "restricted": restricted_class(asset) is not None,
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


class PeopleShareIn(BaseModel):
    record_uids: list[str] = Field(min_length=1, max_length=1000)
    emails: list[str] = Field(default_factory=list, max_length=50)
    group_uids: list[str] = Field(default_factory=list, max_length=50)
    everything_inside: bool = False


@router.post("/asset-shares/people", status_code=201)
def share_with_people(body: PeopleShareIn, workspace_id: str = Depends(require_permission("modify")),
                      grants=Depends(get_grants), identity=Depends(get_identity), db: Session = Depends(get_db)):
    """Let these people and groups look at these records, or at everything of this workspace inside them: whoever signs
    in with the address, once verified, or is in the group, also without a role in any workspace. Nothing is sent."""
    records = [_record(db, u, workspace_id, grants) for u in dict.fromkeys(body.record_uids)]
    actor = access_log.actor_of(identity)
    try:
        made, there = person_sharing.share(db, workspace_id, records, emails=body.emails, group_uids=body.group_uids,
                                           everything_inside=body.everything_inside, actor=actor)
    except sharing.SharingProblem as e:
        db.rollback()
        raise HTTPException(status_code=422, detail={"error": str(e), "code": "sharing"})
    for s in made:
        access_log.record(db, "asset.shared", actor, workspace_id=workspace_id, record=s.record_uid,
                          name=db.get(Asset, s.record_uid).name, everything_inside=s.everything_inside, to=person_sharing.said_to(db, s))
    db.commit()
    return {"shared": len(made), "already": there, "ids": [s.id for s in made]}


@router.delete("/asset-shares/people/{share_id}")
def stop_sharing_with_person(share_id: int, workspace_id: str = Depends(require_permission("modify")),
                             identity=Depends(get_identity), db: Session = Depends(get_db)):
    s = db.get(AssetPersonShare, share_id)
    if s is None or s.workspace_id != workspace_id:
        raise HTTPException(status_code=404, detail="Share not found")
    access_log.record(db, "asset.unshared", access_log.actor_of(identity), workspace_id=workspace_id,
                      record=s.record_uid, name=db.get(Asset, s.record_uid).name,
                      everything_inside=s.everything_inside, to=person_sharing.said_to(db, s))
    db.delete(s)
    db.commit()
    return {"id": share_id, "stopped": True}


# --------------------------------------------------------------------------- what is shared with whoever asks

def _person(identity=Depends(get_identity)) -> User:
    """Somebody signed in, or their own token that may read and is tied to no workspace."""
    token = getattr(identity, "token", None)
    if not isinstance(identity, OidcIdentity) or (token is not None and (token.workspace_id or not token.may("read", "objects"))):
        raise HTTPException(status_code=403, detail="What is shared with a person is read by that person")
    return identity.user


def _shared(db: Session, uid: str, mine: dict) -> Asset:
    if uid not in mine:
        raise HTTPException(status_code=404, detail="Nothing with this address is shared with you")
    return db.get(Asset, uid)


def _line(db: Session, a: Asset, s: AssetPersonShare) -> dict:
    by = db.get(User, s.created_by) if s.created_by else None
    return {"uid": a.uid, "key": a.key, "name": a.name, "type": a.type, "status": a.record_status,
            "workspace": _named(db, a.workspace_id), "shared_by": (by.name or by.email) if by else None,
            "shared_at": s.created_at}


@router.get("/shared-with-me")
def shared_with_me(user: User = Depends(_person), db: Session = Depends(get_db)):
    """The records shared with whoever signed in, by name. `verified` is false when their address is not vouched for
    by the identity provider: what is shared with the address waits until it is; what is shared with a group they are in
    does not."""
    from app.services.domain_groups import counts
    mine = person_sharing.with_me(db, user)
    rows = db.scalars(select(Asset).where(Asset.uid.in_(mine)).order_by(Asset.name, Asset.key)) if mine else []
    return {"email": user.email, "verified": counts(user), "records": [_line(db, a, mine[a.uid]) for a in rows]}


@router.get("/shared-with-me/files/{uid}")
def shared_file(uid: str, user: User = Depends(_person), db: Session = Depends(get_db)):
    f = db.get(Attachment, uid)
    if f is None or not f.asset_uid or f.asset_uid not in person_sharing.with_me(db, user):
        raise HTTPException(status_code=404, detail="Attachment not found")
    return FileResponse(f.storage_path, media_type=f.mime_type or "application/octet-stream", filename=f.filename)


@router.get("/shared-with-me/{uid}")
def shared_record(uid: str, user: User = Depends(_person), db: Session = Depends(get_db)):
    """One of them: its filled fields by name, and its files. Nothing of its tickets, documents or history."""
    mine = person_sharing.with_me(db, user)
    a = _shared(db, uid, mine)
    files = db.scalars(select(Attachment).where(Attachment.asset_uid == uid).order_by(Attachment.created_at))
    return {**_line(db, a, mine[uid]), "fields": person_sharing.fields(db, a, mine),
            "files": [{"uid": f.uid, "filename": f.filename, "mime_type": f.mime_type, "size_bytes": f.file_size}
                      for f in files]}
