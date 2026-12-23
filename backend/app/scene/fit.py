"""A geometry made to its real size (docs/3d-architecture.md §3.2 `dims`): the template keeps its look, and is
stretched so that what is drawn is exactly as wide, high and deep as the definition says."""
from __future__ import annotations

import math

# What sits in or holds something by its own measures: a cabinet is as tall as its units, a unit as wide as its
# rails, a desk carries its monitors. A size given for one of these is not drawn.
OWN_MEASURE = {"rack", "rack_unit", "desk"}
CENTRED = {"beam_element"}       # grows about the beam, not up from its underside


def fitted(parts: list[dict], dims: dict, bounds: dict, centred: bool = False) -> list[dict]:
    """`parts` scaled so that their `bounds` ({"min", "max"}) become `dims`' w, h, d in metres (those given), on the
    same centre across; `bottom`, when given, is how high above the floor its underside is."""
    lo, hi = bounds["min"], bounds["max"]
    size = [hi[k] - lo[k] for k in range(3)]
    f = [dims[n] / size[k] if dims.get(n) and size[k] > 1e-6 else 1.0 for k, n in enumerate(("w", "h", "d"))]
    keep = [(lo[k] + hi[k]) / 2 if k != 1 or centred else lo[1] for k in range(3)]
    lift = 0.0 if dims.get("bottom") is None else \
        dims["bottom"] - (keep[1] + (lo[1] - keep[1]) * f[1])

    def at(p) -> list[float]:
        return [keep[k] + (p[k] - keep[k]) * f[k] + (lift if k == 1 else 0.0) for k in range(3)]
    out = []
    for p in parts:
        q = dict(p)
        if p["prim"] in ("box", "cylinder", "plane"):
            q["at"] = at(p.get("at") or [0.0, 0.0, 0.0])
            c, s = abs(math.cos(p.get("yaw", 0.0))), abs(math.sin(p.get("yaw", 0.0)))
            across, along = math.hypot(f[0] * c, f[2] * s), math.hypot(f[0] * s, f[2] * c)
            w, h, d = p["size"]
            # A cylinder stays round, as thick as fits in what it was stretched to.
            q["size"] = [w * min(across, f[1]), h * min(across, f[1]), d * along] if p["prim"] == "cylinder" else \
                [w * across, h * f[1], d * along]
        elif p["prim"] == "gltf":
            q["at"], q["size"] = at(p["at"]), [p["size"][k] * f[k] for k in range(3)]
        elif p["prim"] == "tube":
            q["from"], q["to"] = at(p["from"]), at(p["to"])
        elif p["prim"] == "polyline":
            q["points"] = [at(x) for x in p["points"]]
        elif p["prim"] == "extrusion":
            q["points"] = [[keep[0] + (x - keep[0]) * f[0], keep[2] + (z - keep[2]) * f[2]] for x, z in p["points"]]
            q["base"] = at([0.0, p.get("base", 0.0), 0.0])[1]
            q["height"] = p.get("height", 0.0) * f[1]
        out.append(q)
    return out
