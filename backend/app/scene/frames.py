"""Coordinate frames and transforms (docs/3d-architecture.md §2): metres, right-handed, +Y up; an object faces -Z;
a placement's `rotation_deg` (clockwise from the plan's up, seen from above) is a yaw of -rotation about +Y.

Poses are (t, yaw) pairs for upright things; matrices are 4×4, column-major, `T_a←b`.
"""
from __future__ import annotations

import math
from typing import Optional, Sequence

# The same constants as plan_layers.metres_per_px, so a plan's scale and its frame agree.
M_PER_DEG_LAT = 110_540.0
M_PER_DEG_LON_EQ = 111_320.0

Vec = list[float]


def yaw_of(rotation_deg: Optional[float]) -> float:
    """The yaw (radians about +Y) of a placement that faces `rotation_deg` clockwise from the plan's up."""
    return -math.radians(rotation_deg or 0.0)


def facing(yaw: float) -> Vec:
    """The horizontal direction an object with this yaw faces (its -Z), in its parent's frame."""
    return [-math.sin(yaw), 0.0, -math.cos(yaw)]


def apply(t: Sequence[float], yaw: float, p: Sequence[float]) -> Vec:
    """A point of a child frame (at t, turned yaw about +Y) in the parent frame."""
    c, s = math.cos(yaw), math.sin(yaw)
    return [t[0] + c * p[0] + s * p[2], t[1] + p[1], t[2] - s * p[0] + c * p[2]]


def compose(parent: tuple[Sequence[float], float], child: tuple[Sequence[float], float]) -> tuple[Vec, float]:
    """The child's pose in the parent's parent: T_a←c = T_a←b · T_b←c, for upright poses."""
    (pt, pyaw), (ct, cyaw) = parent, child
    return apply(pt, pyaw, ct), pyaw + cyaw


def matrix(t: Sequence[float], yaw: float) -> list[float]:
    """The 4×4 column-major matrix of an upright pose."""
    c, s = math.cos(yaw), math.sin(yaw)
    return [c, 0.0, -s, 0.0, 0.0, 1.0, 0.0, 0.0, s, 0.0, c, 0.0, float(t[0]), float(t[1]), float(t[2]), 1.0]


def transform_point(m: Sequence[float], p: Sequence[float]) -> Vec:
    """A point through a 4×4 column-major matrix."""
    return [m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12],
            m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13],
            m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14]]


def plan_to_site(transform: Optional[dict], mpp: float, residual_m: Optional[float]) -> Optional[dict]:
    """`T_site←plan` for a plan placed on the map. The plan's affine fit (lon = a·x + b·y + c, lat = d·x + e·y + f,
    x, y in pixels) becomes a matrix from the plan frame (metres; x = plan x, z = plan y) to a local east-up-south
    frame at the plan's top-left corner. A fit is not exactly a rotation: its shear (how far from square its axes
    are) and scale error (how far each axis is from the plan's scale) are reported, not hidden."""
    if not transform or not mpp:
        return None
    a, b, c, d, e, f = (float(transform[k]) for k in "abcdef")
    k_lon = M_PER_DEG_LON_EQ * math.cos(math.radians(f))
    # Plan metres (X along x, Z along y) → east, north metres.
    ex, ez = a * k_lon / mpp, b * k_lon / mpp
    nx, nz = d * M_PER_DEG_LAT / mpp, e * M_PER_DEG_LAT / mpp
    # Site axes: x = east, y = up, z = south (= -north).
    col_x = [ex, 0.0, -nx]          # where the plan's X axis goes
    col_z = [ez, 0.0, -nz]          # where the plan's Z axis goes
    lx, lz = math.hypot(ex, nx), math.hypot(ez, nz)
    shear = abs(ex * ez + nx * nz) / (lx * lz) if lx and lz else None
    heading = math.degrees(math.atan2(ex, nx)) % 360 if lx else None    # the plan's +x, degrees clockwise from north
    return {
        "site": f"enu:{round(c, 7)},{round(f, 7)}",
        "matrix": [col_x[0], 0.0, col_x[2], 0.0, 0.0, 1.0, 0.0, 0.0, col_z[0], 0.0, col_z[2], 0.0, 0.0, 0.0, 0.0, 1.0],
        "shear": round(shear, 6) if shear is not None else None,
        "scale_error": round(max(abs(lx - 1), abs(lz - 1)), 6),
        "plan_x_heading_deg": round(heading, 4) if heading is not None else None,
        "residual_m": residual_m,
    }


def site_to_lonlat(site: str, p: Sequence[float]) -> tuple[float, float]:
    """A site-frame point (x east, z south, metres) as longitude, latitude, for the frame `enu:<lon>,<lat>`."""
    lon0, lat0 = (float(v) for v in site.split(":", 1)[1].split(","))
    return (lon0 + p[0] / (M_PER_DEG_LON_EQ * math.cos(math.radians(lat0))), lat0 - p[2] / M_PER_DEG_LAT)


def quadrature(*sigmas: Optional[float]) -> float:
    return math.sqrt(sum((s or 0.0) ** 2 for s in sigmas))
