"""Formulas in a beam model: variables, values given as expressions, and controllers.

A strength may be a number, or a formula of the model's variables (`k1 = kqf * 1.02`), or be driven by a
controller — one knob that sets several magnets, as a power supply or an orbit bump does. The model always
holds the number too, so a reader that knows nothing of formulas still reads the machine; this module says
what the numbers become when a variable changes, and whether a formula and its number agree.

The language is the common part of what lattice files write: numbers, names, `+ - * / ^`, parentheses, the
functions in `FUNCTIONS`, and another component's value as `QF1>k1` (`"any id">k1` when the id is not a plain
name; `SELF>length` for the component's own). `^` binds tighter than a leading minus and to the right. Text
is parsed here and never handed to Python's eval.
"""
from __future__ import annotations

import math
import re
from dataclasses import dataclass, field
from typing import Any, Callable, Optional

from app.beam_model_core.schema import Document

CONSTANTS = {"pi": math.pi, "twopi": 2 * math.pi, "degrees": math.pi / 180, "c_light": 299792458.0}


def _nint(x: float) -> float:
    return math.floor(x + 0.5) if x >= 0 else math.ceil(x - 0.5)


FUNCTIONS: dict[str, Callable[..., float]] = {
    "sqrt": math.sqrt, "exp": math.exp, "log": math.log, "log10": math.log10, "sin": math.sin, "cos": math.cos,
    "tan": math.tan, "cot": lambda x: 1 / math.tan(x), "sinc": lambda x: math.sin(x) / x if x else 1.0,
    "asin": math.asin, "acos": math.acos, "atan": math.atan, "atan2": math.atan2, "sinh": math.sinh,
    "cosh": math.cosh, "tanh": math.tanh, "coth": lambda x: 1 / math.tanh(x), "asinh": math.asinh,
    "acosh": math.acosh, "atanh": math.atanh, "acoth": lambda x: math.atanh(1 / x), "abs": abs,
    "factorial": lambda n: float(math.factorial(int(n))), "int": lambda x: float(math.trunc(x)), "nint": _nint,
    "sign": lambda x: (x > 0) - (x < 0), "floor": math.floor, "ceiling": math.ceil, "ceil": math.ceil,
    "round": _nint, "modulo": lambda a, p: a - math.floor(a / p) * p,
}


class FormulaError(ValueError):
    """A formula that cannot be read or worked out, said in a way a person can act on."""


# --------------------------------------------------------------------------- reading and writing

_REF = r"(?:\"[^\"]*\"|[A-Za-z_][\w.$]*)(?:(?:>>>|>>|::)[A-Za-z_][\w.$]*)*(?:\#\d+)?"      # \#: the pattern below is verbose
_TOKEN = re.compile(rf"""\s*(?:
    (?P<num>(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)
  | (?P<ref>{_REF})>(?P<param>[A-Za-z_][\w.]*)
  | (?P<name>[A-Za-z_][\w.$]*)
  | (?P<str>\"[^\"]*\"|'[^']*')
  | (?P<op>[-+*/^(),])
)""", re.X)
_MAX_LENGTH, _MAX_DEPTH = 5000, 60


def parse(text: Any) -> tuple:
    """A formula as a tree: ("num", v), ("name", n), ("str", s), ("ref", component, parameter), ("neg", x),
    ("bin", op, a, b), ("call", f, [args])."""
    if isinstance(text, bool):
        raise FormulaError(f"{text} is not a number")
    if isinstance(text, (int, float)):
        return ("num", float(text)) if text >= 0 else ("neg", ("num", -float(text)))
    src = str(text).strip()
    if len(src) > _MAX_LENGTH:
        raise FormulaError("the formula is too long")
    tokens, pos = [], 0
    while pos < len(src):
        m = _TOKEN.match(src, pos)
        if not m or m.end() == pos:
            raise FormulaError(f"cannot read the formula {src!r} at {src[pos:pos + 12]!r}")
        if m.group("ref") is not None:
            tokens.append(("ref", m.group("ref"), m.group("param")))
        else:
            kind = next(k for k in ("num", "name", "str", "op") if m.group(k) is not None)
            tokens.append((kind, m.group(kind)))
        pos = m.end()
    if not tokens:
        raise FormulaError("the formula is empty")
    p = _Parser(tokens, src)
    tree = p.sum(0)
    if p.i != len(tokens):
        raise FormulaError(f"cannot read the formula {src!r} after {tokens[p.i - 1][1]!r}")
    return tree


class _Parser:
    def __init__(self, tokens: list, src: str):
        self.tokens, self.src, self.i = tokens, src, 0

    def _op(self, ops: str) -> Optional[str]:
        if self.i < len(self.tokens) and self.tokens[self.i][0] == "op" and self.tokens[self.i][1] in ops:
            self.i += 1
            return self.tokens[self.i - 1][1]
        return None

    def sum(self, depth: int) -> tuple:
        if depth > _MAX_DEPTH:
            raise FormulaError("the formula is nested too deeply")
        left = self.product(depth)
        while (op := self._op("+-")):
            left = ("bin", op, left, self.product(depth))
        return left

    def product(self, depth: int) -> tuple:
        left = self.unary(depth)
        while (op := self._op("*/")):
            left = ("bin", op, left, self.unary(depth))
        return left

    def unary(self, depth: int) -> tuple:
        if depth > _MAX_DEPTH:
            raise FormulaError("the formula is nested too deeply")
        op = self._op("+-")
        if op:
            x = self.unary(depth + 1)
            return ("neg", x) if op == "-" else x
        base = self.atom(depth)
        if self._op("^"):
            return ("bin", "^", base, self.unary(depth + 1))
        return base

    def atom(self, depth: int) -> tuple:
        if self.i >= len(self.tokens):
            raise FormulaError(f"the formula {self.src!r} is not finished")
        t = self.tokens[self.i]
        self.i += 1
        if t[0] == "num":
            return ("num", float(t[1]))
        if t[0] == "str":
            return ("str", t[1][1:-1])
        if t[0] == "ref":
            return ("ref", t[1], t[2])
        if t[0] == "name":
            if self._op("("):
                args = []
                if not self._op(")"):
                    args.append(self.sum(depth + 1))
                    while self._op(","):
                        args.append(self.sum(depth + 1))
                    if not self._op(")"):
                        raise FormulaError(f"a bracket is not closed in {self.src!r}")
                return ("call", t[1], args)
            return ("name", t[1])
        if t[1] == "(":
            x = self.sum(depth + 1)
            if not self._op(")"):
                raise FormulaError(f"a bracket is not closed in {self.src!r}")
            return x
        raise FormulaError(f"cannot read the formula {self.src!r} at {t[1]!r}")


_PRECEDENCE = {"+": 1, "-": 1, "*": 2, "/": 2, "^": 4}


def number(v: float) -> str:
    """A number as short as it can be written without changing it."""
    return str(int(v)) if float(v).is_integer() and abs(v) < 1e15 else repr(float(v))


def text(tree: tuple, name: Callable[[str], str] = str, ref: Optional[Callable[[str, str], str]] = None) -> str:
    """The formula back as text, its names and references passed through `name` and `ref`."""
    ref = ref or (lambda c, p: f"{c}>{p}")

    def go(t: tuple, level: int) -> str:
        kind = t[0]
        if kind == "num":
            return number(t[1])
        if kind == "str":
            return f'"{t[1]}"'
        if kind == "name":
            return name(t[1])
        if kind == "ref":
            return ref(t[1], t[2])
        if kind == "call":
            return f"{t[1]}({', '.join(go(a, 0) for a in t[2])})"
        if kind == "neg":
            out, own = "-" + go(t[1], 3), 3
        else:
            op, own = t[1], _PRECEDENCE[t[1]]
            if op == "^":
                out = f"{go(t[2], 5)}^{go(t[3], 3)}"
            else:
                out = f"{go(t[2], own)} {op} {go(t[3], own + 1)}"
        return f"({out})" if own < level else out

    return go(tree, 0)


def names(tree: tuple) -> set:
    """The variables a formula uses."""
    if tree[0] == "name":
        return {tree[1]}
    return set().union(*(names(x) for x in _children(tree)), set())


def references(tree: tuple) -> set:
    """The (component, parameter) pairs a formula uses."""
    if tree[0] == "ref":
        return {(tree[1], tree[2])}
    return set().union(*(references(x) for x in _children(tree)), set())


def _children(tree: tuple) -> list:
    return [tree[1]] if tree[0] == "neg" else list(tree[2:]) if tree[0] == "bin" else tree[2] if tree[0] == "call" else []


def evaluate_tree(tree: tuple, name: Callable[[str], Any], ref: Callable[[str, str], Any]) -> Any:
    kind = tree[0]
    if kind in ("num", "str"):
        return tree[1]
    if kind == "name":
        return name(tree[1])
    if kind == "ref":
        return ref(tree[1], tree[2])
    try:
        if kind == "neg":
            return -evaluate_tree(tree[1], name, ref)
        if kind == "call":
            fn = FUNCTIONS.get(tree[1])
            if fn is None:
                raise FormulaError(f"{tree[1]}() is not a function formulas know")
            out = fn(*[evaluate_tree(a, name, ref) for a in tree[2]])
        else:
            a, b = evaluate_tree(tree[2], name, ref), evaluate_tree(tree[3], name, ref)
            op = tree[1]
            out = a + b if op == "+" else a - b if op == "-" else a * b if op == "*" else a / b if op == "/" \
                else math.pow(a, b)
        out = float(out)
    except FormulaError:
        raise
    except (ArithmeticError, ValueError, TypeError) as e:
        raise FormulaError(f"cannot work out {text(tree)}: {e}") from e
    if not math.isfinite(out):
        raise FormulaError(f"{text(tree)} is not a finite number")
    return out


def component_id(ref: str) -> str:
    """The component a reference names: quotes are for ids that are not plain names."""
    return ref[1:-1] if ref.startswith('"') and ref.endswith('"') else ref


def quote(ident: str) -> str:
    """A component id as a formula writes it."""
    return ident if re.fullmatch(r"[A-Za-z_][\w.$]*(?:#\d+)?", ident) else f'"{ident}"'


# --------------------------------------------------------------------------- a model's formulas worked out

@dataclass
class Change:
    dataset: Optional[str]
    component: str                       # a component, or a placement id when it is on the path twice
    parameter: str
    before: Any
    after: float

    def to_dict(self) -> dict:
        return {"dataset": self.dataset, "component": self.component, "parameter": self.parameter,
                "before": self.before, "after": self.after}


@dataclass
class Evaluation:
    variables: dict[str, Any] = field(default_factory=dict)
    changes: list[Change] = field(default_factory=list)
    problems: list[str] = field(default_factory=list)


class _Model:
    """A document's values with its variables and controllers at given settings."""

    def __init__(self, doc: Document, settings: Optional[dict[str, float]] = None):
        self.doc, self.settings = doc, dict(settings or {})
        self.variables = {v.id: v for v in doc.variables}
        self.controllers = {c.id: c for c in doc.controllers}
        self.knobs = {(c.id, v.id): v for c in doc.controllers for v in c.variables}
        self.components = {c.id: c for c in doc.components}
        self.definitions = {d.id: d for d in doc.definitions}
        self.datasets = {d.id: d for d in doc.datasets}
        self.placed: dict[str, dict[str, str]] = {}          # dataset → value key → component
        from app.beam_model_core.network import Network
        net = Network.of(doc)
        for d in doc.datasets:
            row = net.by_path.get(d.path, []) if d.path else []
            self.placed[d.id] = {n.placement_id: n.component for n in row}
        self.controls: dict[tuple, list] = {}                # (component, parameter) → [(controller, control)]
        self.knob_controls: dict[tuple, list] = {}
        for c in doc.controllers:
            for x in c.controls:
                if x.controller:
                    self.knob_controls.setdefault((x.controller, x.parameter), []).append((c, x))
                else:
                    self.controls.setdefault((x.component, x.parameter), []).append((c, x))
        self._cache: dict[tuple, Any] = {}
        self._busy: list[tuple] = []

    def _once(self, key: tuple, work: Callable[[], Any]) -> Any:
        if key in self._cache:
            return self._cache[key]
        if key in self._busy:
            loop = " → ".join(str(k[-1]) for k in [*self._busy[self._busy.index(key):], key])
            raise FormulaError(f"a formula depends on itself: {loop}")
        self._busy.append(key)
        try:
            out = self._cache[key] = work()
            return out
        finally:
            self._busy.pop()

    def variable(self, name: str, initial: bool = False) -> Any:
        if not initial and name in self.settings:
            return self.settings[name]
        v = self.variables.get(name)
        if v is None:
            if name in CONSTANTS:
                return CONSTANTS[name]
            raise FormulaError(f"{name} is not a variable of this model")
        if v.expression is None:
            if v.value is None:
                raise FormulaError(f"the variable {name} has neither a value nor a formula")
            return v.value
        return self._once(("variable", initial, name), lambda: evaluate_tree(
            parse(v.expression), lambda n: self.variable(n, initial), self._no_component))

    @staticmethod
    def _no_component(c: str, p: str) -> float:
        raise FormulaError(f"{c}>{p}: a variable cannot depend on a component's value")

    def knob(self, controller: str, name: str, initial: bool = False) -> float:
        key = f"{controller}>{name}"
        if not initial and key in self.settings:
            return self.settings[key]
        v = self.knobs.get((controller, name))
        if v is None:
            raise FormulaError(f"the controller {controller} has no variable {name}")

        def own() -> float:
            if v.expression is None:
                return float(v.value or 0.0)
            return evaluate_tree(parse(v.expression), self._in(controller, initial), self._no_component)

        def work() -> float:
            driven = self.knob_controls.get((controller, name)) or []
            absolute = [d for d in driven if d[0].type == "absolute"]
            out = sum(self._control(c, x, None, None, initial) for c, x in absolute) if absolute else own()
            if not initial:
                out += sum(self._control(c, x, None, None, False) - self._control(c, x, None, None, True)
                           for c, x in driven if c.type == "relative")
            return out

        return self._once(("knob", initial, key), work)

    def _in(self, controller: str, initial: bool) -> Callable[[str], Any]:
        """Names as one controller sees them: its own variables first, then the model's."""
        return lambda n: self.knob(controller, n, initial) if (controller, n) in self.knobs \
            else self.variable(n, initial)

    def _control(self, controller, control, dataset, key, initial: bool) -> float:
        return float(evaluate_tree(parse(control.expression), self._in(controller.id, initial),
                                   lambda c, p: self._ref(dataset, key, c, p)))

    def _ref(self, dataset: Optional[str], own: Optional[str], ref: str, parameter: str) -> float:
        ident = component_id(ref)
        if ident == "SELF":
            if own is None:
                raise FormulaError("SELF is used where there is no component")
            return self.value(dataset, own, parameter)
        if ident not in self.components and ident not in self.placed.get(dataset or "", {}):
            raise FormulaError(f"{ident} is not a component of this model")
        return self.value(dataset, ident, parameter)

    def _row(self, dataset: Optional[str], key: str):
        d = self.datasets.get(dataset) if dataset else None
        return d.values.get(key) if d else None

    def _place(self, dataset: Optional[str], key: str) -> tuple[Optional[str], str]:
        """The dataset row a component's value is in: the asked dataset's, else the first that has one."""
        if self._row(dataset, key) is not None:
            return dataset, key
        for d in self.doc.datasets:
            if key in d.values:
                return d.id, key
        return None, key

    def value(self, dataset: Optional[str], key: str, parameter: str) -> float:
        dataset, key = self._place(dataset, key)
        return self._once(("value", dataset, key, f"{key}>{parameter}"), lambda: self._value(dataset, key, parameter))

    def _value(self, dataset: Optional[str], key: str, parameter: str) -> float:
        comp = self.placed.get(dataset or "", {}).get(key, key)
        driven = [(c, x) for k in {key, comp} for c, x in self.controls.get((k, parameter), [])
                  if x.dataset in (None, dataset)]
        absolute = [d for d in driven if d[0].type == "absolute"]
        if absolute:
            return sum(self._control(c, x, dataset, key, False) for c, x in absolute)
        formula, stored = self.stated(dataset, key, parameter)
        if formula is not None:
            out = evaluate_tree(parse(formula), self.variable, lambda c, p: self._ref(dataset, key, c, p))
        elif isinstance(stored, (int, float)) and not isinstance(stored, bool):
            out = float(stored)
        elif driven:
            out = 0.0
        else:
            raise FormulaError(f"{key} has no number for {parameter}")
        return out + sum(self._control(c, x, dataset, key, False) - self._control(c, x, dataset, key, True)
                         for c, x in driven)

    def moved(self, dataset: Optional[str], key: str, parameter: str) -> float:
        """What relative controllers add to a value at these settings; nothing where an absolute one sets it."""
        comp = self.placed.get(dataset or "", {}).get(key, key)
        driven = [(c, x) for k in {key, comp} for c, x in self.controls.get((k, parameter), [])
                  if x.dataset in (None, dataset)]
        if any(c.type == "absolute" for c, _x in driven):
            return 0.0
        try:
            return sum(self._control(c, x, dataset, key, False) - self._control(c, x, dataset, key, True)
                       for c, x in driven)
        except FormulaError:
            return 0.0

    def stated(self, dataset: Optional[str], key: str, parameter: str) -> tuple[Optional[str], Any]:
        """The formula and the number the document gives: the dataset's, else the component's, else its
        definition's."""
        row = self._row(dataset, key)
        if row is not None and (parameter in row.expressions or parameter in row.physics):
            return row.expressions.get(parameter), row.physics.get(parameter)
        comp = self.components.get(self.placed.get(dataset or "", {}).get(key, key))
        for owner in (comp, self.definitions.get(comp.definition) if comp and comp.definition else None):
            if owner is not None and (parameter in owner.expressions or parameter in owner.parameters):
                return owner.expressions.get(parameter), owner.parameters.get(parameter)
        if comp is not None and parameter == "length" and comp.geometry and comp.geometry.length is not None:
            return None, comp.geometry.length
        return None, None

    def places(self) -> list[tuple[Optional[str], str, str]]:
        """Every (dataset, key, parameter) that a formula or a controller decides."""
        out: dict[tuple, None] = {}
        for d in self.doc.datasets:
            for key, v in d.values.items():
                for p in v.expressions:
                    out[(d.id, key, p)] = None
                comp = self.placed[d.id].get(key, key)
                for (c, p), driven in self.controls.items():
                    if c in (key, comp) and any(x.dataset in (None, d.id) for _c, x in driven):
                        out[(d.id, key, p)] = None
        for c in self.doc.components:
            for p in c.expressions:
                out[(None, c.id, p)] = None
        return list(out)


def evaluate(doc: Document, settings: Optional[dict[str, float]] = None) -> Evaluation:
    """What the model's formulas and controllers give, with variables set as in `settings` (a variable by its
    name, a controller's as `CONTROLLER>variable`): every value that is not what the document holds."""
    m, out = _Model(doc, settings), Evaluation()

    def attempt(what: str, work: Callable[[], Any]) -> Any:
        try:
            return work()
        except FormulaError as e:
            problem = f"{what}: {e}"
            if problem not in out.problems:
                out.problems.append(problem)
            return None

    for name in m.settings:
        if name not in m.variables and tuple(name.split(">", 1)) not in m.knobs:
            out.problems.append(f"{name} is not a variable of this model")
    for name in m.variables:
        out.variables[name] = attempt(f"variable {name}", lambda: m.variable(name))
    for c, v in m.knobs:
        out.variables[f"{c}>{v}"] = attempt(f"controller {c}", lambda: m.knob(c, v))
    for dataset, key, parameter in m.places():
        after = attempt(f"{key} {parameter}", lambda: m.value(dataset, key, parameter)) if dataset is not None else \
            attempt(f"{key} {parameter}", lambda: m._value(None, key, parameter))
        if after is None:
            continue
        before = m.stated(dataset, key, parameter)[1]
        if not same(before, after):
            out.changes.append(Change(dataset, key, parameter, before, after))
    return out


def same(a: Any, b: Any) -> bool:
    return isinstance(a, (int, float)) and isinstance(b, (int, float)) and math.isclose(a, b, rel_tol=1e-9, abs_tol=1e-12)


def apply(doc: Document, settings: Optional[dict[str, float]] = None) -> tuple[Document, Evaluation]:
    """The document with its variables set and every value a formula or a controller decides worked out."""
    ev = evaluate(doc, settings)
    out = doc.model_copy(deep=True)
    for v in out.variables:
        if v.id in (settings or {}):
            v.value, v.expression = settings[v.id], None
        elif ev.variables.get(v.id) is not None:
            v.value = ev.variables[v.id]
    for c in out.controllers:
        for v in c.variables:
            key = f"{c.id}>{v.id}"
            if key in (settings or {}):
                v.value, v.expression = settings[key], None
            elif ev.variables.get(key) is not None:
                v.value = ev.variables[key]
    data, comps = {d.id: d for d in out.datasets}, {c.id: c for c in out.components}
    for ch in ev.changes:
        target = data[ch.dataset].values[ch.component].physics if ch.dataset else comps[ch.component].parameters
        target[ch.parameter] = ch.after
    # A relative controller moved a value that has a formula of its own: the move becomes part of the formula, or
    # the next evaluation, where the controller has not changed, would take it back.
    m = _Model(doc, settings)
    for dataset, key, parameter in m.places():
        formula, _stored = m.stated(dataset, key, parameter)
        moved = m.moved(dataset, key, parameter) if formula is not None else 0.0
        if not moved or same(moved, 0.0):
            continue
        row = data[dataset].values[key] if dataset else comps[key]
        tree = parse(formula)
        row.expressions[parameter] = text(("bin", "+" if moved > 0 else "-", tree, ("num", abs(moved))))
    return out, ev


def check(doc: Document) -> tuple[list[str], list[str]]:
    """Errors (a formula nobody can work out) and warnings (one that disagrees with the number beside it)."""
    if not (doc.variables or doc.controllers or any(c.expressions for c in doc.components)
            or any(v.expressions for d in doc.datasets for v in d.values.values())):
        return [], []
    ev = evaluate(doc)
    warnings = [f"{c.component}: its formula gives {c.parameter} = {c.after:.9g}, the model says {c.before:.9g}"
                for c in ev.changes if isinstance(c.before, (int, float))]
    warnings += [f"variable {v.id}: its formula gives {ev.variables[v.id]:.9g}, the model says {v.value:.9g}"
                 for v in doc.variables if v.expression and isinstance(v.value, (int, float))
                 and isinstance(ev.variables.get(v.id), (int, float)) and not same(v.value, ev.variables[v.id])]
    if len(warnings) > 20:
        warnings = [*warnings[:20], f"and {len(warnings) - 20} more values that differ from their formulas"]
    return ev.problems, warnings
