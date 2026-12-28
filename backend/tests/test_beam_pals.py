"""PALS, the Particle Accelerator Lattice Standard: read into the canonical beam model, written from it, and
back without loss. All files here are written for these tests."""
import json
import math
import re
from pathlib import Path

import pytest

from app import beam_converters as bc
from app.beam_converters import ConversionError, Options
from app.beam_converters import _pals_text as T
from app.beam_converters._pals_write import write
from app.beam_model_core import formulas as F
from app.beam_model_core.schema import Document
from app.beam_model_core.validation import load

FIX = Path(__file__).parent / "fixtures" / "beam_model"


def _read(facility: str, more: str = "", **options) -> tuple[dict, dict]:
    pad = "\n".join("    " + x for x in facility.strip("\n").split("\n"))
    doc = bc.convert("test.pals.yaml", f"PALS:\n  version: null\n{more}  facility:\n{pad}\n", Options(**options))
    conversion = doc.pop("conversion")
    _doc, report = load(doc)
    assert report.ok, report.errors
    return doc, conversion


def _values(doc: dict, path: str = "main") -> dict:
    return next(d for d in doc["datasets"] if d["path"] == path)["values"]


def _physics(doc: dict, name: str, path: str = "main") -> dict:
    return _values(doc, path)[name]["physics"]


def _of(name: str, body: str, begin: str = "") -> dict:
    """One element's physics, alone on a line."""
    inner = "\n".join("    " + x for x in body.strip("\n").split("\n"))
    doc, _ = _read(f"- {name}:\n{inner}\n- main:\n    kind: BeamLine\n    line:{begin}\n      - {name}")
    return _physics(doc, name)


ELECTRON = """
      - begin: {kind: BeginningEle, ReferenceP: {species_ref: electron, pc_ref: 1.0e9}}"""


# --------------------------------------------------------------------------- the elements

def test_each_parameter_goes_to_its_canonical_name():
    assert _of("Q", "kind: Quadrupole\nlength: 0.5\nMagneticMultipoleP: {Kn1: 2, Ks1: 0.5, Kn2L: 3}") == {
        "length": 0.5, "k1": 2, "k1s": 0.5, "k2": 6}
    assert _of("S", "kind: Solenoid\nlength: 1\nSolenoidP: {Ksol: 0.2}") == {"length": 1, "ks": 0.2}
    thin = _of("M", "kind: Multipole\nMagneticMultipoleP: {Kn3L: 7}")
    assert thin == {"k3l": 7, "length": 0.0}
    # A positive horizontal kick turns the beam towards +x: against the bend's sign, as PALS has it.
    kick = _of("K", "kind: Kicker\nlength: 0.2\nMagneticMultipoleP: {Kn0L: 1.0e-3, Ks0: 1.0e-2}")
    assert kick["hkick"] == -1e-3 and kick["vkick"] == pytest.approx(2e-3)
    rf = _of("RF", "kind: RFCavity\nlength: 1\nRFP: {voltage: 2.0e6, frequency: 5.0e8, phase: 0.1, "
                   "zero_phase: ABOVE_TRANSITION, dE_ref: 1.0e6}")
    assert rf["phase"] == pytest.approx(0.1 + math.pi / 2) and rf["voltage"] == 2e6
    assert rf["energy_gain"] == pytest.approx(1e-3)


def test_a_field_in_tesla_is_normalised_when_the_momentum_is_known():
    body = "kind: Quadrupole\nlength: 0.5\nMagneticMultipoleP: {Bn1: 10}"
    alone = _of("Q", body)
    assert alone["multipoles"] == [{"order": 1, "normal": 10, "kind": "magnetic", "unit": "field"}]
    known = _of("Q", body, ELECTRON)
    assert known["k1"] == pytest.approx(-10 * 299792458 / 1e9)               # an electron's charge is negative


@pytest.mark.parametrize("given, length, angle", [
    ("length: 2\nBendP: {angle_ref: 0.2}", 2, 0.2),
    ("length: 2\nBendP: {g_ref: 0.1}", 2, 0.2),
    ("length: 2\nBendP: {radius_ref: 10}", 2, 0.2),
    ("BendP: {angle_ref: 0.2, radius_ref: 10}", 2, 0.2),
    ("BendP: {angle_ref: 0.2, L_chord: 1.9966683329365626}", 2, 0.2),
])
def test_a_bend_is_the_same_however_it_is_given(given, length, angle):
    p = _of("B", f"kind: Bend\n{given}")
    assert (p["length"], p["angle"]) == (pytest.approx(length), pytest.approx(angle))


def test_rectangular_faces_become_a_sectors():
    p = _of("B", "kind: Bend\nlength: 2\nBendP: {angle_ref: 0.2, e1_rect: 0.01, e2_rect: 0}")
    assert p["e1"] == pytest.approx(0.11) and p["e2"] == pytest.approx(0.1)


def test_apertures_and_displacements():
    doc, _ = _read("""
- Q:
    kind: Quadrupole
    length: 0.5
    ApertureP: {shape: RECTANGULAR, x_min: -0.02, x_max: 0.04, y_min: -0.01, y_max: 0.01, location: EXIT_END}
    BodyShiftP: {x_offset: 1.0e-4, z_rot: 0.002}
    MetaP: {alias: PS-7, component_type: "quadrupole"}
- main: {kind: BeamLine, line: [Q]}
""")
    c = doc["components"][0]
    assert c["boundaries"] == [{"s_start": 0.5, "s_end": 0.5, "profile": {
        "shape": "rectangle", "half_width_x": 0.03, "half_height_y": 0.01, "offset_x": 0.01}}]
    assert c["geometry"]["alignment"]["body"] == {"x": 1e-4, "z_rot": 0.002} and c["aliases"] == ["PS-7"]


# --------------------------------------------------------------------------- lines and branches

def test_lines_repeat_turn_round_and_overlap():
    doc, _ = _read("""
- a: {kind: Quadrupole, length: 1}
- b: {kind: Sextupole, length: 0.5}
- d: {kind: Drift, length: 0.25}
- cell: {kind: BeamLine, line: [a, d, b]}
- main:
    kind: BeamLine
    line:
      - cell:
          repeat: 2
      - cell:
          direction: -1
      - m:
          kind: Marker
          placement: {offset: 0.1, base_item: cell, from_point: ENTRANCE_END}
""")
    p = doc["paths"][0]
    ids = [x if isinstance(x, str) else x["component"] for x in p["placements"]]
    assert ids == ["a", "b", "a#2", "b#2", "b#3", "a#3", "m"]
    assert [x.get("reversed") for x in p["placements"] if isinstance(x, dict)] == [True, True]
    assert [v["s"] for v in _values(doc).values()] == [0, 1.25, 1.75, 3, 3.5, 4.25, 3.6]
    assert next(c for c in doc["components"] if c["id"] == "a#2")["definition"] == "a"


def test_a_multipass_line_is_one_piece_of_metal():
    doc, _ = _read("""
- q: {kind: Quadrupole, length: 1}
- ir: {kind: BeamLine, multipass: true, line: [q, q]}
- x: {kind: Marker}
- one: {kind: BeamLine, line: [ir, x, ir]}
- two: {kind: BeamLine, line: [ir]}
- lat: {kind: Lattice, branches: [one, two]}
""")
    assert [c["id"] for c in doc["components"]] == ["q", "q#2", "x"]
    one, two = (p["placements"] for p in doc["paths"])
    assert one == ["q", "q#2", "x", {"component": "q", "id": "q@2"}, {"component": "q#2", "id": "q#2@2"}]
    assert two == ["q", "q#2"]


def test_forks_say_how_paths_join():
    doc, _ = _read("""
- q: {kind: Quadrupole, length: 1}
- inj: {kind: BeamLine, line: [q, {end: {kind: Fork, ForkP: {to_line: ring, destination_element: here, new_branch: null}}}]}
- ring:
    kind: BeamLine
    periodic: true
    line: [q, {here: {kind: Marker}}, q, {out: {kind: Fork, ForkP: {to_line: dump}}}, q]
- dump: {kind: BeamLine, line: [q]}
- lat: {kind: Lattice, branches: [inj, ring]}
""")
    assert [(p["id"], p["topology"]) for p in doc["paths"]] == [("inj", "open"), ("ring", "closed"), ("dump", "open")]
    assert doc["connections"] == [
        {"kind": "merge", "from": {"path": "inj"}, "to": {"path": "ring", "component": "here"}},
        {"kind": "branch", "from": {"path": "ring", "component": "out"}, "to": {"path": "dump"}}]


def test_inheritance_set_commands_and_name_patterns():
    doc, _ = _read("""
- constants:
    - lq: 0.3
- base: {kind: Quadrupole, length: lq, MagneticMultipoleP: {Kn1: 1}}
- qa1: {inherit: base}
- qa2: {inherit: base, MagneticMultipoleP: {Kn1L: 0.6}}
- set: {parameter: "qa.*>MagneticMultipoleP.Kn2", value: 5}
- set: {parameter: "Quadrupole::qa1>MagneticMultipoleP.Kn1", value: 2 * PARAMETER}
- main: {kind: BeamLine, line: [qa1, qa2, qa1]}
""".replace("- set: {parameter", "- set: {parameter"))
    assert _physics(doc, "qa1") == {"length": 0.3, "k1": 2, "k2": 5}
    assert _physics(doc, "qa2") == {"length": 0.3, "k1": 2, "k2": 5}
    text = """PALS:
  facility:
    - q: {kind: Quadrupole, length: 1}
    - main: {kind: BeamLine, line: [q, q]}
  post_expansion:
    - set: {parameter: "main>>q#2>MagneticMultipoleP.Kn1", value: 3}
"""
    values = bc.convert("x.pals.yaml", text)["datasets"][0]["values"]
    assert "k1" not in values["q"]["physics"] and values["q#2"]["physics"]["k1"] == 3


def test_the_beam_and_where_it_starts():
    doc, _ = _read("""
- begin:
    kind: BeginningEle
    ReferenceP: {species_ref: anti-proton, E_tot_ref: 2.0e9}
    TwissP: {beta_a: 10, alpha_b: -1, eta_x: 0.5, phi_a: 3.141592653589793}
    ParticleP: {x: 1.0e-3}
- m: {kind: Marker}
- main: {kind: BeamLine, line: [begin, m]}
""")
    b = doc["beams"][0]
    assert b["species"] == "antiproton" and b["charge"] == -1 and b["reference_energy"] == 2
    assert b["rest_mass"] == pytest.approx(938.272, abs=1e-3)
    initial = doc["datasets"][0]["initial"]
    assert initial["optics"] == {"beta_x": 10, "alpha_y": -1, "dx": 0.5, "mux": pytest.approx(0.5)}
    assert initial["orbit"] == {"x": 1e-3}


# --------------------------------------------------------------------------- formulas and knobs

KNOBS = """
- variables:
    - kq: 1.5
    - half: expr(kq / 2)
- qf: {kind: Quadrupole, length: 0.5, MagneticMultipoleP: {Kn1: expr(kq)}}
- qd: {kind: Quadrupole, length: 0.5, MagneticMultipoleP: {Kn1: expr(-half + qf>MagneticMultipoleP.Kn1)}}
- once: {kind: Quadrupole, length: 0.5, MagneticMultipoleP: {Kn1: 2 * kq}}
- c1: {kind: Kicker, length: 0.1}
- c2: {kind: Kicker, length: 0.1}
- ps:
    kind: Controller
    control_type: ABSOLUTE
    variables: [{amp: 2}]
    controls:
      - {parameter: "c.>MagneticMultipoleP.Kn0L", expression: 1.0e-3 * amp}
- main: {kind: BeamLine, line: [qf, qd, once, c1, c2]}
"""


def test_what_is_live_stays_live():
    doc, _ = _read(KNOBS)
    v = _values(doc)
    assert v["qf"]["expressions"] == {"k1": "kq"} and v["qf"]["physics"]["k1"] == 1.5
    assert v["qd"]["expressions"] == {"k1": "-half + qf>k1"} and v["qd"]["physics"]["k1"] == 0.75
    assert "expressions" not in v["once"] and v["once"]["provenance"]["k1"]["expression"] == "2 * kq"
    assert [(c["component"], c["parameter"]) for c in doc["controllers"][0]["controls"]] == [("c1", "hkick"), ("c2", "hkick")]
    assert [c["expression"] for c in doc["controllers"][0]["controls"]] == ["-0.001 * amp"] * 2
    assert v["c1"]["physics"]["hkick"] == pytest.approx(-2e-3)               # worked out from the controller
    m = Document.model_validate(doc)
    out = {(c.component, c.parameter): c.after for c in F.evaluate(m, {"kq": 2, "ps>amp": 1}).changes}
    assert out[("qd", "k1")] == 1 and out[("c2", "hkick")] == pytest.approx(-1e-3)


def test_formulas_and_controllers_survive_writing_as_plain_pals():
    doc, _ = _read(KNOBS)
    m = Document.model_validate(doc)
    text = write(m, argus=False)["content"]
    assert "Kn1: expr(kq)" in text and "Kn1: expr(-half + qf>MagneticMultipoleP.Kn1)" in text
    again = Document.model_validate({k: x for k, x in bc.convert("x.pals.yaml", text).items() if k != "conversion"})
    for settings in ({}, {"kq": 3}, {"ps>amp": 5}):
        a, b = ({(c.component, c.parameter): pytest.approx(c.after) for c in F.evaluate(x, settings).changes}
                for x in (m, again))
        assert a.keys() == b.keys() and all(b[k] == a[k].expected for k in a)


def test_adjustments_both_ways():
    doc, _ = _read("""
- qf: {kind: Quadrupole, length: 0.5}
- main: {kind: BeamLine, line: [qf]}
""", more="""  adjustments:
    - optimize:
        - vary: {parameter: qf>MagneticMultipoleP.Kn1}
        - target: {parameter: tune_a, value: 0.31}
        - target: {parameter: qf>TwissP.beta_b, value: 12, weight: 2}
""")
    want = [{"vary": [{"components": ["qf"], "parameter": "k1"}], "targets": [
        {"quantity": "tune_x", "value": 0.31}, {"quantity": "beta_y", "component": "qf", "value": 12, "weight": 2}]}]
    assert doc["adjustments"] == want
    again = bc.convert("x.pals.yaml", write(Document.model_validate(doc), argus=False)["content"])
    assert again["adjustments"] == want


# --------------------------------------------------------------------------- writing, and back

def _models():
    out = {}
    for f in sorted(FIX.iterdir()):
        if f.name.endswith((".py", ".tfs")) or f.name == "ring_assets.json":
            continue
        text = f.read_text()
        d = json.loads(text) if f.suffix == ".json" else {}
        if "beam-model" not in str(d.get("schema_version") or d.get("format")):
            d = bc.convert(f.name, text)
            d.pop("conversion")
        out[f.name] = Document.model_validate(load(d)[0].to_json())
    return out


MODELS = _models()


@pytest.mark.parametrize("name", MODELS)
def test_an_argus_model_comes_back_whole(name):
    doc = MODELS[name]
    out = write(doc)
    back = bc.convert(out["filename"], out["content"])
    assert back.pop("conversion")["from_argus"] and back == doc.to_json()
    # Reformatted by another program: compared value by value, and still nothing has changed.
    other = out["content"].replace('written: "', 'written: "other-')
    back = bc.convert(out["filename"], other)
    assert back.pop("conversion")["changes"] == [] and back == doc.to_json()


@pytest.mark.parametrize("name", MODELS)
def test_the_pals_part_alone_says_the_same_lattice(name):
    doc = MODELS[name]
    out = write(doc, argus=False)
    assert "argus_model" not in out["content"]
    back = bc.convert(out["filename"], out["content"], Options(name_hints=False))
    back.pop("conversion")
    d, report = load(back)
    assert report.ok, report.errors
    made = [n for n in re.findall(r"\w+_at_\w+", out["content"])]
    ids = {c.id: T.Names().of(c.id) for c in doc.components}
    types = {c.id: c.type for c in d.components}
    assert len(d.paths) == len(doc.paths)
    for p, q in zip(doc.paths, d.paths):
        assert (p.topology, [(ids[x.component], x.reversed) for x in p.placement_list()]) == (
            q.topology, [(x.component, x.reversed) for x in q.placement_list()
                         if types[x.component] != "marker" or x.component in ids.values() and x.component not in made])
        if p.length:
            assert q.length == pytest.approx(p.length, abs=1e-8)
    for c in doc.components:
        if ids[c.id] in types and c.type:
            assert types[ids[c.id]] == c.type


def _edited(name: str, *subs) -> tuple[dict, dict, list]:
    doc = MODELS[name]
    text = write(doc)["content"]
    for pattern, new in subs:
        text, n = re.subn(pattern, new, text, count=1, flags=re.M)
        assert n
    back = bc.convert("edited.pals.yaml", text)
    changes = back.pop("conversion")["changes"]
    assert load(back)[1].ok
    return doc.to_json(), back, changes


def test_only_what_was_changed_in_the_file_changes_in_the_model():
    before, after, changes = _edited("ring.beam.json", (r"^(    - QUAA101:\n(?:.*\n){3}.*Kn1: ).*$", r"\g<1>1.25"))
    assert changes == ["QUAA101: k1 4.30926 → 1.25"]
    row = next(d for d in after["datasets"] if "QUAA101" in d["values"] and d["values"]["QUAA101"].get("physics"))
    assert row["values"]["QUAA101"]["physics"]["k1"] == 1.25
    assert row["values"]["QUAA101"]["provenance"]["k1"]["source"] == "pals"
    assert after["external_bindings"] == before["external_bindings"] if before.get("external_bindings") else True
    assert after["components"] == before["components"]


def test_an_element_taken_out_or_put_in():
    before, after, changes = _edited("ring.beam.json", (r"^          - QUAA101\n", ""))
    assert "QUAA101: no longer on any path" in changes
    assert not any("QUAA101" in str(x) for x in after["paths"][0]["placements"])
    _b, after, changes = _edited("ring.beam.json", (r"^          - QUAA101\n", (
        "          - QUAA101\n          - EXTRA:\n              kind: Quadrupole\n              length: 0.01\n"
        "              MagneticMultipoleP:\n                Kn1: 2\n")))
    assert "EXTRA: added (quadrupole)" in changes
    ids = [x if isinstance(x, str) else x["component"] for x in after["paths"][0]["placements"]]
    assert ids[ids.index("QUAA101") + 1] == "EXTRA"


def test_a_changed_strength_replaces_the_formula_it_followed():
    m = Document.model_validate(_read(KNOBS)[0])
    text = write(m)["content"].replace("Kn1: expr(kq)", "Kn1: 9", 1)
    back = bc.convert("x.pals.yaml", text)
    row = _values(back)["qf"]
    assert row["physics"]["k1"] == 9 and not (row.get("expressions") or {}).get("k1")


def test_the_report_names_what_pals_cannot_say():
    report = write(MODELS["ring.beam.json"])["report"]
    lost = {r["what"]: r["count"] for r in report["lost"]}
    assert lost["a component's states"] == 1 and lost["a component on no path"] == 2
    assert report["standard"] == "PALS" and report["commit"] == T.PALS_COMMIT


def test_names_pals_does_not_allow():
    doc = Document.model_validate({
        "schema_version": "argus.beam-model/2", "model": {"id": "m"}, "systems": [{"id": "s"}],
        "paths": [{"id": "a b", "system": "s", "placements": ["Q 1", "Q-1", "SELF", "1x"]}],
        "components": [{"id": i, "type": "quadrupole", "parameters": {"length": 1}} for i in ("Q 1", "Q-1", "SELF", "1x")]})
    text = write(doc, argus=False)["content"]
    for name in ("Q_1:", "Q_1_2:", "SELF_2:", "_1x:"):
        assert f"- {name}" in text
    back = bc.convert("x.pals.yaml", write(doc)["content"])
    back.pop("conversion")
    assert back == doc.to_json()


# --------------------------------------------------------------------------- what is refused, and safety

@pytest.mark.parametrize("text, says", [
    ("a: 1", "PALS: node"),
    ("PALS:\n  facility:\n    - include: other.yaml", "several files"),
    ("PALS:\n  load: [a.pals.yaml]\n  facility: []", "several files"),
    ("PALS:\n  facility:\n    - q: &x {kind: Marker}\n    - r: *x", "aliases"),
    ("PALS:\n  facility:\n    - q: !!python/object:os.system {}", "tag"),
    ("PALS:\n  facility:\n    - q: {kind: Marker}", "no beam line"),
    ("PALS:\n  facility:\n    - l: {kind: BeamLine, line: [q]}", "not defined"),
    ("PALS:\n  facility:\n    - l: {kind: BeamLine, line: [l]}", "contains itself"),
    ("PALS:\n  facility:\n    - q: {kind: Marker}\n    - l: {kind: BeamLine, line: [{q: {repeat: 100000000}}]}", "more than"),
    ("PALS:\n  facility:\n    - q: {kind: Quadrupole, length: __import__('os')}", "q: length"),
    ("PALS:\n  facility:\n    - q: {kind: Marker}\n    - set: {parameter: '(a+)+b>length', value: 1}", "too complicated"),
    ("PALS: [\n", "not YAML"),
])
def test_what_cannot_be_read_is_said(text, says):
    with pytest.raises(ConversionError, match=re.escape(says)):
        bc.convert("bad.pals.yaml", text)


def test_a_damaged_argus_block_says_how_to_go_on():
    text = write(MODELS["linac.beam.json"])["content"].replace('"argus.beam-model/2"', '"other/9"')
    with pytest.raises(ConversionError, match="Take that block out"):
        bc.convert("x.pals.yaml", text)


# --------------------------------------------------------------------------- through the hub

def test_the_hub_reads_writes_and_works_out_formulas(db_world):
    from tests.test_beam_model import client
    h = db_world
    assert "pals" in {f["name"] for f in client.get("/v1/beam-model/formats", headers=h).json()}
    text = "PALS:\n  facility:\n" + "\n".join("    " + x for x in KNOBS.strip().split("\n")) + "\n"
    out = client.post("/v1/beam-model/convert", headers=h, json={"filename": "knobs.pals.yaml", "content": text}).json()
    assert out["check"]["ok"], out["check"]
    model = client.post("/v1/beam-model/evaluate", headers=h, json={"model": out["model"], "settings": {"kq": 2}}).json()
    assert {c["component"] for c in model["changes"]} == {"qf", "qd"} and model["problems"] == []
    assert model["model"]["variables"][0]["value"] == 2
    assert client.post("/v1/beam-model/evaluate", headers=h, json={"model": {"model": 1}}).status_code == 422

    done = client.post("/v1/beam-model/import", headers=h, json=out["model"])
    assert done.status_code == 200, done.text
    seen = client.post("/v1/beam-models/knobs/evaluate", headers=h, json={"settings": {"ps>amp": 4}}).json()
    assert [(c["component"], c["after"]) for c in seen["changes"]] == [
        ("c1", pytest.approx(-4e-3)), ("c2", pytest.approx(-4e-3))]
    written = client.get("/v1/beam-model/models/knobs/export/pals", headers=h).json()
    assert written["filename"] == "knobs.pals.yaml" and written["report"]["argus_model"]
    back = client.post("/v1/beam-model/convert", headers=h, json={
        "filename": written["filename"], "content": written["content"]}).json()
    assert back["model"] == client.get("/v1/beam-model/models/knobs/export?format=2", headers=h).json()
    plain = client.get("/v1/beam-model/models/knobs/export/pals?argus=false", headers=h).json()
    assert "argus_model" not in plain["content"]
    assert client.get("/v1/beam-model/models/knobs/export/pals?dataset=nope", headers=h).status_code == 422
    assert client.get("/v1/beam-model/models/none/export/pals", headers=h).status_code == 404


from tests.test_beam_converters import db_world  # noqa: E402,F401 — the fixture
