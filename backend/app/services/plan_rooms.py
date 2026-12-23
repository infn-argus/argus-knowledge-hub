"""The floor of a room the walls of a plan do not close exactly (services/plan_walls.py, `rooms`): on a grid of small
squares, first with everything that is a wall, then with small openings shut, then with the drawing's thin lines too (a
partition, a shutter, the edge of a terrace).
"""
from __future__ import annotations

import math
import re
from typing import Iterator

CELL_M = 0.05
MARGIN_M = 1.0
LEAST_M2 = 1.0                  # a smaller space is a step, a symbol, a letter
MOST_CELLS = 6_000_000
_FREE = re.compile(rb"\x00+")


class _Grid:
    """What is shut (not zero) and what is free, a byte to a square."""

    def __init__(self, box, cell: float):
        self.x0, self.z0, self.cell = box[0], box[1], cell
        self.w, self.h = int((box[2] - box[0]) / cell) + 1, int((box[3] - box[1]) / cell) + 1

    def image(self):
        from PIL import Image
        return Image.new("L", (self.w, self.h), 0)

    def at(self, x: float, z: float) -> tuple[float, float]:
        return (x - self.x0) / self.cell, (z - self.z0) / self.cell


def _wider(im, by: int):
    from PIL import ImageFilter
    for _ in range(by):
        im = im.filter(ImageFilter.MaxFilter(3))
    return im


def _spaces(im) -> tuple[list[list[tuple[int, int, int]]], list[int], set[int]]:
    """Per row its free runs [(from, to, space)], how many squares each space has, and those that reach the edge."""
    w, h = im.size
    data = im.tobytes()
    parent: list[int] = []

    def root(i: int) -> int:
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    rows: list[list[tuple[int, int, int]]] = []
    before: list[tuple[int, int, int]] = []
    for z in range(h):
        row, k = [], 0
        for m in _FREE.finditer(data, z * w, (z + 1) * w):
            a, b = m.start() - z * w, m.end() - z * w
            n = None
            while k < len(before) and before[k][1] <= a:
                k += 1
            j = k
            while j < len(before) and before[j][0] < b:
                r = root(before[j][2])
                if n is None:
                    n = r
                elif r != n:
                    parent[r] = n
                j += 1
            if n is None:
                n = len(parent)
                parent.append(n)
            row.append((a, b, n))
        rows.append(row)
        before = row
    size, edge = [0] * len(parent), set()
    for z, row in enumerate(rows):
        for n, (a, b, i) in enumerate(row):
            r = root(i)
            row[n] = (a, b, r)
            size[r] += b - a
            if a == 0 or b == w or z in (0, h - 1):
                edge.add(r)
    return rows, size, edge


def _space_at(rows, x: float, z: float, reach: int) -> int | None:
    """The space a point is in, or the nearest one when it stands on a line."""
    best = None
    for dz in range(-reach, reach + 1):
        j = int(z) + dz
        if not 0 <= j < len(rows):
            continue
        for a, b, n in rows[j]:
            dx = 0 if a <= x < b else (a - x if x < a else x - b + 1)
            if dx <= reach and (best is None or math.hypot(dx, dz) < best[0]):
                best = (math.hypot(dx, dz), n)
    return best[1] if best else None


def _region(grid: _Grid, rows, space: int, shut, by: int):
    """One space as a picture, grown back over what was taken from it to shut the openings."""
    from PIL import ImageChops, ImageDraw
    im = grid.image()
    d = ImageDraw.Draw(im)
    for z, row in enumerate(rows):
        for a, b, n in row:
            if n == space:
                d.line([(a, z), (b - 1, z)], fill=255)
    if by:
        free = shut.point(lambda v: 0 if v else 255)
        for _ in range(by):
            im = ImageChops.darker(_wider(im, 1), free)
    return im


def _edge(im) -> list[tuple[int, int]]:
    """The outer edge of what is drawn, walked with it on the right, as corners of squares."""
    w, h = im.size
    data = im.tobytes()
    first = data.find(b"\xff")
    if first < 0:
        return []

    def on(x: int, z: int) -> bool:
        return 0 <= x < w and 0 <= z < h and data[z * w + x] == 255

    x, z = first % w, first // w
    start, (dx, dz), out = (x, z), (1, 0), []
    while True:
        # The squares ahead of this corner, to its right and to its left.
        right = on(x + (dx - dz - 1) // 2, z + (dz + dx - 1) // 2)
        left = on(x + (dx + dz - 1) // 2, z + (dz - dx - 1) // 2)
        if left and right:
            out.append((x, z))
            dx, dz = dz, -dx
        elif not right:
            out.append((x, z))
            dx, dz = -dz, dx
        x, z = x + dx, z + dz
        if (x, z) == start or len(out) > w * h:
            return [start, *out]


def _simpler(points: list, most: float) -> list:
    """The corners that matter: none of those left out is farther than `most` from the line that replaces it."""
    if len(points) < 4:
        return points
    far = max(range(len(points)), key=lambda i: math.dist(points[0], points[i]))
    ring = points + [points[0]]
    keep, todo = {0, far, len(points)}, [(0, far), (far, len(points))]
    while todo:
        a, b = todo.pop()
        p, q = ring[a], ring[b]
        n = math.dist(p, q)
        best, at = most, None
        for i in range(a + 1, b):
            r = ring[i]
            d = abs((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0])) / n if n else math.dist(p, r)
            if d > best:
                best, at = d, i
        if at is not None:
            keep.add(at)
            todo += [(a, at), (at, b)]
    return [ring[i] for i in sorted(keep) if i < len(points)]


def tries(fabric: dict) -> Iterator[tuple[bool, float]]:
    """(with the thin lines too, openings this wide shut): from what the drawing says best to what it says least."""
    yield from ((False, 0.0), (False, 0.3), (True, 0.0), (True, 0.3), (False, 1.0), (True, 1.0))


def closed(shut: list[list[tuple[float, float]]], thin: list, points: dict[str, tuple[float, float]], fabric: dict,
           taken: list | None = None) -> dict[str, list[list[float]]]:
    """The floor around each point (metres), its outline. `shut`: shapes nothing passes; `thin`: lines that may be one."""
    from PIL import ImageDraw
    if not shut or not points:
        return {}
    xs, zs = [x for q in shut for x, _ in q], [z for q in shut for _, z in q]
    box = (min(xs) - MARGIN_M, min(zs) - MARGIN_M, max(xs) + MARGIN_M, max(zs) + MARGIN_M)
    cell = max(CELL_M, math.sqrt((box[2] - box[0]) * (box[3] - box[1]) / MOST_CELLS))
    grid = _Grid(box, cell)
    walls = grid.image()
    d = ImageDraw.Draw(walls)
    for q in shut:
        d.polygon([grid.at(*p) for p in q], fill=255, outline=255)
    lined = walls.copy()
    d = ImageDraw.Draw(lined)
    for a, b, c, e in thin:
        d.line([grid.at(a, b), grid.at(c, e)], fill=255)
    out: dict[str, list[list[float]]] = {}
    left = dict(points)
    for with_thin, gap in tries(fabric):
        if not left:
            break
        by = round(gap / 2 / cell)
        base = lined if with_thin else walls
        rows, size, edge = _spaces(_wider(base, by))
        where: dict[int, list[str]] = {}
        for uid, (x, z) in points.items():
            n = _space_at(rows, *grid.at(x, z), by + round(0.15 / cell))
            if n is not None:
                where.setdefault(n, []).append(uid)
        for n, uids in where.items():
            if len(uids) > 1 or uids[0] not in left or n in edge or size[n] * cell * cell < LEAST_M2:
                continue
            ring = _simpler(_edge(_region(grid, rows, n, base, by)), 1.3)
            if len(ring) >= 3:
                out[uids[0]] = [[round(grid.x0 + x * cell, 3), round(grid.z0 + z * cell, 3)] for x, z in ring]
                del left[uids[0]]
    return out
