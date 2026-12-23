"""Waveguide runs of the detailed drawing: from the klystron that feeds a structure to the structure, by way of where the
waveguide's record stands. What joins what is what the records say (`feeds`, `connects to`); the way it goes, up,
across under the ceiling and down square to the plan, is drawn, not surveyed."""
from __future__ import annotations

import math

TOP_M, STEP_M = 2.55, 0.14                 # how high it runs; the next station's run is this much higher
OUT = (1.62, 0.45)                         # a klystron's output flange: its height, and how far before its middle
IN_M = 0.41                                # a structure's input flange above its beam
BEAM_M = 1.2
W, H = 0.09, 0.05
GUIDE, FLANGE = "#a8763e", "#cbd5e1"


def runs(entities: list[dict], relations: list[dict], elements: dict[str, dict]) -> dict[str, list[dict]]:
    """The parts of each waveguide's run in its own frame, by entity id. `elements`: what each beam element is (its
    kind and length), by entity id."""
    at = {e["id"]: e for e in entities if e.get("record") and "detailed" in e["geometry"]}
    feeds: dict[str, list[str]] = {}
    joins: dict[str, list[str]] = {}
    for r in sorted(relations, key=lambda r: (r["from"], r["to"])):
        by = {"feeds": feeds, "connects to": joins}.get(r["type"])
        if by is not None and f"asset:{r['from']}" in at and f"asset:{r['to']}" in at:
            by.setdefault(f"asset:{r['from']}", []).append(f"asset:{r['to']}")
    out = {}
    for n, (wid, targets) in enumerate(sorted(joins.items())):
        if at[wid]["record"]["type"] != "Waveguide Section":
            continue
        targets = [t for t in targets if at[t]["kind"] == "beam_element" and at[t]["pose"]["t"][1] == at[wid]["pose"]["t"][1]]
        source = next((k for k, fed in feeds.items() if at[k]["record"]["type"] == "Klystron" and set(fed) & set(targets)), None)
        if not targets:
            continue
        top = TOP_M + (n % 3) * STEP_M
        x, _, z = at[wid]["pose"]["t"]
        lines = []
        if source:
            kx, _, kz = _out(at[source], 0.0, -OUT[1])
            lines.append([[kx, OUT[0], kz], [kx, top, kz], [kx, top, z], [x, top, z]])
        for t in targets:
            tx, _, tz = _out(at[t], 0.0, _input(elements.get(t) or {}))
            lines.append([[x, top, z], [tx, top, z], [tx, top, tz], [tx, BEAM_M + IN_M, tz]])
        yaw = at[wid]["pose"]["yaw"]
        out[wid] = [_local(p, x, z, yaw) for line in lines for p in _line(line)]
    return out


def _out(e: dict, dx: float, dz: float) -> list[float]:
    """A point of an entity's frame, on the plan."""
    (x, y, z), yaw = e["pose"]["t"], e["pose"]["yaw"]
    return [x + dx * math.cos(yaw) + dz * math.sin(yaw), y, z - dx * math.sin(yaw) + dz * math.cos(yaw)]


def _input(element: dict) -> float:
    """Where along the beam a structure is fed: at the end the beam enters; a gun, on its full cell."""
    cavity = element.get("kind") == "cavity"
    length = element.get("length") or (1.0 if cavity else 0.3)
    return length / 2 - 0.05 if cavity else -length * 0.11


def _line(points: list[list[float]]) -> list[dict]:
    parts = []
    for a, b in zip(points, points[1:]):
        n = math.dist(a, b)
        if n < 1e-6:
            continue
        axis = max(range(3), key=lambda k: abs(b[k] - a[k]))
        size = [W, H, W]
        size[axis] = n + H
        mid = [(a[k] + b[k]) / 2 for k in range(3)]
        yaw = 0.0
        if axis != 1 and abs(b[0] - a[0]) > 1e-6 and abs(b[2] - a[2]) > 1e-6:       # not square to the plan
            size, yaw = [W, H, n + H], math.atan2(b[0] - a[0], b[2] - a[2])
        parts.append({"part": "guide", "prim": "box", "size": size, "at": mid, "yaw": yaw, "colour": GUIDE})
        joints = max(1, round(n / 1.2))
        for j in range(joints + 1):
            f = min(max(j / joints, 0.06 / n if n > 0.2 else 0), 1 - (0.06 / n if n > 0.2 else 0))
            thick = [W + 0.05, H + 0.05, W + 0.05]
            thick[axis if not yaw else 2] = 0.018
            parts.append({"part": "flange", "prim": "box", "size": thick, "at": [a[k] + (b[k] - a[k]) * f for k in range(3)],
                          "yaw": yaw, "colour": FLANGE})
    return parts


def _local(p: dict, x: float, z: float, yaw: float) -> dict:
    dx, dz = p["at"][0] - x, p["at"][2] - z
    return {**p, "at": [dx * math.cos(yaw) - dz * math.sin(yaw), p["at"][1], dx * math.sin(yaw) + dz * math.cos(yaw)],
            "yaw": p["yaw"] - yaw}
