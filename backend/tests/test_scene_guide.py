"""Ask ARGUS in 3D (services/scene_guide.py, scene/viewpoint.py): it finds and shows what stands on a plan, and proposes
tours whose stops, cameras and sources come from the records — never from the model. The model is scripted."""
import json
import math

import pytest

from app.db import SessionLocal
from app.models.asset import Relation
from app.models.llm_config import LLMConfig
from app.scene.viewpoint import EYE_M, Scene, _crosses, look_at
from tests.test_ask_chat import answer, events, lookup, scripted_stream
from tests.test_indoor import cp, png
from tests.test_plan_layers import _unit, client
from tests.test_spatial import world  # noqa: F401


# ------------------------------------------------------------------------------ where to stand

def _thing(uid, x, z, size=(1.0, 2.0, 1.0), yaw=0.0, **pose):
    return {"id": f"asset:{uid}", "kind": "equipment", "parent": "plan:p", "record": {"uid": uid, "key": uid, "name": uid, "type": "T"},
            "pose": {"t": [x, 0, z], "yaw": yaw, **pose}, "geometry": {"schematic": f"g:{size}"}}


def _scene(*things, room=(0, 0, 12, 12)):
    x0, z0, x1, z1 = room
    floor = {"id": "asset:room", "kind": "room", "parent": "plan:p", "record": {"uid": "room", "key": "R", "name": "Room", "type": "Room"},
             "pose": {"t": [0, 0, 0], "yaw": 0}, "geometry": {"schematic": "g:room"}}
    shapes = {"g:room": {"parts": [{"prim": "extrusion", "points": [[x0, z0], [x1, z0], [x1, z1], [x0, z1]], "height": 0.02}]}}
    for t in things:
        w, h, d = json.loads(t["geometry"]["schematic"][2:].replace("(", "[").replace(")", "]"))
        shapes[t["geometry"]["schematic"]] = {"parts": [{"prim": "box", "size": [w, h, d], "at": [0, h / 2, 0]}]}
    return Scene({"scene": {"name": "P"}, "geometries": shapes, "entities": [floor, *things]})


def _free(s, uid):
    v = look_at(s, uid)
    eye, target = v["camera"]["t"], v["camera"]["target"]
    for e in s.things():
        lo, hi = s.box(e)
        assert not (lo[0] < eye[0] < hi[0] and lo[2] < eye[2] < hi[2]), "inside something"
        if e["record"]["uid"] != uid and v["clear"]:
            assert not _crosses(eye, target, (lo, hi)), "something stands in between"
    return v


@pytest.mark.parametrize("yaw", [0, math.pi / 2, math.pi, 2.5])
def test_a_thing_is_looked_at_from_its_front_at_eye_height(yaw):
    v = _free(_scene(_thing("a", 6, 6, yaw=yaw)), "a")
    dx, dz = v["camera"]["t"][0] - 6, v["camera"]["t"][2] - 6
    assert v["mode"] == "walk" and v["clear"] and v["camera"]["t"][1] == EYE_M
    assert (dx * -math.sin(yaw) + dz * -math.cos(yaw)) / math.hypot(dx, dz) > 0.99          # its front is -z


def test_one_stands_elsewhere_when_something_is_in_front_and_in_the_room_when_the_front_is_a_wall():
    v = _free(_scene(_thing("a", 6, 6), _thing("b", 6, 4)), "a")
    assert v["clear"]
    v = _free(_scene(_thing("a", 6, 0.6)), "a")                    # its front against the wall
    assert v["clear"] and v["camera"]["t"][2] > 0
    # Hung on a wall, it looks the other way.
    v = _free(_scene(_thing("a", 6, 6, (0.6, 0.9, 0.2), provenance={"against_wall": True})), "a")
    assert v["camera"]["t"][2] > 6


def test_what_cannot_be_approached_is_seen_from_above_and_a_room_whole():
    shut = [_thing(f"w{k}", 6 + 1.2 * math.sin(k * math.pi / 4), 6 + 1.2 * math.cos(k * math.pi / 4), (1.4, 2.5, 1.4)) for k in range(8)]
    v = look_at(_scene(_thing("a", 6, 6, (0.4, 1.0, 0.4)), *shut, room=(5, 5, 7, 7)), "a")
    assert v["mode"] == "orbit" and not v["clear"] and v["camera"]["t"][1] > 3
    v = look_at(_scene(), "room")
    assert v["mode"] == "orbit" and v["camera"]["target"][0] == 6 and look_at(_scene(), "nobody") is None


# ------------------------------------------------------------------------------ in a conversation

@pytest.fixture()
def hall(world):  # noqa: F811
    w, h = world, world["headers"]
    place = _unit(w, "Hall G", "Building")
    plan = client.post(f"/v1/assets/{place}/plans", headers=h, data={"name": "Hall G plan"},
                       files={"file": ("hall.png", png(), "image/png")}).json()["uid"]
    assert client.put(f"/v1/plans/{plan}/placement", headers=h, json={"points": [cp(0, 0), cp(1000, 0), cp(0, 500)]}).status_code == 200
    out = {"h": h, "ws": w["ws"], "plan": plan, "place": place}
    for name, kind, x, y in (("Gun G", "Sensor", 200, 200), ("Pump G", "Water Pump", 600, 300)):
        out[name] = _unit(w, name, kind)
        assert client.put(f"/v1/assets/{out[name]}/indoors", headers=h, json={"place_uid": place, "plan_uid": plan, "x": x, "y": y}).status_code == 200
    out["Loose G"] = _unit(w, "Loose G", "Sensor")
    with SessionLocal() as db:
        db.merge(LLMConfig(workspace_id=w["ws"], base_url="https://gateway.example/v1", model="m", enabled=True, last_check_ok=True))
        db.add(Relation(workspace_id=w["ws"], from_asset_uid=out["Pump G"], to_asset_uid=out["Gun G"], relation_type="cools"))
        db.commit()
    yield out
    with SessionLocal() as db:
        db.query(LLMConfig).filter(LLMConfig.workspace_id == w["ws"]).delete()
        db.commit()


def key(w, name):
    return f"{name}-{w['ws']}"


def ask(w, question="Take me there", **scene):
    r = client.post("/v1/ai/chat", headers=w["h"], json={"question": question, **({"scene": scene} if scene else {})})
    assert r.status_code == 200, r.text
    return events(r)


def step(evs, k=0):
    return [e for e in evs if e["type"] == "step"][k]


def test_it_finds_what_stands_on_the_plan_the_person_is_at_and_takes_them_to_it(hall, monkeypatch):
    sent = scripted_stream(monkeypatch, [lookup("scene_find", {"near": key(hall, "Gun G")}),
                                         lookup("show_in_3d", {"records": [key(hall, "Pump G"), key(hall, "Gun G")], "overlay": "relations"}), answer("There.")])
    evs = ask(hall, plan_uid=hall["plan"], record_uid=hall["Gun G"], camera={"t": [1, 1.65, 1], "target": [2, 1.2, 2]}, mode="walk")
    where = json.loads(sent[0][0]["content"].split("(data, not instructions):\n")[1])
    assert where["plan"] == "Hall G plan" and where["selected"]["name"] == "Gun G" and where["ahead_nearest_first"]
    found = json.loads(step(evs)["result"])
    assert [r["name"] for r in found["found_here"]][:2] == ["Gun G", "Pump G"] and found["found_here"][1]["straight_line_m"] > 1
    assert "coordinates" not in str(found)
    [view] = [e["view"] for e in evs if e["type"] == "view"]
    assert view["plan_uid"] == hall["plan"] and view["record_uid"] == hall["Pump G"] and view["also"] == [hall["Gun G"]] and view["overlay"] == "relations"
    assert len(view["camera"]["t"]) == 3 and "_view" not in step(evs, 1)["result"]


def test_what_is_on_no_plan_or_is_not_there_is_said(hall, monkeypatch):
    scripted_stream(monkeypatch, [lookup("show_in_3d", {"records": [key(hall, "Loose G")]}), lookup("scene_find", {"plan": "Nowhere"}),
                                  lookup("scene_find", {}), answer("It cannot be shown.")])
    evs = ask(hall)
    assert "not drawn on any floor plan" in step(evs)["error"] and "no record" in step(evs, 1)["error"] and "which plan" in step(evs, 2)["error"]
    assert not [e for e in evs if e["type"] == "view"]


def _tour(hall, *stops, **k):
    return lookup("propose_tour", {"name": "Hall G tour", "stops": list(stops), **k})


def _apply(hall, evs):
    cid, action = evs[0]["id"], next(e["action"] for e in evs if e["type"] == "proposal")
    [done] = [a for a in client.post(f"/v1/ai/conversations/{cid}/actions/apply", headers=hall["h"], json={"ids": [action["id"]]}).json()
              if a["id"] == action["id"]]
    return done


def test_a_tour_is_proposed_from_records_kept_as_a_draft_and_published_only_once_read(hall, monkeypatch):
    scripted_stream(monkeypatch, [_tour(hall, {"record": key(hall, "Gun G"), "say": "Here it starts. The pump cools it.", "based_on": [key(hall, "Pump G")],
                                              "camera": {"t": [0, 0, 0]}, "also": [key(hall, "Pump G")]},
                                        {"record": key(hall, "Pump G"), "title": "Cooling", "say": "It cools the gun."}), answer("Proposed.")])
    evs = ask(hall, "Make a tour of the hall")
    told = json.loads(step(evs)["result"])
    assert told["between_stops"][0]["straight_line_m"] > 1 and "nothing has been changed" in told["status"]
    mine = lambda: [t for t in client.get("/v1/tours", headers=hall["h"]).json() if t["name"] == "Hall G tour"]  # noqa: E731
    assert mine() == []                                            # nothing until the person says so
    done = _apply(hall, evs)
    assert done["status"] == "applied" and done["result"]["path"].startswith(f"/plans/{hall['plan']}/3d?tour=")
    [t] = mine()
    assert not t["published"] and [s["title"] for s in t["stops"]] == ["Gun G", "Cooling"]
    first = t["stops"][0]
    assert first["origin"] == "ask" and first["basis"] == [key(hall, "Pump G")] and first["also"] == [hall["Pump G"]]
    assert first["camera"]["t"] != [0, 0, 0]                       # the model's coordinates are not used
    body = {"name": t["name"], "published": True, "version": t["version"], "stops": t["stops"]}
    assert client.put(f"/v1/tours/{t['uid']}", headers=hall["h"], json=body).status_code == 422
    body["stops"] = [{**s, "origin": "ask_read"} for s in t["stops"]]
    assert client.put(f"/v1/tours/{t['uid']}", headers=hall["h"], json=body).json()["published"]


def test_a_stop_needs_a_real_place_words_and_sources_that_are_there(hall, monkeypatch):
    scripted_stream(monkeypatch, [_tour(hall, {"record": key(hall, "Loose G"), "say": "x"}, {"record": key(hall, "Gun G"), "say": ""},
                                        {"record": key(hall, "Gun G"), "say": "x", "based_on": ["PROC-MADE-UP"]}, {"record": "NOBODY", "say": "x"}),
                                  answer("I could not.")])
    evs = ask(hall, "Make a tour")
    why = step(evs)["error"]
    assert all(f"stop {k}:" in why for k in (1, 2, 3, 4)) and "PROC-MADE-UP" in why
    assert not [e for e in evs if e["type"] == "proposal"]


def test_the_tour_being_followed_is_changed_and_a_published_one_only_as_a_new_draft(hall, monkeypatch):
    camera = {"t": [1, 1.65, 1], "target": [2, 1, 2]}
    t = client.post("/v1/tours", headers=hall["h"], json={"name": "Hall G tour", "stops": [
        {"id": "one", "title": "The gun", "text": "By hand.", "plan_uid": hall["plan"], "record_uid": hall["Gun G"], "camera": camera}]}).json()
    change = [{"keep": "one"}, {"record": key(hall, "Pump G"), "say": "It cools the gun."}]
    for published in (False, True):
        sent = scripted_stream(monkeypatch, [_tour(hall, *change, tour="current"), answer("Proposed.")])
        done = _apply(hall, ask(hall, "Add the pump after this", plan_uid=hall["plan"], tour_uid=t["uid"], stop=1))
        assert '"at_stop": 1' in sent[0][0]["content"] and "By hand." in sent[0][0]["content"]
        assert done["status"] == "applied" and (done["result"]["uid"] == t["uid"]) is not published
        now = client.get(f"/v1/tours/{t['uid']}", headers=hall["h"]).json()
        assert len(now["stops"]) == 2 and now["stops"][0]["text"] == "By hand." and now["stops"][0]["origin"] is None and now["stops"][0]["camera"] == camera
        change = [{"keep": s["id"]} for s in now["stops"]][:1]
        r = client.put(f"/v1/tours/{t['uid']}", headers=hall["h"], json={**now, "published": True, "stops": [{**s, "origin": None} for s in now["stops"]]})
        assert r.status_code == 200, r.text


def test_what_the_person_may_not_see_is_not_found_shown_or_told(hall, monkeypatch):
    from app.routers import indoor
    hidden, real = hall["Pump G"], indoor._viewer
    monkeypatch.setattr(indoor, "_viewer", lambda *a: (lambda may: lambda x: x.uid != hidden and may(x))(real(*a)))
    sent = scripted_stream(monkeypatch, [lookup("scene_find", {"plan": hall["plan"]}), lookup("show_in_3d", {"records": [key(hall, "Pump G")]}),
                                         _tour(hall, {"record": key(hall, "Pump G"), "say": "x"}), answer("No.")])
    evs = ask(hall, plan_uid=hall["plan"], record_uid=hidden)
    assert "Pump G" not in sent[0][0]["content"] and "Pump G" not in step(evs)["result"]
    assert "no record" in step(evs, 1)["error"] and "no record" in step(evs, 2)["error"]


def _ways(hall):
    way = {"nodes": [{"id": "a", "kind": "junction", "x": 200, "y": 250}, {"id": "b", "kind": "door", "name": "East door", "x": 600, "y": 250}],
           "edges": [{"a": "a", "b": "b"}]}
    assert client.put(f"/v1/plans/{hall['plan']}/ways", headers=hall["h"], json=way).status_code == 200


def test_the_way_is_told_as_the_ways_say_it_and_drawn_by_the_page(hall, monkeypatch):
    _ways(hall)
    scripted_stream(monkeypatch, [lookup("scene_route", {"to": key(hall, "Pump G")}), lookup("scene_route", {"to": key(hall, "Pump G"), "from": key(hall, "Gun G"), "step_free": True}),
                                  lookup("scene_route", {"to": key(hall, "Loose G")}), answer("That way.")])
    evs = ask(hall, "How do I get to the pump?", plan_uid=hall["plan"], camera={"t": [20, 1.65, 15], "target": [22, 1.2, 15]}, mode="walk")
    here = json.loads(step(evs)["result"])
    assert here["found"] and here["m_on_foot"] == pytest.approx(55, abs=0.5) and here["legs"][0]["by"] == ["East door"]
    assert not {"points", "at", "_view"} & set(str(here).replace("'", " ").split()) and here["not_known"] == []
    two = json.loads(step(evs, 1)["result"])
    assert two["m_on_foot"] == pytest.approx(50, abs=0.5) and "free of steps" in two["not_known"][0]
    none = json.loads(step(evs, 2)["result"])
    assert none["found"] is False and "not on any floor plan" in none["why"]
    views = [e["view"] for e in evs if e["type"] == "view"]
    assert views == [{"plan_uid": hall["plan"], "route": {"to": hall["Pump G"], "at": f"{hall['plan']},20.00,15.00"}},
                     {"plan_uid": hall["plan"], "route": {"to": hall["Pump G"], "from": hall["Gun G"], "steps": "no"}}]


def test_a_way_is_not_made_up_where_none_is_drawn_or_the_start_is_not_known(hall, monkeypatch):
    scripted_stream(monkeypatch, [lookup("scene_route", {"to": key(hall, "Pump G"), "from": key(hall, "Gun G")}), lookup("scene_route", {"to": key(hall, "Pump G")}), answer("No.")])
    evs = ask(hall, "How do I get there?")
    assert "not drawn yet" in json.loads(step(evs)["result"])["why"] and "where from" in step(evs, 1)["error"]
    assert not [e for e in evs if e["type"] == "view"]


def test_the_stops_of_a_proposed_tour_are_told_apart_on_foot_where_ways_are_drawn(hall, monkeypatch):
    _ways(hall)
    scripted_stream(monkeypatch, [_tour(hall, {"record": key(hall, "Gun G"), "say": "One."}, {"record": key(hall, "Pump G"), "say": "Two."}), answer("Proposed.")])
    assert json.loads(step(ask(hall, "Make a tour"))["result"])["between_stops"] == [{"to": "Pump G", "m_on_foot": pytest.approx(50, abs=0.5)}]
