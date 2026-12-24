"""The scene compiler (docs/3d-architecture.md §5): a floor plan's records → an `argus.scene/1.0` document that any
renderer draws without deciding what anything looks like.

It reads the plan through `plan_layers.scene` — the same records, scale and permission check as
`GET /v1/plans/{uid}/scene`, which stays as it is — and adds, per entity, a pose in metres with its provenance and
uncertainty, and a geometry resolved by the Geometry Library (library.py) and compiled from declarative templates
(templates.py). `compile_view` is the pure part (fixtures call it with a scene view); `compile_plan` is the one the
API calls.
"""
from __future__ import annotations

import hashlib
import json
import math
from functools import lru_cache
from typing import Any, Callable, Optional

from app.scene import fabric as building, frames, placement, templates, waveguides
from app.scene.bounds import bounds as _bounds
from app.scene.expr import FUNCTIONS
from app.scene.library import Library, Resolved

CONTRACT = "argus.scene/1.0"
MARK_M = 0.5                     # half the side of a room's mark
# As the web colours relation types (scene3d.ts relationColour).
RELATION_PALETTE = ["#2563eb", "#dc2626", "#16a34a", "#9333ea", "#ea580c", "#0891b2", "#ca8a04", "#db2777",
                    "#4f46e5", "#0f766e"]
STYLES = {
    "selected": {"colour": "#f59e0b", "emissive": 0.55, "outline": True, "pin": True, "pin_colour": "#ea580c"},
    "hovered": {"colour": "#fbbf24", "emissive": 0.15, "outline": True},
    "related": {"colour": "#38bdf8", "emissive": 0.1, "outline": True},
    "search_hit": {"colour": "#22c55e", "emissive": 0.2, "outline": True},
    "has_open_ticket": {"colour": "#dc2626", "badge": "ticket"},
    "uncertain": {"opacity": 0.5, "badge": "uncertain"},
    "restricted_area": {"colour": "#b91c1c", "opacity": 0.25},
    "position_empty": {"colour": "#94a3b8", "opacity": 0.4, "dashed": True},
}


def _actions() -> dict:
    body = {"place_uid": "{placement.place_uid}", "level_uid": "{placement.level_uid}", "plan_uid": "{scene.plan_uid}",
            "x": "{input.x}", "y": "{input.y}", "rotation": "{input.rotation}"}
    request = {"method": "PUT", "path": "/v1/assets/{record.uid}/indoors", "body": body}
    return {
        "open": {"kind": "open_record", "label": "Open", "target": {"route": "/assets/{record.uid}"},
                 "applies_to": ["record"]},
        "move": {"kind": "api", "label": "Move", "mode": "drag_on_floor", "request": request,
                 "input": {"x": {"type": "number", "unit": "px", "frame": "plan"},
                           "y": {"type": "number", "unit": "px", "frame": "plan"},
                           "rotation": {"type": "number", "unit": "deg", "default": "{placement.rotation}"}},
                 "requires": "modify:objects", "applies_to": ["equipment"], "confirm": False},
        "turn": {"kind": "api", "label": "Turn", "mode": "turn", "request": request,
                 "input": {"x": {"type": "number", "unit": "px", "default": "{placement.x}"},
                           "y": {"type": "number", "unit": "px", "default": "{placement.y}"},
                           "rotation": {"type": "number", "unit": "deg", "step": 90}},
                 "requires": "modify:objects", "applies_to": ["equipment"], "confirm": False},
    }


def _r(v: Any) -> Any:
    """Rounded to the micrometre, so a document is the same each time it is compiled."""
    if isinstance(v, float):
        r = round(v, 6)
        return 0.0 if r == 0 else r
    if isinstance(v, list):
        return [_r(x) for x in v]
    if isinstance(v, dict):
        return {k: _r(x) for k, x in v.items()}
    return v


def _restricted(shape: dict) -> dict:
    """The state of a room or a zone that is not entered freely: why."""
    return {"state": {"restricted": shape["restricted"], "restricted_level": shape.get("restricted_level") or 1}} \
        if shape.get("restricted") else {}


def _incidents(view: dict, shown: set[str]) -> dict:
    """The open tickets on what the scene shows: on the record itself, or on what it is shown in (`at`: its rack)."""
    items = [{"entity": f"asset:{t['asset_uid'] if t['asset_uid'] in shown else t['shown_at']}",
              "at": f"asset:{t['shown_at']}", **{k: t.get(k) for k in ("uid", "key", "title", "state", "priority")}}
             for t in view.get("tickets") or []]
    return {"incidents": {"items": items}} if items else {}


def _uncertainty(view: dict, t: list[float], turned: Optional[bool], snapped: bool) -> dict:
    mpp = float(view["metres_per_px"])
    src = view.get("scale_from") or ("map" if view.get("scale_known") else "assumed")
    if src == "map":
        h = view.get("residual_m") if view.get("residual_m") is not None else 0.5
    elif src == "beamline":
        h = 0.1
    else:
        h = 0.25 * math.hypot(t[0], t[2])
    yaw = 0.05 if snapped else (0.02 if turned else math.pi / 4)
    return {"h_m": frames.quadrature(h, mpp / 2), "v_m": 0.05, "yaw_rad": yaw}


def compile_view(view: dict, library: Optional[Library] = None, *, placements: Optional[dict] = None,
                 can_move: Optional[Callable[[dict], bool]] = None, fabric: Optional[dict] = None,
                 room_shapes: Optional[dict[str, list]] = None) -> dict:
    """The scene document of a plan's scene view (the output of plan_layers.scene). `placements`: each item's
    confirmed placement ({uid, place_uid, level_uid, rotation, x, y}) by record uid, for provenance and the move
    action; `can_move(item)`: whether the viewer may move it. `fabric`: the walls, doors and windows its drawing
    shows, with the `floor_m` they stand on. `room_shapes`: the floor of rooms known by a point, by uid (metres)."""
    lib = library or Library()
    placements = placements or {}
    mpp = float(view["metres_per_px"])
    plan_id = f"plan:{view['uid']}"
    items, units = view.get("items", []), view.get("units", [])
    shapes = [*view.get("outlines", []), *(view.get("drawn_rooms") or [])]
    lib.prefetch([i["uid"] for i in items] + [u["uid"] for u in units] + [s["uid"] for s in [*shapes, *(view.get("room_points") or [])] if s.get("uid")] +
                 [r["uid"] for r in view.get("routes", []) if r.get("uid")])
    geometries: dict[str, dict] = {}
    entities: list[dict] = []

    def metres(x: float, y: float) -> list[float]:
        return [x * mpp, y * mpp]

    def geometry(res: Resolved) -> str:
        parts = _r(res.compiled_parts())
        key = json.dumps({"ref": res.ref(), "representation": res.representation, "parts": parts}, sort_keys=True)
        gid = "g:" + hashlib.sha256(key.encode()).hexdigest()[:16]
        if gid not in geometries:
            g = {"ref": res.ref(), "representation": res.representation, "parts": parts, "bounds": _bounds(parts)}
            if res.points:
                g["points"] = res.points
            if res.materials:
                g["materials"] = res.materials
            geometries[gid] = g
        return gid

    def entity(eid: str, kind: str, parent: str, res: Resolved, t: list[float], yaw: float, *, record=None,
               layer=None, provenance=None, uncertainty=None, **extra) -> dict:
        e = {"id": eid, "kind": kind, "parent": parent, "record": record, "layer": layer,
             "pose": {"t": t, "yaw": yaw, "provenance": provenance or {"source": "parametric"},
                      "uncertainty": uncertainty or {"h_m": 0.0, "v_m": 0.0, "yaw_rad": 0.0}},
             "geometry": {res.representation: geometry(res)}, "resolved_from": {res.representation: res.resolved_from}}
        if fine := lib.detail((record or {}).get("uid"), res):
            e["geometry"]["detailed"] = geometry(fine)
            e["resolved_from"]["detailed"] = fine.resolved_from
        d = res.compiled_dims()
        if d:
            e["dims"] = {**d, "from": res.resolved_from}
        if res.definition:
            e["definition"] = {res.representation: res.definition}
        e.update(extra)
        entities.append(e)
        return e

    def rec(x: dict) -> Optional[dict]:
        return {"uid": x["uid"], "key": x.get("key"), "name": x.get("name"), "type": x.get("type")} if x.get("uid") else None

    # Rooms and zones, from the map or the drawing ARGUS made.
    for n, s in enumerate(shapes):
        zone = s.get("layer") != "places"
        floor = s.get("floor_m") or 0
        res = lib.resolve(s.get("uid"), "room", {"points": [metres(x, y) for x, y in s["points"]], "zone": zone,
                                                 "floor": floor})
        eid = f"asset:{s['uid']}" if s.get("uid") else f"room:{view['uid']}/{n}"
        entity(eid, "zone" if zone else "room", plan_id, res, [0.0, floor if floor > 0 else 0.0, 0.0], 0.0,
               record=rec(s), layer=s.get("layer"), provenance={"source": "map_fit" if s in view.get("outlines", [])
                                                                else "plan_point"},
               flags={"selectable": bool(s.get("uid")), "area": True}, **_restricted(s),
               actions=["open"] if s.get("uid") else [])
    # Rooms known by a point only: the floor their walls close, else a mark where they are.
    for i in view.get("room_points") or []:
        x, z = metres(i["x"], i["y"])
        shape = (room_shapes or {}).get(i["uid"])
        points = shape or [[x + a * MARK_M, z + b * MARK_M] for a, b in ((-1, -1), (1, -1), (1, 1), (-1, 1))]
        res = lib.resolve(i["uid"], "room_floor", {"points": points, "mark": not shape})
        entity(f"asset:{i['uid']}", "room", plan_id, res, [0.0, float(i.get("floor_m") or 0), 0.0], 0.0, record=rec(i),
               layer="places", provenance={"source": "drawing" if shape else "plan_point"},
               flags={"selectable": True, "area": True}, **_restricted(i), actions=["open"])
    for r in view.get("routes", []):
        res = lib.resolve(r.get("uid"), "route", {"points": [metres(x, y) for x, y in r["points"]]})
        entity(f"asset:{r['uid']}", "route", plan_id, res, [0.0, 0.0, 0.0], 0.0, record=rec(r), layer=r.get("layer"),
               provenance={"source": "map_fit"}, flags={"selectable": True}, actions=["open"])

    # Records standing on the plan; racks with their units in them.
    units_of: dict[str, list[dict]] = {}
    for u in units:
        units_of.setdefault(u["rack_uid"], []).append(u)
    axis = placement.beam_axis(items, mpp)
    beam_tpl = templates.get("beam_element")
    pipe_points = []
    faces = building.faces(fabric) if fabric else []
    for i in items:
        x, y, rotation, snapped = placement.on_beam(i, axis, mpp)
        floor = i.get("floor_m") or 0
        t = [x * mpp, float(floor), y * mpp]
        yaw = frames.yaw_of(rotation)
        if i.get("shape") == "desk":
            kind, res = "workstation", lib.resolve(i["uid"], "desk", {"own": rec(i), "peripherals": i.get("peripherals") or []})
        elif i.get("element"):
            el = i["element"]
            kind, res = "beam_element", lib.resolve(i["uid"], "beam_element", {"kind": el["kind"], "length": el.get("length")})
        elif i.get("layer") == "racks":
            kind, res = "rack", lib.resolve(i["uid"], "rack", {"units": (i.get("rack") or {}).get("units")})
        else:
            kind = {"fixed": "fixed", "devices": "equipment"}.get(i.get("layer"), "generic")
            res = lib.resolve(i["uid"], "generic", {"layer": i.get("layer")})
        hung = None
        if faces and res.template and res.template["id"] in building.HUNG and res.params.get("unit_kind") != "ducted" \
                and abs(floor - fabric["floor_m"]) < 0.01:
            hung = placement.against_wall(t[0], t[2], (res.compiled_dims() or {}).get("d", 0.2), faces,
                                          yaw if i.get("turned") else None)
            if hung:
                t, yaw = [hung[0], t[1], hung[1]], hung[2]
        pl = placements.get(i["uid"])
        movable = bool(can_move and can_move(i)) and not i.get("on_plan")
        extra: dict[str, Any] = {}
        if i.get("on_plan"):
            extra["on_plan"] = i["on_plan"]
        if pl:
            extra["placement"] = {k: pl.get(k) for k in ("uid", "place_uid", "level_uid", "rotation", "x", "y")}
        e = entity(f"asset:{i['uid']}", kind, plan_id, res, t, yaw, record=rec(i), layer=i.get("layer"),
                   provenance={"source": "plan_point", "record": f"indoor_placement:{pl['uid']}" if pl else None,
                               **({"snapped_to_beam": True} if snapped else {}),
                               **({"against_wall": True} if hung else {})},
                   uncertainty=_uncertainty(view, t, i.get("turned"), snapped), role="equipment",
                   flags={"selectable": True, "movable": movable, "turnable": movable},
                   state={"tickets": i.get("tickets", 0), "activities": i.get("activities", 0),
                          **({"empty": True} if i.get("empty") else {}), **_restricted(i).get("state", {})},
                   actions=["open", *(["move", "turn"] if movable else [])], **extra)
        if kind == "beam_element" and i["element"].get("s") is not None:
            pipe_points.append((i["element"], [t[0], templates.value(beam_tpl, {}, "beam_y") + floor, t[2]]))
        if kind == "rack":
            rack_tpl = res.template if res.template and "unit" in (res.template.get("slots") or {}) else templates.get("rack")
            rack_params = res.params if rack_tpl is res.template else {"units": (i.get("rack") or {}).get("units")}
            for u in units_of.get(i["uid"], []):
                ut, uyaw, child = templates.slot(rack_tpl, rack_params, "unit", {
                    "start_u": u.get("start_u"), "height_u": u.get("height_u"), "face": u.get("face"),
                    "kind": u.get("kind"), "type": u.get("type") or ""})
                ures = lib.resolve(u["uid"], "rack_unit", child)
                entity(f"asset:{u['uid']}", "rack_unit", e["id"], ures, ut, uyaw, record=rec(u), layer="racks",
                       provenance={"source": "rack_mounting", "record": f"asset:{u['rack_uid']}"},
                       uncertainty={"h_m": 0.01, "v_m": 0.0222, "yaw_rad": 0.0}, role="equipment",
                       flags={"selectable": True, "movable": False, "turnable": False},
                       mounting={"start_u": u.get("start_u"), "height_u": u.get("height_u"), "face": u.get("face"),
                                 "kind": u.get("kind")}, actions=["open"])

    # The floor of an upper floor where no room is drawn, and the beam pipe.
    for s in placement.floor_slabs([(metres(i["x"], i["y"]), i.get("floor_m") or 0) for i in items],
                                   [o.get("floor_m") or 0 for o in shapes]):
        w, d = s["x1"] - s["x0"], s["z1"] - s["z0"]
        entity(f"slab:{view['uid']}/{s['floor']:g}", "slab", plan_id, lib.resolve(None, "slab", {"w": w, "d": d}),
               [s["x0"] + w / 2, float(s["floor"]), s["z0"] + d / 2], 0.0, layer="places",
               flags={"selectable": False}, actions=[])
    pipes = [seg for on in placement.by_path(pipe_points, lambda p: p[0])
             for seg in placement.pipe_segments([(el["s"], at) for el, at in on],
                                                placement.DRIFT_M if on[-1][0].get("path") else placement.REACH_M)]
    for n, (a, b) in enumerate(pipes):
        entity(f"pipe:{view['uid']}/{n}", "beam_pipe", plan_id,
               lib.resolve(None, "beam_pipe", {"to": [b[k] - a[k] for k in range(3)]}), list(a), 0.0, layer="beamline",
               provenance={"source": "beam_model"}, flags={"selectable": False}, actions=[])

    # Waveguides run from the klystron that feeds what they connect to, to it.
    for eid, parts in waveguides.runs(entities, view.get("relations", []),
                                       {f"asset:{i['uid']}": i["element"] for i in items if i.get("element")}).items():
        e = next(x for x in entities if x["id"] == eid)
        gid = "g:" + hashlib.sha256(json.dumps([eid, _r(parts)]).encode()).hexdigest()[:16]
        geometries[gid] = {"ref": "waveguide_run@1", "representation": "detailed", "parts": _r(parts), "bounds": _r(_bounds(parts))}
        e["geometry"]["detailed"], e["resolved_from"]["detailed"] = gid, "parametric"

    # The building around them, as its drawing shows it.
    for kind, found in (building.boxes(fabric) if fabric else {}).items():
        if found:
            entity(f"{kind}:{view['uid']}", kind, plan_id, lib.resolve(None, "plan_walls", {"boxes": found}),
                   [0.0, float(fabric["floor_m"]), 0.0], 0.0, layer="walls", provenance={"source": "drawing"},
                   flags={"selectable": False}, actions=[])

    fw, fd = view["width_px"] * mpp, view["height_px"] * mpp
    # Records that are parts of another entity's geometry (a monitor on a desk), named for the renderer to show
    # what was picked: only those the view gave (the viewer may see them).
    own = {e["record"]["uid"] for e in entities if e.get("record")}
    used = {p["record"] for g in geometries.values() for p in g["parts"] if p.get("record")}
    records = {}
    for i in items:
        for p in i.get("peripherals") or []:
            if p.get("uid") in used and p["uid"] not in own:
                records[p["uid"]] = rec(p)
    doc = {
        "contract": CONTRACT,
        "scene": {"id": plan_id, "name": view.get("name"), "plan_uid": view["uid"], "variant": "current",
                  "as_of": None, "configuration": None},
        "revision": {"etag": None, "counter": None},
        "frame": {"id": plan_id, "kind": "plan", "units": "m", "axes": "right-handed, +Y up, objects face -Z",
                  "scale": {"metres_per_px": mpp, "from": view.get("scale_from") or
                            ("map" if view.get("scale_known") else "assumed")},
                  "extent": {"w": fw, "d": fd},
                  "to_site": frames.plan_to_site(view.get("transform"), mpp, view.get("residual_m"))},
        "representations": ["schematic", *(["detailed"] if any("detailed" in e["geometry"] for e in entities) else [])],
        "layers": [{"id": la["id"], "label": la.get("label", la["id"]), "on": bool(la.get("on", True))}
                   for la in view.get("layers", [])] +
                  ([{"id": "walls", "label": "Walls and doors", "on": True}] if fabric else []),
        "materials": {},
        "geometries": geometries,
        "entities": entities,
        "records": dict(sorted(records.items())),
        "overlays": {"relations": _relations(view), **_incidents(view, {e["id"][6:] for e in entities})},
        "actions": _actions(),
        "styles": STYLES,
        "views": {"default": _default_view(plan_id, fw, fd)},
    }
    doc = _r(doc)
    doc["revision"]["etag"] = hashlib.sha256(json.dumps(doc, sort_keys=True).encode()).hexdigest()[:32]
    return doc


def _relations(view: dict) -> dict:
    """Relations between what the scene shows, with the point each ends on: the middle of a record's body, of a
    unit in its rack, or the centre of a shape (as the web drew them, scene3d.ts anchors)."""
    mpp = float(view["metres_per_px"])
    generic, rack_tpl = templates.get("generic"), templates.get("rack")
    anchors: dict[str, list[float]] = {}
    by_uid = {}
    for i in view.get("items", []):
        by_uid[i["uid"]] = i
        floor = i.get("floor_m") or 0
        if i.get("layer") == "racks":
            y = 0.1 + templates.value(rack_tpl, {"units": (i.get("rack") or {}).get("units")}, "h") / 2
        else:
            y = templates.value(generic, {"layer": i.get("layer")}, "y")
        anchors[i["uid"]] = [i["x"] * mpp, y + floor, i["y"] * mpp]
    for u in view.get("units", []):
        rack = anchors.get(u["rack_uid"])
        if rack is None:
            continue
        item = by_uid.get(u["rack_uid"]) or {}
        params = {"units": (item.get("rack") or {}).get("units")}
        at, _, _ = templates.slot(rack_tpl, params, "unit", {"start_u": u.get("start_u"), "height_u": u.get("height_u"),
                                                           "face": u.get("face"), "kind": u.get("kind"), "type": ""})
        anchors[u["uid"]] = [rack[0], at[1] + (item.get("floor_m") or 0), rack[2] + at[2]]
    for s in [*view.get("outlines", []), *view.get("routes", []), *(view.get("drawn_rooms") or [])]:
        if not s.get("uid") or s["uid"] in anchors or not s.get("points"):
            continue
        cx = sum(p[0] for p in s["points"]) / len(s["points"])
        cz = sum(p[1] for p in s["points"]) / len(s["points"])
        anchors[s["uid"]] = [cx * mpp, 0.2, cz * mpp]
    return {
        "anchors": {f"asset:{uid}": p for uid, p in anchors.items()},
        "items": [{"from": f"asset:{r['from']}", "to": f"asset:{r['to']}", "type": r["type"],
                   "colour": FUNCTIONS["hash_pick"](r["type"], RELATION_PALETTE, 31)} for r in view.get("relations", [])],
    }


def _default_view(plan_id: str, fw: float, fd: float, aspect: float = 16 / 9) -> dict:
    """Today's opening view: the whole floor from the south and about 55° above it. `fit` lets a client place the
    camera for its own aspect; `pose` is that placement at 16:9."""
    fov = math.radians(45)
    half = fov / 2
    dist = 1.18 * max((fw / 2) / (math.tan(half) * aspect), (fd / 2) / math.tan(half) * 0.75)
    look = math.atan2(0.82, 0.57)            # below the horizontal, towards the target
    a = -look
    return {"camera": {
        "frame": plan_id,
        "pose": {"t": [fw / 2, dist * 0.82, fd / 2 + dist * 0.57], "q": [math.sin(a / 2), 0.0, 0.0, math.cos(a / 2)]},
        "target": [fw / 2, 0.0, fd / 2],
        "projection": {"kind": "perspective", "fov_y_rad": fov, "near": 0.1, "far": 5000.0},
        "fit": {"extent": [fw, fd], "margin": 1.18, "depth_weight": 0.75, "direction": [0.0, 0.82, 0.57],
                "reference_aspect": aspect},
    }}


def compile_plan(db, plan, may: Callable, *, may_read_tickets: Callable[[str], bool],
                 may_modify: Callable[[str], bool], activities_of=None) -> dict:
    """The scene document of a floor plan for this viewer: `may(asset)` what they may see (the same check as
    /scene), `may_modify(workspace)` whether they may move records there."""
    from app.db import keeping
    with keeping(db):
        return _compile_plan(db, plan, may, may_read_tickets, may_modify, activities_of)


def _compile_plan(db, plan, may, may_read_tickets, may_modify, activities_of) -> dict:
    from sqlalchemy import select

    from app.models.indoor import IndoorPlacement
    from app.services import plan_layers

    view = plan_layers.scene(db, plan, may, may_read_tickets=may_read_tickets, activities_of=activities_of)
    uids = [i["uid"] for i in view["items"]]
    placements = {}
    if uids:
        for p in db.scalars(select(IndoorPlacement).where(IndoorPlacement.asset_uid.in_(uids),
                                                          IndoorPlacement.state == "confirmed")):
            placements[p.asset_uid] = {"uid": p.uid, "place_uid": p.place_uid, "level_uid": p.level_uid,
                                       "rotation": p.rotation_deg, "x": p.plan_x, "y": p.plan_y}
    workspace_of = {}
    if uids:
        from app.models.asset import Asset
        workspace_of = dict(db.execute(select(Asset.uid, Asset.workspace_id).where(Asset.uid.in_(uids))).all())
    fabric = _fabric(db, plan, view)
    return compile_view(view, Library(db, may), placements=placements, fabric=fabric,
                        room_shapes=_room_shapes(fabric, view),
                        can_move=lambda i: bool(workspace_of.get(i["uid"])) and may_modify(workspace_of[i["uid"]]))


def _fabric(db, plan, view: dict) -> Optional[dict]:
    """The walls, doors and windows of the plan's drawing, on its floor; none while its scale is a guess."""
    from app.models.indoor import PlaceLevel
    from app.services import plan_layers, plan_walls

    if not view.get("scale_known"):
        return None
    read = plan_walls.of_plan(plan, float(view["metres_per_px"]))
    if not read:
        return None
    level = db.get(PlaceLevel, plan.level_uid) if plan.level_uid else None
    return {**read, "height": (level.height_m if level else None) or read.get("height"),
            "floor_m": plan_layers.floor_height(db, plan.level_uid)}


def _room_shapes(fabric: Optional[dict], view: dict) -> dict[str, list]:
    if not fabric:
        return {}
    mpp = float(view["metres_per_px"])
    # Only the rooms of the floor the walls stand on: another floor's would end at walls that are not theirs.
    points = {i["uid"]: [i["x"] * mpp, i["y"] * mpp] for i in view["room_points"]
              if abs((i.get("floor_m") or 0) - fabric["floor_m"]) < 0.01}
    return _closed(json.dumps(fabric, sort_keys=True), json.dumps(points, sort_keys=True))


@lru_cache(maxsize=32)
def _closed(fabric: str, points: str) -> dict[str, list]:
    from app.services import plan_walls
    return plan_walls.rooms(json.loads(fabric), json.loads(points))
