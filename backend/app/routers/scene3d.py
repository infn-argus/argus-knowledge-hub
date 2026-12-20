"""3D scenes for any renderer (docs/3d-architecture.md, app/scene/).

- `GET /v1/plans/{uid}/scene3d` — a floor plan as an `argus.scene/1.0` document: entities with poses in metres,
  their provenance and uncertainty, and compiled geometry; for this viewer, with what they may do. The same plan,
  records and permission check as `GET /v1/plans/{uid}/scene`, which stays as it is. Answers 304 to a matching
  `If-None-Match`.
- `GET /v1/assets/{uid}/geometry` — the geometry a record is drawn with, where it comes from (its own definition,
  its product model's, its type's, a built-in template or the generic box) and its compiled parts.
"""
from fastapi import APIRouter, Depends, Header, HTTPException, Query, Response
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


@router.get("/assets/{uid}/geometry")
def asset_geometry(uid: str, representation: str = Query("schematic"),
                   workspace_id: str = Depends(require_permission("read")), grants=Depends(get_grants),
                   identity=Depends(get_identity), db: Session = Depends(get_db)):
    """The geometry a record is drawn with, and where it comes from."""
    from app.scene import templates
    from app.scene.compiler import _bounds, _r
    from app.scene.library import Library
    from app.services import plan_layers
    from app.services.racks import units_of

    if representation not in templates.REPRESENTATIONS:
        raise HTTPException(status_code=422, detail=f"representation is one of {sorted(templates.REPRESENTATIONS)}")
    asset = _readable_asset(db, uid, workspace_id, grants)
    may = _viewer(db, identity, workspace_id)
    if not may(asset):
        raise HTTPException(status_code=404, detail="Asset not found")
    layer = plan_layers.layer_of(asset)
    element = plan_layers._beam_element(db, asset)
    if plan_layers._is_workstation(db, asset):
        tpl, params = "desk", {"own": {"uid": asset.uid, "key": asset.key, "name": asset.name, "type": asset.type},
                               "peripherals": plan_layers._peripherals(db, asset, may)}
    elif element:
        tpl, params = "beam_element", {"kind": element["kind"], "length": element.get("length")}
    elif layer == "racks":
        tpl, params = "rack", {"units": units_of(asset)}
    else:
        tpl, params = "generic", {"layer": layer}
    lib = Library(db, may)
    lib.prefetch([asset.uid])
    res = lib.resolve(asset.uid, tpl, params, representation)
    parts = _r(res.compiled_parts())
    return {"record": {"uid": asset.uid, "key": asset.key, "name": asset.name, "type": asset.type},
            "representation": representation, "resolved_from": res.resolved_from, "ref": res.ref(),
            "definition": res.definition, "dims": _r(res.compiled_dims()), "parts": parts, "bounds": _r(_bounds(parts)),
            "points": res.points}
