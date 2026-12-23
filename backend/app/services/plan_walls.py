"""The walls, doors and windows of a floor plan, read from the drawing itself (docs/plan-drawing.md, "Walls read from
a PDF"): a PDF made by a CAD program keeps its lines, and a wall is two parallel ones, close together.

What is read is only for drawing the plan in 3D: nothing is recorded, and no measure is claimed. A scan or a photo in
a PDF has no lines, and gives nothing. Everything here is in metres from the drawing's top left corner, x to the
right and z down the sheet, as the scene's plan frame.
"""
from __future__ import annotations

import ctypes
import json
import logging
import math
import os
import re
import threading
from collections import defaultdict
from typing import Iterable, Optional

from app.services import plan_rooms, plan_slants

log = logging.getLogger(__name__)

VERSION = 3                      # of what is read: a file kept beside the drawing by another version is read again
THIN_M, THICK_M = 0.05, 0.62     # a wall's thickness
MIN_BUILDING_M = 20.0            # walls that hold together over less than this are a legend or a title block
MAX_SEGMENTS = 150_000           # a drawing with more is not a building's plan, and would take too long
DARK = 90
_pdfium = threading.Lock()       # pdfium is not for two threads at once

Seg = tuple[float, float, float, float]


# --------------------------------------------------------------------------- the drawing's lines

def _lines(content: bytes) -> tuple[float, float, list[tuple[float, Seg]], list[tuple[float, list[tuple[float, float]]]], str]:
    """(page width, height, its dark lines and its dark curves (as the points they pass) with their stroke width, its text), in
    points from the top left corner."""
    import pypdfium2 as pdfium
    import pypdfium2.raw as raw

    lines: list[tuple[float, Seg]] = []
    curves: list[tuple[float, list[tuple[float, float]]]] = []
    with _pdfium:
        doc = pdfium.PdfDocument(content)
        try:
            page = doc[0]
            w, h = page.get_size()
            turn = page.get_rotation()
            box = page.get_cropbox()

            def at(m, x: float, y: float) -> tuple[float, float]:
                x, y = m[0] * x + m[2] * y + m[4] - box[0], m[1] * x + m[3] * y + m[5] - box[1]
                return {0: (x, h - y), 90: (y, x), 180: (w - x, y), 270: (w - y, h - x)}[turn]

            def walk(obj, outer, depth=0):
                kind = raw.FPDFPageObj_GetType(obj)
                if kind not in (raw.FPDF_PAGEOBJ_FORM, raw.FPDF_PAGEOBJ_PATH) or len(lines) > MAX_SEGMENTS:
                    return
                f = raw.FS_MATRIX()
                raw.FPDFPageObj_GetMatrix(obj, f)
                a, b = (f.a, f.b, f.c, f.d, f.e, f.f), outer
                m = (a[0] * b[0] + a[1] * b[2], a[0] * b[1] + a[1] * b[3], a[2] * b[0] + a[3] * b[2],
                     a[2] * b[1] + a[3] * b[3], a[4] * b[0] + a[5] * b[2] + b[4], a[4] * b[1] + a[5] * b[3] + b[5])
                if kind == raw.FPDF_PAGEOBJ_FORM:
                    if depth < 6:
                        for n in range(raw.FPDFFormObj_CountObjects(obj)):
                            walk(raw.FPDFFormObj_GetObject(obj, n), m, depth + 1)
                    return
                rgba = [ctypes.c_uint() for _ in range(4)]
                raw.FPDFPageObj_GetStrokeColor(obj, *rgba)
                fill, stroke = ctypes.c_int(), ctypes.c_int()
                raw.FPDFPath_GetDrawMode(obj, fill, stroke)
                if not stroke.value or max(c.value for c in rgba[:3]) > DARK:
                    return
                width = ctypes.c_float()
                raw.FPDFPageObj_GetStrokeWidth(obj, width)
                thick = width.value * math.sqrt(abs(m[0] * m[3] - m[1] * m[2]))
                start = here = None
                curve: list[tuple[float, float]] = []
                for n in range(raw.FPDFPath_CountSegments(obj)):
                    s = raw.FPDFPath_GetPathSegment(obj, n)
                    x, y = ctypes.c_float(), ctypes.c_float()
                    raw.FPDFPathSegment_GetPoint(s, x, y)
                    p, t = at(m, x.value, y.value), raw.FPDFPathSegment_GetType(s)
                    if t == raw.FPDF_SEGMENT_MOVETO:
                        if curve:
                            curves.append((thick, _through(curve)))
                        curve, start = [], p
                    elif t == raw.FPDF_SEGMENT_BEZIERTO:
                        curve = curve or [here]
                        curve.append(p)
                    elif here is not None:
                        if curve:
                            curves.append((thick, _through(curve)))
                            curve = []
                        lines.append((thick, (*here, *p)))
                    if raw.FPDFPathSegment_GetClose(s) and start and start != p:
                        lines.append((thick, (*p, *start)))
                    here = p
                if curve:
                    curves.append((thick, _through(curve)))

            for n in range(raw.FPDFPage_CountObjects(page.raw)):
                walk(raw.FPDFPage_GetObject(page.raw, n), (1, 0, 0, 1, 0, 0))
            text = page.get_textpage().get_text_bounded()
        finally:
            doc.close()
    return w, h, lines, curves, text


def _through(points: list[tuple[float, float]], steps: int = 12) -> list[tuple[float, float]]:
    """The points a chain of Bezier curves passes, from its start and each curve's two handles and end."""
    out = [points[0]]
    for n in range(1, len(points) - 2, 3):
        a, (b, c, d) = points[n - 1], points[n:n + 3]
        for k in range(1, steps + 1):
            t = k / steps
            p, q, r, s = (1 - t) ** 3, 3 * t * (1 - t) ** 2, 3 * t * t * (1 - t), t ** 3
            out.append((p * a[0] + q * b[0] + r * c[0] + s * d[0], p * a[1] + q * b[1] + r * c[1] + s * d[1]))
    return out


# --------------------------------------------------------------------------- walls: pairs of parallel lines

def _straight(segs: Iterable[Seg]) -> tuple[list, list]:
    """The lines along the sheet ([z, x0, x1]) and down it ([x, z0, z1]), those on one line that touch joined."""
    along: dict[int, list] = defaultdict(list)
    down: dict[int, list] = defaultdict(list)
    for x1, z1, x2, z2 in segs:
        if abs(z1 - z2) < 0.012 and abs(x1 - x2) > 0.05:
            along[round((z1 + z2) / 0.03)].append(((z1 + z2) / 2, min(x1, x2), max(x1, x2)))
        elif abs(x1 - x2) < 0.012 and abs(z1 - z2) > 0.05:
            down[round((x1 + x2) / 0.03)].append(((x1 + x2) / 2, min(z1, z2), max(z1, z2)))
    out = []
    for by in (along, down):
        joined = []
        for k in sorted(by):
            here: list[list[float]] = []
            for c, a, b in sorted(by[k], key=lambda s: s[1]):
                if here and a <= here[-1][2] + 0.03:
                    here[-1][2] = max(here[-1][2], b)
                else:
                    here.append([c, a, b])
            joined += here
        joined.sort()
        out.append(joined)
    return out[0], out[1]


def _pairs(lines: list, thin: float = THIN_M, thick: float = THICK_M, least: float = 0.1) -> list[tuple]:
    """What lies between two parallel lines close together: (c0, c1, a, b), c across and a..b along. A line is paired
    with the nearest one beyond it, piece by piece."""
    out = []
    for i, (c, a, b) in enumerate(lines):
        free = [(a, b)]
        for c2, a2, b2 in lines[i + 1:]:
            if c2 - c > thick or not free:
                break
            if c2 - c < thin:
                continue
            rest = []
            for u, v in free:
                lo, hi = max(u, a2), min(v, b2)
                if hi - lo < least:
                    rest.append((u, v))
                    continue
                out.append((c, c2, lo, hi))
                rest += [(p, q) for p, q in ((u, lo), (hi, v)) if q - p > 0.01]
            free = rest
    return out


def _rects(segs: Iterable[Seg], **k) -> list[tuple]:
    """Rectangles (x0, z0, x1, z1, axis) between parallel lines."""
    along, down = _straight(segs)
    return [(a, c, b, c2, "x") for c, c2, a, b in _pairs(along, **k)] + \
           [(c, a, c2, b, "z") for c, c2, a, b in _pairs(down, **k)]


def _apart(p: tuple, q: tuple) -> float:
    return max(p[0] - q[2], q[0] - p[2], p[1] - q[3], q[1] - p[3])


def _buildings(rects: list[tuple], reach: float = 2.6) -> list[tuple]:
    """The rectangles that hold together (doors and windows between them) as something of a building's size."""
    left, kept = set(range(len(rects))), []
    while left:
        group, queue = [], [left.pop()]
        while queue:
            i = queue.pop()
            group.append(i)
            near = [j for j in left if _apart(rects[i], rects[j]) < reach]
            left.difference_update(near)
            queue += near
        if sum(max(rects[i][2] - rects[i][0], rects[i][3] - rects[i][1]) for i in group) >= MIN_BUILDING_M:
            kept += group
    return [rects[i] for i in sorted(kept)]


def _tidy(rects: list[tuple], others: list[tuple] = ()) -> list[tuple]:
    """Without what stands outside the long walls (lettering), and with the corners where two walls end filled in.
    `others`: the boxes of the slanted walls."""
    if not rects:
        return []
    long = [r for r in (*rects, *others) if max(r[2] - r[0], r[3] - r[1]) >= 1.5] or rects
    x0, z0, x1, z1 = min(r[0] for r in long), min(r[1] for r in long), max(r[2] for r in long), max(r[3] for r in long)
    # An outer wall that windows cut into short pieces lies against that rectangle; a title is off it.
    kept = [r for r in rects if r[1] <= z1 + 0.15 and r[3] >= z0 - 0.15 and r[0] <= x1 + 0.15 and r[2] >= x0 - 0.15]
    corners = set()
    for r in kept:
        for q in kept:
            if r[4] == "x" and q[4] == "z" and min(abs(r[0] - q[2]), abs(r[2] - q[0])) < 0.03 and \
                    min(abs(q[1] - r[3]), abs(q[3] - r[1])) < 0.03:
                corners.add((q[0], r[1], q[2], r[3], "x"))
    return kept + sorted(corners)


# --------------------------------------------------------------------------- doors: a quarter of a circle

def _swing(points: list[tuple[float, float]]) -> Optional[tuple]:
    """(hinge, end, other end) of a curve that is a door's swing: a quarter of a circle 0.45 to 2.2 m wide, at any angle."""
    p, q = points[0], points[-1]
    r = math.dist(p, q) / math.sqrt(2)
    if len(points) < 3 or not 0.45 <= r <= 2.2:
        return None
    mid, (dx, dz) = ((p[0] + q[0]) / 2, (p[1] + q[1]) / 2), ((q[0] - p[0]) / 2, (q[1] - p[1]) / 2)
    on = points[len(points) // 2]
    if math.dist(on, mid) < 0.03:
        return None
    # The hinge is the corner the arc turns its back to: the farther of the two from the curve's own middle.
    hinge = max(((mid[0] - dz, mid[1] + dx), (mid[0] + dz, mid[1] - dx)), key=lambda c: math.dist(c, on))
    if any(abs(math.dist(hinge, o) - r) > 0.12 * r for o in points):
        return None
    return hinge, p, q


def _in(rect: tuple, x: float, z: float, by: float = 0.08) -> bool:
    return rect[0] - by <= x <= rect[2] + by and rect[1] - by <= z <= rect[3] + by


def _doors(curves: list, walls: list[tuple], slants: list[tuple] = (), single: list[tuple] = ()) -> list[dict]:
    """A leaf per swing: its hinge, where its edge is when shut and as drawn (open), and the wall it is in. In a slanted
    wall its axis is "s", and `thick` the wall's thickness. `single`: heavy lines, a partition may be one alone."""
    out = []
    for points in curves:
        found = _swing(points)
        if not found:
            continue
        hinge, p, q = found
        best = None
        for shut, opened in ((p, q), (q, p)):
            r = math.dist(hinge, shut)
            ux, uz = (shut[0] - hinge[0]) / r, (shut[1] - hinge[1]) / r
            axis = "x" if abs(uz) < 0.05 else "z" if abs(ux) < 0.05 else "s"
            score, wall = 0, None
            # Shut, it is in line with a wall: one that ends at its hinge, or beyond it (beyond the other leaf too).
            for d, points_ in ((-0.12, 2), (r + 0.12, 2), (2 * r + 0.12, 1)):
                x, z = hinge[0] + ux * d, hinge[1] + uz * d
                same = [w for w in walls if w[4] == axis and _in(w, x, z, 0.06)] if axis != "s" else \
                    [w for w in slants if plan_slants.holds(w, x, z, 0.06)
                     and abs((w[2] - w[0]) * uz - (w[3] - w[1]) * ux) < 0.2 * math.dist(w[:2], w[2:4])]
                if same or any(_in(w, x, z, 0.06) for w in walls) or any(plan_slants.holds(w, x, z, 0.06) for w in (*slants, *single)):
                    score += points_ + (1 if same else 0)
                    wall = wall or (same[0] if same else None)
            if best is None or score > best[0]:
                best = (score, shut, opened, wall, axis)
        score, shut, opened, wall, axis = best
        if score < 2:
            continue
        door = {"hinge": hinge, "shut": shut, "open": opened, "axis": axis}
        if axis == "s":
            out.append({**door, "across": (0.0, 0.0), "thick": wall[4] if wall else 0.1})
            continue
        k = 1 if axis == "x" else 0
        across = (wall[k], wall[k + 2]) if wall else (hinge[k] - 0.05, hinge[k] + 0.05)
        out.append({**door, "across": across})
    return out


# --------------------------------------------------------------------------- windows: thin lines across a wall's gap

def _windows(thin: list[Seg], walls: list[tuple], doors: list[dict]) -> list[tuple]:
    """Gaps in a wall crossed by lines thinner than the wall's: glass. Steps are many such lines side by side, and
    end at no wall."""
    out: list[tuple] = []
    along, down = _straight(thin)
    for axis, lines in (("x", along), ("z", down)):
        k = 0 if axis == "x" else 1
        # Lines that run between the same two ends, side by side.
        same: list[list] = []
        for c, a, b in lines:
            for g in same:
                if abs(g[1] - a) < 0.08 and abs(g[2] - b) < 0.08 and c - g[0][-1] < 0.35:
                    g[0].append(c)
                    break
            else:
                same.append([[c], a, b])
        for cs, a, b in same:
            t = cs[-1] - cs[0]
            if len(cs) < 2 or not 0.06 <= t <= THICK_M or not 0.4 <= b - a <= 30:
                continue
            mid = (cs[0] + cs[-1]) / 2
            ends = [((a - 0.08, mid) if axis == "x" else (mid, a - 0.08)), ((b + 0.08, mid) if axis == "x" else (mid, b + 0.08))]
            if not all(any(_in(w, *e) for w in walls) for e in ends):
                continue
            rect = (a, cs[0], b, cs[-1], "x") if axis == "x" else (cs[0], a, cs[-1], b, "z")
            if any(_apart(rect, w) < -0.03 and min(rect[k + 2], w[k + 2]) - max(rect[k], w[k]) > 0.5 * (b - a) for w in walls):
                continue
            if any(_in(rect, (d["hinge"][0] + d["shut"][0]) / 2, (d["hinge"][1] + d["shut"][1]) / 2) for d in doors):
                continue
            out.append(rect)
    return out


# --------------------------------------------------------------------------- rooms: what the walls close around a point

def _shut(fabric: dict) -> list[list[float]]:
    """Everything that closes a room: walls, windows, doors as if shut, and openings no wider than a door between two
    walls in line (a doorway whose leaf is not drawn)."""
    walls = fabric["walls"]
    out = [*walls, *fabric["windows"], *fabric.get("edges", [])]
    for d in fabric["doors"]:
        if d["axis"] == "s":
            continue
        k = 0 if d["axis"] == "x" else 1
        a, b = sorted((d["hinge"][k], d["shut"][k]))
        lo, hi = d["across"]
        out.append([a - 0.03, lo, b + 0.03, hi] if k == 0 else [lo, a - 0.03, hi, b + 0.03])
    return [*out, *_gaps(walls)]


def _gaps(walls: list[list[float]]) -> list[list[float]]:
    """Openings no wider than a door between two walls in line."""
    out = []
    for k in (0, 1):
        j = 1 - k
        line = sorted((w for w in walls if w[k + 2] - w[k] >= 0.6 and w[k + 2] - w[k] > w[j + 2] - w[j]), key=lambda w: w[k])
        for n, w in enumerate(line):
            for q in line[n + 1:]:
                gap = q[k] - w[k + 2]
                lo, hi = max(w[j], q[j]), min(w[j + 2], q[j + 2])
                if gap > 1.6:
                    break
                if gap > 0.05 and hi - lo > 0.04:
                    out.append([w[k + 2], lo, q[k], hi] if k == 0 else [lo, w[k + 2], hi, q[k]])
    return out


def rooms(fabric: dict, points: dict[str, tuple[float, float]]) -> dict[str, list[list[float]]]:
    """The floor around each point (metres), as its outline [[x, z]]: what the walls close, else what they nearly close,
    else with the drawing's thin lines too (services/plan_rooms.py). A point in the open, or in the same space as another
    one however it is looked at, has none: the drawing does not say where that room ends."""
    exact = _rooms(fabric, points)
    if len(exact) == len(points):
        return exact
    shut = _shut(fabric)
    shapes = [[(r[0], r[1]), (r[2], r[1]), (r[2], r[3]), (r[0], r[3])] for r in shut]
    shapes += [plan_slants.corners(w, 0.04) for w in fabric.get("slants", [])]
    shapes += [plan_slants.corners((*d["hinge"], *d["shut"], d["thick"]), 0.04) for d in fabric["doors"] if d["axis"] == "s"]
    shapes += [plan_slants.corners((*e, 0.02), 0.02) for e in fabric.get("bars", [])]
    found = plan_rooms.closed(shapes, fabric.get("thin", []), points, fabric)
    return {**found, **exact}


def _rooms(fabric: dict, points: dict[str, tuple[float, float]]) -> dict[str, list[list[float]]]:
    """What the walls along and down the sheet close, exactly."""
    from bisect import bisect_right

    # To 2 cm: lines a hair apart are one, and leave no slit between them.
    shut = [[round(v * 50) / 50 for v in r] for r in _shut(fabric)]
    xs = sorted({round(v, 3) for r in shut for v in (r[0], r[2])})
    zs = sorted({round(v, 3) for r in shut for v in (r[1], r[3])})
    nx, nz = len(xs) - 1, len(zs) - 1
    if nx < 1 or nz < 1:
        return {}
    solid = [bytearray(nz) for _ in range(nx)]
    ix, iz = {v: i for i, v in enumerate(xs)}, {v: i for i, v in enumerate(zs)}
    for r in shut:
        a, b = iz[round(r[1], 3)], iz[round(r[3], 3)]
        for i in range(ix[round(r[0], 3)], ix[round(r[2], 3)]):
            solid[i][a:b] = b"\x01" * (b - a)
    space: dict[tuple[int, int], int] = {}
    found: dict[int, tuple[list[str], list]] = {}
    for uid, (x, z) in points.items():
        cell = (bisect_right(xs, x) - 1, bisect_right(zs, z) - 1)
        if not (0 <= cell[0] < nx and 0 <= cell[1] < nz) or solid[cell[0]][cell[1]]:
            continue
        if cell in space:
            found[space[cell]][0].append(uid)
            continue
        n, cells, open_ = len(found), [cell], False
        space[cell] = n
        for i, j in cells:                       # grows as it is read
            for p, q in ((i + 1, j), (i - 1, j), (i, j + 1), (i, j - 1)):
                if not (0 <= p < nx and 0 <= q < nz):
                    open_ = True
                elif not solid[p][q] and (p, q) not in space:
                    space[(p, q)] = n
                    cells.append((p, q))
        found[n] = ([uid], [] if open_ else cells)
    return {uids[0]: _outline(cells, xs, zs) for uids, cells in found.values() if len(uids) == 1 and cells}


def _outline(cells: list[tuple[int, int]], xs: list[float], zs: list[float]) -> list[list[float]]:
    """The outer edge of cells that touch, corners only."""
    inside = set(cells)
    after: dict[tuple[int, int], list[tuple[int, int]]] = defaultdict(list)
    for i, j in cells:
        for (p, q), a, b in (((i, j - 1), (i, j), (i + 1, j)), ((i + 1, j), (i + 1, j), (i + 1, j + 1)),
                             ((i, j + 1), (i + 1, j + 1), (i, j + 1)), ((i - 1, j), (i, j + 1), (i, j))):
            if (p, q) not in inside:
                after[a].append(b)
    best, size = [], 0.0
    while after:
        start = at = next(iter(after))
        ring = []
        while True:
            ring.append(at)
            nexts = after[at]
            to = nexts.pop()
            if not nexts:
                del after[at]
            at = to
            if at == start or at not in after:
                break
        pts = [(xs[i], zs[j]) for i, j in ring]
        area = abs(sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(pts, pts[1:] + pts[:1]))) / 2
        if area > size:
            best, size = pts, area
    n = len(best)
    return [list(p) for k, p in enumerate(best)
            if not (best[k - 1][0] == p[0] == best[(k + 1) % n][0] or best[k - 1][1] == p[1] == best[(k + 1) % n][1])]


def _edges(heavy: list[Seg], light: list[Seg], walls: list[tuple]) -> list[list[float]]:
    """Single lines that close a room though no wall or window was made of them: the heavy pen's, and lighter ones that
    go on from a wall's face to another wall (a wide window, a shutter)."""
    along, down = _straight(heavy)
    out = [[a, c - 0.01, b, c + 0.01] for c, a, b in along if b - a >= 0.2]
    out += [[c - 0.01, a, c + 0.01, b] for c, a, b in down if b - a >= 0.2]
    along, down = _straight(light)
    for k, lines in ((0, along), (1, down)):
        j = 1 - k
        for c, a, b in lines:
            if b - a < 0.4:
                continue
            face = [w for w in walls if min(abs(w[j] - c), abs(w[j + 2] - c)) < 0.02]
            if any(abs(w[k + 2] - a) < 0.06 for w in face) and any(abs(w[k] - b) < 0.06 for w in face):
                out.append([a, c - 0.01, b, c + 0.01] if k == 0 else [c - 0.01, a, c + 0.01, b])
    return out


# --------------------------------------------------------------------------- the whole

def _height(text: str) -> Optional[float]:
    """The height the drawing says ("H = 3,90 m"), when it says one only."""
    said = {float(v.replace(",", ".")) for v in re.findall(r"\bH\s*=\s*(\d{1,2}[.,]\d{1,2})\s*m\b", text)}
    return said.pop() if len(said) == 1 and 2.0 <= min(said) <= 15.0 else None


def read(content: bytes, metres_wide: float) -> Optional[dict]:
    """{"walls": [[x0, z0, x1, z1]], "doors": […], "windows": [[x0, z0, x1, z1]], "slants": [[x0, z0, x1, z1, thick]],
    "height": m or None, and the lines that may close a room} of a PDF's first page drawn `metres_wide` across; None when
    it shows no building's walls."""
    w, _, lines, curves, text = _lines(content)
    if not (lines or curves) or len(lines) > MAX_SEGMENTS or not w:
        return None
    m = metres_wide / w
    by_width: dict[float, list[Seg]] = defaultdict(list)
    for thick, s in lines:
        by_width[round(thick, 2)].append(tuple(v * m for v in s))
    bends = [(round(thick, 2), [(x * m, z * m) for x, z in c]) for thick, c in curves]
    total: dict[float, float] = defaultdict(float)
    for k, v in by_width.items():
        total[k] = sum(math.dist(s[:2], s[2:]) for s in v)
    for k, c in bends:
        total[k] += sum(math.dist(p, q) for p, q in zip(c, c[1:]))
    # Walls are drawn in the heaviest of the pens the drawing is mostly made with; what is thinner is not one.
    pens = [k for k in total if total[k] >= 0.12 * sum(total.values())]
    if not pens:
        return None
    pen = max(pens)
    curved = [c for k, c in bends if k >= pen]
    drawn = [s for k, v in by_width.items() if k >= pen for s in v if math.dist(s[:2], s[2:]) > 0.05]
    slants = plan_slants.pairs([s for s in drawn if plan_slants.slanted(s)], plan_slants.bent(drawn) + [s for c in curved for s in plan_slants.chords(c)],
                               THIN_M, THICK_M, 2 * THICK_M)
    rects = _rects(drawn)
    held = _buildings(rects + [(*plan_slants.box_of(w), "s", w) for w in slants])
    walls, slants = [r for r in held if r[4] != "s"], [r[5] for r in held if r[4] == "s"]
    if not held:
        return None
    walls = _tidy(walls, [plan_slants.box_of(w) for w in slants])
    slants = [w for w in slants if not plan_slants.alone(w, walls, slants)]
    boxes = [r[:4] for r in walls] + [plan_slants.box_of(w) for w in slants]
    x0, z0, x1, z1 = (min(r[0] for r in boxes), min(r[1] for r in boxes), max(r[2] for r in boxes), max(r[3] for r in boxes))

    def inside(points) -> bool:
        return all(x0 - 2 <= x <= x1 + 2 and z0 - 2 <= z <= z1 + 2 for x, z in points)
    heavy = [s for s in drawn if inside((s[:2], s[2:]))]
    single = [(*s, 0.02) for s in heavy if math.dist(s[:2], s[2:]) >= 0.3]
    # A round corner of the building is a quarter of a circle too, with the wall's other face beside it.
    doors = _doors([c for _, c in bends if inside(c) and not _wall_like(c, slants)], walls, slants, single)
    thin = [s for k, v in by_width.items() if k < pen for s in v if inside((s[:2], s[2:]))]
    windows = _windows(thin, walls, doors)
    # Between slanted walls: between straight ones, slanting lines are steps or hatching.
    panes = plan_slants.panes(thin, [c for k, c in bends if k < pen and inside(c)],
                              lambda x, z: any(plan_slants.holds(q, x, z) for q in slants),
                              0.06, THICK_M) if slants else []
    # A doorway's threshold is two thin lines too.
    panes = [w for w in panes if not any(plan_slants.holds(w, (d["hinge"][0] + d["shut"][0]) / 2, (d["hinge"][1] + d["shut"][1]) / 2, 0.15)
                                         for d in doors)]
    bars = [s for s in heavy if plan_slants.slanted(s, 0.2)] + \
        [s for c in curved if inside(c) and not _swing(c) for s in plan_slants.chords(c)]
    light = [s for s in thin if math.dist(s[:2], s[2:]) >= 0.5]
    r3 = (lambda v: round(v, 3))
    return {"walls": [[*map(r3, r[:4])] for r in walls], "windows": [[*map(r3, r[:4])] for r in windows],
            "slants": [[*map(r3, w)] for w in plan_slants.joined(slants)],
            "panes": [[*map(r3, w)] for w in panes],
            "doors": [{"hinge": [*map(r3, d["hinge"])], "shut": [*map(r3, d["shut"])], "open": [*map(r3, d["open"])],
                       "axis": d["axis"], "across": [*map(r3, d["across"])],
                       **({"thick": r3(d["thick"])} if "thick" in d else {})} for d in doors],
            "edges": [[*map(r3, e)] for e in _edges(heavy, thin, walls)], "bars": [[*map(r3, s)] for s in bars],
            "thin": [[*map(r3, s)] for s in light], "height": _height(text)}


def _wall_like(curve: list[tuple[float, float]], slants: list[tuple]) -> bool:
    """Whether a curve is the face of a curved wall: a good part of it lies along one."""
    hit = sum(any(plan_slants.holds(w, *p, 0.02) for w in slants) for p in curve)
    return hit > 0.3 * len(curve)


def of_plan(plan, metres_per_px: float) -> Optional[dict]:
    """What is read from a plan's own PDF, kept beside it once read; None when it is not a PDF or shows no walls."""
    if plan.source_kind != "pdf" or not plan.source_path or not plan.width_px:
        return None
    wide = plan.width_px * metres_per_px
    kept = plan.source_path + ".walls.json"
    try:
        with open(kept, encoding="utf-8") as f:
            d = json.load(f)
        if d.get("version") == VERSION and abs(d.get("metres_wide", 0) - wide) < 1e-3 * wide:
            return d["fabric"]
    except (OSError, ValueError, KeyError, AttributeError):
        pass
    try:
        with open(plan.source_path, "rb") as f:
            fabric = read(f.read(), wide)
    except OSError:
        return None
    except Exception:  # a drawing that cannot be read still has its plan, without walls
        log.warning("no walls read from the drawing of plan %s", plan.uid, exc_info=True)
        fabric = None
    try:
        with open(f"{kept}.{os.getpid()}.{threading.get_ident()}", "w", encoding="utf-8") as f:
            json.dump({"version": VERSION, "metres_wide": wide, "fabric": fabric}, f)
        os.replace(f.name, kept)
    except OSError:
        pass
    return fabric


def of_drawn(plan, metres_per_px: float) -> Optional[dict]:
    """The same of a plan drawn in ARGUS from its rooms (services/plan_drawing.py): their walls, and the door each is
    drawn with. That drawing is a schematic: it puts a door on the side that faces the middle of the building."""
    from app.services import indoor
    model = indoor._drawing(plan)
    if not model or not model.get("rooms"):
        return None
    m, half = metres_per_px, 0.05
    walls, doors = [], []
    bx, by, bw, bh = (v * m for v in model["building"])

    def wall(x0, z0, x1, z1):
        if x1 - x0 > 0.01 or z1 - z0 > 0.01:
            walls.append([x0 - half, z0 - half, x1 + half, z1 + half])
    for r in [(bx, by, bx + bw, by), (bx, by + bh, bx + bw, by + bh), (bx, by, bx, by + bh), (bx + bw, by, bx + bw, by + bh)]:
        wall(*r)
    for r in model["rooms"]:
        x, y, w, h = r["box"]
        upper = y + h / 2 < model["building"][1] + model["building"][3] / 2
        x0, z0, x1, z1 = x * m, y * m, (x + w) * m, (y + h) * m
        wall(x0, z0, x0, z1)
        wall(x1, z0, x1, z1)
        wall(x0, z0 if upper else z1, x1, z0 if upper else z1)
        z = z1 if upper else z0                       # as plan_drawing.draw puts it
        if w < 30 or h < 24:
            wall(x0, z, x1, z)
            continue
        a, d = (x + 6) * m, min(10.0, w / 5) * m
        walls += [[x0 - half, z - half, a, z + half], [a + d, z - half, x1 + half, z + half]]
        doors.append({"hinge": (a, z), "shut": (a + d, z), "open": (a, z - d if upper else z + d), "axis": "x", "across": (z - half, z + half)})
    return {"walls": walls, "windows": [], "doors": doors, "schematic": True}
