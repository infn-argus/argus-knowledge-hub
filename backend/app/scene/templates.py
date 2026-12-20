"""Declarative geometry templates (docs/3d-architecture.md §3.4): JSON documents, checked when loaded, instantiated
into renderer-ready parts. The built-in ones are in `templates/`; a geometry definition may name one of them (or,
later, carry its own) with its parameters.

A template is data: `params` (with defaults), `tables` (constant lookups), `let` (named values, in order), `dims`,
`parts` (primitives, with `repeat`, `when` and `variants`), `slots` (the pose and parameters of children, e.g. a
rack's units) and `points`. Numbers are expressions (expr.py); a string field is literal unless it starts with "=".
"""
from __future__ import annotations

import json
from functools import lru_cache
from pathlib import Path
from typing import Any, Optional

from app.scene import expr

DIR = Path(__file__).parent / "templates"
PRIMS = {"box", "cylinder", "plane", "extrusion", "tube", "polyline", "label", "gltf"}
REPRESENTATIONS = {"schematic", "physical", "detailed", "functional", "maintenance", "physics"}
NUMERIC = ("size", "at", "from", "to")
SCALAR = ("yaw", "opacity", "height", "base", "radius")
TEXT = ("part", "colour", "material", "record", "text")
LISTS = ("points",)


class TemplateError(ValueError):
    pass


# --------------------------------------------------------------------------- loading and checking

@lru_cache(maxsize=None)
def builtin() -> dict[str, dict]:
    """The built-in templates by id, each checked."""
    out = {}
    for f in sorted(DIR.glob("*.json")):
        t = json.loads(f.read_text())
        check(t)
        if t["id"] in out:
            raise TemplateError(f"{f.name}: template {t['id']!r} defined twice")
        out[t["id"]] = t
    return out


def get(template_id: str) -> dict:
    t = builtin().get(template_id)
    if t is None:
        raise TemplateError(f"no template {template_id!r}")
    return t


def ref(t: dict) -> str:
    return f"{t['id']}@{t['version']}"


def check(t: dict) -> None:
    """A template's structure and every expression in it; TemplateError naming what is wrong."""
    for k in ("id", "version", "representation", "params", "parts"):
        if k not in t:
            raise TemplateError(f"template {t.get('id')!r}: {k} is required")
    if t["representation"] not in REPRESENTATIONS:
        raise TemplateError(f"template {t['id']!r}: unknown representation {t['representation']!r}")
    for name, src in t.get("let", {}).items():
        _expr(t, src, f"let.{name}")
    for k, src in (t.get("dims") or {}).items():
        _expr(t, src, f"dims.{k}")
    _check_parts(t, t["parts"], "parts")
    for name, slot in (t.get("slots") or {}).items():
        for k, src in slot.get("let", {}).items():
            _expr(t, src, f"slots.{name}.let.{k}")
        pose = slot.get("pose") or {}
        for i, src in enumerate(pose.get("t", [])):
            _expr(t, src, f"slots.{name}.pose.t[{i}]")
        if "yaw" in pose:
            _expr(t, pose["yaw"], f"slots.{name}.pose.yaw")
        for k, src in (slot.get("params") or {}).items():
            _expr(t, src, f"slots.{name}.params.{k}")


def _expr(t: dict, src: Any, where: str) -> None:
    if isinstance(src, (int, float)) and not isinstance(src, bool):
        return
    try:
        expr.parse(src)
    except expr.ExprError as e:
        raise TemplateError(f"template {t['id']!r} {where}: {e}") from None


def _check_parts(t: dict, parts: list, where: str) -> None:
    if not isinstance(parts, list):
        raise TemplateError(f"template {t['id']!r} {where}: a list of parts is expected")
    for n, p in enumerate(parts):
        at = f"{where}[{n}]"
        if "when" in p:
            _expr(t, p["when"], f"{at}.when")
        if "repeat" in p:
            r = p["repeat"]
            if ("over" in r) == ("count" in r) or "as" not in r and "index" not in r:
                raise TemplateError(f"template {t['id']!r} {at}: repeat needs over or count, and as or index")
            _expr(t, r.get("over", r.get("count")), f"{at}.repeat")
            for k, src in p.get("let", {}).items():
                _expr(t, src, f"{at}.let.{k}")
            _check_parts(t, p.get("parts", []), f"{at}.parts")
            continue
        if "variants" in p:
            v = p["variants"]
            _expr(t, v["on"], f"{at}.variants.on")
            for k, sub in v.get("cases", {}).items():
                _check_parts(t, sub, f"{at}.variants.{k}")
            _check_parts(t, v.get("default", []), f"{at}.variants.default")
            continue
        if p.get("prim") not in PRIMS:
            raise TemplateError(f"template {t['id']!r} {at}: prim must be one of {sorted(PRIMS)}")
        for k in NUMERIC:
            for i, src in enumerate(p.get(k, [])):
                _expr(t, src, f"{at}.{k}[{i}]")
        for k in SCALAR:
            if k in p:
                _expr(t, p[k], f"{at}.{k}")
        for k in TEXT + LISTS:
            if isinstance(p.get(k), str) and p[k].startswith("="):
                _expr(t, p[k][1:], f"{at}.{k}")


# --------------------------------------------------------------------------- instantiation

def environment(t: dict, params: dict[str, Any], extra: Optional[dict] = None) -> dict[str, Any]:
    """The template's variables for these parameters: defaults, tables, then each `let` in order."""
    env: dict[str, Any] = {"tables": t.get("tables", {})}
    for name, spec in t["params"].items():
        env[name] = params.get(name, spec.get("default"))
    env.update(extra or {})
    for name, src in t.get("let", {}).items():
        env[name] = expr.evaluate(src, env)
    return env


def _num(v: Any) -> float:
    return float(v) if v is not None else 0.0


def _text(v: Any, env: dict) -> Any:
    return expr.evaluate(v[1:], env) if isinstance(v, str) and v.startswith("=") else v


def parts(t: dict, params: dict[str, Any]) -> list[dict]:
    """The template's parts for these parameters: primitives in the object's frame, everything substituted."""
    env = environment(t, params)
    out: list[dict] = []
    _emit(t["parts"], env, out)
    return out


def _emit(items: list, env: dict, out: list) -> None:
    for p in items:
        if "when" in p and not expr.evaluate(p["when"], env):
            continue
        if "repeat" in p:
            r = p["repeat"]
            seq = expr.evaluate(r["over"], env) if "over" in r else range(int(expr.evaluate(r["count"], env)))
            for i, item in enumerate(list(seq or [])):
                sub = dict(env)
                if "as" in r:
                    sub[r["as"]] = item
                if "index" in r:
                    sub[r["index"]] = i
                for k, src in p.get("let", {}).items():
                    sub[k] = expr.evaluate(src, sub)
                _emit(p.get("parts", []), sub, out)
            continue
        if "variants" in p:
            v = p["variants"]
            key = expr.evaluate(v["on"], env)
            _emit(v.get("cases", {}).get(str(key), v.get("default", [])), env, out)
            continue
        part: dict[str, Any] = {"prim": p["prim"]}
        for k in TEXT:
            if k in p:
                val = _text(p[k], env)
                if val is not None:
                    part[k] = val
        for k in NUMERIC:
            if k in p:
                part[k] = [_num(expr.evaluate(x, env)) for x in p[k]]
        for k in SCALAR:
            if k in p:
                part[k] = _num(expr.evaluate(p[k], env))
        for k in LISTS:
            if k in p:
                part[k] = _text(p[k], env)
        if p.get("edges"):
            part["edges"] = True
        out.append(part)


def dims(t: dict, params: dict[str, Any]) -> Optional[dict]:
    if not t.get("dims"):
        return None
    env = environment(t, params)
    return {k: _num(expr.evaluate(src, env)) for k, src in t["dims"].items()}


def value(t: dict, params: dict[str, Any], name: str) -> Any:
    """One named value of the template (a `let`) for these parameters."""
    return environment(t, params)[name]


def slot(t: dict, params: dict[str, Any], name: str, child: dict[str, Any]) -> tuple[list[float], float, dict]:
    """A child's pose in this template's object frame ([x, y, z], yaw) and the parameters of its own geometry, from
    the slot `name` with the child's values (e.g. a unit's start_u, height_u, face and kind in a rack)."""
    s = (t.get("slots") or {}).get(name)
    if s is None:
        raise TemplateError(f"template {t['id']!r} has no slot {name!r}")
    env = environment(t, params)
    env.update(child)
    for k, src in s.get("let", {}).items():
        env[k] = expr.evaluate(src, env)
    pose = s.get("pose") or {}
    at = [_num(expr.evaluate(x, env)) for x in pose.get("t", [0, 0, 0])]
    yaw = _num(expr.evaluate(pose["yaw"], env)) if "yaw" in pose else 0.0
    return at, yaw, {k: expr.evaluate(src, env) for k, src in (s.get("params") or {}).items()}
