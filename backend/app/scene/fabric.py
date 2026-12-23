"""The building around a plan's records, in 3D: the walls, doors and windows its drawing shows (services/plan_walls.py)
raised to the floor's height. Heights are usual ones, unless the floor or the drawing says its own: 3 m to the ceiling,
2.1 m doors, windows from 0.9 to 2.2 m.
"""
from __future__ import annotations

import math

STOREY_M, DOOR_M, SILL_M, WINDOW_TOP_M, LEAF_M = 3.0, 2.1, 0.9, 2.2, 0.04
WALL, GLASS, LEAF = ("#cbd5e1", 0.5), ("#7dd3fc", 0.35), ("#a16207", 1.0)
# What hangs on a wall or stands against one, by its template.
HUNG = {"air_conditioner", "fan_coil", "radiator", "distribution_panel", "emergency_light"}


def boxes(fabric: dict) -> dict[str, list[list]]:
    """The boxes of each kind (wall, window, door): [part, w, h, d, x, y, z, yaw, colour, opacity]."""
    top = float(fabric.get("height") or STOREY_M)
    out: dict[str, list[list]] = {"wall": [], "window": [], "door": []}

    def block(kind: str, part: str, rect, y0: float, y1: float, look) -> None:
        x0, z0, x1, z1 = rect
        if y1 - y0 > 0.01 and x1 - x0 > 0.005 and z1 - z0 > 0.005:
            out[kind].append([part, x1 - x0, y1 - y0, z1 - z0, (x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2, 0.0, *look])

    for r in fabric["walls"]:
        block("wall", "wall", r, 0.0, top, WALL)
    for x0, z0, x1, z1, thick in fabric.get("slants", []):
        out["wall"].append(["wall", math.dist((x0, z0), (x1, z1)), top, thick, (x0 + x1) / 2, top / 2, (z0 + z1) / 2,
                            math.atan2(-(z1 - z0), x1 - x0), *WALL])
    for r in fabric["windows"]:
        sill, head = min(SILL_M, top), min(WINDOW_TOP_M, top - 0.2)
        block("wall", "sill", r, 0.0, sill, WALL)
        block("wall", "lintel", r, head, top, WALL)
        # The pane, in the middle of the wall.
        x0, z0, x1, z1 = r
        pane = [x0, (z0 + z1) / 2 - 0.02, x1, (z0 + z1) / 2 + 0.02] if x1 - x0 >= z1 - z0 else \
            [(x0 + x1) / 2 - 0.02, z0, (x0 + x1) / 2 + 0.02, z1]
        block("window", "pane", pane, sill, head, GLASS)
    # Windows in slanted and curved walls: the same, turned along the wall.
    for x0, z0, x1, z1, thick in fabric.get("panes", []):
        sill, head = min(SILL_M, top), min(WINDOW_TOP_M, top - 0.2)
        for kind, part, y0, y1, deep, look in (("wall", "sill", 0.0, sill, thick, WALL), ("wall", "lintel", head, top, thick, WALL),
                                               ("window", "pane", sill, head, 0.04, GLASS)):
            if y1 - y0 > 0.01:
                out[kind].append([part, math.dist((x0, z0), (x1, z1)), y1 - y0, deep, (x0 + x1) / 2, (y0 + y1) / 2,
                                  (z0 + z1) / 2, math.atan2(-(z1 - z0), x1 - x0), *look])
    for d in fabric["doors"]:
        (hx, hz), (sx, sz), (ox, oz) = d["hinge"], d["shut"], d["open"]
        a0, a1 = d["across"]
        high = min(DOOR_M, top)
        if d["axis"] == "s":
            if top - high > 0.01:
                out["wall"].append(["lintel", math.dist((hx, hz), (sx, sz)), top - high, d["thick"], (hx + sx) / 2,
                                    (high + top) / 2, (hz + sz) / 2, math.atan2(-(sz - hz), sx - hx), *WALL])
        else:
            over = [min(hx, sx), a0, max(hx, sx), a1] if d["axis"] == "x" else [a0, min(hz, sz), a1, max(hz, sz)]
            block("wall", "lintel", over, high, top, WALL)
        # The leaf, open as it is drawn.
        out["door"].append(["leaf", math.dist((hx, hz), (ox, oz)), high, LEAF_M, (hx + ox) / 2, high / 2, (hz + oz) / 2,
                            math.atan2(-(oz - hz), ox - hx), *LEAF])
    return out


def faces(fabric: dict) -> list[list[float]]:
    """What something can hang on or stand against: walls ([x0, z0, x1, z1]; a slanted one has its thickness too, and is
    the line along its middle), and windows (a radiator under one)."""
    return [*fabric["walls"], *fabric["windows"], *fabric.get("slants", []), *fabric.get("panes", [])]
