"""Where things stand when the records say only part of it (docs/3d-architecture.md §2.3):

* a beam element whose facing was not said is turned along the beam, and put on it when drawn just beside it
  (`beam_axis`, `on_beam`);
* the beam pipe joins consecutive elements in the order of their `s` (`pipe_segments`);
* an upper floor with things on it and no room drawn there gets the slab they stand on (`floor_slabs`).

Ported from the web's `lib/beamSymbols.ts` and `lib/scene3d.ts`, which the parity fixtures check this against while
the 2D plan still uses its own (§14). Points are in plan pixels (y down) unless said otherwise.
"""
from __future__ import annotations

import math
from typing import Optional

REACH_M = 4.0           # consecutive elements farther apart are not one line
SNAP_M = 0.6            # an element drawn this close to the beam is put on it


def beam_axis(items: list[dict], mpp: float) -> list[list[tuple[float, float]]]:
    """The beam's lines through the elements that say their `s` (correctors left out: drawings put them beside the
    beam), in the order of `s`, broken where two are too far apart or on different floors."""
    on = sorted((i for i in items if (i.get("element") or {}).get("s") is not None
                 and i["element"]["kind"] != "corrector"), key=lambda i: i["element"]["s"])
    lines: list[list[tuple[float, float]]] = []
    before: Optional[dict] = None
    for i in on:
        far = (before is None or (before.get("floor_m") or 0) != (i.get("floor_m") or 0)
               or math.hypot(i["x"] - before["x"], i["y"] - before["y"]) * mpp > REACH_M)
        if far:
            lines.append([])
        lines[-1].append((i["x"], i["y"]))
        before = i
    return [line for line in lines if len(line) > 1]


def on_beam(i: dict, axis: list[list[tuple[float, float]]], mpp: float) -> tuple[float, float, float, bool]:
    """Where an element stands and the way it faces (degrees clockwise from the plan's up), and whether it was moved
    onto the beam. One whose facing was said keeps its point and facing."""
    said = (i["x"], i["y"], i.get("rotation") or 0, False)
    if i.get("turned") is not False or not i.get("element"):
        return said
    best = None
    for line in axis:
        for k in range(len(line) - 1):
            (x0, y0), (x1, y1) = line[k], line[k + 1]
            dx, dy = x1 - x0, y1 - y0
            len2 = dx * dx + dy * dy
            if len2 < 1e-6:
                continue
            t = min(1.0, max(0.0, ((i["x"] - x0) * dx + (i["y"] - y0) * dy) / len2))
            x, y = x0 + t * dx, y0 + t * dy
            d = math.hypot(i["x"] - x, i["y"] - y)
            if best is None or d < best[0] - 1e-6:
                best = (d, x, y, (math.degrees(math.atan2(dx, -dy)) + 360) % 360)
    if best is None or best[0] * mpp > SNAP_M:
        return said
    return best[1], best[2], best[3], True


def pipe_segments(points: list[tuple[float, tuple[float, float, float]]], reach: float = REACH_M) -> list[tuple]:
    """The pipe between consecutive elements (s, point in metres), in the order of s; a gap over `reach` metres is
    another line or a missing element."""
    pts = sorted(points, key=lambda p: p[0])
    out = []
    for (_, a), (_, b) in zip(pts, pts[1:]):
        gap = math.dist(a, b)
        if 0.01 < gap <= reach:
            out.append((a, b))
    return out


def floor_slabs(items: list[tuple[tuple[float, float], float]], rooms_at: list[float], margin: float = 1.0) -> list[dict]:
    """Per upper floor with things on it (point in metres, floor height) and no room drawn at its height: the
    rectangle around them with a margin."""
    by: dict[float, list[tuple[float, float]]] = {}
    for at, floor in items:
        if floor <= 0 or any(abs(r - floor) < 0.01 for r in rooms_at):
            continue
        by.setdefault(floor, []).append(at)
    return [{"floor": floor, "x0": min(p[0] for p in pts) - margin, "x1": max(p[0] for p in pts) + margin,
             "z0": min(p[1] for p in pts) - margin, "z1": max(p[1] for p in pts) + margin}
            for floor, pts in by.items()]


WALL_REACH_M = 1.0      # a symbol drawn farther than this from any wall is not against one


def against_wall(x: float, z: float, depth: float, walls: list[list[float]],
                 yaw: Optional[float] = None) -> Optional[tuple[float, float, float]]:
    """Where what hangs on a wall is drawn, from its point on the plan (metres): against the nearest face of the walls
    [x0, z0, x1, z1], its front (+z) to the room. With a `yaw` that was said, only a wall behind it counts, and the yaw
    stays. None when there is none."""
    best = None
    for x0, z0, x1, z1 in walls:
        faces = []
        if x0 - 0.1 <= x <= x1 + 0.1:
            faces += [(z0, 0.0, -1.0), (z1, 0.0, 1.0)]
        if z0 - 0.1 <= z <= z1 + 0.1:
            faces += [(x0, -1.0, 0.0), (x1, 1.0, 0.0)]
        for at, nx, nz in faces:
            away = (x - at) * nx if nx else (z - at) * nz
            if away < -0.35 or away > WALL_REACH_M:
                continue
            # The end of a wall is not a place to hang something.
            if (x1 - x0 if nz else z1 - z0) < 0.3:
                continue
            if yaw is not None and math.sin(yaw) * nx + math.cos(yaw) * nz < 0.94:
                continue
            if best is None or abs(away) < best[0] - 1e-6:
                off = depth / 2 + 0.01
                best = (abs(away), at + nx * off if nx else x, z if nx else at + nz * off,
                        yaw if yaw is not None else math.atan2(nx, nz))
    return best[1:] if best else None
