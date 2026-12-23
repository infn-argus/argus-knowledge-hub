"""Facility tours: ordered stops through the 3D scenes of the plans (docs/3d-architecture.md §16).

A stop is a place to look from in a plan's own frame, with what to say there and the record it is about. Nothing of
a scene is kept in it. Who follows a tour gets each scene by their own rights; a stop on a plan they may not see is
left out, and a record they may not see is not named.
"""
import uuid
from typing import Literal, Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.auth import get_grants, get_identity, require_permission
from app.db import get_db
from app.models.asset import Asset
from app.models.tour import FacilityTour
from app.routers.indoor import _plan, _viewer
from app.routers.spatial import _may_modify

router = APIRouter(prefix="/v1/tours", tags=["3d"])
REACH = 100_000.0


class Camera(BaseModel):
    """Where it is looked from and at, in metres in the plan's frame."""
    t: tuple[float, float, float]
    target: tuple[float, float, float]

    @field_validator("t", "target")
    @classmethod
    def _near(cls, v):
        if not all(abs(x) <= REACH for x in v):          # not a number, or not on this site
            raise ValueError("not a point of a plan")
        return v


class Stop(BaseModel):
    id: str = Field(min_length=1, max_length=64)
    title: str = Field(min_length=1, max_length=200)
    text: str = Field(default="", max_length=5000)
    plan_uid: str
    record_uid: Optional[str] = None
    mode: Literal["orbit", "walk", "fly"] = "orbit"
    camera: Camera
    dwell_s: float = Field(default=8, ge=2, le=600)
    # Other records of the plan that are outlined at this stop.
    also: list[str] = Field(default_factory=list, max_length=20)
    # The keys of what the text rests on, and who wrote it: `ask` until a person has read it, then `ask_read`.
    basis: list[str] = Field(default_factory=list, max_length=40)
    origin: Optional[Literal["ask", "ask_read"]] = None


class TourIn(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    description: Optional[str] = Field(default=None, max_length=5000)
    published: bool = False
    stops: list[Stop] = Field(default_factory=list, max_length=200)
    # The version that was edited: another one since is not overwritten.
    version: Optional[int] = None


def _seen(db: Session, t: FacilityTour, workspace_id: str, grants, may, may_edit: bool) -> dict:
    plans: dict[str, Optional[str]] = {}
    stops, left_out = [], 0
    for s in t.stops or []:
        if s["plan_uid"] not in plans:
            try:
                plans[s["plan_uid"]] = _plan(db, s["plan_uid"], workspace_id, grants).name
            except HTTPException:
                plans[s["plan_uid"]] = None
        if plans[s["plan_uid"]] is None:
            left_out += 1
            continue
        a = db.get(Asset, s["record_uid"]) if s.get("record_uid") else None
        record = {"uid": a.uid, "key": a.key, "name": a.name, "type": a.type} if a is not None and a.deleted_at is None and may(a) else None
        also = [u for u in s.get("also") or [] if (x := db.get(Asset, u)) is not None and x.deleted_at is None and may(x)]
        # What a text rests on may name a ticket or a document: that is for who looks after the tour.
        stops.append({**s, "also": also, "basis": (s.get("basis") or []) if may_edit else [], "origin": s.get("origin"), "record_uid": record["uid"] if record else None, "record": record, "plan_name": plans[s["plan_uid"]]})
    # Saving what was only partly seen would lose the rest.
    return {"uid": t.uid, "name": t.name, "description": t.description, "published": t.published, "version": t.version,
            "stops": stops, "left_out": left_out, "may_edit": may_edit and not left_out, "updated_by": t.updated_by,
            "updated_at": t.updated_at}


def _tour(db: Session, uid: str, workspace_id: str, may_edit: bool, lock: bool = False) -> FacilityTour:
    t = db.get(FacilityTour, uid, with_for_update=lock)
    if t is None or t.workspace_id != workspace_id or not (t.published or may_edit):
        raise HTTPException(status_code=404, detail="Tour not found")
    return t


def _checked(db: Session, body: TourIn, workspace_id: str, grants, may) -> list[dict]:
    if len({s.id for s in body.stops}) != len(body.stops):
        raise HTTPException(status_code=422, detail="Two stops have the same id.")
    if body.published and any(s.origin == "ask" for s in body.stops):
        raise HTTPException(status_code=422, detail="Read what Ask ARGUS wrote for each stop before publishing the tour.")
    for uid in {s.plan_uid for s in body.stops}:
        _plan(db, uid, workspace_id, grants)
    for uid in {u for s in body.stops for u in (s.record_uid, *s.also) if u}:
        a = db.get(Asset, uid)
        if a is None or a.deleted_at is not None or not may(a):
            raise HTTPException(status_code=422, detail="A stop is about a record that is not there.")
    return [s.model_dump(mode="json") for s in body.stops]


@router.get("")
def list_tours(workspace_id: str = Depends(require_permission("read")), grants=Depends(get_grants),
               identity=Depends(get_identity), db: Session = Depends(get_db)):
    edit, may = _may_modify(db, identity, workspace_id), _viewer(db, identity, workspace_id)
    q = select(FacilityTour).where(FacilityTour.workspace_id == workspace_id).order_by(FacilityTour.name, FacilityTour.uid)
    return [_seen(db, t, workspace_id, grants, may, edit) for t in db.scalars(q if edit else q.where(FacilityTour.published))]


@router.get("/{uid}")
def get_tour(uid: str, workspace_id: str = Depends(require_permission("read")), grants=Depends(get_grants),
             identity=Depends(get_identity), db: Session = Depends(get_db)):
    edit = _may_modify(db, identity, workspace_id)
    return _seen(db, _tour(db, uid, workspace_id, edit), workspace_id, grants, _viewer(db, identity, workspace_id), edit)


@router.post("", status_code=201)
def create_tour(body: TourIn, workspace_id: str = Depends(require_permission("modify")), grants=Depends(get_grants),
                identity=Depends(get_identity), db: Session = Depends(get_db)):
    from app.routers.ledger import actor_of
    may, by = _viewer(db, identity, workspace_id), actor_of(identity)
    t = FacilityTour(uid=str(uuid.uuid4()), workspace_id=workspace_id, name=body.name.strip(), description=body.description,
                     published=body.published, stops=_checked(db, body, workspace_id, grants, may), created_by=by, updated_by=by)
    db.add(t)
    db.commit()
    return _seen(db, t, workspace_id, grants, may, True)


@router.put("/{uid}")
def change_tour(uid: str, body: TourIn, workspace_id: str = Depends(require_permission("modify")), grants=Depends(get_grants),
                identity=Depends(get_identity), db: Session = Depends(get_db)):
    from app.routers.ledger import actor_of
    may = _viewer(db, identity, workspace_id)
    t = _tour(db, uid, workspace_id, True, lock=True)
    if body.version != t.version:
        raise HTTPException(status_code=409, detail="Somebody else changed this tour: open it again.")
    if _seen(db, t, workspace_id, grants, may, True)["left_out"]:
        raise HTTPException(status_code=403, detail="It has stops on plans you may not see.")
    t.name, t.description, t.published = body.name.strip(), body.description, body.published
    t.stops, t.version, t.updated_by = _checked(db, body, workspace_id, grants, may), t.version + 1, actor_of(identity)
    db.commit()
    return _seen(db, t, workspace_id, grants, may, True)


@router.delete("/{uid}", status_code=204)
def delete_tour(uid: str, workspace_id: str = Depends(require_permission("modify")), db: Session = Depends(get_db)):
    db.delete(_tour(db, uid, workspace_id, True, lock=True))
    db.commit()
