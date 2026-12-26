"""The ways to walk on a floor plan, and routes along them (docs/3d-architecture.md §6).

- `GET /v1/plans/{uid}/ways` — the ways confirmed on a plan.
- `GET /v1/plans/{uid}/ways/proposal` — ways read from the drawing's walls and doors, for a person to correct; nothing is
  kept, and no route uses them.
- `PUT /v1/plans/{uid}/ways` — confirms them, with the `version` that was edited; those before stay as history.
- `GET /v1/plans/{uid}/ways/kept` — what a device needs to find ways on this plan, and those joined to it, without the server.
- `GET /v1/routes` — the way from a record, or a point of a plan, to a record.
"""
import hashlib
import json
import re
import uuid
from datetime import date
from typing import Literal, Optional

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Response
from pydantic import BaseModel, Field, model_validator
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.auth import get_grants, get_identity, require_permission
from app.db import get_db
from app.i18n import tr
from app.models.asset import Asset
from app.models.indoor import FloorPlan
from app.models.ways import IndoorWays
from app.routers.indoor import _plan, _viewer
from app.routers.spatial import _may_modify
from app.scene import ways as network
from app.services import plan_layers, plan_walls, routes

router = APIRouter(prefix="/v1", tags=["3d"])


class Closed(BaseModel):
    closed: bool = False
    closed_until: Optional[date] = None


class Joined(BaseModel):
    plan_uid: str
    node: str = Field(min_length=1, max_length=64)


class Node(Closed):
    id: str = Field(min_length=1, max_length=64)
    kind: Literal["junction", "door", "stairs", "lift", "ramp", "exit", "assembly", "access"] = "junction"
    x: float = Field(ge=0, le=1e6, allow_inf_nan=False)
    y: float = Field(ge=0, le=1e6, allow_inf_nan=False)
    name: Optional[str] = Field(default=None, max_length=200)
    asset_uid: Optional[str] = None
    # The same stairway, lift or entrance on another plan.
    to: Optional[Joined] = None


class Edge(Closed):
    a: str
    b: str
    kind: Optional[Literal["stairs", "ramp"]] = None
    step_free: Optional[bool] = None             # None: nobody has said
    one_way: bool = False                        # only from a to b
    width_m: Optional[float] = Field(default=None, gt=0, le=100)
    note: Optional[str] = Field(default=None, max_length=500)


class WaysIn(BaseModel):
    version: Optional[int] = None
    nodes: list[Node] = Field(default_factory=list, max_length=3000)
    edges: list[Edge] = Field(default_factory=list, max_length=6000)

    @model_validator(mode="after")
    def _hold_together(self):
        ids = {n.id for n in self.nodes}
        if len(ids) != len(self.nodes):
            raise ValueError("two points of the ways have the same id")
        if any(e.a not in ids or e.b not in ids or e.a == e.b for e in self.edges):
            raise ValueError("a way has an end that is not there")
        if any(re.fullmatch(r"[SE]", n.id) for n in self.nodes):
            raise ValueError("a point may not be called S or E")
        if any(n.to and n.kind not in routes.JOINING for n in self.nodes):
            raise ValueError("only stairs, lifts, ramps, doors and exits lead to another plan")
        return self


def _out(db: Session, plan: FloorPlan, may, may_edit: bool) -> dict:
    w = routes.confirmed(db, plan.uid)
    m, known = plan_layers.metres_per_px(plan)
    nodes = []
    for n in (w.nodes if w else []):
        a = db.get(Asset, n["asset_uid"]) if n.get("asset_uid") else None
        seen = a is not None and a.deleted_at is None and may(a)
        nodes.append({**n, "record": {"uid": a.uid, "key": a.key, "name": a.name} if seen else None, "asset_uid": a.uid if seen else None})
    # Saving what was only partly seen would lose the rest.
    hidden = any(n.get("asset_uid") and not o["record"] and (x := db.get(Asset, n["asset_uid"])) is not None and x.deleted_at is None
                 for n, o in zip(w.nodes if w else [], nodes))
    return {"plan_uid": plan.uid, "version": w.version if w else 0, "nodes": nodes, "edges": w.edges if w else [],
            "metres_per_px": m if known else None, "confirmed_by": w.confirmed_by if w else None, "confirmed_at": w.created_at if w else None,
            "may_edit": may_edit and known and not hidden, "can_propose": bool(known and (plan.source_kind == "pdf" or plan_walls.of_drawn(plan, m)))}


@router.get("/plans/{uid}/ways")
def plan_ways(uid: str, workspace_id: str = Depends(require_permission("read")), grants=Depends(get_grants),
              identity=Depends(get_identity), db: Session = Depends(get_db)):
    plan = _plan(db, uid, workspace_id, grants)
    return _out(db, plan, _viewer(db, identity, workspace_id), plan.workspace_id == workspace_id and _may_modify(db, identity, workspace_id))


@router.get("/plans/{uid}/ways/kept")
def kept_ways(uid: str, response: Response, if_none_match: Optional[str] = Header(default=None),
              workspace_id: str = Depends(require_permission("read")), grants=Depends(get_grants),
              identity=Depends(get_identity), db: Session = Depends(get_db)):
    """For a device to keep: only what `GET /v1/routes` would tell this person. No plans in it: no ways are drawn here."""
    _plan(db, uid, workspace_id, grants)
    body = {"schema": "argus.ways/1.0", **routes.Finder(db, open_plans(db, workspace_id, grants), _viewer(db, identity, workspace_id)).kept(uid)}
    headers = {"ETag": f'"{hashlib.sha256(json.dumps(body, sort_keys=True).encode()).hexdigest()[:32]}"', "Cache-Control": "private, no-cache"}
    if if_none_match and headers["ETag"] in [t.strip() for t in if_none_match.split(",")]:
        return Response(status_code=304, headers=headers)
    response.headers.update(headers)
    return body


@router.get("/plans/{uid}/ways/proposal")
def proposed_ways(uid: str, workspace_id: str = Depends(require_permission("modify")), grants=Depends(get_grants),
                  db: Session = Depends(get_db)):
    plan = _plan(db, uid, workspace_id, grants, modify=True)
    m, known = plan_layers.metres_per_px(plan)
    if not known:
        raise HTTPException(status_code=422, detail="Place the plan on the map first: its size is not known.")
    fabric = plan_walls.of_plan(plan, m) or plan_walls.of_drawn(plan, m)
    found = network.propose(fabric) if fabric else None
    if not found:
        raise HTTPException(status_code=422, detail="No walls with doors can be read from this drawing: draw the ways by hand.")
    return {"plan_uid": uid, "nodes": [{"id": n["id"], "kind": n["kind"], "x": round(n["x"] / m, 1), "y": round(n["z"] / m, 1)} for n in found["nodes"]],
            "edges": found["edges"], "schematic": bool(fabric.get("schematic"))}


@router.put("/plans/{uid}/ways")
def save_ways(uid: str, body: WaysIn, workspace_id: str = Depends(require_permission("modify")), grants=Depends(get_grants),
              identity=Depends(get_identity), db: Session = Depends(get_db)):
    from app.routers.ledger import actor_of
    plan = _plan(db, uid, workspace_id, grants, modify=True)
    may = _viewer(db, identity, workspace_id)
    if not plan_layers.metres_per_px(plan)[1]:
        raise HTTPException(status_code=422, detail="Place the plan on the map first: its size is not known.")
    was = db.scalar(select(IndoorWays).where(IndoorWays.plan_uid == uid, IndoorWays.state == "confirmed").with_for_update())
    if (body.version or 0) != (was.version if was else 0):
        raise HTTPException(status_code=409, detail="Somebody else changed these ways: open them again.")
    if was and not _out(db, plan, may, True)["may_edit"]:
        raise HTTPException(status_code=403, detail="They name a record you may not see.")
    if any(n.x > plan.width_px or n.y > plan.height_px for n in body.nodes):
        raise HTTPException(status_code=422, detail="A point is outside the drawing.")
    for n in body.nodes:
        a = db.get(Asset, n.asset_uid) if n.asset_uid else None
        if n.asset_uid and (a is None or a.deleted_at is not None or not may(a)):
            raise HTTPException(status_code=422, detail="A point is about a record that is not there.")
        if n.to:
            if n.to.plan_uid == uid:
                raise HTTPException(status_code=422, detail="A stairway or lift leads to another plan, not to its own.")
            _plan(db, n.to.plan_uid, workspace_id, grants)
    if was:
        was.state = "superseded"
        db.flush()
    db.add(IndoorWays(uid=str(uuid.uuid4()), workspace_id=workspace_id, plan_uid=uid, version=(was.version if was else 0) + 1,
                      nodes=[n.model_dump(mode="json", exclude_none=True) for n in body.nodes],
                      edges=[e.model_dump(mode="json", exclude_none=True) for e in body.edges], confirmed_by=actor_of(identity)))
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(status_code=409, detail="Somebody else changed these ways: open them again.") from None
    return _out(db, plan, may, True)


@router.get("/routes")
def route(to: str = Query(description="The record to go to"), start: Optional[str] = Query(default=None, alias="from"),
          plan: Optional[str] = Query(default=None, description="Or the plan one stands on, with x and z"),
          x: Optional[float] = Query(default=None, allow_inf_nan=False), z: Optional[float] = Query(default=None, allow_inf_nan=False),
          step_free: bool = False, workspace_id: str = Depends(require_permission("read")), grants=Depends(get_grants),
          identity=Depends(get_identity), db: Session = Depends(get_db)):
    """`found: false` with the `reason` when there is no way: that is an answer, not an error."""
    may = _viewer(db, identity, workspace_id)

    def record(uid: str) -> Asset:
        a = db.get(Asset, uid)
        if a is None or a.deleted_at is not None or not may(a):
            raise HTTPException(status_code=404, detail="Record not found")
        return a
    end = record(to)
    here = record(start) if start else None
    if here is None and (plan is None or x is None or z is None):
        raise HTTPException(status_code=422, detail="Say where from: a record, or a plan with x and z.")
    finder = routes.Finder(db, open_plans(db, workspace_id, grants), may, step_free=step_free)
    if here is None and plan not in finder.plans:
        raise HTTPException(status_code=404, detail="Plan not found")
    about = {"from": {"uid": here.uid, "key": here.key, "name": here.name} if here else None,
             "to": {"uid": end.uid, "key": end.key, "name": end.name}}
    try:
        a = finder.place(here) if here else (plan, (x, z))
        found = finder.route(a, finder.place(end, a[0]), (here.key or here.name if here else tr("where you are"), end.key or end.name))
    except routes.NoWay as e:
        return {**about, "found": False, "reason": str(e)}
    return {**about, "found": True, **found}


def open_plans(db: Session, workspace_id: str, grants) -> list[FloorPlan]:
    out = []
    for p in db.scalars(select(FloorPlan).where(FloorPlan.workspace_id == workspace_id)):
        try:
            out.append(_plan(db, p.uid, workspace_id, grants))
        except HTTPException:
            continue
    return out
