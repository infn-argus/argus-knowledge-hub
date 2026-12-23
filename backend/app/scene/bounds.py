"""The box that holds a geometry's parts."""
from __future__ import annotations

import math
from typing import Optional


def bounds(parts: list[dict]) -> Optional[dict]:
    lo, hi = [math.inf] * 3, [-math.inf] * 3

    def take(p):
        for k in range(3):
            lo[k], hi[k] = min(lo[k], p[k]), max(hi[k], p[k])
    for p in parts:
        if p["prim"] in ("box", "cylinder", "plane") and "size" in p:
            c, s = p.get("at", [0, 0, 0]), p["size"]
            yaw = p.get("yaw", 0.0)
            hw = abs(math.cos(yaw)) * s[0] / 2 + abs(math.sin(yaw)) * s[2] / 2
            hd = abs(math.sin(yaw)) * s[0] / 2 + abs(math.cos(yaw)) * s[2] / 2
            take([c[0] - hw, c[1] - s[1] / 2, c[2] - hd])
            take([c[0] + hw, c[1] + s[1] / 2, c[2] + hd])
        elif p["prim"] == "gltf":                       # its size is as it stands, already turned
            take([p["at"][k] - p["size"][k] / 2 for k in range(3)])
            take([p["at"][k] + p["size"][k] / 2 for k in range(3)])
        elif p["prim"] == "extrusion":
            for x, z in p.get("points", []):
                take([x, p.get("base", 0.0), z])
                take([x, p.get("base", 0.0) + p.get("height", 0.0), z])
        elif p["prim"] == "polyline":
            for q in p.get("points", []):
                take(q)
        elif p["prim"] == "tube":
            take(p["from"])
            take(p["to"])
    return None if lo[0] == math.inf else {"min": lo, "max": hi}
