"""Finding the way indoors for one person (docs/3d-architecture.md §6), over the ways confirmed on the plans they may see.

What a route says is what is recorded: lengths along the drawn ways, the restricted areas it goes through, stairs and
lifts. It never says that somebody may enter a place: ARGUS does not know who is let in. What is not known is said.
"""
import math
from datetime import date
from typing import Callable, Optional

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.asset import Asset
from app.models.indoor import FloorPlan, PlaceLevel
from app.models.ways import IndoorWays
from app.scene import ways
from app.scene.viewpoint import area, inside
from app.services import indoor, plan_layers, plan_walls

JOINING = {"stairs", "lift", "ramp", "exit", "door"}          # what may lead to another plan


class NoWay(ValueError):
    """Why there is no route, in words for the person."""


def confirmed(db: Session, plan_uid: str) -> Optional[IndoorWays]:
    return db.scalar(select(IndoorWays).where(IndoorWays.plan_uid == plan_uid, IndoorWays.state == "confirmed"))


class Finder:
    """`may(asset)`: what the person may see; `plans`: the floor plans they may open."""

    def __init__(self, db: Session, plans: list[FloorPlan], may: Callable[[Asset], bool], *, step_free: bool = False,
                 today: Optional[str] = None):
        self.db, self.may, self.step_free = db, may, step_free
        self.today = today or date.today().isoformat()
        self.plans = {p.uid: p for p in plans}
        self._areas: dict[str, list] = {}
        self._shapes: dict[str, list] = {}
        self.ways: dict[str, dict] = {}
        for p in plans:
            w = confirmed(db, p.uid)
            m, known = plan_layers.metres_per_px(p)
            if w is not None and w.edges and known:
                self.ways[p.uid] = {"nodes": [{**n, "x": n["x"] * m, "z": n["y"] * m} for n in w.nodes], "edges": w.edges}
        self.links = self._links()

    def scale(self, uid: str) -> float:
        return plan_layers.metres_per_px(self.plans[uid])[0]

    def level(self, uid: str) -> Optional[PlaceLevel]:
        p = self.plans[uid]
        return self.db.get(PlaceLevel, p.level_uid) if p.level_uid else None

    def fabric(self, uid: str) -> Optional[dict]:
        return plan_walls.of_plan(self.plans[uid], self.scale(uid)) or plan_walls.of_drawn(self.plans[uid], self.scale(uid))

    # ------------------------------------------------------------------ what the plans hold

    def _links(self) -> list[dict]:
        out = []
        for uid, plan in self.ways.items():
            for n in plan["nodes"]:
                to = n.get("to") or {}
                other = next((x for x in self.ways.get(to.get("plan_uid"), {}).get("nodes", []) if x["id"] == to.get("node")), None)
                if n["kind"] not in JOINING or other is None:
                    continue
                a, b = self.level(uid), self.level(to["plan_uid"])
                same = self.plans[uid].place_uid == self.plans[to["plan_uid"]].place_uid or (a and b and a.place_uid == b.place_uid)
                rise = abs(a.elevation_m - b.elevation_m) if a and b and same and a.elevation_m is not None and b.elevation_m is not None else None
                flat = self._apart(uid, n, to["plan_uid"], other)
                kind = n["kind"]
                # A stairway's length is its slope; a lift is not walked; between two doors it is what the map says.
                m = 0.0 if kind == "lift" else math.hypot(rise * 1.6, rise) if kind == "stairs" and rise is not None else flat
                out.append({"plan": uid, "node": n["id"], "to_plan": to["plan_uid"], "to_node": other["id"], "kind": kind, "rise_m": rise,
                            "m": m, "closed": n.get("closed") or other.get("closed"),
                            "closed_until": max(n.get("closed_until") or "", other.get("closed_until") or "") or None})
        return out

    def _apart(self, uid: str, n: dict, other_uid: str, o: dict) -> Optional[float]:
        p, q = self.plans[uid], self.plans[other_uid]
        if not p.transform or not q.transform:
            return None
        lon0, lat0 = indoor.to_lonlat(p.transform, n["x"] / self.scale(uid), n["z"] / self.scale(uid))
        lon1, lat1 = indoor.to_lonlat(q.transform, o["x"] / self.scale(other_uid), o["z"] / self.scale(other_uid))
        return math.hypot((lon1 - lon0) * math.cos(math.radians(lat0)) * 111_320, (lat1 - lat0) * 110_540)

    def shapes(self, uid: str) -> list[dict]:
        """The outlines drawn over a plan, of everything: what the person may not see still restricts the way."""
        if uid not in self._shapes:
            m = self.scale(uid)
            self._shapes[uid] = [{**s, "points": [(x * m, y * m) for x, y in s["points"]]}
                                 for s in plan_layers._shapes(self.db, self.plans[uid], lambda a: True)[0]]
        return self._shapes[uid]

    def restricted(self, uid: str) -> list[tuple[Asset, list]]:
        if uid not in self._areas:
            out, seen = [], set()
            for s in self.shapes(uid):
                a = self.db.get(Asset, s["uid"])
                seen.add(s["uid"])
                if a is not None and plan_layers.entry_restriction(a):
                    out.append((a, s["points"]))
            # A room with a point only is as large as the walls around it.
            m, fabric = self.scale(uid), self.fabric(uid)
            for a, p in indoor.on_plan(self.db, uid) if fabric else ():
                if a.uid not in seen and plan_layers.entry_restriction(a):
                    out += [(a, [tuple(q) for q in shape]) for shape in plan_walls.rooms(fabric, {a.uid: (p.plan_x * m, p.plan_y * m)}).values()]
            self._areas[uid] = out
        return self._areas[uid]

    # ------------------------------------------------------------------ from and to

    def place(self, a: Asset, first: Optional[str] = None) -> tuple[str, tuple]:
        """(plan, point in metres) of a record: its own point, that of what it is in, or the middle of its outline."""
        spot = indoor.spot(self.db, a.uid, self.may)
        if spot and spot["plan"]["uid"] in self.plans:
            m = self.scale(spot["plan"]["uid"])
            return spot["plan"]["uid"], (spot["x"] * m, spot["y"] * m)
        for uid in sorted(self.plans, key=lambda u: u != first):
            for s in self.shapes(uid):
                if s["uid"] == a.uid:
                    p = s["points"]
                    return uid, (sum(x for x, _ in p) / len(p), sum(z for _, z in p) / len(p))
        raise NoWay(f"{a.key or a.name} is not on any floor plan you can see.")

    def room(self, uid: str, at) -> Optional[list]:
        """The room a point is in: what the drawing's walls close around it, else the smallest room outline over it."""
        fabric = self.fabric(uid)
        found = plan_walls.rooms(fabric, {"here": at}) if fabric else {}
        if found:
            return [tuple(p) for p in found["here"]]
        over = [s["points"] for s in self.shapes(uid) if s["layer"] == "places" and inside(s["points"], *at)]
        return min(over, key=lambda s: abs(area(s))) if over else None

    def _join(self, uid: str, at, what: str) -> dict:
        name = self.plans[uid].name
        if uid not in self.ways:
            raise NoWay(f"The ways to walk on “{name}” are not drawn yet." if plan_layers.metres_per_px(self.plans[uid])[1]
                        else f"“{name}” is not placed on the map, so its size is not known.")
        fabric = self.fabric(uid) or {"walls": [], "windows": []}
        solid = [*fabric["walls"], *fabric["windows"]]
        room = self.room(uid, at)
        found = ways.join(self.ways[uid], at, room, step_free=self.step_free, today=self.today,
                          blocked=lambda p, q: any(ways.crosses(p, q, w) for w in solid))
        if found is None:
            raise NoWay(f"No way drawn on “{name}” comes to {what}." + (" There may be one with steps." if self.step_free else ""))
        return found

    # ------------------------------------------------------------------ the route

    def route(self, start: tuple[str, tuple], end: tuple[str, tuple], names: tuple[str, str] = ("the start", "the end")) -> dict:
        a, b = self._join(*start, names[0]), self._join(*end, names[1])

        def bad(uid, p, q):
            mid = ((p[0] + q[0]) / 2, (p[1] + q[1]) / 2)
            # A zone that only asks for a badge is told, not walked around.
            return any(inside(shape, *at) for area_, shape in self.restricted(uid) if plan_layers.restriction_level(area_) > 1 for at in (p, mid, q))
        steps = ways.find(self.ways, self.links, (start[0], a), (end[0], b), step_free=self.step_free, today=self.today, restricted=bad)
        if steps is None:
            raise NoWay("The ways drawn do not join these two places" + (" without steps." if self.step_free else "."))
        legs, unsure = [], []
        for s in steps:
            if not legs or legs[-1]["plan"]["uid"] != s["plan"]:
                plan, level = self.plans[s["plan"]], self.level(s["plan"])
                if legs:
                    k = self.links[s["link"]]
                    legs[-1]["then"] = {"kind": k["kind"], "to_plan": plan.name, "m": None if k["m"] is None else round(k["m"], 1),
                                        "rise_m": k["rise_m"]}
                    if k["m"] is None:
                        unsure.append(f"How far it is from “{legs[-1]['plan']['name']}” to “{plan.name}” is not known, and not counted.")
                    elif self.plans[k["plan"]].place_uid != self.plans[k["to_plan"]].place_uid and k["m"] > 1:
                        unsure.append("Outside, between buildings, the distance is in a straight line.")
                legs.append({"plan": {"uid": plan.uid, "name": plan.name, "level": level.name if level else None,
                                      "floor_m": plan_layers.floor_height(self.db, plan.level_uid)}, "points": [], "m": 0.0, "by": []})
            leg = legs[-1]
            leg["points"].append(s["to"])
            if "edge" in s:
                leg["m"] += s["m"]
                e = self.ways[s["plan"]]["edges"][s["edge"]]
                if self.step_free and e.get("step_free") is None:
                    unsure.append("Nobody has said whether all of this way is free of steps.")
            n = next((n for n in self.ways[s["plan"]]["nodes"] if n["id"] == s["node"]), None)
            if n and n["kind"] != "junction":
                rec = self.db.get(Asset, n["asset_uid"]) if n.get("asset_uid") else None
                rec = rec if rec is not None and rec.deleted_at is None and self.may(rec) else None
                leg["by"].append({"kind": n["kind"], "name": n.get("name") or (rec.name if rec else None), "key": rec.key if rec else None,
                                  "at": [round(v, 2) for v in s["to"]]})
        # From where one stands to the way, and from it to the thing: in a straight line.
        legs[0]["points"].insert(0, start[1])
        legs[-1]["points"].append(end[1])
        legs[0]["m"] += a["off"]
        legs[-1]["m"] += b["off"]
        through = {}
        for leg in legs:
            uid = leg["plan"]["uid"]
            pts = leg["points"]
            for p, q in zip(pts, pts[1:]):
                n = max(1, math.ceil(math.dist(p, q) / 0.5))
                for i in range(n + 1):
                    at = (p[0] + (q[0] - p[0]) * i / n, p[1] + (q[1] - p[1]) * i / n)
                    for area_, shape in self.restricted(uid):
                        if area_.uid not in through and inside(shape, *at):
                            seen = self.may(area_)
                            through[area_.uid] = {"uid": area_.uid if seen else None, "key": area_.key if seen else None,
                                                  "name": area_.name if seen else "A restricted area", "plan": leg["plan"]["name"],
                                                  "why": plan_layers.entry_restriction(area_) if seen else "Restricted",
                                                  "level": plan_layers.restriction_level(area_)}
            leg["points"] = [[round(x, 2), round(z, 2)] for k, (x, z) in enumerate(pts) if k == 0 or math.dist(pts[k - 1], (x, z)) > 0.01]
            leg["m"] = round(leg["m"], 1)
        between = [self.links[s["link"]] for s in steps if "link" in s]
        total = sum(leg["m"] for leg in legs) + sum(k["m"] or 0 for k in between)
        seconds = total / ways.PACE_M_S + sum(40 for k in between if k["kind"] == "lift") \
            + sum((k["rise_m"] or 0) * 3 for k in between if k["kind"] == "stairs")
        return {"m": round(total, 1), "minutes": max(1, round(seconds / 60)), "step_free": self.step_free, "legs": legs,
                "restricted": sorted(through.values(), key=lambda r: -r["level"]), "unsure": list(dict.fromkeys(unsure))}
