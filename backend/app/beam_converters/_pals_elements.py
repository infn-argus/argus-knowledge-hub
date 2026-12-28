"""One element in PALS and in the canonical beam model: the kinds and types, and each parameter with its units.
Used both ways, so that what is written is what is read (docs/beam-model-format.md, "PALS").

A PALS element is a kind and a flat set of parameters by path (`MagneticMultipoleP.Kn1`); each value is a
`Val`: a number (or text), with the live formula it follows when it has one.
"""
from __future__ import annotations

import math
import re
from dataclasses import dataclass, field
from typing import Any, Callable, Optional

from app.beam_converters._pals_text import scaled
from app.beam_model_core import formulas
from app.beam_model_core import vocabulary as V

C_LIGHT = 299792458.0


@dataclass
class Val:
    value: Any
    tree: Optional[tuple] = None             # the live formula, in canonical terms
    text: Optional[str] = None               # how the file writes it, when not a plain number

    def times(self, factor: float) -> "Val":
        return Val(self.value * factor if _num(self.value) else self.value,
                   scaled(self.tree, factor) if self.tree is not None else None, self.text)


def _num(v: Any) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool)


# --------------------------------------------------------------------------- kinds and types

# PALS kind → the type an element of it is, before its name says more.
KINDS = {
    "ACKicker": "ac_kicker", "BeamBeam": "beam_beam", "Bend": "dipole", "Converter": "converter",
    "CrabCavity": "crab_cavity", "Drift": "drift", "EGun": "electron_source", "Feedback": "generic",
    "Fiducial": "reference_point", "FloorShift": "patch", "Foil": "foil", "Fork": "marker",
    "Instrument": "generic_monitor", "Kicker": "corrector", "Marker": "marker", "Mask": "collimator",
    "Match": "match", "Multipole": "multipole", "Octupole": "octupole", "Patch": "patch",
    "Placeholder": "reference_point", "Quadrupole": "quadrupole", "RFCavity": "rf_cavity",
    "ReferenceChange": "reference_change", "Sextupole": "sextupole", "Solenoid": "solenoid",
    "Taylor": "transfer_map", "UnionEle": "generic", "Wiggler": "wiggler", "Girder": "girder",
}
NO_LENGTH = {"Marker", "Fork", "BeginningEle", "BeamBeam", "Fiducial", "Match", "ReferenceChange", "Placeholder"}
_TYPE_KIND = {
    "dipole": "Bend", "quadrupole": "Quadrupole", "sextupole": "Sextupole", "octupole": "Octupole",
    "multipole": "Multipole", "solenoid": "Solenoid", "corrector": "Kicker", "kicker": "Kicker",
    "ac_kicker": "ACKicker", "undulator": "Wiggler", "wiggler": "Wiggler", "rf_cavity": "RFCavity",
    "accelerating_structure": "RFCavity", "buncher": "RFCavity", "decelerating_structure": "RFCavity",
    "generic_rf": "RFCavity", "rf_deflector": "CrabCavity", "crab_cavity": "CrabCavity", "rf_gun": "EGun",
    "electron_source": "EGun", "collimator": "Mask", "scraper": "Mask", "mask": "Mask", "aperture": "Mask",
    "iris": "Mask", "foil": "Foil", "stripping_foil": "Foil", "injection_foil": "Foil", "converter": "Converter",
    "positron_source": "Converter", "patch": "Patch", "reference_change": "ReferenceChange", "match": "Match",
    "transfer_map": "Taylor", "beam_beam": "BeamBeam", "interaction_point": "Marker", "drift": "Drift",
    "marker": "Marker", "reference_point": "Marker", "observation_point": "Marker", "beam_pipe": "Drift",
    "vacuum_chamber": "Drift", "bellows": "Drift", "girder": "Girder",
}
# Types a kind of PALS says fully: for every other the report says what it became.
EXACT = {"dipole", "quadrupole", "sextupole", "octupole", "multipole", "solenoid", "corrector", "kicker", "ac_kicker",
         "wiggler", "rf_cavity", "crab_cavity", "electron_source", "mask", "collimator", "foil", "converter", "patch",
         "reference_change", "match", "transfer_map", "beam_beam", "drift", "marker", "girder", "generic_monitor"}


def kind_of(type_: str, physics: dict, length: float, native: Optional[dict] = None) -> str:
    """The PALS kind of a component: by its type, else by what it does to the beam."""
    if (native or {}).get("format", (native or {}).get("source")) == "pals" and native.get("type") in KINDS and \
            V.normalise_type(KINDS[native["type"]]) == type_:
        kind = native["type"]
        return "Marker" if kind == "Fork" else kind
    kind = _TYPE_KIND.get(type_)
    if kind is None:
        if V.family(type_) == "diagnostic":
            kind = "Instrument"
        elif physics.get("angle"):
            kind = "Bend"                                        # a septum that bends the reference trajectory
        elif any(physics.get(k) for k in ("kick", "hkick", "vkick")):
            kind = "Kicker"
        elif any(V.STRENGTH_NAME.match(k) and physics[k] for k in physics):
            kind = "Multipole"
        else:
            kind = "Drift" if length else "Marker"
    return "Drift" if kind in NO_LENGTH and length else kind


# --------------------------------------------------------------------------- parameters

# canonical parameter ↔ (PALS path, PALS value for one canonical unit)
DIRECT = {
    "length": ("length", 1), "tilt": ("BendP.tilt_ref", 1), "e1": ("BendP.e1", 1), "e2": ("BendP.e2", 1),
    "edge1_int": ("BendP.edge1_int", 1), "edge2_int": ("BendP.edge2_int", 1), "h1": ("BendP.h1", 1),
    "h2": ("BendP.h2", 1), "ks": ("SolenoidP.Ksol", 1), "bsol": ("SolenoidP.Bsol", 1),
    "voltage": ("RFP.voltage", 1), "gradient": ("RFP.gradient", 1), "frequency": ("RFP.frequency", 1),
    "harmonic": ("RFP.harmonic_number", 1), "phase": ("RFP.phase", 1), "active_length": ("RFP.L_active", 1),
    "cells": ("RFP.num_cells", 1), "energy_gain": ("RFP.dE_ref", 1e9),
}
_BY_PATH = {path: (key, 1 / factor) for key, (path, factor) in DIRECT.items()}
RF_KINDS, BODY = {"RFCavity", "CrabCavity"}, ("x", "y", "z", "x_rot", "y_rot", "z_rot")
_FIELD = re.compile(r"(MagneticMultipoleP|ElectricMultipoleP)\.(?:([KBE])([ns])(\d+)(L?)|tilt(\d+))")
_PHASE0 = {"ACCELERATING": 0.0, "BELOW_TRANSITION": -math.pi / 2, "ABOVE_TRANSITION": math.pi / 2}
OPTICS = {"beta_a": ("beta_x", 1), "beta_b": ("beta_y", 1), "alpha_a": ("alpha_x", 1), "alpha_b": ("alpha_y", 1),
          "eta_x": ("dx", 1), "eta_y": ("dy", 1), "etap_x": ("dpx", 1), "etap_y": ("dpy", 1),
          "phi_a": ("mux", 1 / (2 * math.pi)), "phi_b": ("muy", 1 / (2 * math.pi))}
# Groups with no canonical form: kept as the file gives them in the native data, and written back from there.
KEPT = ("ACKickerP", "BeamBeamP", "ConverterP", "FoilP", "MaterialP", "PatchP", "ReferenceChangeP", "TaylorP",
        "TrackingP", "CoordinateSetP")


def one_of(path: str) -> set:
    """The parameters that say the same thing: giving one takes back the others."""
    m = _FIELD.fullmatch(path)
    if m and m.group(4) is not None:
        group, skew, n = m.group(1), m.group(3), m.group(4)
        letters = "E" if group.startswith("E") else "KB"
        return {f"{group}.{x}{skew}{n}{i}" for x in letters for i in ("", "L")}
    for group in (("BendP.g_ref", "BendP.Bn0_ref", "BendP.radius_ref"), ("BendP.e1", "BendP.e1_rect"),
                  ("BendP.e2", "BendP.e2_rect"), ("length", "BendP.L_chord", "BendP.L_rectangle"),
                  ("RFP.voltage", "RFP.gradient"), ("RFP.frequency", "RFP.harmonic_number"),
                  ("SolenoidP.Ksol", "SolenoidP.Bsol"), ("ReferenceP.pc_ref", "ReferenceP.E_tot_ref"),
                  *((f"ApertureP.{a}_{x}", f"ApertureP.{a}_{y}") for a in "xy" for x in ("min", "max")
                    for y in ("center", "width"))):
        if path in group:
            return set(group)
    return {path}


def merge(base: dict, own: dict) -> dict:
    """An element's parameters over the ones it inherits."""
    out = dict(base)
    for path in own:
        for other in one_of(path):
            if other not in own:
                out.pop(other, None)
    return {**out, **own}


@dataclass
class Read:
    physics: dict = field(default_factory=dict)
    expressions: dict = field(default_factory=dict)       # key → tree
    written: dict = field(default_factory=dict)           # key → (PALS path, text)
    component: dict = field(default_factory=dict)
    notes: list = field(default_factory=list)


def read_element(kind: str, p: dict, momentum: Optional[tuple] = None) -> Read:
    """A PALS element's canonical parameters. `momentum` is (pc in eV, charge in e) at its entry: with it, fields
    in tesla become normalised strengths."""
    r = Read()
    length = _value(p, "length")
    rigidity = momentum[1] * C_LIGHT / momentum[0] if momentum and momentum[0] and momentum[1] else None

    def put(key: str, v: Val, path: str, factor: float = 1.0) -> None:
        x = v.times(factor)
        r.physics[key] = x.value
        if x.tree is not None:
            r.expressions[key] = x.tree
        if v.text or path.split(".")[-1].lower() != key:
            r.written[key] = (path, v.text)

    if kind == "Bend":
        length = _bend(p, put, r, rigidity)
    elif "length" in p:
        put("length", p["length"], "length")
    r.physics.setdefault("length", length or 0.0)
    for path, v in p.items():
        if path in _BY_PATH and path not in ("length", "RFP.phase") and not path.startswith("BendP"):
            put(_BY_PATH[path][0], v, path, _BY_PATH[path][1])
    if "SolenoidP.Bsol" in p and rigidity:
        put("ks", p["SolenoidP.Bsol"], "SolenoidP.Bsol", rigidity)
        r.physics.pop("bsol", None)
        r.expressions.pop("bsol", None)
    if kind in RF_KINDS or any(x.startswith("RFP.") for x in p):
        zero = str(p["RFP.zero_phase"].value) if "RFP.zero_phase" in p else "ACCELERATING"
        phase = p.get("RFP.phase") or Val(0.0)
        plus = _PHASE0.get(zero, 0.0)
        tree = phase.tree if phase.tree is None or not plus else (
            "bin", "+" if plus > 0 else "-", phase.tree, ("num", abs(plus)))
        put("phase", Val(phase.value + plus, tree, phase.text), "RFP.phase")
        if "RFP.cavity_type" in p:
            r.physics["cavity_type"] = str(p["RFP.cavity_type"].value).lower()
    if "ReferenceChangeP.dE_ref" in p:
        put("energy_gain", p["ReferenceChangeP.dE_ref"], "ReferenceChangeP.dE_ref", 1e-9)
    _fields(kind, p, length or 0.0, rigidity, put, r)
    body = {k: p[path].value for k in BODY if (path := f"BodyShiftP.{k}" if "rot" in k else f"BodyShiftP.{k}_offset")
            in p and p[path].value}
    if body:
        r.component["geometry"] = {"alignment": {"body": body}}
    bounds = _aperture(p, length or 0.0, r)
    if bounds:
        r.component["boundaries"] = bounds
    if "MetaP.alias" in p and str(p["MetaP.alias"].value or ""):
        r.component["aliases"] = [str(p["MetaP.alias"].value)]
    if "MetaP.description" in p and isinstance(p["MetaP.description"].value, str) and p["MetaP.description"].value:
        r.component["description"] = str(p["MetaP.description"].value)
    if "MetaP.label" in p and isinstance(p["MetaP.label"].value, str) and p["MetaP.label"].value:
        r.component["name"] = str(p["MetaP.label"].value)
    return r


def _value(p: dict, path: str, default: Any = None) -> Any:
    v = p.get(path)
    return v.value if v is not None and v.value is not None else default


def _bend(p: dict, put, r: Read, rigidity: Optional[float]) -> float:
    """A bend's length and angle from any two of what may define it, and its pole faces as a sector's."""
    g = _value(p, "BendP.g_ref")
    if g is None and _value(p, "BendP.radius_ref"):
        g = 1 / _value(p, "BendP.radius_ref")
    if g is None and _value(p, "BendP.Bn0_ref") is not None:
        if rigidity is None:
            r.notes.append("a bend given by its field (Bn0_ref) has no angle: the beam's momentum is not known")
        else:
            g = rigidity * _value(p, "BendP.Bn0_ref")
    angle, length = _value(p, "BendP.angle_ref"), _value(p, "length")
    chord, flat = _value(p, "BendP.L_chord"), _value(p, "BendP.L_rectangle")
    if length is None and chord is not None:
        if angle is None:
            angle = 2 * math.asin(max(-1.0, min(1.0, chord * (g or 0.0) / 2)))
        length = chord * (angle / 2) / math.sin(angle / 2) if angle else chord
    elif length is None and flat is not None:
        if angle is None:
            angle = math.asin(max(-1.0, min(1.0, flat * (g or 0.0))))
        length = flat * angle / math.sin(angle) if angle else flat
    elif length is None:
        length = angle / g if g and angle is not None else 0.0
    if angle is None:
        angle = (g or 0.0) * length
    if "length" in p:
        put("length", p["length"], "length")
    else:
        r.physics["length"] = length
    if "BendP.angle_ref" in p:
        put("angle", p["BendP.angle_ref"], "BendP.angle_ref")
    elif "BendP.g_ref" in p and "length" in p:
        put("angle", p["BendP.g_ref"], "BendP.g_ref", length)
        r.physics["angle"] = angle
    else:
        r.physics["angle"] = angle
        source = next((x for x in ("BendP.radius_ref", "BendP.Bn0_ref", "BendP.L_chord") if x in p), None)
        if source:
            r.written["angle"] = (source, p[source].text)
    shape = str(_value(p, "BendP.ref_geometry", "ARC"))
    if shape != "ARC":
        r.physics["ref_geometry"] = shape.lower()
    turn = {"ENTRANCE_COORDS": (0.0, angle), "EXIT_COORDS": (angle, 0.0)}.get(shape, (angle / 2, angle / 2))
    for n, more in ((1, turn[0]), (2, turn[1])):
        if f"BendP.e{n}" in p:
            put(f"e{n}", p[f"BendP.e{n}"], f"BendP.e{n}")
        elif f"BendP.e{n}_rect" in p or (shape != "ARC" and more):
            v = p.get(f"BendP.e{n}_rect") or Val(0.0)
            put(f"e{n}", Val((v.value or 0.0) + more, None, v.text), f"BendP.e{n}_rect")
    for k in ("edge1_int", "edge2_int", "h1", "h2"):
        if f"BendP.{k}" in p:
            put(k, p[f"BendP.{k}"], f"BendP.{k}")
    if "BendP.tilt_ref" in p:
        put("tilt", p["BendP.tilt_ref"], "BendP.tilt_ref")
    if _value(p, "BendP.Kn0_from_g_ref") is False and not any(f"MagneticMultipoleP.{k}" in p for k in (
            "Kn0", "Bn0", "Kn0L", "Bn0L")):
        r.physics["k0"] = 0.0
    return length


def _fields(kind: str, p: dict, length: float, rigidity: Optional[float], put, r: Read) -> None:
    """Multipoles: normalised magnetic ones by their plain names; the rest as entries of `multipoles`."""
    rest: dict[tuple, dict] = {}
    unknown = False
    for path, v in p.items():
        m = _FIELD.fullmatch(path)
        if not m or m.group(2) is None or v.value is None:
            continue
        group, letter, skew, n, whole = m.group(1), m.group(2), m.group(3), int(m.group(4)), bool(m.group(5))
        tilt = _value(p, f"{group}.tilt{n}", 0.0)
        factor = 1.0
        if letter == "B" and rigidity:
            factor, letter = rigidity, "K"
        if letter == "K" and not tilt:
            if kind in ("Kicker", "ACKicker") and n == 0 and (whole or length):
                put("hkick" if skew == "n" else "vkick", v, path,
                    factor * (1.0 if whole else length) * (-1 if skew == "n" else 1))
            else:
                name = f"k{n}{'s' if skew == 's' else ''}"
                if whole and length:
                    put(name, v, path, factor / length)
                else:
                    put(f"{name}l" if whole else name, v, path, factor)
            continue
        unknown = unknown or letter == "B"
        row = rest.setdefault((group, n), {"order": n})
        row["skew" if skew == "s" else "normal"] = v.value * factor
        row.update({k: x for k, x in (("tilt", tilt), ("integrated", whole)) if x})
        row.update(kind="electric" if letter == "E" else "magnetic", unit="normalized" if letter == "K" else "field")
        if v.tree is not None:
            r.notes.append(f"the formula of {path.split('.')[1]} is not kept: only its number")
    if rest:
        r.physics["multipoles"] = list(rest.values())
    if unknown:
        r.notes.append("fields in tesla stay fields: the beam's momentum is not known")


def _aperture(p: dict, length: float, r: Read) -> list[dict]:
    a = {k.split(".", 1)[1]: v.value for k, v in p.items() if k.startswith("ApertureP.")}
    if not a or a.get("aperture_active") is False:
        return []
    shape, where = str(a.get("shape") or "ELLIPTICAL"), str(a.get("location") or "ENTRANCE_END")
    if where == "NOWHERE":
        return []
    profile: Optional[dict] = None
    if shape == "VERTICES":
        v = a.get("vertices") or {}
        shift = [0.0, 0.0] if v.get("absolute_vertices") else [float(x) for x in v.get("center") or (0, 0)]
        points = [[float(x["point"][0]) + shift[0], float(x["point"][1]) + shift[1]] for x in v.get("list") or []
                  if isinstance(x, dict) and x.get("point")]
        if len(points) >= 3:
            profile = {"shape": "polygon", "points": points}
        if any(isinstance(x, dict) and x.get("radius") for x in v.get("list") or []):
            r.notes.append("an aperture with curved sides is kept with straight ones")
    else:
        lo_hi = {}
        for axis in "xy":
            lo, hi = a.get(f"{axis}_min"), a.get(f"{axis}_max")
            if a.get(f"{axis}_width") is not None:
                centre = a.get(f"{axis}_center") or 0.0
                lo, hi = centre - a[f"{axis}_width"] / 2, centre + a[f"{axis}_width"] / 2
            lo_hi[axis] = (lo, hi)
        if any(v is None for pair in lo_hi.values() for v in pair):
            if any(v is not None for pair in lo_hi.values() for v in pair):
                r.notes.append("an aperture open on one side is kept only in the native data")
        elif all(hi > lo for lo, hi in lo_hi.values()):
            (x0, x1), (y0, y1) = lo_hi["x"], lo_hi["y"]
            w, h = (x1 - x0) / 2, (y1 - y0) / 2
            if shape == "ELLIPTICAL":
                profile = {"shape": "circle", "radius": w} if w == h else {
                    "shape": "ellipse", "semi_axis_x": w, "semi_axis_y": h}
            elif shape == "RECTANGULAR":
                profile = {"shape": "rectangle", "half_width_x": w, "half_height_y": h}
            if profile:
                profile.update({k: v for k, v in (("offset_x", (x0 + x1) / 2), ("offset_y", (y0 + y1) / 2)) if v})
    if profile is None:
        return []
    ends = {"CENTER": [length / 2], "EXIT_END": [length], "BOTH_ENDS": [0.0, length], "EVERYWHERE": [None]}
    return [{"profile": profile, **({} if s is None else {"s_start": s, "s_end": s})} for s in ends.get(where, [0.0])]


# --------------------------------------------------------------------------- the other way

def modern(physics: dict, native: dict) -> dict:
    """Values as they are defined now. Models converted from MAD-X before its units were settled hold what
    MAD-X wrote: MV, MHz, `lag` in turns, and an RBEND's faces from a rectangle's."""
    params = {str(k).upper(): v for k, v in (native.get("parameters") or {}).items()}
    if (native.get("source") or native.get("format")) != "madx":
        return physics
    out = dict(physics)
    for key, symbol in (("voltage", "VOLT"), ("frequency", "FREQ")):
        if _num(out.get(key)) and out[key] and out[key] == params.get(symbol):
            out[key] = out[key] * 1e6
    if _num(out.get("lag")):
        out.setdefault("phase", 2 * math.pi * out["lag"] - math.pi / 2)
        out.pop("lag")
    if str(native.get("type")).upper() == "RBEND" and out.get("angle"):
        for key in ("e1", "e2"):
            given = params.get(key.upper(), 0.0)
            if _num(given) and out.get(key, 0.0) == given:
                out[key] = given + out["angle"] / 2
    return out


def path_of(key: str, kind: str, vertical: bool = False) -> Optional[tuple[str, float]]:
    """Where PALS holds a canonical parameter, and its value there for one canonical unit."""
    if key in ("kick", "hkick", "vkick"):
        if key == "vkick" or (key == "kick" and vertical):
            return "MagneticMultipoleP.Ks0L", 1.0
        return "MagneticMultipoleP.Kn0L", -1.0
    if key == "tilt" and kind != "Bend":
        return "BodyShiftP.z_rot", 1.0
    if key == "angle":
        return ("BendP.angle_ref", 1.0) if kind == "Bend" else None
    if key == "energy_gain" and kind == "ReferenceChange":
        return "ReferenceChangeP.dE_ref", 1e9
    if key in DIRECT:
        path, factor = DIRECT[key]
        return None if path.startswith("BendP") and kind != "Bend" else (path, factor)
    m = V.STRENGTH_NAME.match(key)
    if m:
        return f"MagneticMultipoleP.K{'s' if m.group(2) else 'n'}{int(m.group(1))}{'L' if m.group(3) else ''}", 1.0
    return None


def write_element(kind: str, physics: dict, *, vertical: bool = False, component: Optional[dict] = None,
                  boundaries: Optional[list] = None, native: Optional[dict] = None,
                  length: float = 0.0) -> tuple[dict, dict, list[str]]:
    """A component as a PALS element: its parameters by path, where each canonical one went (key → path,
    factor), and what PALS has no place for."""
    out: dict[str, Any] = {}
    placed: dict[str, tuple] = {}
    lost: list[str] = []
    if length and kind not in NO_LENGTH:
        out["length"] = length
        placed["length"] = ("length", 1.0)
    for key, v in physics.items():
        if key == "length" or v is None:
            continue
        if key == "multipoles":
            _write_fields(v, out, lost)
            continue
        if key == "cavity_type" and isinstance(v, str) and v.upper() in ("STANDING_WAVE", "TRAVELING_WAVE"):
            out["RFP.cavity_type"] = _Word(v.upper())
            continue
        if key == "ref_geometry" and isinstance(v, str) and kind == "Bend":
            out["BendP.ref_geometry"] = _Word(v.upper())
            continue
        where = path_of(key, kind, vertical)
        if where is None or not _num(v):
            if v not in (0, 0.0, "", [], {}):
                lost.append(key)
            continue
        path, factor = where
        clash = next((x for x in one_of(path) if x in out and x != path), None)
        if clash or path in out:
            lost.append(key)
            continue
        out[path] = v * factor + 0.0                                          # + 0.0: no "-0"
        placed[key] = where
    if native and (native.get("source") or native.get("format")) == "pals":
        for k, v in (native.get("parameters") or {}).items():
            group = k.split(".")[0]
            if (group in KEPT or k in ("ApertureP.material", "ApertureP.thickness")) and k not in out and v is not None:
                out[k] = v
    align = (((component or {}).get("geometry") or {}).get("alignment") or {}).get("body") or {}
    for k in BODY:
        if align.get(k):
            path = f"BodyShiftP.{k}" if "rot" in k else f"BodyShiftP.{k}_offset"
            out[path] = out.get(path, 0.0) + align[k]
    fixed = [b for b in boundaries or [] if not b.get("when_state")]
    if fixed:
        if not _write_aperture(fixed[0], length, out) or len(fixed) > 1:
            lost.append("boundaries")
    c = component or {}
    for key, path in (("name", "MetaP.label"), ("description", "MetaP.description")):
        if c.get(key):
            out[path] = c[key]
    if c.get("aliases"):
        out["MetaP.alias"] = c["aliases"][0]
        if len(c["aliases"]) > 1:
            lost.append("aliases")
    return out, placed, lost


class _Word(str):
    """One of PALS's own words, written without quotes."""


def _write_fields(rows: list, out: dict, lost: list) -> None:
    for m in rows if isinstance(rows, list) else []:
        electric = m.get("kind") == "electric"
        group = "ElectricMultipoleP" if electric else "MagneticMultipoleP"
        letter = "E" if electric else "K" if m.get("unit") == "normalized" else "B"
        for name, key in (("n", "normal"), ("s", "skew")):
            path = f"{group}.{letter}{name}{m['order']}{'L' if m.get('integrated') else ''}"
            if m.get(key) is None:
                continue
            if any(x in out for x in one_of(path)):
                lost.append("multipoles")
                continue
            out[path] = m[key]
        if m.get("tilt"):
            out[f"{group}.tilt{m['order']}"] = m["tilt"]


def _write_aperture(b: dict, length: float, out: dict) -> bool:
    p = b["profile"]
    x, y = p.get("offset_x") or 0.0, p.get("offset_y") or 0.0
    whole = True
    half = {"circle": ("radius", "radius"), "ellipse": ("semi_axis_x", "semi_axis_y"),
            "rectangle": ("half_width_x", "half_height_y")}.get(p["shape"])
    if half:
        w, h = p[half[0]], p[half[1]]
        out["ApertureP.shape"] = _Word("RECTANGULAR" if p["shape"] == "rectangle" else "ELLIPTICAL")
        out.update({"ApertureP.x_min": x - w, "ApertureP.x_max": x + w, "ApertureP.y_min": y - h,
                    "ApertureP.y_max": y + h})
    elif p["shape"] == "racetrack":
        w, h, c = p["half_width_x"], p["half_height_y"], p.get("corner_radius") or 0.0
        corners = [(w, h - c, 0), (w - c, h, c), (-w + c, h, 0), (-w, h - c, c), (-w, -h + c, 0), (-w + c, -h, c),
                   (w - c, -h, 0), (w, -h + c, c)] if c else [(w, h, 0), (-w, h, 0), (-w, -h, 0), (w, -h, 0)]
        out["ApertureP.shape"] = _Word("VERTICES")
        out["ApertureP.vertices"] = {"center": [x, y], "list": [
            {"point": [px, py], **({"radius": [c]} if r else {})} for px, py, r in corners]}
    elif p.get("points"):
        out["ApertureP.shape"] = _Word("VERTICES")
        out["ApertureP.vertices"] = {"center": [x, y], "list": [{"point": list(q)} for q in p["points"]]}
    else:
        return False
    s0, s1 = b.get("s_start"), b.get("s_end")
    if s0 is None and s1 is None or (length and s0 in (None, 0) and s1 == length):
        where = "EVERYWHERE"
    elif s0 == s1 and s0 == 0:
        where = "ENTRANCE_END"
    elif s0 == s1 == length:
        where = "EXIT_END"
    elif s0 == s1 and s0 is not None and abs(s0 - length / 2) < 1e-9:
        where = "CENTER"
    else:
        where, whole = "EVERYWHERE", False
    out["ApertureP.location"] = _Word(where)
    return whole


Follow = Callable[[str, str], Optional[tuple]]


def constant(tree: tuple) -> bool:
    return not formulas.names(tree) and not formulas.references(tree)
