"""3D scenes for any renderer (docs/3d-architecture.md, app/scene/).

- `GET /v1/plans/{uid}/scene3d` — a floor plan as an `argus.scene/1.0` document: entities with poses in metres,
  their provenance and uncertainty, and compiled geometry; for this viewer, with what they may do. The same plan,
  records and permission check as `GET /v1/plans/{uid}/scene`, which stays as it is. Answers 304 to a matching
  `If-None-Match`.
- `GET /v1/assets/{uid}/geometry` — the geometry a record is drawn with, where it comes from (its own definition,
  its product model's, its type's, a built-in template or the generic box) and its compiled parts.
- `GET/PUT/DELETE /v1/assets/{uid}/geometry/size` — the real size a record is drawn with, of its own or its product
  model's (then every unit of that model has it). A new size supersedes the one before, which stays as history.
"""
from typing import Literal, Optional

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Response
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.auth import get_grants, get_identity, require_permission
from app.db import get_db
from app.routers.indoor import _plan, _viewer
from app.routers.spatial import _may_modify, _readable_asset

router = APIRouter(prefix="/v1", tags=["3d"])


@router.get("/plans/{uid}/scene3d")
def plan_scene3d(uid: str, response: Response, if_none_match: str | None = Header(default=None),
                 workspace_id: str = Depends(require_permission("read")), grants=Depends(get_grants),
                 identity=Depends(get_identity), db: Session = Depends(get_db)):
    """The plan as a renderer-independent scene (argus.scene/1.0, docs/scene/argus.scene-1.schema.json)."""
    from app.routers.activities import _may_cached
    from app.scene.compiler import compile_plan

    plan = _plan(db, uid, workspace_id, grants)
    allowed = _may_cached(db, identity)
    modify = _may_modify(db, identity, workspace_id)
    doc = compile_plan(db, plan, _viewer(db, identity, workspace_id),
                       may_read_tickets=lambda ws: allowed(ws, "read", "tickets"),
                       may_modify=lambda ws: modify and ws == workspace_id)
    etag = f'"{doc["revision"]["etag"]}"'
    if if_none_match and etag in [t.strip() for t in if_none_match.split(",")]:
        return Response(status_code=304, headers={"ETag": etag, "Cache-Control": "private, no-cache"})
    response.headers["ETag"] = etag
    response.headers["Cache-Control"] = "private, no-cache"
    return doc


def _template_of(db: Session, asset, may) -> tuple[str, dict]:
    """The built-in template a record is drawn with where nothing else is defined, and its parameters."""
    from app.services import plan_layers
    from app.services.racks import units_of

    layer = plan_layers.layer_of(asset)
    element = plan_layers._beam_element(db, asset)
    if plan_layers._is_workstation(db, asset):
        return "desk", {"own": {"uid": asset.uid, "key": asset.key, "name": asset.name, "type": asset.type},
                               "peripherals": plan_layers._peripherals(db, asset, may)}
    if element:
        return "beam_element", {"kind": element["kind"], "length": element.get("length")}
    if layer == "racks":
        return "rack", {"units": units_of(asset)}
    return "generic", {"layer": layer}


@router.get("/assets/{uid}/geometry")
def asset_geometry(uid: str, representation: str = Query("schematic"),
                   workspace_id: str = Depends(require_permission("read")), grants=Depends(get_grants),
                   identity=Depends(get_identity), db: Session = Depends(get_db)):
    """The geometry a record is drawn with, and where it comes from."""
    from app.scene import templates
    from app.scene.compiler import _bounds, _r
    from app.scene.library import Library

    if representation not in templates.REPRESENTATIONS:
        raise HTTPException(status_code=422, detail=f"representation is one of {sorted(templates.REPRESENTATIONS)}")
    asset = _readable_asset(db, uid, workspace_id, grants)
    may = _viewer(db, identity, workspace_id)
    if not may(asset):
        raise HTTPException(status_code=404, detail="Asset not found")
    tpl, params = _template_of(db, asset, may)
    lib = Library(db, may)
    lib.prefetch([asset.uid])
    res = lib.resolve(asset.uid, tpl, params, representation)
    parts = _r(res.compiled_parts())
    return {"record": {"uid": asset.uid, "key": asset.key, "name": asset.name, "type": asset.type},
            "representation": representation, "resolved_from": res.resolved_from, "ref": res.ref(),
            "definition": res.definition, "dims": _r(res.compiled_dims()), "parts": parts, "bounds": _r(_bounds(parts)),
            "points": res.points}


class SizeIn(BaseModel):
    """Metres. What is left out stays as it is drawn now."""
    scope: Literal["asset", "product_model"] = "asset"
    w: Optional[float] = Field(default=None, gt=0.001, le=100)
    h: Optional[float] = Field(default=None, gt=0.001, le=100)
    d: Optional[float] = Field(default=None, gt=0.001, le=100)
    # How high above its floor its underside is.
    bottom: Optional[float] = Field(default=None, ge=0, le=100)
    colour: Optional[str] = Field(default=None, pattern=r"^#[0-9a-fA-F]{6}$")
    # Where the measures come from: a datasheet, a tape measure…
    source: Optional[str] = Field(default=None, max_length=300)


def _is_model(db: Session, asset) -> bool:
    from app.services import plan_layers
    return "Product Model" in plan_layers._lineage(db, asset)


def _model_of(db: Session, asset, may):
    """The product model a record is an instance of; a model's own page is about the model itself."""
    from sqlalchemy import select

    from app.models.asset import Asset, Relation
    if _is_model(db, asset):
        return asset
    model = db.scalar(select(Asset).join(Relation, Relation.to_asset_uid == Asset.uid).where(
        Relation.from_asset_uid == asset.uid, Relation.relation_type == "instance of", Asset.deleted_at.is_(None)).limit(1))
    return model if model is not None and may(model) else None


def _definition(db: Session, scope: str, target):
    """The size of a record or a model as it stands: the one confirmed definition of its schematic drawing."""
    from sqlalchemy import select

    from app.models.geometry import GeometryDefinition as G
    return db.scalar(select(G).where(G.scope == scope, G.target == target.uid, G.workspace_id == target.workspace_id,
                                     G.representation == "schematic", G.state == "confirmed")
                     .order_by(G.version.desc()).limit(1))


def _size_out(d) -> Optional[dict]:
    if d is None:
        return None
    dims = d.dims or {}
    return {**{k: dims.get(k) for k in ("w", "h", "d", "bottom")},
            "colour": ((d.materials or {}).get("default") or {}).get("colour"), "version": d.version,
            "source": (d.provenance or {}).get("source"), "by": d.confirmed_by, "at": d.valid_from}


def _sizes(db: Session, asset, may, identity) -> dict:
    from sqlalchemy import select

    from app.models.indoor import IndoorPlacement
    from app.scene import fit

    tpl = _template_of(db, asset, may)[0]
    model = _model_of(db, asset, may)

    def level(target, scope):
        return {"uid": target.uid, "key": target.key, "name": target.name, "size": _size_out(_definition(db, scope, target)),
                "may_edit": _may_modify(db, identity, target.workspace_id)}
    placed = db.scalar(select(IndoorPlacement.uid).where(IndoorPlacement.asset_uid == asset.uid,
                                                         IndoorPlacement.state == "confirmed").limit(1)) is not None
    return {"sizable": tpl not in fit.OWN_MEASURE, "placed": placed, "asset": None if model is asset else level(asset, "asset"),
            "product_model": level(model, "product_model") if model is not None else None}


def _target(db: Session, uid: str, scope: str, workspace_id: str, grants, identity):
    asset = _readable_asset(db, uid, workspace_id, grants)
    may = _viewer(db, identity, workspace_id)
    if not may(asset):
        raise HTTPException(status_code=404, detail="Asset not found")
    target = asset if scope == "asset" else _model_of(db, asset, may)
    if target is None:
        raise HTTPException(status_code=422, detail="This record is not an instance of a product model.")
    # A model or a shared record may be another workspace's: changed only by who may change it there.
    if not _may_modify(db, identity, target.workspace_id):
        raise HTTPException(status_code=403, detail=f"You may not change {target.name}.")
    return asset, target, may


@router.get("/assets/{uid}/geometry/size")
def get_size(uid: str, workspace_id: str = Depends(require_permission("read")), grants=Depends(get_grants),
             identity=Depends(get_identity), db: Session = Depends(get_db)):
    asset = _readable_asset(db, uid, workspace_id, grants)
    may = _viewer(db, identity, workspace_id)
    if not may(asset):
        raise HTTPException(status_code=404, detail="Asset not found")
    return _sizes(db, asset, may, identity)


@router.put("/assets/{uid}/geometry/size")
def set_size(uid: str, body: SizeIn, workspace_id: str = Depends(require_permission("modify")),
             grants=Depends(get_grants), identity=Depends(get_identity), db: Session = Depends(get_db)):
    import uuid

    from app.models.geometry import GeometryDefinition
    from app.models.mixins import utcnow
    from app.routers.ledger import actor_of
    from app.scene import fit

    asset, target, may = _target(db, uid, body.scope, workspace_id, grants, identity)
    if _template_of(db, asset, may)[0] in fit.OWN_MEASURE:
        raise HTTPException(status_code=422, detail="Its size follows from what it holds or where it is mounted.")
    dims = {k: getattr(body, k) for k in ("w", "h", "d", "bottom") if getattr(body, k) is not None}
    if not dims and not body.colour:
        raise HTTPException(status_code=422, detail="Give at least one measure or a colour.")
    db.refresh(target, with_for_update=True)          # two people saving at once: one after the other
    before = _definition(db, body.scope, target)
    now, by = utcnow(), actor_of(identity)
    if before is not None:
        before.state, before.valid_until = "superseded", now
        db.flush()
    # What a definition says beyond its size (a template of its own, its points) is kept.
    db.add(GeometryDefinition(
        uid=str(uuid.uuid4()), workspace_id=target.workspace_id, scope=body.scope, target=target.uid,
        representation="schematic", version=(before.version + 1) if before else 1, state="confirmed",
        body=before.body if before else {}, origin=before.origin if before else None,
        points=before.points if before else None, dims=dims or None,
        materials={"default": {"colour": body.colour}} if body.colour else None,
        provenance={"source": body.source.strip()} if body.source and body.source.strip() else None,
        created_by=by, confirmed_by=by, valid_from=now))
    db.commit()
    return _sizes(db, asset, may, identity)


@router.delete("/assets/{uid}/geometry/size")
def remove_size(uid: str, scope: Literal["asset", "product_model"] = Query("asset"),
                workspace_id: str = Depends(require_permission("modify")), grants=Depends(get_grants),
                identity=Depends(get_identity), db: Session = Depends(get_db)):
    """Drawn again as it is without it; what it was stays as history."""
    from app.models.mixins import utcnow

    asset, target, may = _target(db, uid, scope, workspace_id, grants, identity)
    before = _definition(db, scope, target)
    if before is not None:
        before.state, before.valid_until = "superseded", utcnow()
        db.commit()
    return _sizes(db, asset, may, identity)
