"""Walls at an angle to the sheet, and curved ones, of a floor plan read from its PDF (services/plan_walls.py).

A slanted wall is [x0, z0, x1, z1, thick]: the line along its middle, in metres, and its thickness. A curved wall is
many short ones.
"""
from __future__ import annotations

import math
from collections import defaultdict
from typing import Iterable

Seg = tuple[float, float, float, float]
CELL = 1.0                      # metres: lines are looked for near each other in squares this wide
MOST = 8_000                    # slanted lines: a drawing with more is mostly hatching or a survey, and takes too long


def slanted(seg: Seg, least: float = 0.05) -> bool:
    """Whether a line is neither along nor down the sheet (those are read exactly)."""
    x0, z0, x1, z1 = seg
    return math.dist((x0, z0), (x1, z1)) >= least and abs(x0 - x1) >= 0.012 and abs(z0 - z1) >= 0.012


def chords(points: list[tuple[float, float]], step: float = 0.3) -> list[Seg]:
    """A curve as straight pieces about `step` long."""
    out, a = [], points[0]
    for n, p in enumerate(points[1:], 2):
        if math.dist(a, p) >= step or n == len(points):
            if math.dist(a, p) > 0.02:
                out.append((*a, *p))
            a = p
    return out


def bent(segs: list[Seg]) -> list[Seg]:
    """The lines that go on into another one turning a little: a curve drawn as a chain of them."""
    ends: dict[tuple[int, int], list[tuple[int, float]]] = defaultdict(list)
    for i, (x0, z0, x1, z1) in enumerate(segs):
        way = math.atan2(z1 - z0, x1 - x0)
        ends[(round(x0 * 100), round(z0 * 100))].append((i, way))                 # leaving this end
        ends[(round(x1 * 100), round(z1 * 100))].append((i, way + math.pi))
    out = set()
    for here in ends.values():
        for i, p in here:
            for j, q in here:
                turn = abs((p - q) % (2 * math.pi) - math.pi)
                if i < j and math.radians(0.5) < turn < math.radians(20):
                    out |= {i, j}
    return [segs[i] for i in sorted(out)]


def _near(segs: list[Seg]) -> dict[int, set[int]]:
    """The lines that pass by the same squares as each line."""
    cells: dict[tuple[int, int], set[int]] = defaultdict(set)
    mine: list[set] = []
    for i, (x0, z0, x1, z1) in enumerate(segs):
        n = max(1, math.ceil(math.dist((x0, z0), (x1, z1)) / (CELL / 2)))
        here = {(int((x0 + (x1 - x0) * k / n) // CELL), int((z0 + (z1 - z0) * k / n) // CELL)) for k in range(n + 1)}
        mine.append(here)
        for c in here:
            cells[c].add(i)
    return {i: {j for (a, b) in here for p in (-1, 0, 1) for q in (-1, 0, 1) for j in cells.get((a + p, b + q), ())} - {i}
            for i, here in enumerate(mine)}


def _beside(p: Seg, q: Seg) -> tuple[float, float, float] | None:
    """(how far q is to the left of p, from and to where along p) when they run the same way side by side."""
    n = math.dist(p[:2], p[2:])
    ux, uz = (p[2] - p[0]) / n, (p[3] - p[1]) / n
    m = math.dist(q[:2], q[2:])
    if abs(ux * (q[3] - q[1]) - uz * (q[2] - q[0])) > 0.14 * m:          # more than 8 degrees apart
        return None
    a, b = ((x - p[0]) * ux + (z - p[1]) * uz for x, z in (q[:2], q[2:]))
    lo, hi = max(0.0, min(a, b)), min(n, max(a, b))
    if hi - lo < 0.02:
        return None
    ca, cb = ((z - p[1]) * ux - (x - p[0]) * uz for x, z in (q[:2], q[2:]))
    at = ((lo + hi) / 2 - a) / (b - a)
    return ca + (cb - ca) * at, lo, hi


def pairs(segs: Iterable[Seg], curved: Iterable[Seg], thin: float, thick: float, thick_bent: float) -> list[tuple[float, float, float, float, float]]:
    """The slanted walls between lines side by side, and between the pieces of curves (`curved`), which may be farther apart:
    two curves side by side are hardly anything else. Hatching, lines evenly spaced one after another, is none."""
    curved = set(curved)
    segs = list(dict.fromkeys([*segs, *curved]))
    if len(segs) > MOST:
        return []
    near = _near(segs)
    sides: dict[int, list] = {}
    for i, s in enumerate(segs):
        sides[i] = sorted(((*b, j) for j in near[i] if (b := _beside(s, segs[j])) and thin * 0.5 <= abs(b[0]) <= 2 * max(thick, thick_bent)),
                          key=lambda b: abs(b[0]))
    hatch = set()
    for i, found in sides.items():
        left, right = next((b for b in found if b[0] > 0), None), next((b for b in found if b[0] < 0), None)
        if left and right and abs(left[0] + right[0]) < 0.1 * left[0] and abs(left[0]) < 0.8:
            beyond = [b for b in found if b[0] > 0 and abs(b[0] - 2 * left[0]) < 0.2 * left[0]] + \
                     [b for b in found if b[0] < 0 and abs(b[0] - 2 * right[0]) < -0.2 * right[0]]
            if beyond:
                hatch.update((i, left[3], right[3], *(b[3] for b in beyond)))
    out = []
    for i, s in enumerate(segs):
        if i in hatch:
            continue
        n = math.dist(s[:2], s[2:])
        ux, uz = (s[2] - s[0]) / n, (s[3] - s[1]) / n
        free = [(0.0, n)]
        for c, a, b, j in sides[i]:
            # Seen from both lines: kept from the one it is to the left of (or the first, when they point apart).
            if j in hatch or not thin <= abs(c) <= (thick_bent if s in curved and segs[j] in curved else thick):
                continue
            rest = []
            for u, v in free:
                lo, hi = max(u, a), min(v, b)
                if hi - lo < 0.02:
                    rest.append((u, v))
                    continue
                mx, mz = -uz * c / 2, ux * c / 2
                out.append((s[0] + ux * lo + mx, s[1] + uz * lo + mz, s[0] + ux * hi + mx, s[1] + uz * hi + mz, abs(c), i, j))
                rest += [(p, q) for p, q in ((u, lo), (hi, v)) if q - p > 0.02]
            free = rest
            if not free:
                break
    # A wall found from both of its lines is one.
    kept, seen = [], defaultdict(list)
    for w in sorted(out, key=lambda w: -math.dist(w[:2], w[2:4])):
        k = tuple(sorted(w[5:7]))
        mid = ((w[0] + w[2]) / 2, (w[1] + w[3]) / 2)
        if any(math.dist(mid, m) < half + 0.05 for m, half in seen[k]):
            continue
        seen[k].append((mid, math.dist(w[:2], w[2:4]) / 2))
        kept.append(w[:5])
    return kept


def joined(walls: list[tuple], off: float = 0.04) -> list[tuple]:
    """The same walls in fewer pieces: those that go on into each other, as long as the line along their middle stays
    within `off` of where it was."""
    ends: dict[tuple[int, int], list[int]] = defaultdict(list)
    for i, w in enumerate(walls):
        for x, z in (w[:2], w[2:4]):
            ends[(round(x / 0.1), round(z / 0.1))].append(i)

    def after(p: tuple, way: tuple, thick: float, left: set) -> tuple | None:
        a, b = round(p[0] / 0.1), round(p[1] / 0.1)
        best = None
        for i in {i for u in (-1, 0, 1) for v in (-1, 0, 1) for i in ends.get((a + u, b + v), ())} & left:
            w = walls[i]
            for q, r in ((w[:2], w[2:4]), (w[2:4], w[:2])):
                n = math.dist(q, r)
                if math.dist(p, q) < 0.1 and abs(w[4] - thick) < 0.05 and n and \
                        way[0] * (r[0] - q[0]) + way[1] * (r[1] - q[1]) > 0.93 * n and (best is None or math.dist(p, q) < best[0]):
                    best = (math.dist(p, q), i, r)
        return best

    left, out = set(range(len(walls))), []
    while left:
        i = min(left)
        left.discard(i)
        w = walls[i]
        chain = [tuple(w[:2]), tuple(w[2:4])]
        for _ in range(2):                       # on from its end, then from its start
            while True:
                (x0, z0), (x1, z1) = chain[-2:]
                n = math.dist(chain[-2], chain[-1]) or 1.0
                go = after(chain[-1], ((x1 - x0) / n, (z1 - z0) / n), w[4], left)
                if not go:
                    break
                left.discard(go[1])
                chain.append(tuple(go[2]))
            chain.reverse()
        a = 0
        while a < len(chain) - 1:
            b = a + 1
            while b + 1 < len(chain) and all(_off(chain[k], chain[a], chain[b + 1]) <= off for k in range(a + 1, b + 1)):
                b += 1
            out.append((*chain[a], *chain[b], w[4]))
            a = b
    # A sliver inside another wall is left from looking at that wall from both of its faces.
    whole = [w for w in out if math.dist(w[:2], w[2:4]) >= 0.08]
    return whole + [w for w in out if math.dist(w[:2], w[2:4]) < 0.08
                    and not any(holds(o, (w[0] + w[2]) / 2, (w[1] + w[3]) / 2, 0.02) for o in whole)]


def _off(p: tuple, a: tuple, b: tuple) -> float:
    n = math.dist(a, b)
    return abs((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])) / n if n else math.dist(p, a)


def box_of(w) -> tuple[float, float, float, float]:
    """The upright rectangle around a slanted wall."""
    n = math.dist(w[:2], w[2:4]) or 1.0
    ex, ez = abs(w[3] - w[1]) / n * w[4] / 2, abs(w[2] - w[0]) / n * w[4] / 2
    return min(w[0], w[2]) - ex, min(w[1], w[3]) - ez, max(w[0], w[2]) + ex, max(w[1], w[3]) + ez


def corners(w, more: float = 0.0) -> list[tuple[float, float]]:
    """The four corners of a slanted wall, `more` metres longer at each end."""
    n = math.dist(w[:2], w[2:4]) or 1.0
    ux, uz, h = (w[2] - w[0]) / n, (w[3] - w[1]) / n, w[4] / 2
    a, b = (w[0] - ux * more, w[1] - uz * more), (w[2] + ux * more, w[3] + uz * more)
    return [(a[0] - uz * h, a[1] + ux * h), (b[0] - uz * h, b[1] + ux * h), (b[0] + uz * h, b[1] - ux * h), (a[0] + uz * h, a[1] - ux * h)]


def holds(w, x: float, z: float, by: float = 0.08) -> bool:
    """Whether a point is in a slanted wall, or within `by` of it."""
    n = math.dist(w[:2], w[2:4]) or 1.0
    ux, uz = (w[2] - w[0]) / n, (w[3] - w[1]) / n
    a, c = (x - w[0]) * ux + (z - w[1]) * uz, (z - w[1]) * ux - (x - w[0]) * uz
    return -by <= a <= n + by and abs(c) <= w[4] / 2 + by


def alone(w, boxes: list, others: list) -> bool:
    """A long thin one that touches no other wall: the mark that cuts a staircase, not a wall."""
    n = math.dist(w[:2], w[2:4])
    if n > 2.5 or n < 5 * w[4]:
        return False
    near = [(w[0], w[1]), (w[2], w[3])]
    return not any(b[0] - 0.1 <= x <= b[2] + 0.1 and b[1] - 0.1 <= z <= b[3] + 0.1 for b in boxes for x, z in near) and \
        not any(o is not w and holds(o, x, z, 0.1) for o in others for x, z in near)


def panes(lines: Iterable[Seg], curves: Iterable[list[tuple[float, float]]], walled, thin: float, thick: float) -> list[tuple]:
    """Windows in slanted and curved walls, as slanted walls are: thin lines side by side between the same two ends, each
    end at a wall (`walled(x, z)`). Steps are many such lines and reach too far across; a curved one is short pieces."""
    lines = [s for s in lines if slanted(s)]
    if len(lines) > MOST:
        return []
    paths = [p for p in (*_chains(lines), *map(list, curves)) if math.dist(p[0], p[-1]) >= 0.4]
    cells: dict[tuple[int, int], list[int]] = defaultdict(list)
    groups: list[list[list]] = []
    for p in paths:
        (x0, z0), (x1, z1) = p[0], p[-1]
        near = None
        for u in (-1, 0, 1):
            for v in (-1, 0, 1):
                for g in cells.get((round((x0 + x1) / 2) + u, round((z0 + z1) / 2) + v), ()):
                    for q in groups[g]:
                        a, b = (q[0], q[-1]) if math.dist(q[0], p[0]) < math.dist(q[-1], p[0]) else (q[-1], q[0])
                        if max(math.dist(a, p[0]), math.dist(b, p[-1])) < thick and \
                                abs(math.dist(a, b) - math.dist(p[0], p[-1])) < 0.35:
                            near = g
        if near is None:
            near = len(groups)
            groups.append([])
        groups[near].append(p if not groups[near] or math.dist(groups[near][0][0], p[0]) < math.dist(groups[near][0][-1], p[0]) else p[::-1])
        cells[(round((x0 + x1) / 2), round((z0 + z1) / 2))].append(near)
    out = []
    for g in groups:
        across = max(math.dist(p[0], q[0]) for p in g for q in g)
        if len(g) < 2 or not thin <= across <= thick:
            continue
        # The two farthest apart are its faces; between them, its middle.
        p, q = max(((p, q) for p in g for q in g), key=lambda pq: math.dist(pq[0][0], pq[1][0]))
        n = 1 if len(p) == len(q) == 2 else max(2, round(math.dist(p[0], p[-1]) / 0.6))
        along = [(((a[0] + b[0]) / 2), ((a[1] + b[1]) / 2)) for a, b in ((_at(p, k / n), _at(q, k / n)) for k in range(n + 1))]
        (a, b), (y, z) = (along[0], along[1]), (along[-1], along[-2])
        if all(walled(*_beyond(e, back, 0.1)) for e, back in ((a, b), (y, z))):
            out += [(*c, *d, across) for c, d in zip(along, along[1:])]
    return out


def _chains(segs: list[Seg]) -> list[list[tuple[float, float]]]:
    """The lines that go on into one another turning a little, as the points they pass; the others as they are."""
    ends: dict[tuple[int, int], list[tuple[int, int]]] = defaultdict(list)
    for i, s in enumerate(segs):
        for e in (0, 1):
            ends[(round(s[2 * e] * 50), round(s[2 * e + 1] * 50))].append((i, e))

    def on(i: int, e: int) -> tuple[int, int] | None:
        """The one line that goes on from this end of line i, and which of its ends is there."""
        s = segs[i]
        way = math.atan2(s[3] - s[1], s[2] - s[0]) + (0 if e else math.pi)
        found = []
        for j, f in ends[(round(s[2 * e] * 50), round(s[2 * e + 1] * 50))]:
            t = segs[j]
            its = math.atan2(t[3] - t[1], t[2] - t[0]) + (math.pi if f else 0)
            if j != i and abs((its - way + math.pi) % (2 * math.pi) - math.pi) < math.radians(20):
                found.append((j, f))
        return found[0] if len(found) == 1 else None

    left, out = set(range(len(segs))), []
    while left:
        i = min(left)
        left.discard(i)
        path = [segs[i][:2], segs[i][2:]]
        for e in (1, 0):
            at = (i, e)
            while (go := on(*at)) and go[0] in left:
                left.discard(go[0])
                at = (go[0], 1 - go[1])
                path.append(segs[go[0]][2 * at[1]:2 * at[1] + 2])
            path.reverse()
        out.append(path)
    return out


def _at(path: list, part: float) -> tuple[float, float]:
    """The point that far along a path (0 its start, 1 its end)."""
    left = part * sum(math.dist(a, b) for a, b in zip(path, path[1:]))
    for a, b in zip(path, path[1:]):
        n = math.dist(a, b)
        if left <= n and n:
            return a[0] + (b[0] - a[0]) * left / n, a[1] + (b[1] - a[1]) * left / n
        left -= n
    return path[-1]


def _beyond(end: tuple, back: tuple, by: float) -> tuple[float, float]:
    n = math.dist(end, back) or 1.0
    return end[0] + (end[0] - back[0]) / n * by, end[1] + (end[1] - back[1]) / n * by
