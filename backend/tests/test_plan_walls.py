"""Walls, doors and windows read from a plan's PDF, and what hangs on them in 3D (services/plan_walls.py, scene/fabric.py)."""
import math
from types import SimpleNamespace

import pytest

from app.scene import compiler, fabric, placement
from app.services import plan_walls
from tests.test_indoor import at
from tests.test_plan_layers import _unit
from tests.test_scene_compiler import _validate, client
from tests.test_spatial import world  # noqa: F401

PX_M = 0.1         # metres to a pixel in test_indoor's plan
PT = 20.0          # points to the metre
W, H = 30.0, 20.0  # the sheet, metres


def pdf(body: str, rotate: int = 0) -> bytes:
    """A one-page PDF of `body`, drawn in metres from the top left corner."""
    w, h = W * PT, H * PT
    stream = f"{PT} 0 0 {-PT} 0 {h} cm\n{body}".encode()
    objects = [b"<< /Type /Catalog /Pages 2 0 R >>", b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
               f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {w} {h}] /Rotate {rotate} /Contents 4 0 R /Resources "
               "<< /Font << /F 5 0 R >> >> >>".encode(),
               b"<< /Length %d >>\nstream\n%s\nendstream" % (len(stream), stream),
               b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"]
    out, at = b"%PDF-1.4\n", []
    for n, o in enumerate(objects, 1):
        at.append(len(out))
        out += b"%d 0 obj\n%s\nendobj\n" % (n, o)
    start = len(out)
    out += b"xref\n0 %d\n0000000000 65535 f \n" % (len(at) + 1) + b"".join(b"%010d 00000 n \n" % a for a in at)
    return out + b"trailer << /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF" % (len(at) + 1, start)


def rect(x0, z0, x1, z1) -> str:
    return f"{x0} {z0} m {x1} {z0} l {x1} {z1} l {x0} {z1} l h S\n"


K = 0.5523
# A 10 x 8 m house with 0.3 m walls: a window in the north wall (x 5 to 7), a door in the south one (x 6 to 7, hung at
# 6 and opening inwards), a staircase, the height, and a small table that is not a building.
HOUSE = ("0.03 w\n" + rect(2, 2, 5, 2.3) + rect(7, 2, 12, 2.3) + rect(2, 9.7, 6, 10) + rect(7, 9.7, 12, 10) +
         rect(2, 2.3, 2.3, 9.7) + rect(11.7, 2.3, 12, 9.7) + rect(22, 3, 24, 3.4) +
         "0.01 w\n5 2 m 7 2 l S 5 2.15 m 7 2.15 l S 5 2.3 m 7 2.3 l S\n" +
         f"7 9.7 m 7 {9.7 - K} {6 + K} 8.7 6 8.7 c S\n" +
         "".join(f"9 {4 + n * 0.3} m 10.2 {4 + n * 0.3} l S\n" for n in range(9)) +
         "BT /F 0.5 Tf 1 0 0 -1 14 15 Tm (PIANO TERRA H = 3,90 m) Tj ET\n")


@pytest.mark.parametrize("rotate", [0, 90, 180, 270])
def test_a_house_is_read_from_its_lines_whichever_way_the_page_is_turned(rotate):
    f = plan_walls.read(pdf(HOUSE, rotate), H if rotate in (90, 270) else W)
    assert f["height"] == 3.9
    length = sum(max(r[2] - r[0], r[3] - r[1]) for r in f["walls"])
    assert length == pytest.approx(3 + 5 + 4 + 5 + 2 * 7.4, abs=0.1)      # the table is left out
    assert len(f["windows"]) == 1 and len(f["doors"]) == 1                # the stairs are no window
    if rotate == 0:
        assert f["windows"][0] == pytest.approx([5, 2, 7, 2.3], abs=0.01)
        d = f["doors"][0]
        assert d["hinge"] == pytest.approx([6, 9.7], abs=0.01) and d["shut"] == pytest.approx([7, 9.7], abs=0.01)
        assert d["open"] == pytest.approx([6, 8.7], abs=0.01) and d["across"] == pytest.approx([9.7, 10], abs=0.01)


def test_a_sheet_without_walls_gives_none_and_a_broken_file_does_not_stop_the_plan(tmp_path):
    assert plan_walls.read(pdf("0.03 w\n" + rect(1, 1, 3, 1.3)), W) is None
    assert plan_walls.read(pdf(""), W) is None
    plan = SimpleNamespace(uid="p", source_kind="pdf", source_path=str(tmp_path / "p.pdf"), width_px=300.0)
    assert plan_walls.of_plan(plan, 0.1) is None                          # the file is missing
    (tmp_path / "p.pdf").write_bytes(b"not a pdf")
    assert plan_walls.of_plan(plan, 0.1) is None


def test_what_is_read_is_kept_until_the_scale_changes(tmp_path, monkeypatch):
    path = tmp_path / "p.pdf"
    path.write_bytes(pdf(HOUSE))
    plan = SimpleNamespace(uid="p", source_kind="pdf", source_path=str(path), width_px=300.0)
    first = plan_walls.of_plan(plan, 0.1)
    assert first["windows"]
    read, calls = plan_walls.read, []
    monkeypatch.setattr(plan_walls, "read", lambda *a: calls.append(a) or read(*a))
    assert plan_walls.of_plan(plan, 0.1) == first and not calls
    plan_walls.of_plan(plan, 0.11)
    assert len(calls) == 1
    plan.source_kind = "image"
    assert plan_walls.of_plan(plan, 0.1) is None


def test_what_hangs_on_a_wall_is_put_against_it_with_its_front_to_the_room():
    walls = [[0, 0, 10, 0.3], [0, 0.3, 0.3, 8]]
    assert placement.against_wall(5, 0.6, 0.2, walls) == pytest.approx((5, 0.41, 0.0))
    assert placement.against_wall(0.7, 4, 0.2, walls) == pytest.approx((0.41, 4, math.pi / 2))
    assert placement.against_wall(5, -0.4, 0.2, walls) == pytest.approx((5, -0.11, math.pi))         # outside
    assert placement.against_wall(5, 4, 0.2, walls) is None
    assert placement.against_wall(5, 0.6, 0.2, walls, yaw=math.pi) is None      # said to face the wall: left alone
    assert placement.against_wall(5, 0.6, 0.2, walls, yaw=0.1) == pytest.approx((5, 0.41, 0.1))


def test_a_room_is_the_floor_its_walls_close():
    walls = [[0, 0, 10, 0.2], [0, 5, 4, 5.2], [5, 5, 10, 5.2], [0, 0.2, 0.2, 5], [9.8, 0.2, 10, 5], [6, 0.2, 6.1, 5]]
    f = {"walls": walls, "windows": [], "doors": []}
    found = plan_walls.rooms(f, {"a": (2, 2), "b": (8, 2), "out": (20, 20), "in the wall": (6.05, 3)})
    assert set(found) == {"a", "b"}                       # the 1 m doorway in the south wall closes `a` too
    assert sorted(map(tuple, found["b"])) == [(6.1, 0.2), (6.1, 5.0), (9.8, 0.2), (9.8, 5.0)]
    assert min(p[0] for p in found["a"]) == 0.2 and max(p[0] for p in found["a"]) == 6.0
    # Two rooms in one space, or a space with no wall on one side: the drawing does not say where they end.
    assert set(plan_walls.rooms(f, {"a": (2, 2), "c": (4, 2), "b": (8, 2)})) == {"b"}
    assert plan_walls.rooms({**f, "walls": walls[:3]}, {"a": (2, 2)}) == {}


def test_the_scene_has_the_building_on_its_floor_and_the_panel_on_its_wall():
    f = {**plan_walls.read(pdf(HOUSE), W), "floor_m": 4.0}
    view = {"uid": "p", "name": "P", "metres_per_px": 0.1, "width_px": 300, "height_px": 200, "scale_known": True,
            "layers": [], "items": [{"uid": "a", "name": "A", "type": "Distribution Panel", "layer": "fixed",
                                     "x": 80, "y": 26, "floor_m": 4.0, "turned": False}]}
    lib = compiler.Library()
    lib._of_type = lambda uid: ("distribution_panel", {})
    doc = compiler.compile_view(view, lib, fabric=f)
    by = {e["id"]: e for e in doc["entities"]}
    assert by["wall:p"]["pose"]["t"] == [0, 4, 0] and by["wall:p"]["layer"] == "walls"
    walls = doc["geometries"][by["wall:p"]["geometry"]["schematic"]]
    assert walls["bounds"]["max"][1] == pytest.approx(3.9)
    assert {p["part"] for p in walls["parts"]} == {"wall", "sill", "lintel"}
    panel = by["asset:a"]["pose"]
    assert panel["provenance"]["against_wall"] and panel["t"] == pytest.approx([8, 4, 2.42]) and panel["yaw"] == 0
    assert doc["layers"][-1]["id"] == "walls"
    without = compiler.compile_view(view, lib)
    assert not any(e["layer"] == "walls" for e in without["entities"]) and without["layers"] == []
    leaf = fabric.boxes(f)["door"][0]
    assert leaf[1] == pytest.approx(1, abs=0.02) and abs(leaf[7]) == pytest.approx(math.pi / 2)


def test_a_plan_uploaded_as_a_pdf_shows_its_walls_once_it_is_placed(world):  # noqa: F811
    h = world["headers"]
    house = _unit(world, "House W", "Building")
    plan = client.post(f"/v1/assets/{house}/plans", headers=h, data={"name": "House"},
                       files={"file": ("house.pdf", pdf(HOUSE), "application/pdf")}).json()

    def scene():
        r = client.get(f"/v1/plans/{plan['uid']}/scene3d", headers=h)
        assert r.status_code == 200, r.text
        return r.json()
    assert not any(e["layer"] == "walls" for e in scene()["entities"])      # its scale is a guess until then
    wide = plan["width_px"]
    unit = 0.01 * (3000 / wide)                                             # metres to the pixel: 30 m across
    points = []
    for x, y in ((0, 0), (wide, 0), (0, plan["height_px"])):
        lon, lat = at(x * unit / PX_M, y * unit / PX_M)
        points.append({"x": x, "y": y, "longitude": lon, "latitude": lat})
    assert client.put(f"/v1/plans/{plan['uid']}/placement", headers=h, json={"points": points}).status_code == 200
    room, porch = _unit(world, "Room W", "Room"), _unit(world, "Porch W", "Room")
    for uid, x, y in ((room, 4, 6), (porch, 14, 6)):
        assert client.put(f"/v1/assets/{uid}/indoors", headers=h, json={
            "place_uid": house, "plan_uid": plan["uid"], "x": x / unit, "y": y / unit}).status_code == 200
    doc = scene()
    _validate(doc)
    # A room known by its point: the floor inside the walls, or a mark in the open; both can be picked.
    for uid, low, high, source in ((room, 2.3, 11.7, "drawing"), (porch, 13.5, 14.5, "plan_point")):
        e = next(e for e in doc["entities"] if e["id"] == f"asset:{uid}")
        b = doc["geometries"][e["geometry"]["schematic"]]["bounds"]
        assert e["kind"] == "room" and e["flags"]["selectable"] and e["pose"]["provenance"]["source"] == source
        assert [b["min"][0], b["max"][0]] == pytest.approx([low, high], abs=0.03)
    kinds = {e["kind"]: e for e in doc["entities"] if e["layer"] == "walls"}
    assert set(kinds) == {"wall", "door", "window"} and not any(e["flags"]["selectable"] for e in kinds.values())
    top = doc["geometries"][kinds["wall"]["geometry"]["schematic"]]["bounds"]["max"][1]
    assert top == pytest.approx(3.9)                                        # as the drawing says
