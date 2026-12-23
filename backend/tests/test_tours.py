"""Facility tours: kept, published, and read by each viewer's own rights."""
import uuid

from app.routers import spatial, tours
from tests.test_indoor import client, png, world  # noqa: F401
from tests.test_plan_layers import _unit


def _stop(plan, **k):
    return {"id": uuid.uuid4().hex, "title": "The gun", "text": "Here it starts.", "plan_uid": plan, "mode": "walk",
            "camera": {"t": [1, 1.65, 2], "target": [3, 1.2, 2]}, **k}


def _hall(w):
    hall = _unit(w, f"Hall {uuid.uuid4().hex[:6]}", "Building")
    return client.post(f"/v1/assets/{hall}/plans", headers=w["headers"], data={"name": "Hall plan"},
                       files={"file": ("hall.png", png(), "image/png")}).json()["uid"]


def test_a_tour_is_kept_with_its_stops_and_not_overwritten_by_an_older_edit(world):  # noqa: F811
    h, plan, gun = world["headers"], _hall(world), _unit(world, "Gun V", "Sensor")
    r = client.post("/v1/tours", headers=h, json={"name": "Linac", "stops": [_stop(plan, record_uid=gun), _stop(plan)]})
    assert r.status_code == 201, r.text
    t = r.json()
    assert [s["record"] and s["record"]["name"] for s in t["stops"]] == ["Gun V", None] and t["stops"][0]["plan_name"] == "Hall plan"
    body = {"name": "Linac 2", "published": True, "stops": [t["stops"][1]], "version": 1}
    assert client.put(f"/v1/tours/{t['uid']}", headers=h, json=body).json()["version"] == 2
    assert client.put(f"/v1/tours/{t['uid']}", headers=h, json=body).status_code == 409
    assert [x["name"] for x in client.get("/v1/tours", headers=h).json() if x["uid"] == t["uid"]] == ["Linac 2"]
    assert client.delete(f"/v1/tours/{t['uid']}", headers=h).status_code == 204
    assert client.get(f"/v1/tours/{t['uid']}", headers=h).status_code == 404


def test_what_a_stop_may_be(world):  # noqa: F811
    h, plan = world["headers"], _hall(world)

    def post(*stops):
        return client.post("/v1/tours", headers=h, json={"name": "x", "stops": list(stops)}).status_code
    one = _stop(plan)
    assert post(one, one) == 422 and post(_stop(plan, record_uid="nobody")) == 422 and post(_stop("nowhere")) == 404
    assert post(_stop(plan, camera={"t": [1e9, 0, 0], "target": [0, 0, 0]})) == 422 and post(_stop(plan, mode="teleport")) == 422


def test_a_draft_is_for_its_editors_and_what_a_viewer_may_not_see_is_not_told(world, monkeypatch):  # noqa: F811
    h, plan, secret = world["headers"], _hall(world), _unit(world, "Secret V", "Sensor")
    t = client.post("/v1/tours", headers=h, json={"name": "Draft", "stops": [_stop(plan, record_uid=secret)]}).json()
    monkeypatch.setattr(tours, "_may_modify", lambda *_: False)
    assert client.get(f"/v1/tours/{t['uid']}", headers=h).status_code == 404
    assert t["uid"] not in [x["uid"] for x in client.get("/v1/tours", headers=h).json()]
    monkeypatch.setattr(tours, "_may_modify", spatial._may_modify)
    client.put(f"/v1/tours/{t['uid']}", headers=h, json={"name": "Out", "published": True, "stops": t["stops"], "version": 1})
    monkeypatch.setattr(tours, "_viewer", lambda *_: lambda asset: False)
    [s] = client.get(f"/v1/tours/{t['uid']}", headers=h).json()["stops"]
    assert s["record"] is None and s["record_uid"] is None and "Secret V" not in str(s)

    def hidden(*_a, **_k):
        raise tours.HTTPException(status_code=404)
    monkeypatch.setattr(tours, "_plan", hidden)
    got = client.get(f"/v1/tours/{t['uid']}", headers=h).json()
    assert got["stops"] == [] and got["left_out"] == 1 and got["may_edit"] is False
    assert client.put(f"/v1/tours/{t['uid']}", headers=h, json={"name": "Out", "stops": [], "version": 2}).status_code == 403
