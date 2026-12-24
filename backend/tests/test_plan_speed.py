"""A plan is prepared with as many questions to the database whatever it holds, is the same answer each time, and its
picture comes as small as where it is shown."""
import io
import uuid
from contextlib import contextmanager

import pytest
from fastapi.testclient import TestClient
from PIL import Image
from sqlalchemy import event

from app.db import SessionLocal, engine as database, keeping
from app.main import app
from app.models.asset import Asset, Relation
from app.models.indoor import FloorPlan, IndoorPlacement, PlaceLevel
from app.models.schema import Schema
from app.models.sharing import AssetShare
from app.models.workspace import Workspace
from app.services import indoor, plan_layers, sharing, sites, spatial
from tests.test_indoor import cp, png
from tests.test_plan_layers import _unit
from tests.test_spatial import token, world  # noqa: F401 — the same workspaces, records and token

client = TestClient(app)


@pytest.fixture
def db(world):
    """A session closed before the workspaces are removed, also when the test fails."""
    with SessionLocal() as session:
        yield session


@contextmanager
def questions():
    n = [0]

    def count(*_):
        n[0] += 1
    event.listen(database, "after_cursor_execute", count)
    try:
        yield n
    finally:
        event.remove(database, "after_cursor_execute", count)


def _plan(w, content=None, name="p.png"):
    hall = _unit(w, "Hall", "Building")
    r = client.post(f"/v1/assets/{hall}/plans", headers=w["headers"], data={"name": "Hall plan"},
                    files={"file": (name, content or png(), "image/png")})
    assert r.status_code == 201, r.text
    return hall, r.json()["uid"]


def _fill(w, hall, plan, n, first=0):
    """n rooms with a device in each, on floors of the hall, and a rack with a unit."""
    room0, dev0 = _unit(w, f"R{first}", "Room"), _unit(w, f"D{first}", "Chiller")
    rack, unit = _unit(w, f"K{first}", "Rack"), _unit(w, f"U{first}", "Server")
    db = SessionLocal()
    room_type, dev_type = db.get(Asset, room0).schema_uid, db.get(Asset, dev0).schema_uid
    for i in range(n):
        level = PlaceLevel(uid=str(uuid.uuid4()), workspace_id=w["ws"], place_uid=hall, name=f"F{first + i}", ordinal=i)
        room, dev = (Asset(uid=str(uuid.uuid4()), workspace_id=w["ws"], schema_uid=s, key=f"{t[0]}-{first + i}-{w['ws']}",
                           name=f"{t} {first + i}", type=t, attributes={}, record_status="Active")
                     for t, s in (("Room", room_type), ("Chiller", dev_type)))
        db.add_all([level, room, dev])
        db.flush()
        for a, inside, x in ((room, hall, 100), (dev, room.uid, 120)):
            db.add(IndoorPlacement(uid=str(uuid.uuid4()), workspace_id=w["ws"], asset_uid=a.uid, place_uid=inside,
                                   level_uid=level.uid, plan_uid=plan, plan_x=x + i, plan_y=50))
    db.add(IndoorPlacement(uid=str(uuid.uuid4()), workspace_id=w["ws"], asset_uid=rack, place_uid=hall, plan_uid=plan,
                           plan_x=300, plan_y=100))
    db.add(Relation(workspace_id=w["ws"], from_asset_uid=unit, to_asset_uid=rack, relation_type="located in"))
    db.commit()
    db.close()


def test_a_plan_asks_as_much_of_the_database_whatever_it_holds(world):
    w, h = world, world["headers"]
    hall, plan = _plan(w)
    assert client.put(f"/v1/plans/{plan}/placement", headers=h,
                      json={"points": [cp(0, 0), cp(1000, 0), cp(0, 500)]}).status_code == 200
    # A room with a plan of its own: what is on the hall's plan is looked at for being in it.
    room = _unit(w, "Inner", "Room")
    client.put(f"/v1/assets/{room}/indoors", headers=h, json={"place_uid": hall, "plan_uid": plan, "x": 100, "y": 50})
    inner = client.post(f"/v1/assets/{room}/plans", headers=h, data={"name": "Inner"},
                        files={"file": ("i.png", png(), "image/png")}).json()["uid"]
    client.put(f"/v1/plans/{inner}/placement", headers=h, json={"points": [cp(0, 0), cp(1000, 0), cp(0, 500)]})
    _fill(w, hall, plan, 3)

    def asked():
        out = {}
        for uid in (plan, inner):
            for view in ("scene3d", "scene", "layers"):
                with questions() as n:
                    assert client.get(f"/v1/plans/{uid}/{view}", headers=h).status_code == 200
                out[uid == plan, view] = n[0]
        return out
    asked()                                              # the first of a process also reads what it then keeps
    few = asked()
    _fill(w, hall, plan, 40, first=100)
    many = asked()
    # One more rack holds one more unit; a room more is a place more to look in for the inner plan (its own chain).
    for (whole, view), n in many.items():
        if whole:
            assert n <= few[whole, view] + 12, (view, few[whole, view], n)
    assert len(client.get(f"/v1/plans/{plan}/layers", headers=h).json()["items"]) == 1 + 2 * 43 + 2


def test_the_map_asks_as_much_of_the_database_however_much_is_located(world, db):
    w, h = world, world["headers"]
    pump, secret = db.get(Asset, w["pump"]).schema_uid, db.get(Asset, w["secret"]).schema_uid

    def locate(n, first):
        for i in range(first, first + n):
            for schema, name in ((pump, "Ion Pump"), (secret, "Secret Store")):
                a = Asset(uid=str(uuid.uuid4()), workspace_id=w["ws"], schema_uid=schema, key=f"{name[0]}{i}-{w['ws']}",
                          name=f"{name} {i}", type=name, attributes={}, record_status="Active")
                db.add(a)
                db.flush()
                spatial.set_location(db, a, spatial.point(41.82 + i * 1e-5, 12.67), actor="test")
        db.commit()

    def asked():
        out = {}
        for url in ("features?bbox=-180,-90,180,90", "extent", "nearby?latitude=41.82&longitude=12.67&radius_m=5000", "layers"):
            with questions() as n:
                r = client.get(f"/v1/map/{url}", headers=h)
            assert r.status_code == 200, r.text
            out[url] = n[0]
        return out
    locate(2, 0)
    asked()
    few = asked()
    locate(30, 10)
    assert asked() == few
    # And the restricted location of each is still left out.
    found = client.get("/v1/map/features?bbox=-180,-90,180,90", headers=h).json()["features"]
    assert len(found) == 32 and {f["properties"]["type"] for f in found} == {"Ion Pump"}


def test_the_map_says_when_there_is_more_also_when_some_was_left_out(world, db, monkeypatch):
    w = world
    for uid in (w["pump"], w["far"], w["secret"]):
        spatial.set_location(db, db.get(Asset, uid), spatial.point(41.82, 12.67), actor="test")
    db.commit()

    def answer():
        return client.get("/v1/map/features?bbox=-180,-90,180,90", headers=w["headers"]).json()
    whole = answer()
    assert len(whole["features"]) == 2 and whole["truncated"] is False
    monkeypatch.setattr(spatial, "MAP_LIMIT", 3)             # all three are looked at, one is not to be seen
    cut = answer()
    assert len(cut["features"]) == 2 and cut["truncated"] is True


def test_what_is_shared_is_asked_once_and_is_what_one_by_one_says(world, db):
    from app.services.visibility import shared_with
    w = world
    a, b = _unit(w, "Shared", "Chiller"), _unit(w, "Own", "Chiller")
    db.get(Workspace, w["ws"]).role = sites.ROLE
    db.get(Workspace, w["other"]).site_id = w["ws"]
    db.flush()
    db.add(AssetShare(record_uid=a, workspace_id=w["ws"], to_workspace_id=w["other"]))
    db.flush()
    sharing.refresh(db)
    db.commit()
    records = [db.get(Asset, a), db.get(Asset, b)]
    alone = [shared_with(r, w["other"]) for r in records]
    with keeping(db), questions() as n:
        together = [shared_with(r, w["other"]) for r in records * 5]
    assert alone == [True, False] and together == alone * 5 and n[0] == 1
    # Taken back: known again as soon as that look is over.
    db.query(AssetShare).filter_by(record_uid=a).delete()
    sharing.refresh(db)
    db.commit()
    with keeping(db):
        assert not shared_with(db.get(Asset, a), w["other"])
    assert db.info.get("keeping") is None


def test_what_was_read_is_read_once_only_while_keeping(world, db):
    uid = db.query(Schema.uid).filter_by(workspace_id=world["ws"]).first()[0]

    def look():
        with questions() as n:
            for _ in range(5):
                assert db.get(Schema, uid).uid == uid
        return n[0]
    with keeping(db), keeping(db):
        assert look() == 1
    try:
        with keeping(db):
            raise ValueError
    except ValueError:
        pass
    assert db.info.get("keeping") is None and look() == 5          # let go again, after an error too


def test_a_racks_units_come_in_one_order(world, db):
    w = world
    hall, plan = _plan(w)
    rack, units = _unit(w, "Rack", "Rack"), [_unit(w, f"S{i}", "Server") for i in range(8)]
    db.add(IndoorPlacement(uid=str(uuid.uuid4()), workspace_id=w["ws"], asset_uid=rack, place_uid=hall, plan_uid=plan,
                           plan_x=10, plan_y=10))
    for u in units:
        db.add(Relation(workspace_id=w["ws"], from_asset_uid=u, to_asset_uid=rack, relation_type="located in"))
    db.commit()
    view = plan_layers.scene(db, db.get(FloorPlan, plan), lambda a: True, may_read_tickets=lambda x: True)
    assert [u["uid"] for u in view["units"]] == sorted(units)


def _wide(r):
    return Image.open(io.BytesIO(r.content)).size


def test_the_picture_comes_as_small_as_it_is_shown(world, db):
    h = world["headers"]
    _, plan = _plan(world, png(3000, 1500))
    url = f"/v1/plans/{plan}/image"
    whole = client.get(url, headers=h)
    assert whole.headers["content-type"] == "image/png" and _wide(whole) == (3000, 1500)
    small = client.get(url, headers=h, params={"width": 700})
    assert small.headers["content-type"] == "image/webp" and _wide(small) == (1024, 512)
    assert _wide(client.get(url, headers=h, params={"width": 512})) == (512, 256)
    for much in (2049, 5000):                                      # no smaller one is wide enough
        assert client.get(url, headers=h, params={"width": much}).content == whole.content
    # Each has its own tag, and is not sent again.
    assert small.headers["etag"] != whole.headers["etag"]
    assert client.get(url, headers={**h, "If-None-Match": small.headers["etag"]}, params={"width": 700}).status_code == 304
    assert client.get(url, headers={**h, "If-None-Match": small.headers["etag"]}).status_code == 200
    for bad in (0, "x"):
        assert client.get(url, headers=h, params={"width": bad}).status_code == 422
    # Seen by whoever may see the plan, small as whole.
    stranger = token(db, world["other"])
    db.commit()
    assert client.get(url, headers=stranger, params={"width": 700}).status_code == 404
    # Another picture in its place: the small one is of that.
    path = db.get(FloorPlan, plan).storage_path
    import os
    with open(path, "wb") as f:
        Image.new("RGB", (3000, 1500), "red").save(f, "PNG")
    later = os.stat(path).st_mtime_ns + 5_000_000_000
    os.utime(path, ns=(later, later))
    again = client.get(url, headers=h, params={"width": 700})
    assert again.headers["etag"] != small.headers["etag"]
    r, g, b = Image.open(io.BytesIO(again.content)).convert("RGB").getpixel((5, 5))
    assert r > 200 and g < 60 and b < 60


def test_a_picture_that_cannot_be_made_smaller_is_given_whole(world, db):
    h = world["headers"]
    _, plan = _plan(world)                                         # 1000 wide: no wider than 1024
    assert _wide(client.get(f"/v1/plans/{plan}/image", headers=h, params={"width": 600})) == (1000, 500)
    row = db.get(FloorPlan, plan)
    row.width_px = 3000
    db.commit()
    with open(row.storage_path, "wb") as f:
        f.write(b"not a picture")
    r = client.get(f"/v1/plans/{plan}/image", headers=h, params={"width": 600})
    assert r.status_code == 200 and r.content == b"not a picture" and r.headers["content-type"] == "image/png"
    row.mime_type = "image/svg+xml"
    assert indoor.picture_at(row, 512) == (row.storage_path, "image/svg+xml", 0)


def test_a_clear_background_stays_clear(world):
    out = io.BytesIO()
    Image.new("RGBA", (2000, 1000), (0, 0, 0, 0)).save(out, "PNG")
    _, plan = _plan(world, out.getvalue())
    r = client.get(f"/v1/plans/{plan}/image", headers=world["headers"], params={"width": 512})
    assert Image.open(io.BytesIO(r.content)).convert("RGBA").getpixel((3, 3))[3] == 0
