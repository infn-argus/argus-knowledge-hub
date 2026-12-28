"""The reference trajectory: which way a bend turns, as MAD-X's SURVEY and PALS define it."""
import copy
import math
from pathlib import Path

import pytest

from app import beam_converters as bc
from app.beam_converters import _pals_write
from app.beam_model_core.schema import Document
from app.beam_model_core.survey import START, Item, frame, go, lay, positions

HALF = math.pi / 2
SEQ = """
beam, particle=electron, energy=0.5;
B1: SBEND, L=1, ANGLE=0.3; UP: SBEND, L=1, ANGLE=0.2, TILT=-pi/2; DOWN: SBEND, L=1, ANGLE=0.2, TILT=pi/2;
SPTX1: SBEND, L=0.5, ANGLE=0.1; Q: QUADRUPOLE, L=0.2, K1=1;
LN: SEQUENCE, REFER=ENTRY, L=12;
SPTX1, AT=0; Q1: Q, AT=1; B1, AT=2; Q2: Q, AT=4; UP, AT=5; Q3: Q, AT=7; DOWN, AT=8; Q4: Q, AT=10;
ENDSEQUENCE;
"""


def pose(**k) -> dict:
    return {**START, **k}


def values(doc: dict) -> dict:
    return doc["datasets"][0]["values"]


@pytest.mark.parametrize("tilt, end", [
    # A quarter turn of radius 1, starting along x: y is to the left and z up.
    (0, pose(x=1, y=-1, yaw=-HALF)),                    # a positive bend goes right
    (math.pi, pose(x=1, y=1, yaw=HALF)),                # turned over, left
])
def test_a_positive_bend_turns_right(tilt, end):
    assert go(frame(), HALF, HALF, tilt).pose() == pytest.approx(end, abs=1e-12)


@pytest.mark.parametrize("tilt, sign", [(HALF, -1), (-HALF, 1)])
def test_a_tilted_bend_goes_down_or_up(tilt, sign):
    p = go(frame(), 1, 0.2, tilt).pose()
    assert p == pytest.approx(pose(x=5 * math.sin(0.2), z=sign * 5 * (1 - math.cos(0.2)), pitch=sign * 0.2), abs=1e-12)


def test_a_frame_goes_to_its_pose_and_back():
    p = pose(x=3, y=-2, z=1, yaw=2.5, pitch=-0.4, roll=0.7)
    assert frame(p).pose() == pytest.approx(p)
    f = go(frame(p), 2, 0.9, 0.3)                       # any bend keeps the axes square
    dot = lambda a, b: sum(i * j for i, j in zip(a, b))  # noqa: E731
    assert [dot(f.x, f.y), dot(f.y, f.z), dot(f.z, f.x), dot(f.x, f.x)] == pytest.approx([0, 0, 0, 1], abs=1e-12)
    assert frame(f.pose()).x == pytest.approx(f.x) and frame(f.pose()).y == pytest.approx(f.y)


def test_a_bend_in_steps_is_the_bend_whole():
    whole = go(frame(), 2, 1.1, 0.4).pose()
    f = frame()
    for _ in range(50):
        f = go(f, 2 / 50, 1.1 / 50, 0.4)
    assert f.pose() == pytest.approx(whole, abs=1e-9)


def test_a_path_lays_out_with_markers_inside_and_thin_bends():
    items = [Item(0, 1, HALF), Item(0.5, 0), Item(2, 0, 0.5), Item(3, 1)]
    out, end = lay(items, total=5)
    assert out[1]["yaw"] == pytest.approx(-HALF / 2) and out[2]["yaw"] == pytest.approx(-HALF)
    assert out[3]["yaw"] == pytest.approx(-HALF - 0.5) and set(out[0]) == {"x", "y", "yaw"}
    assert end["yaw"] == pytest.approx(-HALF - 0.5)
    ring, end = lay([Item(i, 1, HALF) for i in range(8)])      # two turns are counted, not lost
    assert end["yaw"] == pytest.approx(-4 * math.pi) and math.hypot(end["x"], end["y"]) < 1e-9


def test_madx_a_septum_bends_and_a_vertical_dogleg_climbs():
    v = values(bc.convert("line.madx", SEQ))
    g = {k: x["geometry"] for k, x in v.items()}
    assert g["Q1"]["yaw"] == pytest.approx(-0.1) and g["Q1"]["y"] < 0            # the septum turns the line too
    assert g["Q2"]["yaw"] == pytest.approx(-0.4) and g["Q2"]["z"] == 0
    assert g["Q3"]["pitch"] == pytest.approx(0.2) and g["Q3"]["yaw"] == pytest.approx(-0.4)
    assert g["Q4"]["pitch"] == pytest.approx(0) and g["Q4"]["z"] == pytest.approx(
        2 * 5 * (1 - math.cos(0.2)) + 2 * math.sin(0.2), abs=1e-6)              # two arcs and the drift between


RB = "RB: RBEND, L=1, ANGLE=0.5; Q: QUADRUPOLE, L=0.2; S: SEQUENCE, REFER=CENTRE, L=5; RB, AT=1; Q, AT=3; ENDSEQUENCE;"
ARC = 0.25 / math.sin(0.25)


@pytest.mark.parametrize("option, length", [("", ARC), ("OPTION, RBARC=TRUE;", ARC), ("OPTION, -RBARC;", 1),
                                            ("option, echo, rbarc=false;", 1)])
def test_a_rectangular_bends_length_is_its_chord_unless_told(option, length):
    v = values(bc.convert("rb.madx", option + RB))
    assert v["RB"]["physics"]["length"] == pytest.approx(length)
    assert v["RB"]["s"] == pytest.approx(1 - length / 2) and v["RB"]["native"]["parameters"]["L"] == 1
    a, b = v["RB"]["geometry"], lay([Item(0, length, 0.5)])[1]
    assert math.hypot(b["x"], b["y"]) == pytest.approx(length * math.sin(0.25) / 0.25) and a["yaw"] == 0


@pytest.mark.parametrize("bend", ["angle = 0.5", f"g = {2 * math.sin(0.25)!r}", f"rho = {0.5 / math.sin(0.25)!r}"])
def test_so_is_bmads(bend):
    v = values(bc.convert("rb.bmad", f"rb: rbend, l = 1, {bend}\nq: quadrupole, l = 0.2\nln: line = (rb, q)\nuse, ln\n"))
    rb, q = (next(x for k, x in v.items() if k.upper() == n) for n in ("RB", "Q"))
    assert rb["physics"]["length"] == pytest.approx(ARC) and rb["physics"]["angle"] == pytest.approx(0.5)
    assert q["s"] == pytest.approx(ARC)


def test_a_madx_survey_table_gives_its_own_positions():
    table = """@ NAME %06s "SURVEY"
@ SEQUENCE %02s "LN"
* NAME KEYWORD S L ANGLE X Y Z THETA PHI PSI TILT
$ %s %s %le %le %le %le %le %le %le %le %le %le
 "START" "MARKER" 0 0 0 0 0 0 0 0 0 0
 "D1" "DRIFT" 1 1 0 0 0 1 0 0 0 0
 "B1" "SBEND" 2 1 0.3 -0.148878 0 1.985067 -0.3 0 0 0
 "Q1" "QUADRUPOLE" 2.2 0.2 0 -0.207982 0 2.176134 -0.3 0 0 0
"""
    v = values(bc.convert("survey.tfs", table))
    assert v["B1"]["geometry"] == pytest.approx(pose(x=1))
    assert v["Q1"]["geometry"] == pytest.approx(pose(x=1.985067, y=-0.148878, yaw=-0.3))
    assert "x_orbit" not in (v["Q1"].get("optics") or {})
    # And it is where ARGUS's own survey puts it.
    ours, _ = lay([Item(1, 1, 0.3), Item(2, 0.2)])
    assert ours[1] == pytest.approx({"x": 1.985067, "y": -0.148878, "yaw": -0.3}, abs=1e-6)


def test_every_format_turns_the_same_way():
    files = {"a.lte": "B: SBEND, L=1, ANGLE=0.3\nQ: QUAD, L=0.2, K1=1\nLN: LINE=(B, Q)\n",
             "a.bmad": "b: sbend, l = 1, angle = 0.3\nq: quadrupole, l = 0.2, k1 = 1\nln: line = (b, q)\nuse, ln\n",
             "a.pals.yaml": "PALS:\n  facility:\n  - b: {kind: Bend, length: 1, BendP: {angle_ref: 0.3}}\n"
                            "  - q: {kind: Quadrupole, length: 0.2}\n  - ln: {kind: BeamLine, line: [b, q]}\n"}
    for name, text in files.items():
        v = {k.upper(): x for k, x in values(bc.convert(name, text)).items()}
        assert v["Q"]["geometry"]["yaw"] == pytest.approx(-0.3), name
        assert v["Q"]["geometry"]["y"] == pytest.approx(-(1 - math.cos(0.3)) / 0.3, abs=1e-6), name


def test_pals_starts_where_the_floor_says_and_says_where_a_model_starts():
    text = """PALS:
  facility:
  - b: {kind: Bend, length: 1, BendP: {angle_ref: 0.3}}
  - q: {kind: Quadrupole, length: 0.2}
  - ln:
      kind: BeamLine
      line:
      - s: {kind: BeginningEle, FloorP: {x: 2, y: 0.5, z: 10, theta: 0.3, user_set: true}}
      - b
      - q
"""
    doc = bc.convert("floor.pals.yaml", text)
    assert values(doc)["b"]["geometry"] == pytest.approx(pose(x=10, y=2, z=0.5, yaw=0.3))
    assert values(doc)["q"]["geometry"]["yaw"] == pytest.approx(0)
    doc.pop("conversion")
    doc["datasets"][0].pop("initial")
    out = _pals_write.write(Document.model_validate(doc), argus=False)["content"]
    again = values(bc.convert("again.pals.yaml", out))
    assert again["q"]["geometry"] == pytest.approx(values(doc)["q"]["geometry"], abs=1e-6)


def test_an_edited_pals_file_moves_all_that_follows():
    doc = bc.convert("line.madx", SEQ)
    doc.pop("conversion")
    for v in values(doc).values():                      # a model laid out in the hall's own frame
        v["geometry"] = {**v["geometry"], "x": v["geometry"]["x"] + 100}
    out = _pals_write.write(Document.model_validate(doc), argus=True)["content"]
    assert "angle_ref: 0.3" in out
    back = values(bc.convert("line.pals.yaml", out.replace("angle_ref: 0.3", "angle_ref: 0.5", 1)))
    assert back["SPTX1"]["geometry"]["x"] == 100
    assert back["Q2"]["geometry"]["yaw"] == pytest.approx(-0.6) and back["Q4"]["geometry"]["yaw"] == pytest.approx(-0.6)
    assert back["Q1"]["geometry"] == pytest.approx(values(doc)["Q1"]["geometry"], abs=1e-6)


def test_positions_are_worked_out_again_for_a_model_turned_the_old_way(db_world):
    from tests.test_beam_model import client
    auth = db_world
    doc = bc.convert("line.madx", SEQ)
    doc.pop("conversion")
    right = {k: v["geometry"] for k, v in values(doc).items()}
    old = copy.deepcopy(doc)
    for v in values(old).values():
        v["geometry"] = {"x": v["geometry"]["x"], "y": -v["geometry"]["y"], "yaw": -v["geometry"]["yaw"]}
    ident = old["datasets"][0]["id"]
    assert positions(Document.model_validate(old), ident) == right
    r = client.post("/v1/beam-model/positions", headers=auth, json={"model": old, "dataset": ident})
    assert r.status_code == 200 and r.json()["positions"] == right
    values(old)["Q2"].pop("s")
    r = client.post("/v1/beam-model/positions", headers=auth, json={"model": old, "dataset": ident})
    assert r.status_code == 422 and "Q2 has no s" in str(r.json())


def test_the_demo_linacs_spectrometer_dipole_bends_towards_its_line():
    from app.bundle import core
    from app.services.beam_model_v2 import revision
    bundle = core.read(Path(__file__).resolve().parents[1] / "demo_workspaces" / "medium-linac")
    angles = [v["physics"]["angle"] for v in bundle.rows("beam_model_values") if "angle" in (v["physics"] or {})]
    for row in bundle.rows("beam_model_documents"):
        doc = row["document"]
        assert row["revision"] == revision(doc)
        datasets = {d["id"]: d["values"] for d in doc["datasets"]}
        angles += [d["DIP01"]["physics"]["angle"] for d in datasets.values() if "DIP01" in d]
        dipole, screen = datasets["design-2026"]["DIP01"], datasets["design-2026-spectrometer"]["SCR03"]
        out = go(frame(dipole["geometry"]), dipole["physics"]["length"], dipole["physics"]["angle"]).pose()
        assert out["yaw"] == pytest.approx(screen["geometry"]["yaw"], abs=1e-4)
    text = next(r["body_markdown"] for r in bundle.rows("document_revisions") if r["uid"] == "vl-doc-madx-r1")
    assert "DIP01: SBEND, L=0.4, ANGLE=-0.5236;" in text
    assert angles == [-0.5236] * 5


from tests.test_beam_converters import db_world  # noqa: E402,F401 — the fixture
