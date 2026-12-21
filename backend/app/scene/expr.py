"""The expression language of geometry templates (docs/3d-architecture.md §3.4).

Small and safe: an expression is parsed with Python's parser and only a fixed set of node kinds, names and functions
is accepted — nothing is ever `eval`ed, no attribute of a Python object is reachable, and a template using anything
else is refused when it is loaded (`check`), not when a scene is compiled.

    numbers, strings, True/False/None, lists        1.6, "#d6b98c", [-1, 1]
    + - * / // % **, unary -, comparisons, chains    units * 0.04445 + 0.1, 1 <= units <= 100
    and / or / not, a if c else b
    x.y and x["y"] on dicts; x[i] on lists            item.uid, screens[0]
    functions                                         min max abs floor ceil round sqrt sin cos atan2 len is_int
                                                      pick(list, key, value) omit(list, key, value)
                                                      hash_pick(text, list, k): a stable choice by text
                                                      lift(points, y): [x, z] points to [x, y, z]
"""
from __future__ import annotations

import ast
import math
from typing import Any, Callable

FUNCTIONS: dict[str, Callable[..., Any]] = {
    "min": min, "max": max, "abs": abs, "floor": math.floor, "ceil": math.ceil, "round": round,
    "sqrt": math.sqrt, "sin": math.sin, "cos": math.cos, "atan2": math.atan2, "len": len,
    "is_int": lambda v: isinstance(v, int) and not isinstance(v, bool) or (isinstance(v, float) and v.is_integer()),
    "pick": lambda items, key, value: [i for i in (items or []) if isinstance(i, dict) and i.get(key) == value],
    "omit": lambda items, key, value: [i for i in (items or []) if isinstance(i, dict) and i.get(key) != value],
}


def _hash_pick(text, choices, k):
    """The same choice for the same text, as the web's colour-by-type did: h = h·k + code, modulo 2³²."""
    h = 0
    for c in str(text or ""):
        h = (h * int(k) + ord(c)) & 0xFFFFFFFF
    return choices[h % len(choices)] if choices else None


FUNCTIONS["hash_pick"] = _hash_pick
FUNCTIONS["lift"] = lambda points, y: [[p[0], y, p[1]] for p in (points or [])]
CONSTANTS = {"pi": math.pi}

_BIN = {ast.Add: lambda a, b: a + b, ast.Sub: lambda a, b: a - b, ast.Mult: lambda a, b: a * b,
        ast.Div: lambda a, b: a / b, ast.FloorDiv: lambda a, b: a // b, ast.Mod: lambda a, b: a % b,
        ast.Pow: lambda a, b: a ** b}
_CMP = {ast.Eq: lambda a, b: a == b, ast.NotEq: lambda a, b: a != b, ast.Lt: lambda a, b: a < b,
        ast.LtE: lambda a, b: a <= b, ast.Gt: lambda a, b: a > b, ast.GtE: lambda a, b: a >= b,
        ast.In: lambda a, b: a in b, ast.NotIn: lambda a, b: a not in b}
MAX_LENGTH = 400


class ExprError(ValueError):
    pass


_cache: dict[str, ast.Expression] = {}


def parse(src: str) -> ast.Expression:
    """The checked tree of an expression; ExprError when it uses anything not in the language."""
    if src in _cache:
        return _cache[src]
    if not isinstance(src, str) or len(src) > MAX_LENGTH:
        raise ExprError(f"an expression is a string of at most {MAX_LENGTH} characters")
    try:
        tree = ast.parse(src, mode="eval")
    except SyntaxError as e:
        raise ExprError(f"{src!r}: {e.msg}") from None
    for node in ast.walk(tree):
        _allowed(node, src)
    _cache[src] = tree
    return tree


def _allowed(node: ast.AST, src: str) -> None:
    ok = (ast.Expression, ast.Constant, ast.Name, ast.Load, ast.BinOp, ast.UnaryOp, ast.BoolOp, ast.Compare,
          ast.IfExp, ast.List, ast.Tuple, ast.Attribute, ast.Subscript, ast.Call, ast.USub, ast.UAdd, ast.Not,
          ast.And, ast.Or, *_BIN, *_CMP)
    if not isinstance(node, ok):
        raise ExprError(f"{src!r}: {type(node).__name__} is not allowed in a template expression")
    if isinstance(node, ast.Constant) and not isinstance(node.value, (int, float, str, bool, type(None))):
        raise ExprError(f"{src!r}: only numbers, strings, booleans and None are allowed")
    if isinstance(node, ast.Attribute) and node.attr.startswith("_"):
        raise ExprError(f"{src!r}: names starting with _ are not allowed")
    if isinstance(node, ast.Name) and node.id.startswith("_"):
        raise ExprError(f"{src!r}: names starting with _ are not allowed")
    if isinstance(node, ast.Call):
        if not isinstance(node.func, ast.Name) or node.func.id not in FUNCTIONS or node.keywords:
            raise ExprError(f"{src!r}: only the functions {', '.join(sorted(FUNCTIONS))} may be called")


def names(src: str) -> set[str]:
    """The variables an expression reads (functions and constants left out)."""
    return {n.id for n in ast.walk(parse(src)) if isinstance(n, ast.Name)} - set(FUNCTIONS) - set(CONSTANTS)


def evaluate(src: Any, env: dict[str, Any]) -> Any:
    """The value of an expression (a number is its own value) with these variables."""
    if isinstance(src, (int, float)) and not isinstance(src, bool):
        return src
    return _eval(parse(src).body, env, src)


def _eval(n: ast.AST, env: dict, src: str) -> Any:
    if isinstance(n, ast.Constant):
        return n.value
    if isinstance(n, ast.Name):
        if n.id in env:
            return env[n.id]
        if n.id in CONSTANTS:
            return CONSTANTS[n.id]
        raise ExprError(f"{src!r}: unknown name {n.id!r}")
    if isinstance(n, ast.BinOp):
        return _BIN[type(n.op)](_eval(n.left, env, src), _eval(n.right, env, src))
    if isinstance(n, ast.UnaryOp):
        v = _eval(n.operand, env, src)
        return -v if isinstance(n.op, ast.USub) else (+v if isinstance(n.op, ast.UAdd) else not v)
    if isinstance(n, ast.BoolOp):
        if isinstance(n.op, ast.And):
            v = True
            for x in n.values:
                v = _eval(x, env, src)
                if not v:
                    return v
            return v
        v = False
        for x in n.values:
            v = _eval(x, env, src)
            if v:
                return v
        return v
    if isinstance(n, ast.Compare):
        left = _eval(n.left, env, src)
        for op, right_node in zip(n.ops, n.comparators):
            right = _eval(right_node, env, src)
            try:
                if not _CMP[type(op)](left, right):
                    return False
            except TypeError:          # None compared with a number: not true
                return False
            left = right
        return True
    if isinstance(n, ast.IfExp):
        return _eval(n.body, env, src) if _eval(n.test, env, src) else _eval(n.orelse, env, src)
    if isinstance(n, (ast.List, ast.Tuple)):
        return [_eval(x, env, src) for x in n.elts]
    if isinstance(n, ast.Attribute):
        base = _eval(n.value, env, src)
        return base.get(n.attr) if isinstance(base, dict) else None
    if isinstance(n, ast.Subscript):
        base = _eval(n.value, env, src)
        key = _eval(n.slice, env, src)
        if isinstance(base, dict):
            return base.get(key)
        if isinstance(base, list) and isinstance(key, int) and -len(base) <= key < len(base):
            return base[key]
        return None
    if isinstance(n, ast.Call):
        return FUNCTIONS[n.func.id](*[_eval(a, env, src) for a in n.args])
    raise ExprError(f"{src!r}: cannot evaluate {type(n).__name__}")
