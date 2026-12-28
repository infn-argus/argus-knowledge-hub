"""Where the reference trajectory goes, from lengths and bends alone, as MAD-X's SURVEY and PALS define it.

The beam's own axes are `x` to its left, `y` up and `z` along it. The facility's are X along the beam where it
starts, Y to its left and Z up, so a pose here is MAD-X's with the axes renamed: x = Z, y = X, z = Y,
yaw = theta, pitch = phi, roll = psi.

A positive `angle` bends the beam towards its own -x: to the right, and yaw decreases. `tilt` turns that bend
about the beam: pi/2 bends down, -pi/2 up, pi to the left. Nothing here is about steering: a corrector's `hkick`
towards +x goes to the left."""
from __future__ import annotations

import math
from typing import NamedTuple, Optional

from app.beam_model_core.schema import Document

Vector = tuple[float, float, float]
START = {"x": 0.0, "y": 0.0, "z": 0.0, "yaw": 0.0, "pitch": 0.0, "roll": 0.0}

# The floor coordinates of MAD-X and PALS, as ours.
FLOOR = {"z": "x", "x": "y", "y": "z", "theta": "yaw", "phi": "pitch", "psi": "roll"}


class Item(NamedTuple):
    s: float                     # the entry
    length: float
    angle: float = 0.0
    tilt: float = 0.0


class Frame(NamedTuple):
    """A point of the trajectory: where it is, the beam's axes there (in the facility's), and its heading,
    counted on through full turns."""
    at: Vector
    x: Vector
    y: Vector
    z: Vector
    yaw: float

    def pose(self) -> dict:
        flat = math.hypot(self.z[0], self.z[1])
        return {"x": self.at[0], "y": self.at[1], "z": self.at[2], "yaw": self.yaw,
                "pitch": math.atan2(self.z[2], flat), "roll": math.atan2(self.x[2], self.y[2]) if flat > 1e-9 else 0.0}


def _sum(*parts: tuple[float, Vector]) -> Vector:
    return tuple(sum(k * v[i] for k, v in parts) for i in range(3))  # type: ignore[return-value]


def frame(pose: Optional[dict] = None) -> Frame:
    p = {**START, **{k: float(v) for k, v in (pose or {}).items() if k in START and v is not None}}
    (cy, sy), (cp, sp), (cr, sr) = ((math.cos(a), math.sin(a)) for a in (p["yaw"], p["pitch"], p["roll"]))
    left, up = (-sy, cy, 0.0), (-sp * cy, -sp * sy, cp)
    return Frame((p["x"], p["y"], p["z"]), _sum((cr, left), (sr, up)), _sum((-sr, left), (cr, up)),
                 (cp * cy, cp * sy, sp), p["yaw"])


def go(f: Frame, length: float, angle: float = 0.0, tilt: float = 0.0) -> Frame:
    """The frame after `length` metres, bending by `angle` in the plane `tilt` turns."""
    if abs(angle) < 1e-12:
        return f._replace(at=_sum((1, f.at), (length, f.z)))
    ct, st, ca, sa, r = math.cos(tilt), math.sin(tilt), math.cos(angle), math.sin(angle), length / angle
    out = _sum((ct, f.x), (st, f.y))             # away from the centre of the bend
    side = _sum((-st, f.x), (ct, f.y))           # the axis it turns about
    z = _sum((ca, f.z), (-sa, out))
    turned = _sum((ca, out), (sa, f.z))
    x, y = _sum((ct, turned), (-st, side)), _sum((st, turned), (ct, side))
    yaw = f.yaw
    if math.hypot(z[0], z[1]) > 1e-9:
        # The same heading, on the turn nearest to where the bend itself goes.
        near = f.yaw - angle * ct
        yaw = math.atan2(z[1], z[0])
        yaw += 2 * math.pi * round((near - yaw) / (2 * math.pi))
    return Frame(_sum((1, f.at), (r * (ca - 1), out), (r * sa, f.z)), x, y, z, yaw)


def lay(items: list[Item], *, total: Optional[float] = None, start: Optional[dict] = None,
        start_s: float = 0.0) -> tuple[list[dict], dict]:
    """Each item's pose at its entry, and the pose where the path ends. The path goes straight between items. An
    item inside another (a marker in the middle of a bend) lies on that one's trajectory and adds no length."""
    here, pos = frame(start), start_s
    gone: list[tuple] = []                       # (from, to, frame, angle, tilt) of what the path went through
    out = []

    def advance(length: float, angle: float = 0.0, tilt: float = 0.0) -> None:
        nonlocal here, pos
        if length > 0 or angle:                  # a thin bend turns where it stands
            gone.append((pos, pos + length, here, angle, tilt))
            here = go(here, length, angle, tilt)
            pos += length

    def within(s: float) -> Frame:
        for a, b, f, angle, tilt in reversed(gone):
            if a <= s:
                d = min(s, b) - a
                return go(f, d, angle * d / (b - a), tilt) if d > 0 else f
        return frame(start)

    for i in items:
        if i.s > pos:
            advance(i.s - pos)
            pos = i.s
        inside = i.s < pos - 1e-9
        out.append(within(i.s) if inside else here)
        rest = i.s + i.length - pos if inside else i.length
        advance(rest, i.angle * rest / i.length if i.length > 0 else i.angle, i.tilt)
    if total is not None:
        advance(total - pos)
    poses = [f.pose() for f in out]
    # A path that stays level says so by leaving the other three out.
    level = all(abs(p[k]) < 1e-9 for p in [*poses, here.pose()] for k in ("z", "pitch", "roll"))
    keep = ("x", "y", "yaw") if level else tuple(START)
    return [{k: round(p[k], 9 if k in ("yaw", "pitch", "roll") else 6) + 0.0 for k in keep} for p in poses], here.pose()


def turn(angle: float, tilt: float = 0.0) -> float:
    """How much of a bend is about the vertical: what closes a ring."""
    return angle * math.cos(tilt)


def positions(doc: Document, dataset: str) -> dict[str, dict]:
    """The reference trajectory of a dataset's path, worked out from its `s`, lengths and bends: placement →
    pose. It starts where the dataset has its first component, or at the origin."""
    from app.beam_model_core import formulas
    from app.beam_model_core.vocabulary import normalise_type
    d = next((x for x in doc.datasets if x.id == dataset), None)
    if d is None:
        raise ValueError(f"no dataset {dataset} in this model")
    path = next((p for p in doc.paths if p.id == d.path), None)
    if path is None:
        raise ValueError(f"the dataset {dataset} is not of one path")
    model = formulas._Model(doc)
    components = {c.id: c for c in doc.components}
    definitions = {x.id: x for x in doc.definitions}
    seen: dict[str, int] = {}
    rows = []
    for pl in path.placement_list():
        c = components[pl.component]
        seen[c.id] = seen.get(c.id, 0) + 1
        key = pl.id or (c.id if seen[c.id] == 1 else f"{c.id}#{seen[c.id]}")
        row = d.values.get(key) or d.values.get(c.id)

        def number(name: str) -> float:
            try:
                return float(model.value(d.id, key, name))
            except (KeyError, TypeError, ValueError):
                return 0.0
        s = row.s if row is not None and row.s is not None else pl.s
        if s is None:
            raise ValueError(f"{key} has no s in {dataset}: positions need one for every component")
        of = definitions.get(c.definition) if c.definition else None
        length = number("length") or pl.length or (c.geometry.length if c.geometry else None) or (
            of.geometry.length if of and of.geometry else None) or 0.0
        # Whatever has an angle bends the trajectory, but a mirror's is the light's on it.
        bends = normalise_type(c.type or (of.type if of else None) or "generic") != "mirror"
        rows.append((key, Item(s, length, number("angle") if bends else 0.0, number("tilt") if bends else 0.0), row))
    rows.sort(key=lambda r: r[1].s)
    if not rows:
        return {}
    first = rows[0][2].geometry if rows[0][2] is not None else None
    pose = first.model_dump(include=set(START), exclude_none=True) if first is not None else {}
    at, start_s = (pose, rows[0][1].s) if {"x", "y"} <= set(pose) else (None, 0.0)
    out, _end = lay([r[1] for r in rows], start=at, start_s=start_s)
    return {r[0]: p for r, p in zip(rows, out)}
