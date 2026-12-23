"""Ways to walk indoors (docs/3d-architecture.md §6): finding one over the network a person confirmed, and proposing
that network from a drawing's walls and doors.

A network is, per plan, `nodes` ({id, kind, x, z}, metres in the plan's frame) and `edges` ({a, b, …}); nodes of two
plans are joined by `links` (a stairway, a lift, an entrance). Nothing here reads a database.
"""
from __future__ import annotations

import heapq
import math
from collections import defaultdict
from typing import Optional

from app.scene.viewpoint import inside

KINDS = ("junction", "door", "stairs", "lift", "ramp", "exit", "assembly", "access")
PACE_M_S = 1.2                    # an easy walk
STAIRS, LIFT_M = 3.0, 25.0        # a metre of height by stairs is worth this many; waiting for a lift, this far
REACH_M = 15.0                    # how far from a way something may stand and still be reached from it
SLACK_M = 0.6                     # a door stands on its room's outline, or a little outside


# --------------------------------------------------------------------------- finding a way

def _foot(p, a, b) -> tuple[float, float]:
    """(how far along a→b, 0…1; how far from it) the point of a→b closest to p is."""
    dx, dz = b[0] - a[0], b[1] - a[1]
    size = dx * dx + dz * dz
    t = 0.0 if size == 0 else max(0.0, min(1.0, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / size))
    return t, math.dist(p, (a[0] + t * dx, a[1] + t * dz))


def usable(e: dict, *, step_free: bool, today: str) -> bool:
    if e.get("closed") and (not e.get("closed_until") or e["closed_until"] >= today):
        return False
    return not (step_free and e.get("step_free") is False)


def shut(node: dict, today: str) -> bool:
    """Whether nobody passes a point now: a closed door. Closed stairs or a closed lift only lead nowhere (`links`)."""
    return node["kind"] not in ("junction", "stairs", "lift") and not usable(node, step_free=False, today=today)


def join(plan: dict, at, room: Optional[list], *, step_free: bool, today: str, blocked=lambda p, q: False) -> Optional[dict]:
    """The closest place of a plan's ways to a point, in a straight line that nothing blocks: on an edge that comes into
    the room the point is in, when that room is known. None when no way comes there."""
    where = {n["id"]: (n["x"], n["z"]) for n in plan["nodes"]}
    doors = {n["id"] for n in plan["nodes"] if n["kind"] != "junction"}
    found = []
    for k, e in enumerate(plan["edges"]):
        if e["a"] not in where or e["b"] not in where or not usable(e, step_free=step_free, today=today):
            continue
        a, b = where[e["a"]], where[e["b"]]
        if room:
            # Only the part of the edge in the room counts: a corridor's way just behind the wall does not reach it.
            n = max(2, math.ceil(math.dist(a, b) / 0.25))
            spots = [(i / n, (a[0] + (b[0] - a[0]) * i / n, a[1] + (b[1] - a[1]) * i / n)) for i in range(n + 1)]
            near = [(math.dist(at, p), t) for t, p in spots if inside(room, *p)]
            near += [(math.dist(at, p), t) for t, p, end in ((0.0, a, e["a"]), (1.0, b, e["b"]))
                     if end in doors and _edge_gap(room, p) <= SLACK_M]
            if near:
                off, t = min(near)
                found.append((off, k, t, (a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t)))
        else:
            t, off = _foot(at, a, b)
            if off <= REACH_M:
                found.append((off, k, t, (a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t)))
    for off, k, t, p in sorted(found)[:60]:
        if not blocked(at, p):
            return {"edge": k, "t": t, "off": off, "at": p}
    return None


def crosses(p, q, rect) -> bool:
    """Whether the line from p to q goes through a rectangle [x0, z0, x1, z1], more than touching it."""
    lo, hi = 0.0, 1.0
    for k in (0, 1):
        d = q[k] - p[k]
        a, b = rect[k] + 0.01, rect[k + 2] - 0.01
        if a >= b:
            a = b = (rect[k] + rect[k + 2]) / 2
        if abs(d) < 1e-9:
            if not a <= p[k] <= b:
                return False
            continue
        t0, t1 = sorted(((a - p[k]) / d, (b - p[k]) / d))
        lo, hi = max(lo, t0), min(hi, t1)
        if lo > hi:
            return False
    return True


def _edge_gap(shape: list, p) -> float:
    return min(_foot(p, a, b)[1] for a, b in zip(shape, shape[1:] + shape[:1]))


def find(plans: dict[str, dict], links: list[dict], start: tuple, end: tuple, *, step_free: bool = False, today: str = "",
         restricted=lambda plan, a, b: False) -> Optional[list[dict]]:
    """The way from `start` to `end`, each (plan uid, what `join` gave): the one with the least of it in restricted areas,
    then the shortest. Steps: {"plan", "to" (x, z), "node", "m", "edge" | "link"}; None when they are not connected."""
    at: dict = {}
    near = defaultdict(list)          # place -> [(place, metres, cost, restricted metres, how)]

    def lay(p, q, m, cost, bad, how, one_way=False):
        near[p].append((q, m, cost, bad, how))
        if not one_way:
            near[q].append((p, m, cost, bad, how))

    ends = [("S", start), ("E", end)]
    closed = {(uid, n["id"]) for uid, plan in plans.items() for n in plan["nodes"] if shut(n, today)}
    for uid, plan in plans.items():
        for n in plan["nodes"]:
            at[(uid, n["id"])] = (n["x"], n["z"])
        for k, e in enumerate(plan["edges"]):
            if not usable(e, step_free=step_free, today=today) or (uid, e["a"]) not in at or (uid, e["b"]) not in at:
                continue
            on = sorted([(j["t"], name) for name, (p, j) in ends if p == uid and j["edge"] == k])
            stops = [(0.0, (uid, e["a"])), *((t, (uid, name)) for t, name in on if 0 < t < 1), (1.0, (uid, e["b"]))]
            for t, name in on:
                a, b = at[(uid, e["a"])], at[(uid, e["b"])]
                at[(uid, name)] = (a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t)
                if not 0 < t < 1:              # what is beyond a door is reached by it
                    p = (uid, e["b"] if t >= 1 else e["a"])
                    if p not in closed:
                        lay(p, (uid, name), 0.0, 0.0, 0.0, {"edge": k})
            for (_, p), (_, q) in zip(stops, stops[1:]):
                if p in closed or q in closed:
                    continue
                m = math.dist(at[p], at[q])
                lay(p, q, m, m * (1.3 if e.get("kind") == "stairs" else 1.0), m if restricted(uid, at[p], at[q]) else 0.0,
                    {"edge": k}, bool(e.get("one_way")))
    for n, k in enumerate(links):
        p, q = (k["plan"], k["node"]), (k["to_plan"], k["to_node"])
        if p not in at or q not in at or p in closed or q in closed or (step_free and k["kind"] == "stairs") or not usable(k, step_free=step_free, today=today):
            continue
        rise = abs(k.get("rise_m") or 0.0)
        m = k.get("m") if k.get("m") is not None else 0.0
        cost = LIFT_M if k["kind"] == "lift" else rise * STAIRS + m
        lay(p, q, m if k["kind"] != "lift" else 0.0, cost, 0.0, {"link": n})
    s, e = (start[0], "S"), (end[0], "E")
    done, back = {}, {}
    queue = [(0.0, 0.0, 0, s, None)]
    order = 0
    while queue:
        bad, cost, _, p, came = heapq.heappop(queue)
        if p in done:
            continue
        done[p], back[p] = True, came
        if p == e:
            break
        for q, m, c, b, how in near[p]:
            if q not in done:
                order += 1
                heapq.heappush(queue, (round(bad + b, 6), cost + c, order, q, (p, m, how)))
    if e not in back:
        return None
    steps, p = [], e
    while back[p]:
        q, m, how = back[p]
        steps.append({"plan": p[0], "node": p[1], "to": at[p], "m": m, **how})
        p = q
    return [{"plan": s[0], "node": "S", "to": at[s], "m": 0.0}, *reversed(steps)]


# --------------------------------------------------------------------------- proposing the ways of a drawing

CELL_M = 0.2
MIN_SPACE_M2 = 1.5
MAX_CELLS = 600_000
AROUND = [(1, 0, 1.0), (-1, 0, 1.0), (0, 1, 1.0), (0, -1, 1.0), (1, 1, 1.4142), (1, -1, 1.4142), (-1, 1, 1.4142), (-1, -1, 1.4142)]


def propose(fabric: dict) -> Optional[dict]:
    """The ways a drawing's walls and doors leave open: each door, joined along the middle of the spaces it opens on. A
    space with no door drawn is left out, as nobody can say how it is entered. None when there is nothing to propose."""
    from app.services import plan_slants, plan_walls

    shut = plan_walls._shut(fabric)
    doors = _openings(fabric, plan_walls._gaps(fabric["walls"]))
    if not shut or not doors:
        return None
    turned = [plan_slants.corners(w, 0.0) for w in (*fabric.get("slants", []), *fabric.get("panes", []))]
    turned += [plan_slants.corners((*d["hinge"], *d["shut"], d["thick"]), 0.0) for d in fabric["doors"] if d["axis"] == "s"]
    turned += [plan_slants.corners((*e, 0.05), 0.0) for e in fabric.get("bars", [])]
    xs = [v for r in shut for v in (r[0], r[2])] + [p[0] for c in turned for p in c]
    zs = [v for r in shut for v in (r[1], r[3])] + [p[1] for c in turned for p in c]
    x0, z0 = min(xs) - 1.0, min(zs) - 1.0
    nx, nz = math.ceil((max(xs) + 1.0 - x0) / CELL_M), math.ceil((max(zs) + 1.0 - z0) / CELL_M)
    if nx * nz > MAX_CELLS:
        return None
    solid = bytearray(nx * nz)

    def cell(x, z):
        return int((x - x0) / CELL_M), int((z - z0) / CELL_M)

    for r in shut:
        (i0, j0), (i1, j1) = cell(r[0], r[1]), cell(r[2], r[3])
        for i in range(max(0, i0), min(nx, i1 + 1)):
            solid[i * nz + max(0, j0):i * nz + min(nz, j1 + 1)] = b"\x01" * (min(nz, j1 + 1) - max(0, j0))
    for c in turned:
        a, b = [p[0] for p in c], [p[1] for p in c]
        (i0, j0), (i1, j1) = cell(min(a), min(b)), cell(max(a), max(b))
        for i in range(max(0, i0), min(nx, i1 + 1)):
            for j in range(max(0, j0), min(nz, j1 + 1)):
                p = (x0 + (i + 0.5) * CELL_M, z0 + (j + 0.5) * CELL_M)
                if inside(list(c), *p) or _edge_gap(list(c), p) <= CELL_M * 0.75:
                    solid[i * nz + j] = 1

    # The spaces the walls close, and how far each of their cells is from a wall.
    space = [0] * (nx * nz)
    sizes = {}
    for first in range(nx * nz):
        if solid[first] or space[first]:
            continue
        n = len(sizes) + 1
        cells, open_ = [first], False
        space[first] = n
        for c in cells:
            i, j = divmod(c, nz)
            open_ = open_ or i in (0, nx - 1) or j in (0, nz - 1)
            for di, dj, _ in AROUND[:4]:
                p, q = i + di, j + dj
                if 0 <= p < nx and 0 <= q < nz and not solid[p * nz + q] and not space[p * nz + q]:
                    space[p * nz + q] = n
                    cells.append(p * nz + q)
        sizes[n] = (cells, open_)
    clear = [0.0 if s else math.inf for s in solid]
    queue = [(0.0, c) for c in range(nx * nz) if solid[c]]
    while queue:
        d, c = heapq.heappop(queue)
        if d > clear[c]:
            continue
        i, j = divmod(c, nz)
        for di, dj, far in AROUND:
            p, q = i + di, j + dj
            if 0 <= p < nx and 0 <= q < nz and d + far * CELL_M < clear[p * nz + q]:
                clear[p * nz + q] = d + far * CELL_M
                heapq.heappush(queue, (clear[p * nz + q], p * nz + q))

    nodes, edges = [], []

    def node(kind, x, z):
        nodes.append({"id": f"n{len(nodes) + 1}", "kind": kind, "x": round(x, 2), "z": round(z, 2)})
        return nodes[-1]["id"]

    into = defaultdict(list)          # a space -> [(door's node, the cell it opens on)]
    for (x, z), (ux, uz), half in doors:
        sides = []
        for way in (1, -1):
            for off in (half + 0.3, half + 0.5, half + 0.8):
                i, j = cell(x + ux * off * way, z + uz * off * way)
                if 0 <= i < nx and 0 <= j < nz and space[i * nz + j]:
                    sides.append((space[i * nz + j], i * nz + j))
                    break
        rooms = [(n, c) for n, c in sides if not sizes[n][1] and len(sizes[n][0]) * CELL_M ** 2 >= MIN_SPACE_M2]
        if not rooms or (len(sides) == 2 and sides[0][0] == sides[1][0]):
            continue                  # the leaf of a cupboard, or an opening that leads nowhere else
        name = node("door", x, z)          # which doors are exits is for a person to say
        for n, c in rooms:
            into[n].append((name, c))
    for n, opened in sorted(into.items()):
        _along(sizes[n][0], opened, solid, clear, nx, nz, lambda c: (x0 + (c // nz + 0.5) * CELL_M, z0 + (c % nz + 0.5) * CELL_M),
               node, edges)
    return {"nodes": nodes, "edges": edges} if edges else None


def _openings(fabric: dict, gaps: list) -> list[tuple]:
    """Doors and doorways: (middle, across, half the wall's thickness)."""
    out = []
    for d in fabric["doors"]:
        (hx, hz), (sx, sz) = d["hinge"], d["shut"]
        size = math.dist((hx, hz), (sx, sz)) or 1.0
        lo, hi = d["across"]
        x, z = (hx + sx) / 2, (hz + sz) / 2
        if d["axis"] == "x":
            out.append(((x, (lo + hi) / 2), (0.0, 1.0), (hi - lo) / 2))
        elif d["axis"] == "z":
            out.append((((lo + hi) / 2, z), (1.0, 0.0), (hi - lo) / 2))
        else:
            out.append(((x, z), (-(sz - hz) / size, (sx - hx) / size), d["thick"] / 2))
    # Two leaves of one door are one way through.
    single = []
    for d in out:
        twin = next((k for k, o in enumerate(single) if math.dist(o[0], d[0]) < 1.3 and abs(o[1][0] * d[1][0] + o[1][1] * d[1][1]) > 0.98
                     and abs((o[0][0] - d[0][0]) * d[1][0] + (o[0][1] - d[0][1]) * d[1][1]) < 0.15), None)
        if twin is None:
            single.append(d)
        else:
            o = single[twin]
            single[twin] = (((o[0][0] + d[0][0]) / 2, (o[0][1] + d[0][1]) / 2), o[1], o[2])
    for x0, z0, x1, z1 in gaps:
        x, z = (x0 + x1) / 2, (z0 + z1) / 2
        along_x = _wall_beside(fabric["walls"], x0, z0, x1, z1)
        if (x1 - x0 if along_x else z1 - z0) < 0.6 or any(math.dist(o[0], (x, z)) < 0.9 for o in single) \
                or any(w[0] - 0.1 <= x <= w[2] + 0.1 and w[1] - 0.1 <= z <= w[3] + 0.1 for w in fabric["windows"]):
            continue
        single.append(((x, z), (0.0, 1.0) if along_x else (1.0, 0.0), ((z1 - z0) if along_x else (x1 - x0)) / 2))
    return single


def _wall_beside(walls: list, x0, z0, x1, z1) -> bool:
    """Whether the opening is between two walls along x (else along z)."""
    z = (z0 + z1) / 2
    return any(abs(w[2] - x0) < 0.02 and w[1] - 0.02 <= z <= w[3] + 0.02 for w in walls) \
        and any(abs(w[0] - x1) < 0.02 and w[1] - 0.02 <= z <= w[3] + 0.02 for w in walls)


def _along(cells, opened, solid, clear, nx, nz, middle, node, edges) -> None:
    """Joins a space's doors: from its widest place, each door by the way that keeps off the walls, until it meets one
    already there. Then what is between two meetings or doors is drawn with as few bends as it takes."""
    tree = {max(cells, key=lambda c: clear[c])}
    joined = defaultdict(set)
    doors_at = defaultdict(list)
    for name, start in opened:
        doors_at[start].append(name)
        best, came, queue = {start: 0.0}, {}, [(0.0, start)]
        while queue:
            d, c = heapq.heappop(queue)
            if d > best[c]:
                continue
            if c in tree:
                break
            i, j = divmod(c, nz)
            for di, dj, far in AROUND:
                p, q = i + di, j + dj
                k = p * nz + q
                if not (0 <= p < nx and 0 <= q < nz) or solid[k] or (di and dj and (solid[i * nz + q] or solid[p * nz + j])):
                    continue
                step = d + far * (1 + 1.2 / (clear[k] + 0.1))
                if step < best.get(k, math.inf):
                    best[k], came[k] = step, c
                    heapq.heappush(queue, (step, k))
        else:
            continue
        while c != start:
            joined[c].add(came[c])
            joined[came[c]].add(c)
            tree.add(c)
            c = came[c]
        tree.add(start)
    if not joined:                       # a small space: its doors open on the same place
        joined[next(iter(tree))] = set()
    ends = {c for c, near in joined.items() if len(near) != 2 or c in doors_at}
    names = {}

    def named(c):
        if c not in names:
            names[c] = node("junction", *middle(c))
        return names[c]

    for c, there in doors_at.items():
        if c in joined:
            for name in there:
                edges.append({"a": name, "b": named(c)})
    seen = set()
    for a in sorted(ends):
        for b in sorted(joined[a]):
            if (a, b) in seen:
                continue
            chain = [a, b]
            while chain[-1] not in ends:
                chain.append(next(c for c in joined[chain[-1]] if c != chain[-2]))
            seen |= {(a, b), (chain[-1], chain[-2])}
            kept = _straightened(chain, middle, solid, clear, nz)
            for p, q in zip(kept, kept[1:]):
                edges.append({"a": named(p), "b": named(q)})


def _straightened(chain: list, middle, solid, clear, nz: int) -> list:
    """The fewest places of a chain that still pass within 25 cm of all of it."""
    a, b = middle(chain[0]), middle(chain[-1])
    far, k = max(((_foot(middle(c), a, b)[1], n) for n, c in enumerate(chain)), default=(0.0, 0))
    if far <= 0.25 or len(chain) < 3:
        return [chain[0], chain[-1]]
    return _straightened(chain[:k + 1], middle, solid, clear, nz)[:-1] + _straightened(chain[k:], middle, solid, clear, nz)
