"""3D scenes for any renderer (docs/3d-architecture.md, app/scene/).

- `GET /v1/plans/{uid}/scene3d` — a floor plan as an `argus.scene/1.0` document: entities with poses in metres,
  their provenance and uncertainty, and compiled geometry; for this viewer, with what they may do. The same plan,
  records and permission check as `GET /v1/plans/{uid}/scene`, which stays as it is. Answers 304 to a matching
  `If-None-Match`.
- `GET /v1/assets/{uid}/geometry` — the geometry a record is drawn with, where it comes from (its own definition,
  its product model's, its type's, a built-in template or the generic box) and its compiled parts.
- `GET/PUT/DELETE /v1/assets/{uid}/geometry/size` — the real size a record is drawn with, of its own or its product
  model's (then every unit of that model has it). A new size supersedes the one before, which stays as history.
- `POST /v1/assets/{uid}/geometry/model/check` — reads a GLB and says how large it is, saving nothing.
- `PUT/DELETE /v1/assets/{uid}/geometry/model` — the uploaded model a record, or every unit of its product model, is
  drawn with. The file is an attachment of that record.
- `GET /v1/geometry/blobs/{sha256}` — a model's file, for whoever may see a record it draws.
"""
from typing import Literal, Optional

from fastapi import APIRouter, Depends, File, Form, Header, HTTPException, Query, Response, UploadFile
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.auth import get_grants, get_identity, require_permission
from app.db import get_db
from app.routers.indoor import _plan, _viewer
from app.routers.spatial import _may_modify, _readable_asset

router = APIRouter(prefix="/v1", tags=["3d"])


@router.get("/plans/{uid}/scene3d")
def plan_scene3d(uid: str, if_none_match: str | None = Header(default=None),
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
    # As it is: the document is plain JSON already, and going over a large one to make it so takes longer than sending it.
    return JSONResponse(doc, headers={"ETag": etag, "Cache-Control": "private, no-cache"})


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
    dims, colour = d.dims or {}, ((d.materials or {}).get("default") or {}).get("colour")
    if not dims and not colour:                       # it only says which model draws it
        return None
    return {**{k: dims.get(k) for k in ("w", "h", "d", "bottom")},
            "colour": colour, "version": d.version,
            "source": (d.provenance or {}).get("source"), "by": d.confirmed_by, "at": d.valid_from}


def _model_out(db: Session, d) -> Optional[dict]:
    from app.models.attachment import Attachment
    from app.scene import models

    m = (d.body or {}).get("model") if d is not None else None
    if not m or db.get(Attachment, m["attachment"]) is None:
        return None
    w, h, depth = models.natural(m)
    return {"name": m["name"], "w": w, "h": h, "d": depth, "triangles": m.get("triangles"), "by": m.get("by"), "at": m.get("at")}


def _replace(db: Session, scope: str, target, by: str, *, body: dict, dims, materials, provenance) -> None:
    """A new version of how a record or a model is drawn; the one before stays as history. With nothing left to say,
    there is none."""
    import uuid

    from app.models.geometry import GeometryDefinition
    from app.models.mixins import utcnow

    before = _definition(db, scope, target)
    now = utcnow()
    if before is not None:
        before.state, before.valid_until = "superseded", now
        db.flush()
    points = before.points if before else None
    if not (body or dims or materials or points):
        return
    db.add(GeometryDefinition(
        uid=str(uuid.uuid4()), workspace_id=target.workspace_id, scope=scope, target=target.uid,
        representation="schematic", version=(before.version + 1) if before else 1, state="confirmed", body=body,
        origin=before.origin if before else None, points=points, dims=dims, materials=materials, provenance=provenance,
        created_by=by, confirmed_by=by, valid_from=now))


def _sizes(db: Session, asset, may, identity) -> dict:
    from sqlalchemy import select

    from app.models.indoor import IndoorPlacement
    from app.scene import fit

    tpl = _template_of(db, asset, may)[0]
    model = _model_of(db, asset, may)

    def level(target, scope):
        d = _definition(db, scope, target)
        return {"uid": target.uid, "key": target.key, "name": target.name, "size": _size_out(d), "model": _model_out(db, d),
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
    # What a definition says beyond its size (a model, a template of its own, its points) is kept.
    _replace(db, body.scope, target, actor_of(identity), body=(before.body or {}) if before else {}, dims=dims or None,
             materials={"default": {"colour": body.colour}} if body.colour else None,
             provenance={"source": body.source.strip()} if body.source and body.source.strip() else None)
    db.commit()
    return _sizes(db, asset, may, identity)


@router.delete("/assets/{uid}/geometry/size")
def remove_size(uid: str, scope: Literal["asset", "product_model"] = Query("asset"),
                workspace_id: str = Depends(require_permission("modify")), grants=Depends(get_grants),
                identity=Depends(get_identity), db: Session = Depends(get_db)):
    """Drawn again as it is without it; what it was stays as history."""
    from app.routers.ledger import actor_of

    asset, target, may = _target(db, uid, scope, workspace_id, grants, identity)
    db.refresh(target, with_for_update=True)
    before = _definition(db, scope, target)
    if before is not None and _size_out(before):
        _replace(db, scope, target, actor_of(identity), body=before.body or {}, dims=None, materials=None, provenance=None)
        db.commit()
    return _sizes(db, asset, may, identity)


def _read_model(file: UploadFile) -> tuple[bytes, dict]:
    from app.scene import glb, models
    try:
        return models.checked(file.file.read(glb.MAX_BYTES + 1))
    except glb.ModelError as e:
        raise HTTPException(status_code=422, detail=str(e)) from None


def _may_have_model(db: Session, asset, may) -> None:
    from app.scene import models
    if _template_of(db, asset, may)[0] in models.KEEPS_OWN:
        raise HTTPException(status_code=422, detail="It is drawn from what it holds: a model would hide it.")


@router.post("/assets/{uid}/geometry/model/check")
def check_model(uid: str, file: UploadFile = File(), scope: Literal["asset", "product_model"] = Form("asset"),
                workspace_id: str = Depends(require_permission("modify")), grants=Depends(get_grants),
                identity=Depends(get_identity), db: Session = Depends(get_db)):
    """How large a model is, in its own units, and the unit it is likely in; or why it cannot be used. Nothing is
    saved."""
    from app.scene import models
    asset, _, may = _target(db, uid, scope, workspace_id, grants, identity)
    _may_have_model(db, asset, may)
    content, report = _read_model(file)
    lo, hi = report["bounds"]["min"], report["bounds"]["max"]
    return {"size": [hi[k] - lo[k] for k in range(3)], "unit": models.likely_unit(report["bounds"]),
            "triangles": report["triangles"], "images": report["images"], "bytes": len(content)}


@router.put("/assets/{uid}/geometry/model")
def set_model(uid: str, file: UploadFile = File(), scope: Literal["asset", "product_model"] = Form("asset"),
              unit: Literal["m", "cm", "mm", "in"] = Form("m"), turn: int = Form(0, ge=0, le=3),
              workspace_id: str = Depends(require_permission("modify")), grants=Depends(get_grants),
              identity=Depends(get_identity), db: Session = Depends(get_db)):
    """`turn`: the quarter turns, anticlockwise from above, that make its front face as the record's does."""
    import hashlib
    import os
    import uuid

    from app.models.attachment import Attachment
    from app.models.mixins import utcnow
    from app.routers.attachments import ATTACHMENTS_DIR
    from app.routers.ledger import actor_of
    from app.scene import models

    asset, target, may = _target(db, uid, scope, workspace_id, grants, identity)
    _may_have_model(db, asset, may)
    content, report = _read_model(file)
    by, name = actor_of(identity), os.path.basename((file.filename or "").replace("\\", "/"))[:200] or "model.glb"
    model = {"sha256": hashlib.sha256(content).hexdigest(), "name": name, "bounds": report["bounds"],
             "unit": models.UNITS[unit], "turn": turn, "triangles": report["triangles"], "by": by,
             "at": utcnow().isoformat()}
    if not all(0.001 <= x <= 100 for x in models.natural(model) if x) or max(models.natural(model)) < 0.001:
        raise HTTPException(status_code=422, detail="In that unit it would be smaller than a millimetre or larger than 100 m.")
    db.refresh(target, with_for_update=True)
    model["attachment"] = str(uuid.uuid4())
    os.makedirs(ATTACHMENTS_DIR, exist_ok=True)
    path = os.path.join(ATTACHMENTS_DIR, model["attachment"])
    with open(path, "wb") as f:
        f.write(content)
    try:
        db.add(Attachment(uid=model["attachment"], workspace_id=target.workspace_id, asset_uid=target.uid, filename=name,
                          mime_type="model/gltf-binary", file_size=len(content), storage_path=path))
        before = _definition(db, scope, target)
        _replace(db, scope, target, by, body={**((before.body or {}) if before else {}), "model": model},
                 dims=before.dims if before else None, materials=before.materials if before else None,
                 provenance=before.provenance if before else None)
        db.commit()
    except Exception:
        os.remove(path)
        raise
    return _sizes(db, asset, may, identity)


@router.delete("/assets/{uid}/geometry/model")
def remove_model(uid: str, scope: Literal["asset", "product_model"] = Query("asset"),
                 workspace_id: str = Depends(require_permission("modify")), grants=Depends(get_grants),
                 identity=Depends(get_identity), db: Session = Depends(get_db)):
    """Drawn again as it is without it. Its file stays among the record's attachments."""
    from app.routers.ledger import actor_of

    asset, target, may = _target(db, uid, scope, workspace_id, grants, identity)
    db.refresh(target, with_for_update=True)
    before = _definition(db, scope, target)
    if before is not None and (before.body or {}).get("model"):
        _replace(db, scope, target, actor_of(identity), body={k: v for k, v in before.body.items() if k != "model"},
                 dims=before.dims, materials=before.materials, provenance=before.provenance)
        db.commit()
    return _sizes(db, asset, may, identity)


@router.get("/geometry/blobs/{sha256}")
def geometry_blob(sha256: str, if_none_match: str | None = Header(default=None),
                  workspace_id: str = Depends(require_permission("read")), identity=Depends(get_identity),
                  db: Session = Depends(get_db)):
    """The file of a model, for whoever may see a record or a product model it draws now."""
    import os

    from fastapi.responses import FileResponse
    from sqlalchemy import select

    from app.models.asset import Asset
    from app.models.attachment import Attachment
    from app.models.geometry import GeometryDefinition as G

    may = _viewer(db, identity, workspace_id)
    for d in db.scalars(select(G).where(G.state == "confirmed", G.body["model"]["sha256"].astext == sha256)):
        target = db.get(Asset, d.target)
        file = db.get(Attachment, d.body["model"]["attachment"])
        if target is None or target.deleted_at is not None or file is None or not may(target) or not os.path.exists(file.storage_path):
            continue
        headers = {"ETag": f'"{sha256}"', "Cache-Control": "private, no-cache", "X-Content-Type-Options": "nosniff"}
        if if_none_match and f'"{sha256}"' in [t.strip() for t in if_none_match.split(",")]:
            return Response(status_code=304, headers=headers)
        return FileResponse(file.storage_path, media_type="model/gltf-binary", headers=headers)
    raise HTTPException(status_code=404, detail="Model not found")
