"""An uploaded 3D model (a GLB that glb.py let through) as the part of a scene that draws it: how large, where, which way.

A definition's body holds it as {"model": {"sha256", "attachment", "name", "bounds", "unit", "turn", ...}}: `bounds`
as the file has them, `unit` the metres of one of its units, `turn` the quarter turns that make its front face the
record's (glTF models face +z and records -z, so 0 is already half a turn).
"""
from __future__ import annotations

import math
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Optional

from app.scene import fit, glb

KEEPS_OWN = {"rack", "desk"}          # drawn from what they hold: a model of one would hide it
WITHIN = {"rack_unit"}                # as large as its place in the rack, whatever its model says
UNITS = {"m": 1.0, "cm": 0.01, "mm": 0.001, "in": 0.0254}
SECONDS = 30
MEMORY = 1024 * 1024 * 1024


def natural(model: dict) -> list[float]:
    """Its width, height and depth in metres, turned to face as the record does."""
    lo, hi = model["bounds"]["min"], model["bounds"]["max"]
    w, h, d = ((hi[k] - lo[k]) * model["unit"] for k in range(3))
    return [d, h, w] if model["turn"] % 2 else [w, h, d]


def likely_unit(bounds: dict) -> str:
    """glTF is in metres, but many are exported in the millimetres they were drawn in: nothing here is 30 m wide."""
    return "mm" if max(b - a for a, b in zip(bounds["min"], bounds["max"])) > 30 else "m"


def part(model: dict, template: str, box: Optional[dict], dims: Optional[dict]) -> dict:
    """What draws it. It stands where the record's usual drawing does: on the beam, on the wall at its height, else on
    the floor; `dims` (a size given by hand) stretch it and say how high it hangs."""
    size = natural(model)
    lo, hi = (box["min"], box["max"]) if box else ([0.0] * 3, [0.0] * 3)
    at = [(lo[k] + hi[k]) / 2 for k in range(3)]
    if template in WITHIN and box:
        size = [hi[k] - lo[k] for k in range(3)]
    elif template not in fit.CENTRED:
        at[1] = (0.0 if template == "generic" else lo[1]) + size[1] / 2
    out = {"part": "model", "prim": "gltf", "asset": f"sha256:{model['sha256']}", "bounds": model["bounds"],
           "size": size, "at": at, "yaw": math.pi + model["turn"] * math.pi / 2}
    if dims and template not in WITHIN:
        own = {"min": [at[k] - size[k] / 2 for k in range(3)], "max": [at[k] + size[k] / 2 for k in range(3)]}
        [out] = fit.fitted([out], dims, own, template in fit.CENTRED)
    return out


def checked(content: bytes) -> tuple[bytes, dict]:
    """glb.checked in a process of its own, which a file made to exhaust it takes down instead of the server."""
    if len(content) > glb.MAX_BYTES:
        raise glb.ModelError(f"The file is over {glb.MAX_BYTES // 1024 // 1024} MB.")
    with tempfile.TemporaryDirectory() as d:
        src, out = Path(d, "in"), Path(d, "out")
        src.write_bytes(content)
        try:
            r = subprocess.run([sys.executable, "-m", "app.scene.glb", str(src), str(out), str(SECONDS), str(MEMORY)],
                               capture_output=True, timeout=SECONDS + 5, cwd=Path(__file__).resolve().parents[2])
        except subprocess.TimeoutExpired:
            raise glb.ModelError("It takes too long to read: simplify it first.") from None
        if r.returncode != 0 or not out.exists():
            raise glb.ModelError("It takes too much to read: simplify it first.")
        return glb.unpacked(out.read_bytes())
