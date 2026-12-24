"""The ways to walk indoors (docs/3d-architecture.md §6): proposed from a drawing, confirmed by a person, and routes along
them that say what they go through and what is not known."""
import json
import math
import os
import uuid

import pytest

from app.db import SessionLocal
from app.models.asset import Asset
from app.models.ways import IndoorWays
from app.routers import ways as router
from app.scene import ways
from app.services import plan_walls, spatial
from tests.test_indoor import at, client, cp, png, world  # noqa: F401
from tests.test_plan_layers import _unit
from tests.test_scene_compiler import DIR
from tests.test_plan_walls import HOUSE, PX_M, W, pdf

TODAY = "2026-06-01"


def n(name, x, z, kind="junction", **k):
    return {"id": name, "kind": kind, "x": x, "z": z, **k}


def e(a, b, **k):
    return {"a": a, "b": b, **k}


# A short way (a-b-d, 20 m) and a long one (a-c-d, about 28 m).
TWO = {"nodes": [n("a", 0, 0), n("b", 10, 0), n("c", 10, 10), n("d", 20, 0)], "edges": [e("a", "b"), e("b", "d"), e("a", "c"), e("c", "d")]}


def go(plan, start, end, **k):
    look = {"step_free": k.get("step_free", False), "today": TODAY}
    a, b = (ways.join(plan, p, None, **look) for p in (start, end))
    if not a or not b:
        return None
    steps = ways.find({"p": plan}, [], ("p", a), ("p", b), today=TODAY, **k)
    return steps and [s["node"] for s in steps if s["node"] not in "SE"]


def changed(k, **with_):
    return {**TWO, "edges": [{**x, **with_} if i == k else x for i, x in enumerate(TWO["edges"])]}


def test_the_shortest_way_is_taken_unless_it_is_closed_one_way_or_has_steps():
    assert go(TWO, (1, 0), (19, 0)) == ["b"]
    assert go(changed(1, closed=True), (1, 0), (19, 0)) == ["a", "c"]
    assert go(changed(1, closed=True, closed_until="2026-05-31"), (1, 0), (19, 0)) == ["b"]        # open again
    assert go(changed(1, closed=True, closed_until=TODAY), (1, 0), (19, 0)) == ["a", "c"]
    assert go(changed(1, one_way=True), (1, 0), (19, 0)) == ["b"] and go(changed(1, one_way=True), (19, 0), (1, 0)) == ["d", "c", "a"]
    assert go(changed(1, step_free=False), (1, 0), (19, 0), step_free=True) == ["a", "c"]
    assert go({**TWO, "edges": TWO["edges"][:1]}, (1, 0), (40, 0)) is None


def test_on_one_way_there_is_no_going_round_and_never_against_it():
    line = {"nodes": [n("a", 0, 0), n("b", 10, 0)], "edges": [e("a", "b", one_way=True)]}
    assert go(line, (2, 1), (8, 1)) == [] and go(line, (8, 1), (2, 1)) is None


def test_a_restricted_area_is_kept_out_of_when_there_is_another_way_and_gone_through_when_there_is_not():
    bad = lambda plan, p, q: min(p[1], q[1]) < 1 and 10 <= (p[0] + q[0]) / 2 <= 20 and max(p[1], q[1]) < 1       # noqa: E731
    assert go(TWO, (1, 0), (19, 5), restricted=bad) == ["a", "c"]
    assert go({**TWO, "edges": TWO["edges"][:2]}, (1, 0), (19, 0), restricted=bad) == ["b"]


def test_a_place_is_reached_from_its_own_room_not_from_behind_the_wall():
    room = [(0, 0), (10, 0), (10, 6), (0, 6)]
    look = {"step_free": False, "today": TODAY}
    corridor = {"nodes": [n("a", 0, -1), n("b", 10, -1)], "edges": [e("a", "b")]}
    assert ways.join(corridor, (5, 1), room, **look) is None                                  # 2 m away, but on the other side
    door = {"nodes": [*corridor["nodes"], n("d", 9, -0.1, "door"), n("m", 9, -1)], "edges": [e("a", "m"), e("m", "b"), e("m", "d")]}
    j = ways.join(door, (5, 1), room, **look)
    assert j["at"] == pytest.approx((9, -0.1)) and j["edge"] == 2
    assert ways.join(corridor, (5, 1), None, blocked=lambda p, q: True, **look) is None
    assert ways.crosses((5, 1), (5, -1), [0, -0.2, 10, 0]) and not ways.crosses((5, 1), (6, 1), [0, -0.2, 10, 0])


def test_ways_are_proposed_from_a_drawing_through_its_doors_and_never_through_a_wall():
    # Three rooms on a corridor, a doorway without a leaf, and a room nobody drew a door to.
    walls = [[0, 0, 20, 0.2], [0, 0.2, 0.2, 9], [19.8, 0.2, 20, 9], [0, 9, 20, 9.2],
             [0.2, 5, 3, 5.1], [4, 5, 9, 5.1], [10, 5, 19.8, 5.1], [6, 0.2, 6.1, 5], [14, 0.2, 14.1, 5]]
    door = {"hinge": (9, 5.05), "shut": (10, 5.05), "open": (9, 4.05), "axis": "x", "across": (5, 5.1)}
    fabric = {"walls": walls, "windows": [], "doors": [door]}
    got = ways.propose(fabric)
    doors = [(q["x"], q["z"]) for q in got["nodes"] if q["kind"] == "door"]
    assert sorted(doors) == [(3.5, 5.05), (9.5, 5.05)] and {q["kind"] for q in got["nodes"]} == {"door", "junction"}
    where = {q["id"]: (q["x"], q["z"]) for q in got["nodes"]}
    for x in got["edges"]:
        assert not any(ways.crosses(where[x["a"]], where[x["b"]], w) for w in walls)
    assert not any(14.1 < x < 19.8 and z < 5 for x, z in where.values())                       # no door drawn: left out
    # From one room to the other, by the corridor.
    names = go(got, (2, 2), (12, 2))
    assert max(where[k][1] for k in names) > 5.5
    assert ways.propose({"walls": walls, "windows": [], "doors": []})                          # the doorway alone
    assert ways.propose({"walls": walls[:4], "windows": [], "doors": []}) is None
    house = ways.propose(plan_walls.read(pdf(HOUSE), W))
    assert [(round(q["x"], 1), round(q["z"], 1)) for q in house["nodes"] if q["kind"] == "door"] in ([(6.5, 9.8)], [(6.5, 9.9)])


# ------------------------------------------------------------------------------ through the API

@pytest.fixture()
def hall(world):  # noqa: F811
    """A building of two floors, 100 m by 50, each with ways and joined by a stairway and a lift."""
    h, out = world["headers"], {"h": world["headers"], "w": world}
    building = _unit(world, f"Tower {uuid.uuid4().hex[:5]}", "Building")
    for k, name in enumerate(("ground", "first")):
        level = client.post(f"/v1/assets/{building}/levels", headers=h, json={"name": name, "ordinal": k, "elevation_m": 4.0 * k})
        assert level.status_code < 300, level.text
        plan = client.post(f"/v1/assets/{building}/plans", headers=h, data={"name": name, "level_uid": level.json()["uid"]},
                           files={"file": ("hall.png", png(), "image/png")}).json()["uid"]
        assert client.put(f"/v1/plans/{plan}/placement", headers=h, json={"points": [cp(0, 0), cp(1000, 0), cp(0, 500)]}).status_code == 200
        out[name] = plan
    for name, plan, x, y in (("Gun R", "ground", 100, 110), ("Pump R", "ground", 900, 110), ("Rack R", "first", 900, 110)):
        out[name] = _unit(world, name, "Sensor")
        assert client.put(f"/v1/assets/{out[name]}/indoors", headers=h, json={"place_uid": building, "plan_uid": out[plan], "x": x, "y": y}).status_code == 200

    def p(ident, x, y, kind="junction", **k):
        return {"id": ident, "kind": kind, "x": x, "y": y, **k}
    out["ways"] = {
        "first": {"nodes": [p("a", 100, 100, "stairs"), p("b", 900, 100), p("l", 500, 300, "lift")], "edges": [e("a", "b"), e("l", "b")]},
        "ground": {"nodes": [p("a", 100, 100), p("b", 900, 100, "door", name="East door"), p("s", 100, 200, "stairs", to={"plan_uid": out["first"], "node": "a"}),
                             p("l", 500, 300, "lift", to={"plan_uid": out["first"], "node": "l"})],
                   "edges": [e("a", "b"), e("a", "s"), e("a", "l", step_free=True)]}}
    for name in ("first", "ground"):
        r = client.put(f"/v1/plans/{out[name]}/ways", headers=h, json=out["ways"][name])
        assert r.status_code == 200, r.text
    return out


def ask(hall, start, to, **k):
    r = client.get("/v1/routes", headers=hall["h"], params={"from": hall[start], "to": hall[to], **k})
    assert r.status_code == 200, r.text
    return r.json()


def test_a_route_on_one_floor_has_its_length_along_the_ways(hall):
    r = ask(hall, "Gun R", "Pump R")
    [leg] = r["legs"]
    assert r["found"] and r["m"] == pytest.approx(82, abs=0.5) and r["minutes"] == 1 and r["restricted"] == [] and r["unsure"] == []
    assert leg["points"][0] == pytest.approx([10, 11], abs=0.05) and leg["points"][-1] == pytest.approx([90, 11], abs=0.05)
    here = client.get("/v1/routes", headers=hall["h"], params={"plan": hall["ground"], "x": 50, "z": 12, "to": hall["Pump R"]}).json()
    assert here["m"] == pytest.approx(43, abs=0.5) and here["from"] is None


def test_another_floor_is_reached_by_the_stairs_or_without_steps_by_the_lift(hall):
    r = ask(hall, "Gun R", "Rack R")
    assert [x["plan"]["name"] for x in r["legs"]] == ["ground", "first"] and r["legs"][0]["then"]["kind"] == "stairs"
    assert r["legs"][0]["then"]["rise_m"] == 4 and r["legs"][1]["plan"]["floor_m"] == 4
    r = ask(hall, "Gun R", "Rack R", step_free=True)
    assert r["legs"][0]["then"]["kind"] == "lift" and r["unsure"] == ["Nobody has said whether all of this way is free of steps."]
    # And back down: a stairway is joined on one side only.
    assert ask(hall, "Rack R", "Gun R")["legs"][0]["then"]["kind"] == "stairs"


def test_a_thing_in_a_room_that_only_has_an_outline_is_reached_in_that_room(hall):
    room, screen = _unit(hall["w"], "Control R", "Area"), _unit(hall["w"], "Screen R", "Sensor")
    with SessionLocal() as db:
        ring = [list(at(x, y)) for x, y in ((600, 60), (700, 60), (700, 140), (600, 140), (600, 60))]
        spatial.set_location(db, db.get(Asset, room), spatial.shape(db, {"type": "Polygon", "coordinates": [ring]}, "outline"),
                             actor="t", source="manual", role="outline")
        db.commit()
    assert client.put(f"/v1/assets/{screen}/indoors", headers=hall["h"], json={"place_uid": room}).status_code == 200
    r = client.get("/v1/routes", headers=hall["h"], params={"from": hall["Gun R"], "to": screen}).json()
    assert r["found"] and r["legs"][0]["points"][-1] == pytest.approx([65, 10], abs=0.2)


def test_why_there_is_no_route_is_said(hall):
    h = hall["h"]
    loose = _unit(hall["w"], "Loose R", "Sensor")
    r = client.get("/v1/routes", headers=h, params={"from": hall["Gun R"], "to": loose}).json()
    assert not r["found"] and "not on any floor plan" in r["reason"]
    w = hall["ways"]["ground"]
    assert client.put(f"/v1/plans/{hall['ground']}/ways", headers=h, json={**w, "version": 1, "edges": [{**w["edges"][0], "closed": True}, *w["edges"][1:]]}).status_code == 200
    r = ask(hall, "Gun R", "Pump R")
    assert not r["found"] and "No way drawn on “ground” comes to Pump R" in r["reason"]
    assert client.get("/v1/routes", headers=h, params={"to": loose}).status_code == 422
    assert client.get("/v1/routes", headers=h, params={"from": "nobody", "to": loose}).status_code == 404


def test_a_restricted_area_on_the_way_is_told_and_its_name_only_to_who_may_see_it(hall, monkeypatch):
    zone = _unit(hall["w"], "Zone R", "Radiation Area")
    with SessionLocal() as db:
        ring = [list(at(x, y)) for x, y in ((400, 50), (600, 50), (600, 150), (400, 150), (400, 50))]
        spatial.set_location(db, db.get(Asset, zone), spatial.shape(db, {"type": "Polygon", "coordinates": [ring]}, "outline"),
                             actor="t", source="manual", role="outline")
        db.commit()
    [r] = ask(hall, "Gun R", "Pump R")["restricted"]
    assert r["name"] == "Zone R" and r["why"] == "Radiation area"
    was = router._viewer
    monkeypatch.setattr(router, "_viewer", lambda *a: (lambda may: lambda asset: asset.uid != zone and may(asset))(was(*a)))
    got = ask(hall, "Gun R", "Pump R")
    assert got["restricted"][0]["name"] == "A restricted area" and "Zone R" not in str(got) and zone not in str(got)


def test_ways_are_kept_as_versions_and_an_older_edit_does_not_overwrite_a_newer(hall):
    h, url, w = hall["h"], f"/v1/plans/{hall['ground']}/ways", hall["ways"]["ground"]
    assert client.put(url, headers=h, json=w).status_code == 409
    assert client.put(url, headers=h, json={**w, "version": 1}).json()["version"] == 2
    got = client.get(url, headers=h).json()
    assert got["version"] == 2 and got["may_edit"] and got["metres_per_px"] == pytest.approx(0.1, abs=1e-3) and got["nodes"][1]["name"] == "East door"
    with SessionLocal() as db:
        assert sorted(x.state for x in db.query(IndoorWays).filter_by(plan_uid=hall["ground"])) == ["confirmed", "superseded"]
    first = w["nodes"][0]

    def status(**k):
        return client.put(url, headers=h, json={**w, "version": 2, **k}).status_code
    assert status(edges=[e("a", "nowhere")]) == 422 and status(nodes=[first, first], edges=[]) == 422
    assert status(nodes=[{**first, "x": 5000}], edges=[]) == 422 and status(nodes=[{**first, "id": "S"}], edges=[]) == 422
    assert status(nodes=[{**first, "asset_uid": "nobody"}], edges=[]) == 422
    assert status(nodes=[{**first, "to": {"plan_uid": hall["first"], "node": "a"}}], edges=[]) == 422        # a junction leads nowhere else


def test_a_proposal_keeps_nothing_and_needs_the_plans_size(world):  # noqa: F811
    h, house = world["headers"], _unit(world, "House R", "Building")
    plan = client.post(f"/v1/assets/{house}/plans", headers=h, data={"name": "House"}, files={"file": ("house.pdf", pdf(HOUSE), "application/pdf")}).json()
    url = f"/v1/plans/{plan['uid']}/ways"
    assert client.get(url + "/proposal", headers=h).status_code == 422 and client.put(url, headers=h, json={}).status_code == 422
    unit = 0.01 * (3000 / plan["width_px"])
    points = [{"x": x, "y": y, **dict(zip(("longitude", "latitude"), at(x * unit / PX_M, y * unit / PX_M)))}
              for x, y in ((0, 0), (plan["width_px"], 0), (0, plan["height_px"]))]
    assert client.put(f"/v1/plans/{plan['uid']}/placement", headers=h, json={"points": points}).status_code == 200
    got = client.get(url + "/proposal", headers=h)
    assert got.status_code == 200, got.text
    [d] = [q for q in got.json()["nodes"] if q["kind"] == "door"]
    assert math.dist((d["x"] * unit, d["y"] * unit), (6.5, 9.85)) < 0.1
    now = client.get(url, headers=h).json()
    assert now["nodes"] == [] and now["version"] == 0 and now["can_propose"]


def test_a_plan_drawn_here_proposes_the_doors_it_draws_and_says_it_is_a_schematic(tmp_path):
    from types import SimpleNamespace

    from app.services import plan_drawing
    model = {"width": 300.0, "height": 260.0, "lines": [], "north": None, "title": "U", "note": "", "building": [2.0, 2.0, 296.0, 196.0],
             "rooms": [{"box": [20.0, 20.0, 120.0, 60.0], "name": "A", "number": ""}, {"box": [160.0, 120.0, 120.0, 60.0], "name": "B", "number": ""}]}
    drawing = tmp_path / "p.svg"
    drawing.write_text(plan_drawing.draw(model))
    fabric = plan_walls.of_drawn(SimpleNamespace(mime_type="image/svg+xml", storage_path=str(drawing)), 0.1)
    got = ways.propose(fabric)
    assert fabric["schematic"] and [(q["x"], q["z"]) for q in got["nodes"] if q["kind"] == "door"] == [(3.1, 8.0), (17.1, 12.0)]
    assert go(got, (8, 4), (20, 16))


def test_between_two_buildings_the_distance_outside_is_said_to_be_a_straight_line(hall):
    h, shed = hall["h"], _unit(hall["w"], "Shed R", "Building")
    plan = client.post(f"/v1/assets/{shed}/plans", headers=h, data={"name": "shed"}, files={"file": ("hall.png", png(), "image/png")}).json()["uid"]
    # 30 m further east than the tower's plan.
    points = [{**cp(x + 300, y), "x": x, "y": y} for x, y in ((0, 0), (1000, 0), (0, 500))]
    assert client.put(f"/v1/plans/{plan}/placement", headers=h, json={"points": points}).status_code == 200
    way = {"nodes": [{"id": "in", "kind": "exit", "x": 900, "y": 100, "to": {"plan_uid": hall["ground"], "node": "b"}}, {"id": "z", "kind": "junction", "x": 900, "y": 300}],
           "edges": [e("in", "z")]}
    assert client.put(f"/v1/plans/{plan}/ways", headers=h, json=way).status_code == 200
    spade = _unit(hall["w"], "Spade R", "Sensor")
    assert client.put(f"/v1/assets/{spade}/indoors", headers=h, json={"place_uid": shed, "plan_uid": plan, "x": 900, "y": 290}).status_code == 200
    r = client.get("/v1/routes", headers=h, params={"from": hall["Pump R"], "to": spade}).json()
    assert r["found"], r
    assert r["legs"][0]["then"] == {"kind": "exit", "to_plan": "shed", "m": pytest.approx(30, abs=0.5), "rise_m": None}
    assert r["m"] == pytest.approx(1 + 30 + 19, abs=1.5) and r["unsure"] == ["Outside, between buildings, the distance is in a straight line."]


def test_nobody_goes_through_a_closed_door_and_one_at_the_end_of_a_way_is_named(hall):
    h, w = hall["h"], hall["ways"]["ground"]
    r = ask(hall, "Gun R", "Pump R")
    assert [b["name"] for b in r["legs"][0]["by"]] == ["East door"]
    a, b, *rest = w["nodes"]
    for version, k, open_ in ((1, {"closed": True}, False), (2, {"closed": True, "closed_until": "2999-01-01"}, False),
                              (3, {"closed": True, "closed_until": "2020-01-01"}, True)):
        got = client.put(f"/v1/plans/{hall['ground']}/ways", headers=h, json={**w, "version": version, "nodes": [a, {**b, **k}, *rest]})
        assert got.status_code == 200, got.text
        assert ask(hall, "Gun R", "Pump R")["found"] is open_, k


KEPT = DIR / "fixtures" / "routes.kept.json"


def test_a_device_is_given_what_it_needs_to_find_the_same_ways_and_no_more(hall, monkeypatch):
    """The answers of the server, and what a device keeps to give the same: mobile/app/test/route_test.dart reads both."""
    h, w = hall["h"], hall["ways"]["ground"]
    crate = _unit(hall["w"], "Crate R", "Sensor")
    assert client.put(f"/v1/assets/{crate}/indoors", headers=h, json={"place_uid": hall["Rack R"]}).status_code == 200
    # Round the area by the lift is longer; the area in the far corner is on no way but one stands in it.
    edges = [*w["edges"], e("l", "b", width_m=2)]
    assert client.put(f"/v1/plans/{hall['ground']}/ways", headers=h, json={**w, "version": 1, "edges": edges}).status_code == 200
    zones = {}
    with SessionLocal() as db:
        for name, kind, (x0, y0, x1, y1) in (("Zone R", "Radiation Area", (400, 50, 600, 150)), ("Hidden R", "Radiation Area", (860, 60, 940, 130))):
            zones[name] = _unit(hall["w"], name, kind)
            ring = [list(at(x, y)) for x, y in ((x0, y0), (x1, y0), (x1, y1), (x0, y1), (x0, y0))]
            spatial.set_location(db, db.get(Asset, zones[name]), spatial.shape(db, {"type": "Polygon", "coordinates": [ring]}, "outline"),
                                 actor="t", source="manual", role="outline")
        db.commit()
    was = router._viewer
    monkeypatch.setattr(router, "_viewer", lambda *a: (lambda may: lambda asset: asset.uid != zones["Hidden R"] and may(asset))(was(*a)))
    r = client.get(f"/v1/plans/{hall['ground']}/ways/kept", headers=h)
    assert r.status_code == 200 and "Hidden R" not in r.text and zones["Hidden R"] not in r.text
    assert client.get(f"/v1/plans/{hall['ground']}/ways/kept", headers={**h, "If-None-Match": r.headers["etag"]}).status_code == 304

    names = {hall[k]: k for k in ("ground", "first", "Gun R", "Pump R", "Rack R")} | {crate: "Crate R", zones["Zone R"]: "Zone R"}

    def plain(o):
        text = json.dumps(o)
        for uid, name in {**names, hall["w"]["ws"]: "ws"}.items():
            text = text.replace(uid, name)
        return json.loads(text)
    kept = plain(r.json())
    assert [p["uid"] for p in kept["plans"]] == ["ground", "first"] and len(kept["links"]) == 2
    things = ("Gun R", "Pump R", "Rack R", "Crate R")
    assert set(things) <= set(kept["records"]) and kept["records"]["Crate R"]["spot"] == kept["records"]["Rack R"]["spot"]
    uid_of = {name: uid for uid, name in names.items()}
    answers = [{"from": a, "to": b, "step_free": free, "answer": plain(client.get("/v1/routes", headers=h, params={
        "from": uid_of[a], "to": uid_of[b], "step_free": free}).json())} for a in things for b in things if a != b for free in (False, True)]
    gun = next(x["answer"] for x in answers if (x["from"], x["to"], x["step_free"]) == ("Gun R", "Pump R", False))
    assert gun["m"] > 88 and [x["name"] for x in gun["restricted"]] == ["A restricted area"], "round the one, into the other"
    if os.environ.get("SCENE_FIXTURES_WRITE"):
        KEPT.write_text(json.dumps({"kept": kept, "answers": answers}, indent=1, sort_keys=True) + "\n")
    golden = json.loads(KEPT.read_text())

    def in_order(k):
        # The numbers of the areas and the spots follow the uids, which are new at each run.
        def named(x):
            if isinstance(x, dict):
                return {key: sorted([k["areas"][n[0]]["name"], *n[1:]] if isinstance(n, list) else k["areas"][n]["name"] for n in v)
                        if key == "through" else named(v) for key, v in x.items()}
            return [named(v) for v in x] if isinstance(x, list) else x
        return {"plans": named(k["plans"]), "areas": sorted(k["areas"], key=lambda a: a["name"]), "spots": None,
                "records": {uid: {**x, "spot": named(k["spots"][x["spot"]])} for uid, x in k["records"].items()},
                "links": sorted(k["links"], key=lambda x: x["node"])}
    assert golden["answers"] == answers and in_order(golden["kept"]) == in_order(kept)
    # A plan with no ways has nothing to keep.
    house = _unit(hall["w"], "House K", "Building")
    bare = client.post(f"/v1/assets/{house}/plans", headers=h, data={"name": "Bare"}, files={"file": ("b.png", png(), "image/png")}).json()["uid"]
    assert client.get(f"/v1/plans/{bare}/ways/kept", headers=h).json()["plans"] == []
