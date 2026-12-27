"""Formulas, variables and controllers in the beam model, and the parameters simulators' files are read into."""
import math

import pytest

from app import beam_converters as bc
from app.beam_model_core import formulas as F
from app.beam_model_core import vocabulary as V
from app.beam_model_core.schema import Document
from app.beam_model_core.validation import load


def _doc(**more) -> dict:
    return {"schema_version": "argus.beam-model/2", "model": {"id": "m"}, "systems": [{"id": "s"}],
            "paths": [{"id": "p", "system": "s", "placements": ["Q1", "Q-2"]}],
            "components": [{"id": "Q1", "type": "quadrupole"}, {"id": "Q-2", "type": "quadrupole"}],
            "datasets": [{"id": "d", "path": "p", "values": {
                "Q1": {"s": 0, "physics": {"length": 1, "k1": 2}, "expressions": {"k1": "kq"}},
                "Q-2": {"s": 1, "physics": {"length": 1, "k1": -2}, "expressions": {"k1": "-Q1>k1 * SELF>length"}}}}],
            "variables": [{"id": "kq", "value": 2}], **more}


# --------------------------------------------------------------------------- the language

@pytest.mark.parametrize("text, value", [
    ("1 + 2 * 3", 7), ("-2^2", -4), ("2^3^2", 512), ("(1 + 2) * 3", 9), ("8 / 2 / 2", 2), ("sqrt(16) + abs(-1)", 5),
    ("atan2(1, 1)", math.pi / 4), ("1.5e-3 * 2", 3e-3), ("pi / degrees", 180), ("- -3", 3), ("nint(2.5)", 3),
])
def test_formulas_give_what_they_say(text, value):
    tree = F.parse(text)
    work = lambda t: F.evaluate_tree(t, F.CONSTANTS.__getitem__, lambda c, p: 0)  # noqa: E731
    assert work(tree) == pytest.approx(value)
    assert work(F.parse(F.text(tree))) == pytest.approx(value)               # written back, it means the same


@pytest.mark.parametrize("text", ["", "1 +", "f(", "2 3", "__import__('os')", "a.b()", "x if y else z", "1/0", "[1]",
                                  "log(-1)", "nosuch(1)", "(" * 100 + "1" + ")" * 100, "1" * 6000])
def test_a_bad_formula_is_an_error_never_code(text):
    with pytest.raises(F.FormulaError):
        F.evaluate_tree(F.parse(text), F.CONSTANTS.get, lambda c, p: 0)


# --------------------------------------------------------------------------- in a model

def test_changing_a_variable_moves_what_follows_it():
    doc = Document.model_validate(_doc())
    assert F.evaluate(doc).changes == []
    after, ev = F.apply(doc, {"kq": 3})
    assert {(c.component, c.after) for c in ev.changes} == {("Q1", 3), ("Q-2", -3)}
    assert after.variables[0].value == 3 and after.datasets[0].values["Q-2"].physics["k1"] == -3
    assert doc.variables[0].value == 2                                       # the model given is not touched
    assert F.evaluate(doc, {"nope": 1}).problems == ["nope is not a variable of this model"]


def test_controllers_set_or_add():
    knob = {"variables": [{"id": "x", "value": 1}], "controls": [{"component": "Q1", "parameter": "k2", "expression": "3 * x"}]}
    m = Document.model_validate(_doc(controllers=[{"id": "a", **knob}, {"id": "b", **knob}]))
    assert F.evaluate(m, {"a>x": 2}).changes[0].after == 9                   # absolute ones add up: 6 + 3
    bump = {"id": "bump", "type": "relative", "variables": [{"id": "x", "value": 0}],
            "controls": [{"component": "Q1", "parameter": "k1", "expression": "0.1 * x"}]}
    m = Document.model_validate(_doc(controllers=[bump]))
    assert F.evaluate(m).changes == []
    assert {c.component: c.after for c in F.evaluate(m, {"bump>x": 5}).changes} == {
        "Q1": pytest.approx(2.5), "Q-2": pytest.approx(-2.5)}
    moved, _ = F.apply(m, {"bump>x": 5})
    assert F.evaluate(moved).changes == []                                   # applied once, it does not add again


def test_a_model_says_when_its_formulas_do_not_hold():
    wrong = _doc()
    wrong["datasets"][0]["values"]["Q1"]["physics"]["k1"] = 7
    _d, report = load(wrong)
    assert report.ok and any("its formula gives k1 = 2" in w for w in report.warnings)
    for variables, says in (([{"id": "kq", "expression": "other"}], "other"),
                            ([{"id": "kq", "expression": "kr"}, {"id": "kr", "expression": "kq"}], "itself")):
        _d, report = load(_doc(variables=variables))
        assert not report.ok and any(says in e for e in report.errors)
    _d, report = load(_doc(controllers=[{"id": "c", "controls": [{"component": "gone", "parameter": "k1", "expression": "1"}]}]))
    assert not report.ok


def test_the_new_parts_survive_being_written():
    body = _doc(adjustments=[{"vary": [{"components": ["Q1"], "parameter": "k1"}], "targets": [{"quantity": "tune_x", "value": 0.3}]}])
    body["datasets"][0]["initial"] = {"optics": {"beta_x": 3}, "orbit": {"x": 1e-3}}
    body["components"][0]["geometry"] = {"alignment": {"body": {"x": 1e-4}}}
    body["datasets"][0]["values"]["Q1"]["physics"]["multipoles"] = [{"order": 2, "normal": 1.5, "kind": "electric"}]
    doc, report = load(body)
    assert report.ok, report.errors
    again = Document.model_validate(doc.to_json())
    assert again == doc and again.datasets[0].initial.optics["beta_x"] == 3
    body["datasets"][0]["values"]["Q1"]["physics"]["multipoles"] = [{"order": 2}]
    assert not load(body)[1].ok


# --------------------------------------------------------------------------- from simulators

MADX = """
kq0 := 1.2;
kf := kq0 * 1.5;
lq = 0.4;
beam, particle=electron, energy=0.51;
qf: quadrupole, l=lq, k1:=kf, k1s=0.1;
rb: rbend, l=1, angle=0.2, e1=0.01, fint=0.5, hgap=0.02;
m: multipole, knl={0, 0.3}, ksl={0, 0, 2};
k: kicker, hkick=1e-3, vkick=-2e-3;
rf: rfcavity, l=0.5, volt=2, freq=500, lag=0.25;
s: sequence, l=10, refer=entry;
 qf, at=0; rb, at=1; m, at=3; k, at=4; rf, at=5;
endsequence;
"""


def test_mad_x_units_faces_and_live_strengths():
    doc = bc.convert("x.madx", MADX)
    doc.pop("conversion")
    m, report = load(doc)
    assert report.ok, report.errors
    v = {k: r.physics for k, r in m.datasets[0].values.items()}
    assert v["QF"]["k1"] == pytest.approx(1.8) and v["QF"]["k1s"] == 0.1 and v["QF"]["length"] == 0.4
    assert v["RB"]["e1"] == pytest.approx(0.11) and v["RB"]["e2"] == pytest.approx(0.1)
    assert v["RB"]["edge1_int"] == pytest.approx(0.01)
    assert v["M"]["k1l"] == 0.3 and v["M"]["k2sl"] == 2
    assert (v["K"]["hkick"], v["K"]["vkick"]) == (1e-3, -2e-3)
    assert v["RF"]["voltage"] == 2e6 and v["RF"]["frequency"] == 5e8 and v["RF"]["phase"] == pytest.approx(0)
    ids = {x.id.lower(): x.id for x in m.variables}
    assert set(ids) >= {"kq0", "kf"} and "lq" not in ids                     # `=` is worked out once, `:=` lives on
    out = {c.component: c.after for c in F.evaluate(m, {ids["kq0"]: 2}).changes}
    assert out["QF"] == pytest.approx(3)


def test_every_parameter_a_converter_writes_is_in_the_vocabulary():
    doc = bc.convert("x.madx", MADX)
    for row in doc["datasets"][0]["values"].values():
        for k in row["physics"]:
            assert k in V.PARAMETERS or V.STRENGTH_NAME.match(k), k
