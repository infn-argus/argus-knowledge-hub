"""Where to stand to look at something in a scene: found from the scene's own shapes, never asked of a model.

`look_at(doc, uid)` tries places around a record at eye height, starting from its front, and keeps the best one that is
inside its room, not inside anything, and from which nothing taller than the line of sight stands before it. When there
is none it looks from above. Metres, in the plan's frame.
"""
import math
from typing import Optional

from app.scene import frames
from app.scene.bounds import bounds

EYE_M = 1.65
BODY_M = 0.35                # how close to a thing one can stand
TURNS = [k * math.pi / 8 * s for k in range(9) for s in ((1,) if k in (0, 8) else (1, -1))]
AREAS = {"room", "zone", "route", "wall", "walls", "slab", "floor"}


class Scene:
    """A scene document, indexed for looking and measuring."""

    def __init__(self, doc: dict):
        self.doc = doc
        self.by_id = {e["id"]: e for e in doc["entities"]}
        self.by_uid: dict[str, dict] = {}
        for e in doc["entities"]:
            uid = (e.get("record") or {}).get("uid")
            if uid:
                self.by_uid.setdefault(uid, e)
        self._boxes: dict[str, Optional[tuple]] = {}
        self.rooms = [(e, shape) for e in doc["entities"] if e["kind"] == "room" and (shape := self._outline(e))]

    def pose(self, e: dict) -> tuple[list, float]:
        at, yaw = e["pose"]["t"], e["pose"].get("yaw", 0.0)
        parent = self.by_id.get(e.get("parent"))
        return frames.compose(self.pose(parent), (at, yaw)) if parent else (list(at), yaw)

    def _parts(self, e: dict) -> list:
        ids = e.get("geometry") or {}
        g = self.doc["geometries"].get(ids.get("detailed") or ids.get("schematic")) or {}
        return g.get("parts") or []

    def _outline(self, e: dict) -> Optional[list]:
        at, yaw = self.pose(e)
        points = next((p["points"] for p in self._parts(e) if p["prim"] == "extrusion" and len(p.get("points") or []) > 2), None)
        if not points:
            return None
        return [(q[0], q[2]) for x, z in points for q in [frames.apply(at, yaw, [x, 0, z])]]

    def box(self, e: dict) -> Optional[tuple]:
        """(lowest corner, highest corner) of what is drawn of it, in the plan's frame."""
        if e["id"] not in self._boxes:
            b = bounds(self._parts(e))
            if b is not None:
                at, yaw = self.pose(e)
                corners = [frames.apply(at, yaw, [x, y, z]) for x in (b["min"][0], b["max"][0])
                           for y in (b["min"][1], b["max"][1]) for z in (b["min"][2], b["max"][2])]
                b = tuple(min(c[k] for c in corners) for k in range(3)), tuple(max(c[k] for c in corners) for k in range(3))
            self._boxes[e["id"]] = b
        return self._boxes[e["id"]]

    def centre(self, e: dict) -> list:
        b = self.box(e)
        return [(b[0][k] + b[1][k]) / 2 for k in range(3)] if b else list(self.pose(e)[0])

    def room_at(self, x: float, z: float) -> Optional[tuple]:
        """The smallest room over a point."""
        found = [(e, s) for e, s in self.rooms if inside(s, x, z)]
        return min(found, key=lambda r: abs(area(r[1]))) if found else None

    def things(self) -> list[dict]:
        """What stands on the plan by itself: not a room, a line or a unit in a rack."""
        return [e for e in self.doc["entities"] if e.get("record") and e["kind"] not in AREAS
                and self.by_id.get(e.get("parent"), {}).get("record") is None]


def inside(shape: list, x: float, z: float) -> bool:
    odd = False
    for (x0, z0), (x1, z1) in zip(shape, shape[1:] + shape[:1]):
        if (z0 > z) != (z1 > z) and x < (x1 - x0) * (z - z0) / (z1 - z0) + x0:
            odd = not odd
    return odd


def area(shape: list) -> float:
    return sum(x0 * z1 - x1 * z0 for (x0, z0), (x1, z1) in zip(shape, shape[1:] + shape[:1])) / 2


def _crosses(a: list, b: list, box: tuple) -> bool:
    """Whether the segment from a to b goes through a box."""
    lo, hi = 0.0, 1.0
    for k in range(3):
        d = b[k] - a[k]
        if abs(d) < 1e-9:
            if not box[0][k] <= a[k] <= box[1][k]:
                return False
            continue
        t0, t1 = sorted(((box[0][k] - a[k]) / d, (box[1][k] - a[k]) / d))
        lo, hi = max(lo, t0), min(hi, t1)
        if lo > hi:
            return False
    return True


def _camera(t, target, mode) -> dict:
    return {"mode": mode, "camera": {"t": [round(v, 2) for v in t], "target": [round(v, 2) for v in target]}}


def _above(centre: list, across: float) -> dict:
    far = max(4.0, across * 0.75)
    return _camera([centre[0], centre[1] + far, centre[2] + far * 0.8], centre, "orbit")


def look_at(scene: Scene, uid: str) -> Optional[dict]:
    """{"mode", "camera", "clear"}: `clear` when it is seen from its own room with nothing in between."""
    e = scene.by_uid.get(uid)
    if e is None:
        return None
    if e["kind"] in AREAS:
        shape = scene._outline(e)
        if not shape:
            return {**_above(scene.centre(e), 8.0), "clear": True}
        xs, zs = [p[0] for p in shape], [p[1] for p in shape]
        return {**_above([(min(xs) + max(xs)) / 2, 0.5, (min(zs) + max(zs)) / 2], max(max(xs) - min(xs), max(zs) - min(zs))),
                "clear": True}
    parent = scene.by_id.get(e.get("parent"))
    stands = parent if parent and parent.get("record") else e            # a unit is looked at in its rack
    whole, target = scene.box(stands), scene.centre(e)
    if whole is None:
        return {**_above(target, 4.0), "clear": False}
    target[1] = min(max(target[1], 0.5), 2.0)
    middle = [(whole[0][k] + whole[1][k]) / 2 for k in range(3)]
    half = math.hypot(whole[1][0] - whole[0][0], whole[1][2] - whole[0][2]) / 2
    base = min(9.0, half + max(1.3, 0.8 * (whole[1][1] - whole[0][1]), 0.6 * half))
    if stands is not e:
        base = half + 0.9
    yaw = scene.pose(stands)[1]
    # What hangs on a wall looks at +z; what stands is drawn with its front at -z.
    front = yaw if (stands["pose"].get("provenance") or {}).get("against_wall") else yaw + math.pi
    room = scene.room_at(middle[0], middle[2])
    others = [b for o in scene.things() if o is not stands and (b := scene.box(o)) and b[1][1] > 0.3]
    best = None
    for turn in TURNS:
        for far in (1.0, 0.75, 1.35):
            a = front + turn
            x, z = middle[0] + math.sin(a) * base * far, middle[2] + math.cos(a) * base * far
            eye = [x, EYE_M, z]
            if any(b[0][0] - BODY_M < x < b[1][0] + BODY_M and b[0][2] - BODY_M < z < b[1][2] + BODY_M for b in [*others, whole]):
                continue
            out = room is not None and not inside(room[1], x, z)
            hidden = sum(_crosses(eye, target, b) for b in others)
            cost = 4 * out + 1.5 * hidden + abs(turn) * 0.5 + abs(far - 1)
            if best is None or cost < best[0]:
                best = (cost, eye, not out and not hidden)
    if best is None or (best[0] >= 4 and not best[2]):
        return {**_above(target, half * 2 + 3), "clear": False}
    return {**_camera(best[1], target, "walk"), "clear": best[2]}
