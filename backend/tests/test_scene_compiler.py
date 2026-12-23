"""The scene compiler and the Geometry Library core (docs/3d-architecture.md, roadmap P0–P1).

* Contract: every fixture's compiled scene, and a live `scene3d` answer, validate against
  docs/scene/argus.scene-1.schema.json; the built-in templates against argus.geometry-template-1.schema.json.
* Golden: the compiler's output for each fixture equals the committed docs/scene/fixtures/*.scene.json.
* Parity: composed to world space, it matches what the web drew by itself before it (*.legacy.json, kept as they were
  written then; after an intended change of how something looks, correct them by hand) to a millimetre.
* Transforms, templates, the expression language, the library's resolution order, permissions and the endpoints.

Regenerate the golden files after an intended change with SCENE_FIXTURES_WRITE=1.
"""
import json
import math
import os
import uuid
from pathlib import Path

import jsonschema
import pytest
from fastapi.testclient import TestClient

from app.scene import compiler, expr, frames, placement, templates
from app.scene.library import Library

from app.main import app as main_app  # noqa: E402

client = TestClient(main_app)


def _scene_dir() -> Path:
    for d in (Path(__file__).resolve().parents[2] / "docs" / "scene", Path("/docs/scene")):
        if (d / "argus.scene-1.schema.json").exists():
            return d
    raise RuntimeError("docs/scene not found (mounted at /docs in CI)")


DIR = _scene_dir()
FIXTURES = sorted((DIR / "fixtures").glob("*.view.json"))
SCHEMA = json.loads((DIR / "argus.scene-1.schema.json").read_text())
TEMPLATE_SCHEMA = json.loads((DIR / "argus.geometry-template-1.schema.json").read_text())
MM, MRAD = 1e-3, 1e-3


def _validate(doc: dict, schema: dict = SCHEMA) -> None:
    jsonschema.Draft202012Validator(schema).validate(doc)


# --------------------------------------------------------------------------- contract and golden files

def test_there_are_fixtures_and_the_schemas_are_valid():
    assert len(FIXTURES) >= 4
    jsonschema.Draft202012Validator.check_schema(SCHEMA)
    jsonschema.Draft202012Validator.check_schema(TEMPLATE_SCHEMA)


def test_the_built_in_templates_follow_their_schema():
    for t in templates.builtin().values():
        _validate(t, TEMPLATE_SCHEMA)


@pytest.mark.parametrize("fixture", FIXTURES, ids=lambda p: p.name)
def test_each_fixture_compiles_to_its_golden_scene_which_follows_the_contract(fixture):
    doc = compiler.compile_view(json.loads(fixture.read_text()))
    _validate(doc)
    golden = fixture.with_name(fixture.name.replace(".view.json", ".scene.json"))
    if os.environ.get("SCENE_FIXTURES_WRITE"):
        golden.write_text(json.dumps(doc, indent=1, sort_keys=True) + "\n")
    assert doc == json.loads(golden.read_text())
    assert compiler.compile_view(json.loads(fixture.read_text()))["revision"]["etag"] == doc["revision"]["etag"]


# --------------------------------------------------------------------------- parity with the web's drawing

def _world(doc: dict) -> dict:
    """The compiled scene in world space, in the shape of the web's *.legacy.json."""
    by_id = {e["id"]: e for e in doc["entities"]}

    def pose(e):
        t, yaw = e["pose"]["t"], e["pose"].get("yaw", 0.0)
        parent = by_id.get(e["parent"])
        return frames.compose(pose(parent), (t, yaw)) if parent else (t, yaw)

    out = {"bodies": [], "extrusions": [], "polylines": [], "tubes": [], "anchors": {}}
    kinds = {"walls": "room", "area": "zone", "slab": "room_slab"}
    for e in doc["entities"]:
        t, yaw = pose(e)
        own = (e.get("record") or {}).get("uid")
        for p in doc["geometries"][e["geometry"]["schematic"]]["parts"]:
            if p["prim"] in ("box", "cylinder", "plane"):
                owner = p["record"] if p.get("record") and p["record"] != own else own
                out["bodies"].append({"owner": owner, "part": p["part"], "prim": p["prim"],
                                      "centre": frames.apply(t, yaw, p.get("at", [0, 0, 0])), "size": p["size"],
                                      "yaw": yaw + p.get("yaw", 0.0), "colour": p["colour"],
                                      "opacity": p.get("opacity", 1)})
            elif p["prim"] == "extrusion":
                out["extrusions"].append({"owner": own, "kind": kinds[p["part"]],
                                          "points": [[x + t[0], z + t[2]] for x, z in p["points"]],
                                          "base_y": t[1] + p["base"], "height": p["height"]})
            elif p["prim"] == "polyline":
                out["polylines"].append({"owner": own, "points": [frames.apply(t, yaw, q) for q in p["points"]]})
            elif p["prim"] == "tube":
                out["tubes"].append({"from": frames.apply(t, yaw, p["from"]), "to": frames.apply(t, yaw, p["to"]),
                                     "radius": p["radius"]})
    out["anchors"] = {k.split(":", 1)[1]: v for k, v in doc["overlays"]["relations"]["anchors"].items()}
    return out


def _close(a, b, tol=MM):
    return len(a) == len(b) and all(abs(x - y) <= tol for x, y in zip(a, b))


def _angle(a, b):
    d = (a - b) % (2 * math.pi)
    return min(d, 2 * math.pi - d)


def _key(b):
    return (b["owner"] or "", b["part"], tuple(round(c, 2) for c in b["centre"]))


@pytest.mark.parametrize("fixture", FIXTURES, ids=lambda p: p.name)
def test_the_compiled_scene_matches_what_the_web_drew_by_itself(fixture):
    legacy = json.loads(fixture.with_name(fixture.name.replace(".view.json", ".legacy.json")).read_text())
    got = _world(compiler.compile_view(json.loads(fixture.read_text())))
    want_bodies, got_bodies = sorted(legacy["bodies"], key=_key), sorted(got["bodies"], key=_key)
    assert len(got_bodies) == len(want_bodies), (len(got_bodies), len(want_bodies))
    for g, w in zip(got_bodies, want_bodies):
        where = f"{w['owner']} {w['part']}"
        assert (g["owner"], g["part"], g["prim"], g["colour"]) == (w["owner"], w["part"], w["prim"], w["colour"]), where
        assert _close(g["centre"], w["centre"]) and _close(g["size"], w["size"]), (where, g, w)
        assert _angle(g["yaw"], w["yaw"]) <= MRAD and abs(g["opacity"] - w["opacity"]) < 1e-9, (where, g, w)
    assert len(got["extrusions"]) == len(legacy["extrusions"])
    for g, w in zip(sorted(got["extrusions"], key=lambda x: (x["owner"] or "", x["kind"])),
                    sorted(legacy["extrusions"], key=lambda x: (x["owner"] or "", x["kind"]))):
        assert (g["owner"], g["kind"]) == (w["owner"], w["kind"])
        assert all(_close(p, q) for p, q in zip(g["points"], w["points"])) and len(g["points"]) == len(w["points"])
        assert abs(g["base_y"] - w["base_y"]) <= MM and abs(g["height"] - w["height"]) <= MM
    assert [p["owner"] for p in got["polylines"]] == [p["owner"] for p in legacy["polylines"]]
    for g, w in zip(got["polylines"], legacy["polylines"]):
        assert all(_close(p, q) for p, q in zip(g["points"], w["points"]))
    assert len(got["tubes"]) == len(legacy["tubes"])
    for g, w in zip(got["tubes"], legacy["tubes"]):
        assert _close(g["from"], w["from"]) and _close(g["to"], w["to"]) and abs(g["radius"] - w["radius"]) < 1e-9
    assert set(got["anchors"]) == set(legacy["anchors"])
    for k, w in legacy["anchors"].items():
        assert _close(got["anchors"][k], w), k


# --------------------------------------------------------------------------- racks of any capacity

U_M, RACK_BASE = 0.04445, 0.1


def _pdu_and_unit(units):
    rack = templates.get("rack")
    def at(**mounted):
        t, _, child = templates.slot(rack, {"units": units}, "unit", {"start_u": None, "height_u": None, "face": None,
                                                                      "kind": None, "type": "", **mounted})
        return t, child["height"]
    return at(height_u=0, face="rear", kind="zero_u"), at(start_u=12, height_u=1, face="front", kind="device")


@pytest.mark.parametrize("units", [12, 24, 42, 48])
def test_a_cabinet_is_as_tall_as_its_units(units):
    d = templates.dims(templates.get("rack"), {"units": units})
    assert d["h"] == pytest.approx(units * U_M + 0.1) and d["w"] == 0.6


@pytest.mark.parametrize("units", [None, 0, -1, 101, 12.5, math.nan, math.inf, "12"])
def test_a_cabinet_is_two_metres_when_its_units_are_not_known(units):
    assert templates.dims(templates.get("rack"), {"units": units})["h"] == 2.0


def test_what_has_no_unit_stays_inside_a_short_cabinet_and_u12_is_as_high_in_any():
    (pdu, tall), u12 = _pdu_and_unit(12)
    h = templates.dims(templates.get("rack"), {"units": 12})["h"]
    assert RACK_BASE - 1e-9 <= pdu[1] - tall / 2 and pdu[1] + tall / 2 <= RACK_BASE + h + 1e-9
    assert pdu[2] > 0 > u12[0][2]                                 # on the rear, and on the front
    assert u12[0][1] == pytest.approx(RACK_BASE + 11.5 * U_M)
    assert _pdu_and_unit(42)[1] == u12


# --------------------------------------------------------------------------- transforms

def test_a_placement_faces_the_way_its_rotation_says_clockwise_from_the_plans_up():
    assert _close(frames.facing(frames.yaw_of(0)), [0, 0, -1], 1e-12)        # the plan's up is -Z
    assert _close(frames.facing(frames.yaw_of(90)), [1, 0, 0], 1e-12)        # clockwise seen from above: +X
    assert _close(frames.facing(frames.yaw_of(180)), [0, 0, 1], 1e-12)
    assert _close(frames.facing(frames.yaw_of(270)), [-1, 0, 0], 1e-12)


def test_poses_compose_along_the_chain_and_agree_with_their_matrices():
    plan_rack = ([4.0, 3.5, 2.0], frames.yaw_of(90))             # a rack on an upper floor, facing +X
    rack_unit = ([0.24, 1.0, -0.15], 0.0)                         # a unit at the front, near the side
    t, yaw = frames.compose(plan_rack, rack_unit)
    # The rack's front (-Z) faces +X, so the unit's front offset goes towards +X and its side offset towards +Z.
    assert _close(t, [4.15, 4.5, 2.24], 1e-12) and abs(yaw - frames.yaw_of(90)) < 1e-12
    m = frames.matrix(*plan_rack)
    assert _close(frames.transform_point(m, rack_unit[0]), t, 1e-12)


def test_a_placed_plan_reaches_the_map_through_its_site_frame():
    v = json.loads((DIR / "fixtures" / "annex-desks.view.json").read_text())
    doc = compiler.compile_view(v)
    site = doc["frame"]["to_site"]
    assert site["shear"] < 1e-4 and site["scale_error"] < 1e-4 and abs(site["plan_x_heading_deg"] - 100) < 1e-3
    t = v["transform"]
    for px, py in ((0, 0), (500, 300), (1200, 800)):
        plan_m = [px * v["metres_per_px"], 0.0, py * v["metres_per_px"]]
        lon, lat = frames.site_to_lonlat(site["site"], frames.transform_point(site["matrix"], plan_m))
        want = (t["a"] * px + t["b"] * py + t["c"], t["d"] * px + t["e"] * py + t["f"])
        # A centimetre is about 1e-7 degrees.
        assert abs(lon - want[0]) < 1.5e-7 and abs(lat - want[1]) < 1e-7, (px, py, lon, lat, want)


def test_a_skewed_fit_is_reported_not_hidden():
    site = frames.plan_to_site({"a": 2.4e-7, "b": 4e-8, "c": 26.05, "d": -3e-8, "e": -1.8e-7, "f": 44.35}, 0.02, 0.3)
    assert site["shear"] > 0.1


def test_uncertainty_follows_where_the_scale_comes_from():
    assumed = {"metres_per_px": 0.1, "scale_from": "assumed"}
    near, far = (compiler._uncertainty(assumed, [x, 0, 0], True, False)["h_m"] for x in (1.0, 50.0))
    assert far > near * 10
    mapped = compiler._uncertainty({"metres_per_px": 0.02, "scale_from": "map", "residual_m": 0.3}, [50, 0, 0], True, False)
    assert abs(mapped["h_m"] - math.hypot(0.3, 0.01)) < 1e-9
    assert compiler._uncertainty(assumed, [0, 0, 0], None, False)["yaw_rad"] > 0.5        # a facing never said


# --------------------------------------------------------------------------- templates and expressions

def test_the_expression_language_computes_and_refuses_anything_else():
    env = {"units": 42, "items": [{"kind": "monitor", "uid": "m"}, {"kind": "printer", "uid": "p"}]}
    assert expr.evaluate("units * 0.04445 + 0.1 if is_int(units) and 1 <= units <= 100 else 2.0", env) == \
        pytest.approx(42 * 0.04445 + 0.1)
    assert expr.evaluate("len(pick(items, 'kind', 'monitor'))", env) == 1
    assert expr.evaluate("items[1].uid", env) == "p"
    assert expr.evaluate("None < 3", {}) is False
    for bad in ("__import__('os')", "units.__class__", "open('/etc/passwd')", "(lambda: 1)()",
                "[x for x in items]", "{'a': 1}", "exec('1')", "a := 1", "x" * 500):
        with pytest.raises(expr.ExprError):
            expr.evaluate(bad, env)


def test_a_template_with_an_unsafe_or_unknown_part_is_refused_when_loaded():
    base = {"id": "t", "version": 1, "representation": "schematic", "params": {}}
    with pytest.raises(templates.TemplateError):
        templates.check({**base, "parts": [{"part": "x", "prim": "box", "size": ["__import__('os')", 1, 1]}]})
    with pytest.raises(templates.TemplateError):
        templates.check({**base, "parts": [{"part": "x", "prim": "sphere"}]})
    with pytest.raises(templates.TemplateError):
        templates.check({**base, "representation": "artistic", "parts": []})


def test_templates_repeat_choose_and_place_children():
    desk = templates.get("desk")
    four = templates.parts(desk, {"own": {"uid": "w"}, "peripherals": [{"uid": f"m{i}", "kind": "monitor"} for i in range(4)]})
    screens = [p for p in four if p["part"] == "screen"]
    assert len(screens) == 4 and {p["record"] for p in screens} == {"m0", "m1", "m2", "m3"}
    assert sorted({round(p["at"][1], 3) for p in screens}) == [1.06, 1.44]                 # two rows of two
    beam = templates.get("beam_element")
    assert [p["part"] for p in templates.parts(beam, {"kind": "screen"})] == ["screen", "actuator"]
    assert [p["part"] for p in templates.parts(beam, {"kind": "wiggler"})] == ["element"]   # the default
    rack = templates.get("rack")
    at, _, child = templates.slot(rack, {"units": 42}, "unit",
                                  {"start_u": 1, "height_u": 2, "face": "front", "kind": "device", "type": "Server"})
    assert _close(at, [0, 0.1 + 0.04445, -0.15], 1e-9) and child["height"] == pytest.approx(2 * 0.04445)


def test_the_pipe_and_the_beam_axis_follow_s():
    items = [{"x": 0, "y": 0, "element": {"kind": "bpm", "s": 1}}, {"x": 100, "y": 0, "element": {"kind": "bpm", "s": 2}},
             {"x": 50, "y": 4, "turned": False, "element": {"kind": "screen", "s": None}}]
    axis = placement.beam_axis(items, 0.01)
    x, y, rot, snapped = placement.on_beam(items[2], axis, 0.01)
    assert snapped and (x, y) == (50, 0) and rot == 90


# --------------------------------------------------------------------------- the library, with records

from tests.test_plan_layers import _unit  # noqa: E402
from tests.test_spatial import world  # noqa: E402,F401
from tests.test_indoor import cp, png  # noqa: E402


def _define(ws, scope, target, body, state="confirmed", representation="schematic"):
    from app.db import SessionLocal
    from app.models.geometry import GeometryDefinition
    db = SessionLocal()
    d = GeometryDefinition(uid=str(uuid.uuid4()), workspace_id=ws, scope=scope, target=target, body=body,
                           state=state, representation=representation)
    db.add(d)
    db.commit()
    uid = d.uid
    db.close()
    return uid


def test_geometry_resolves_from_the_record_then_its_model_then_its_type_then_the_template(world):
    from app.db import SessionLocal
    from app.models.asset import Relation
    w = world
    rack, model = _unit(w, "Rack G1", "Rack"), _unit(w, "Cabinet model 48U", "Product Model")
    db = SessionLocal()
    db.add(Relation(workspace_id=w["ws"], from_asset_uid=rack, to_asset_uid=model, relation_type="instance of"))
    db.commit()
    db.close()

    def resolved(may=None):
        db = SessionLocal()
        lib = Library(db, may)
        lib.prefetch([rack])
        r = lib.resolve(rack, "rack", {"units": 42})
        db.close()
        return r

    assert resolved().resolved_from == "parametric"
    _define(w["ws"], "asset_type", "Rack", {"template": "rack", "params": {"units": 47}})
    _define(w["ws"], "asset", rack, {"template": "rack", "params": {"units": 12}}, state="proposed")   # not yet
    r = resolved()
    assert r.resolved_from == "asset_type" and r.params["units"] == 47
    _define(w["ws"], "product_model", model, {"template": "rack", "params": {"units": "=48"}})
    assert resolved().params["units"] == 48 and resolved().resolved_from == "product_model"
    # A model the viewer may not see is not used.
    assert resolved(may=lambda a: a.uid != model).resolved_from == "asset_type"
    _define(w["ws"], "asset", rack, {"parts": [{"part": "custom", "prim": "box", "size": [1, 2, 1], "at": [0, 1, 0],
                                                "colour": "#123456"}]})
    r = resolved()
    assert r.resolved_from == "asset" and r.compiled_parts()[0]["part"] == "custom"


def test_building_plant_is_drawn_by_its_type_with_its_own_values():
    from types import SimpleNamespace

    from app.scene.library import TYPE_TEMPLATES
    for tid, _ in TYPE_TEMPLATES.values():
        t = templates.get(tid)
        assert templates.parts(t, {}) and templates.dims(t, {})
    lib = Library()

    def drawn(type_name, above=(), **attributes):
        lib._assets["u"] = SimpleNamespace(uid="u", workspace_id="w", attributes=attributes)
        lib._lineage["u"] = [("w", n) for n in (type_name, *above)]
        return lib.resolve("u", "generic", {"layer": "fixed"})

    indoor, outdoor = drawn("Air Conditioner"), drawn("Air Conditioner", unit_kind="outdoor")
    assert indoor.resolved_from == "parametric" and [p["part"] for p in indoor.compiled_parts()] == ["body", "outlet"]
    assert "fan" in [p["part"] for p in outdoor.compiled_parts()]
    assert drawn("Air Conditioner", unit_kind="Outdoor unit").compiled_parts() == outdoor.compiled_parts()   # as recorded
    assert len(drawn("Radiator", n_sections=6).compiled_parts()) == 7
    assert len(drawn("Radiator", n_sections=-3).compiled_parts()) == 11              # a value that makes no sense
    assert drawn("Wall radiator", above=("Radiator",)).template["id"] == "radiator"    # a workspace's own subtype
    assert drawn("Pump").resolved_from == "generic"
    # What the record is placed as wins: a desk or a rack is not redrawn by its type.
    assert lib.resolve("u", "rack", {"units": 42}).template["id"] == "rack"


def test_the_endpoints_serve_the_scene_for_the_viewer_with_an_etag(world):
    w, h = world, world["headers"]
    hall = _unit(w, "Hall S", "Building")
    plan = client.post(f"/v1/assets/{hall}/plans", headers=h, data={"name": "Hall S plan"},
                       files={"file": ("hall.png", png(), "image/png")}).json()
    assert client.put(f"/v1/plans/{plan['uid']}/placement", headers=h,
                      json={"points": [cp(0, 0), cp(1000, 0), cp(0, 500)]}).status_code == 200
    rack, server = _unit(w, "Rack S1", "Rack"), _unit(w, "Panel S1", "Switchboard")
    for uid, x, y in ((rack, 100, 100), (server, 300, 200)):
        assert client.put(f"/v1/assets/{uid}/indoors", headers=h, json={"place_uid": hall, "plan_uid": plan["uid"],
                                                                         "x": x, "y": y, "rotation": 90}).status_code == 200
    r = client.get(f"/v1/plans/{plan['uid']}/scene3d", headers=h)
    assert r.status_code == 200, r.text
    doc = r.json()
    _validate(doc)
    ents = {e["id"]: e for e in doc["entities"]}
    assert ents[f"asset:{rack}"]["kind"] == "rack" and ents[f"asset:{server}"]["kind"] == "fixed"
    e = ents[f"asset:{server}"]
    assert e["pose"]["provenance"]["source"] == "plan_point" and e["pose"]["provenance"]["record"].startswith("indoor_placement:")
    assert e["placement"]["place_uid"] == hall and "move" in e["actions"] and e["flags"]["movable"]
    assert abs(e["pose"]["yaw"] - frames.yaw_of(90)) < 1e-6
    assert doc["frame"]["scale"]["from"] == "map" and doc["frame"]["to_site"] is not None
    etag = r.headers["etag"]
    assert client.get(f"/v1/plans/{plan['uid']}/scene3d", headers={**h, "If-None-Match": etag}).status_code == 304
    # /scene is unchanged by all this.
    assert "entities" not in client.get(f"/v1/plans/{plan['uid']}/scene", headers=h).json()

    g = client.get(f"/v1/assets/{rack}/geometry", headers=h).json()
    assert g["resolved_from"] == "parametric" and g["ref"] == "rack@1" and g["parts"][0]["part"] == "cabinet"
    assert client.get(f"/v1/assets/{rack}/geometry?representation=artistic", headers=h).status_code == 422


def test_a_record_the_viewer_may_not_see_is_not_in_the_scene_and_moving_needs_the_right(world):
    from app.db import SessionLocal
    from app.models.indoor import FloorPlan
    w, h = world, world["headers"]
    hall = _unit(w, "Hall P", "Building")
    plan = client.post(f"/v1/assets/{hall}/plans", headers=h, data={"name": "Hall P plan"},
                       files={"file": ("hall.png", png(), "image/png")}).json()
    seen, hidden = _unit(w, "Seen P1", "Sensor"), _unit(w, "Hidden P1", "Sensor")
    for uid in (seen, hidden):
        assert client.put(f"/v1/assets/{uid}/indoors", headers=h,
                          json={"place_uid": hall, "plan_uid": plan["uid"], "x": 10, "y": 10}).status_code == 200
    db = SessionLocal()
    from app.models.asset import Relation
    db.add(Relation(workspace_id=w["ws"], from_asset_uid=seen, to_asset_uid=hidden, relation_type="feeds"))
    db.commit()
    doc = compiler.compile_plan(db, db.get(FloorPlan, plan["uid"]), lambda a: a.uid != hidden,
                                may_read_tickets=lambda ws: True, may_modify=lambda ws: False)
    db.close()
    ids = {e["id"] for e in doc["entities"]}
    assert f"asset:{seen}" in ids and f"asset:{hidden}" not in ids
    assert all(hidden not in (r["from"] + r["to"]) for r in doc["overlays"]["relations"]["items"])
    assert f"asset:{hidden}" not in doc["overlays"]["relations"]["anchors"]
    e = next(e for e in doc["entities"] if e["id"] == f"asset:{seen}")
    assert e["actions"] == ["open"] and not e["flags"]["movable"]


def test_the_scene_says_open_tickets_why_an_area_is_restricted_and_which_position_is_empty(world):
    from app.db import SessionLocal
    from app.ledger import service, temporal
    from app.models.asset import Asset
    from app.models.indoor import FloorPlan
    from app.models.issue import Issue
    w, h = world, world["headers"]
    hall = _unit(w, "Hall T", "Building")
    plan = client.post(f"/v1/assets/{hall}/plans", headers=h, data={"name": "Hall T plan"},
                       files={"file": ("hall.png", png(), "image/png")}).json()
    full, left, never = (_unit(w, f"Quad T{n}", "Quadrupole") for n in (1, 2, 3))
    lab, office, zone = _unit(w, "Lab T", "Room"), _unit(w, "Office T", "Room"), _unit(w, "Bunker T", "Radiation Area")
    for n, uid in enumerate((full, left, never, lab, office, zone)):
        assert client.put(f"/v1/assets/{uid}/indoors", headers=h,
                          json={"place_uid": hall, "plan_uid": plan["uid"], "x": 10 + 50 * n, "y": 10}).status_code == 200
    units = [_unit(w, f"Magnet T{n}", "Asset") for n in (1, 2)]
    db = SessionLocal()
    db.get(Asset, lab).attributes = {"access_rule": "interlocked"}
    db.get(Asset, office).attributes = {"access_rule": "badge"}
    db.get(Asset, zone).attributes = {"radiation_classification": "Controlled"}
    ticket = Issue(uid=str(uuid.uuid4()), workspace_id=w["ws"], asset_uid=full, title="Coil runs hot", state="new")
    db.add(ticket)
    db.commit()
    for position, unit, until in ((full, units[0], None), (left, units[1], temporal.instant("2026-02-01", "day"))):
        uid = service.new_installation_claims(db, w["ws"], "t", position, unit, temporal.instant("2026-01-01", "day"), until)
        service.confirm_installation(db, w["ws"], "t", uid)
    db.commit()

    def scene(tickets=True):
        return compiler.compile_plan(db, db.get(FloorPlan, plan["uid"]), lambda a: True,
                                     may_read_tickets=lambda ws: tickets, may_modify=lambda ws: False)
    doc = scene()
    _validate(doc)
    state = {e["id"][6:]: e.get("state") or {} for e in doc["entities"] if e["id"].startswith("asset:")}
    assert [bool(state[u].get("empty")) for u in (full, left, never)] == [False, True, False]
    assert state[lab]["restricted"] == "Entry is interlocked" and "restricted" not in state[office]
    assert state[zone]["restricted"] == "Controlled radiation area" and state[zone]["restricted_level"] == 3
    [t] = doc["overlays"]["incidents"]["items"]
    assert t["entity"] == t["at"] == f"asset:{full}" and t["title"] == "Coil runs hot"
    assert "incidents" not in scene(tickets=False)["overlays"]
    db.close()


@pytest.mark.parametrize("tid,params", [("generic", {"layer": "fixed"}), ("air_conditioner", {"unit_kind": "outdoor"}),
                                        ("boiler", {}), ("radiator", {"n_sections": 8}), ("beam_element", {"kind": "quadrupole"})])
def test_a_size_given_is_the_size_drawn_whatever_the_template(tid, params):
    from app.scene import fit
    from app.scene.bounds import bounds
    parts = templates.parts(templates.get(tid), params)
    was = bounds(parts)
    got = bounds(fit.fitted(parts, {"w": 1.5, "h": 0.7, "d": 0.4}, was, tid in fit.CENTRED))
    assert [got["max"][k] - got["min"][k] for k in range(3)] == pytest.approx([1.5, 0.7, 0.4], rel=0.02)
    for k in (0, 2):                                       # on the same spot
        assert got["min"][k] + got["max"][k] == pytest.approx(was["min"][k] + was["max"][k], abs=0.02)
    if tid in fit.CENTRED:                                 # still on the beam
        assert got["min"][1] + got["max"][1] == pytest.approx(was["min"][1] + was["max"][1], abs=0.02)
    else:
        assert got["min"][1] == pytest.approx(was["min"][1], abs=0.01)
    assert bounds(fit.fitted(parts, {"bottom": 2.0}, was))["min"][1] == pytest.approx(2.0)


def test_a_size_is_given_to_one_record_or_to_every_unit_of_its_model(world):
    from app.db import SessionLocal
    from app.models.asset import Relation
    from app.models.geometry import GeometryDefinition
    w, h = world, world["headers"]
    model = _unit(w, "Model Z", "Product Model")
    a, b, rack = _unit(w, "Unit Z1", "Sensor"), _unit(w, "Unit Z2", "Sensor"), _unit(w, "Rack Z", "Rack")
    db = SessionLocal()
    for u in (a, b):
        db.add(Relation(workspace_id=w["ws"], from_asset_uid=u, to_asset_uid=model, relation_type="instance of"))
    db.commit()

    def size(uid):
        g = client.get(f"/v1/assets/{uid}/geometry", headers=h).json()
        lo, hi = g["bounds"]["min"], g["bounds"]["max"]
        return g["resolved_from"], [round(hi[k] - lo[k], 4) for k in range(3)], round(lo[1], 4)

    def put(uid, **body):
        return client.put(f"/v1/assets/{uid}/geometry/size", headers=h, json=body)
    r = put(a, scope="product_model", w=0.6, h=1.2, d=0.5, bottom=0.1, source=" Datasheet p. 3 ")
    assert r.status_code == 200, r.text
    assert r.json()["product_model"]["size"]["source"] == "Datasheet p. 3" and r.json()["asset"]["size"] is None
    assert size(a) == size(b) == ("product_model", [0.6, 1.2, 0.5], 0.1)
    assert put(b, w=0.8, colour="#112233").status_code == 200
    assert size(b)[0] == "asset" and size(b)[1][0] == 0.8 and size(a)[0] == "product_model"
    assert put(b, w=0.9).json()["asset"]["size"]["version"] == 2
    assert size(b)[1][0] == 0.9
    got = client.delete(f"/v1/assets/{b}/geometry/size", headers=h).json()
    assert got["asset"]["size"] is None and size(b)[0] == "product_model"
    states = [d.state for d in db.query(GeometryDefinition).filter_by(target=b)]
    db.close()
    assert states == ["superseded", "superseded"]                       # what it was is kept
    # On the model's own page it is the units' size that is given.
    own = client.get(f"/v1/assets/{model}/geometry/size", headers=h).json()
    assert own["asset"] is None and own["product_model"]["size"]["w"] == 0.6
    assert put(rack, w=1).status_code == 422 and put(a, source="x").status_code == 422
    assert put(a, w=-1).status_code == 422 and put(a, w=1, colour="red").status_code == 422
    assert put(rack, scope="product_model", w=1).status_code == 422     # an instance of no model


def test_a_shared_models_size_is_changed_only_where_it_may_be(world, monkeypatch):
    from app.routers import scene3d
    a = _unit(world, "Unit Q1", "Sensor")
    monkeypatch.setattr(scene3d, "_may_modify", lambda db, identity, ws: False)
    r = client.put(f"/v1/assets/{a}/geometry/size", headers=world["headers"], json={"w": 1})
    assert r.status_code == 403
    assert client.get(f"/v1/assets/{a}/geometry/size", headers=world["headers"]).json()["asset"]["may_edit"] is False


def test_an_uploaded_model_draws_its_units_at_its_size(world, monkeypatch, tmp_path):
    from app.db import SessionLocal
    from app.models.asset import Relation
    from app.routers import attachments
    from tests.test_scene_glb import BIN, DOC, make
    monkeypatch.setattr(attachments, "ATTACHMENTS_DIR", str(tmp_path))
    w, h, glb_file = world, world["headers"], make(DOC, BIN)       # 1 × 2 × 3 of its units
    model = _unit(w, "Model G", "Product Model")
    a, b, rack = _unit(w, "Unit G1", "Sensor"), _unit(w, "Unit G2", "Sensor"), _unit(w, "Rack G", "Rack")
    db = SessionLocal()
    for u in (a, b):
        db.add(Relation(workspace_id=w["ws"], from_asset_uid=u, to_asset_uid=model, relation_type="instance of"))
    db.commit()
    db.close()

    def send(uid, content=glb_file, check=False, **data):
        call = client.post if check else client.put
        return call(f"/v1/assets/{uid}/geometry/model{'/check' if check else ''}", headers=h, data=data,
                    files={"file": ("C:\\cad\\pump.glb", content, "application/octet-stream")})

    def drawn(uid):
        g = client.get(f"/v1/assets/{uid}/geometry", headers=h).json()
        [p] = g["parts"]
        return p, g
    said = send(a, check=True).json()
    assert said["size"] == [1, 2, 3] and said["unit"] == "m" and drawn(a)[0]["prim"] == "box"
    r = send(a, scope="product_model", unit="cm", turn=1)
    assert r.status_code == 200, r.text
    assert r.json()["product_model"]["model"]["name"] == "pump.glb" and r.json()["product_model"]["size"] is None
    p, g = drawn(b)
    assert p["prim"] == "gltf" and p["size"] == [0.03, 0.02, 0.01] and p["at"][1] == 0.01 and g["resolved_from"] == "product_model"
    assert g["dims"] == {"w": 0.03, "h": 0.02, "d": 0.01} and g["bounds"]["min"][1] == 0
    blob = client.get(f"/v1/geometry/blobs/{p['asset'][7:]}", headers=h)
    assert blob.status_code == 200 and blob.content[:4] == b"glTF" and blob.headers["x-content-type-options"] == "nosniff"
    assert client.get(f"/v1/geometry/blobs/{p['asset'][7:]}", headers={**h, "If-None-Match": blob.headers["etag"]}).status_code == 304
    # A size given stretches it, and going back to the usual one keeps the model.
    client.put(f"/v1/assets/{a}/geometry/size", headers=h, json={"scope": "product_model", "w": 0.5, "bottom": 1})
    assert drawn(a)[0]["size"] == [0.5, 0.02, 0.01] and drawn(a)[1]["bounds"]["min"][1] == 1
    client.delete(f"/v1/assets/{a}/geometry/size?scope=product_model", headers=h)
    assert drawn(a)[0]["size"] == [0.03, 0.02, 0.01]
    # Its file deleted, or the model taken away: drawn as before.
    [file] = [x for x in client.get(f"/v1/attachments?asset_uid={model}", headers=h).json()]
    assert client.delete(f"/v1/attachments/{file['uid']}", headers=h).status_code == 204
    assert drawn(a)[0]["prim"] == "box" and client.get(f"/v1/geometry/blobs/{p['asset'][7:]}", headers=h).status_code == 404
    assert send(a).status_code == 200 and drawn(a)[1]["resolved_from"] == "asset" and drawn(b)[0]["prim"] == "box"
    assert client.delete(f"/v1/assets/{a}/geometry/model", headers=h).json()["asset"]["model"] is None and drawn(a)[0]["prim"] == "box"
    assert client.get("/v1/geometry/blobs/" + "0" * 64, headers=h).status_code == 404
    assert "GLB" in send(a, content=b"solid stl").json()["detail"] and send(rack).status_code == 422
    assert send(a, unit="mm", turn=4).status_code == 422


def test_a_model_is_served_and_set_only_where_the_record_may_be_seen_and_changed(world, monkeypatch, tmp_path):
    from app.routers import attachments, scene3d
    from tests.test_scene_glb import BIN, DOC, make
    monkeypatch.setattr(attachments, "ATTACHMENTS_DIR", str(tmp_path))
    a, file = _unit(world, "Unit H1", "Sensor"), {"file": ("a.glb", make(DOC, BIN), "model/gltf-binary")}
    r = client.put(f"/v1/assets/{a}/geometry/model", headers=world["headers"], files=file)
    assert r.status_code == 200
    sha = client.get(f"/v1/assets/{a}/geometry", headers=world["headers"]).json()["parts"][0]["asset"][7:]
    monkeypatch.setattr(scene3d, "_viewer", lambda *_: lambda asset: False)
    assert client.get(f"/v1/geometry/blobs/{sha}", headers=world["headers"]).status_code == 404
    monkeypatch.undo()
    monkeypatch.setattr(scene3d, "_may_modify", lambda db, identity, ws: False)
    assert client.put(f"/v1/assets/{a}/geometry/model", headers=world["headers"], files=file).status_code == 403


def test_a_model_stands_where_the_usual_drawing_does():
    from app.scene import models
    m = {"sha256": "0" * 64, "bounds": {"min": [0, 0, 0], "max": [600, 90, 700]}, "unit": 0.001, "turn": 0}
    box = {"min": [-0.24, -0.02, 0.0], "max": [0.24, 0.02, 0.8]}
    unit = models.part(m, "rack_unit", box, {"w": 3})                       # its place in the rack, not its own size
    assert unit["size"] == pytest.approx([0.48, 0.04, 0.8]) and unit["at"] == pytest.approx([0, 0, 0.4])
    hung = models.part(m, "radiator", {"min": [-0.5, 0.1, -0.1], "max": [0.5, 0.7, 0.1]}, None)
    assert hung["at"][1] == pytest.approx(0.145) and hung["size"] == pytest.approx([0.6, 0.09, 0.7])
    beam = models.part(m, "beam_element", {"min": [-0.2, 1.0, -0.2], "max": [0.2, 1.4, 0.2]}, None)
    assert beam["at"][1] == pytest.approx(1.2)
    assert models.likely_unit(m["bounds"]) == "mm" and models.likely_unit({"min": [0] * 3, "max": [2, 1, 1]}) == "m"


def test_a_file_that_exhausts_the_reader_is_refused(monkeypatch):
    from app.scene import glb, models
    from tests.test_scene_glb import BIN, DOC, make
    assert models.checked(make(DOC, BIN))[1]["triangles"] == 4
    monkeypatch.setattr(models, "MEMORY", 1)
    with pytest.raises(glb.ModelError, match="simplify"):
        models.checked(make(DOC, BIN))


def test_the_strictest_thing_said_of_an_area_is_its_level():
    from types import SimpleNamespace as A
    from app.services.plan_layers import restriction_level as level
    assert level(A(type="Access Zone", attributes={})) == 1 and level(A(type="Room", attributes=None)) == 0
    assert level(A(type="Access Zone", attributes={"access_rule": "interlocked"})) == 3
    assert level(A(type="Radiation Area", attributes={"radiation_classification": "Prohibited"})) == 4


def test_the_elements_of_a_path_follow_s_and_a_branch_leaves_from_the_bend_before_it():
    e = {"q": ("quadrupole", 1, "main"), "b": ("dipole", 2, "main"), "d": ("dump", 9, "main"), "s": ("screen", 3, "spec")}
    items = [{"id": k, "element": {"kind": kind, "s": s, "path": p}} for k, (kind, s, p) in reversed(e.items())]
    got = {tuple(i["id"] for i in line) for line in placement.by_path(items, lambda i: i["element"])}
    assert got == {("q", "b", "d"), ("b", "s")}


def test_a_waveguide_runs_from_the_klystron_that_feeds_the_structure_it_joins():
    from app.scene.waveguides import runs

    def entity(uid, type_, x, z, kind="device"):
        return {"id": f"asset:{uid}", "kind": kind, "record": {"uid": uid, "type": type_}, "geometry": {"detailed": "g"},
                "pose": {"t": [x, 0.0, z], "yaw": 0.0}}
    things = [entity("k", "Klystron", 0, 0), entity("w", "Waveguide Section", 2, 3), entity("a", "Beamline Component", 5, 6, "beam_element")]
    cavity = {"asset:a": {"kind": "cavity", "length": 3.0}}
    joined = [{"from": "k", "to": "a", "type": "feeds"}, {"from": "w", "to": "a", "type": "connects to"}]
    [parts] = runs(things, joined, cavity).values()
    ends = [p["at"] for p in parts if p["part"] == "flange"]
    assert min(math.dist(q, [-2, 1.62, -3.45]) for q in ends) < 0.1          # the klystron's flange, seen from the waveguide
    assert min(math.dist(q, [3, 1.61, 4.45]) for q in ends) < 0.1            # and the structure's
    assert runs(things, joined[:1], cavity) == {}                            # nothing said to join it: not drawn


def test_a_small_device_stands_on_a_post_only_where_that_does_not_misrepresent_it():
    from app.scene.library import Resolved
    lib = Library()
    lib._lineage = {"v": [("ws", "Hydraulic Valve")], "d": [("ws", "Door")], "c": [("ws", "Overhead Crane")], "u": [("ws", "UPS")]}
    plain = Resolved(templates.get("generic"), {"layer": "devices"}, "template", "schematic")
    said = {uid: lib.detail(uid, plain) for uid in "vdcu"}
    assert said["v"].template["id"] == "instrument_detailed" and said["u"].template["id"] == "cabinet_detailed"
    assert said["d"].template["id"] == "door_detailed" and said["c"] is None and lib.detail(None, plain) is None


@pytest.mark.parametrize("path", sorted(p.stem for p in Path(templates.__file__).with_name("templates").glob("*_detailed.json")))
def test_every_detailed_template_draws_something_with_its_defaults(path):
    t = templates.get(path)
    assert templates.parts(t, {}) and all(v > 0 for v in (templates.dims(t, {}) or {}).values())


def test_a_video_wall_and_the_consoles_screens_are_drawn_as_such():
    from types import SimpleNamespace
    from app.scene.library import Resolved
    lib = Library()
    lib._lineage = {"w": [("ws", "IT Peripheral")], "p": [("ws", "IT Peripheral")]}
    lib._assets = {"w": SimpleNamespace(attributes={"peripheral_kind": "display wall"}), "p": SimpleNamespace(attributes={"peripheral_kind": "printer"})}
    plain = Resolved(templates.get("generic"), {"layer": "devices"}, "template", "schematic")
    assert lib.detail("w", plain).template["id"] == "video_wall_detailed"
    assert lib.detail("p", plain).template["id"] == "instrument_detailed"
    desk = templates.get("desk_detailed")
    for n in (0, 1, 2, 4, 6):
        screens = [{"uid": f"s{i}", "kind": "monitor"} for i in range(n)]
        parts = templates.parts(desk, {"own": {"uid": "ws1"}, "peripherals": screens})
        assert {p["record"] for p in parts if p["part"] == "screen"} == ({s["uid"] for s in screens} or {"ws1"})
