"""PALS, the Particle Accelerator Lattice Standard (.pals.yaml; https://pals-project.readthedocs.io).

Read as PALS says a file is to be expanded: the `facility` list in order (constants, variables, elements with
what they inherit, `set` commands), then beam lines into branches (repetition, reversal, placement,
superposition, multipass, forks), then `post_expansion`. Each branch becomes a path. What is one physical
element in PALS (a multipass line gone through twice) is one component; two uses of one name are two.

What stays live stays live: a value written `expr(...)` keeps its formula, a controller stays a controller.
What the canonical model has no place for is named in the report and kept in the native data. A file split
with `include` or `load` is refused: this reads one file.

A file ARGUS wrote carries the ARGUS model itself in an extension block. Reading it back gives that model,
with what was changed in the PALS part since then applied to it.
"""
from __future__ import annotations

import math
import re
from collections import Counter
from dataclasses import dataclass, field
from pathlib import PurePath
from typing import Any, Optional

from app.beam_converters import ConversionError, Converter, Options, register
from app.beam_converters import _pals_elements as E
from app.beam_converters import _pals_text as T
from app.beam_converters._pals_elements import Val
from app.beam_converters.common import OBSERVES, Placed, closure, hint, survey, total_bend
from app.beam_model_core import formulas as F
from app.beam_model_core import vocabulary as V
from app.beam_model_core.schema import Document
from app.beam_model_core.survey import FLOOR

EXTENSION = "argus_model"
MAX_ELEMENTS = 200_000
_ITEM = {"kind", "inherit", "repeat", "direction", "placement", "elements", "line"}
# Parameters whose unquoted value is one of PALS's own words, or a name, and not an expression.
_WORDS = {"cavity_type", "zero_phase", "shape", "location", "ref_geometry", "multipole_geometry", "material",
          "ref_coords", "species_ref", "species_out", "to_line", "destination_element", "new_branch", "forked_to",
          "origin_ele", "origin_ele_ref_point", "elements"}
_NUMERIC = ("MagneticMultipoleP", "ElectricMultipoleP", "BendP", "RFP", "SolenoidP", "BodyShiftP", "ApertureP",
            "ReferenceP", "TwissP", "FloorP")
_OURS = {v: k for k, v in {"antiproton": "anti-proton", "antimuon": "anti-muon"}.items()}


@dataclass
class Elem:
    """An element: its definition, its use in a line, or its place in a branch."""
    name: str
    kind: Optional[str] = None
    params: dict = field(default_factory=dict)
    members: list = field(default_factory=list)
    lines: tuple = ()
    start: float = 0.0
    length: float = 0.0
    reversed: bool = False
    physical: Any = None                     # what it shares with its other passes
    defined: Optional[str] = None            # the definition it uses
    inside: Any = None

    @property
    def labels(self) -> dict:
        return {k: str(v.value) for k in ("alias", "ID", "label") if (v := self.params.get(f"MetaP.{k}")) and v.value}


@dataclass
class Item:
    elem: Elem
    defines: bool = False
    repeat: int = 1
    direction: int = 1
    placement: Optional[dict] = None


@dataclass
class Line:
    name: str
    items: list
    periodic: Optional[bool] = None
    multipass: bool = False
    zero_point: Optional[str] = None
    length: Optional[Val] = None


@dataclass
class Knob:
    name: str
    type: str
    variables: dict
    controls: list
    description: Optional[str] = None


class _File:
    def __init__(self, root: dict, filename: str):
        self.root, self.filename = root, filename
        self.defs: dict[str, Elem] = {}
        self.groups: dict[str, dict] = {}
        self.lines: dict[str, Line] = {}
        self.lattices: dict[str, list] = {}
        self.use: Optional[str] = None
        self.vars: dict[str, dict] = {}                  # name → {"val": Val, "constant": bool}
        self.controllers: dict[str, Knob] = {}
        self.superimpose: list = []
        self.skipped: list[str] = []
        self.notes: Counter = Counter()
        self.branches: dict[str, list[Elem]] = {}
        self.periodic: dict[str, Optional[bool]] = {}
        self.match = T.Matcher()
        self.expanded = False
        self.count = 0
        self._busy: list = []
        labels = root.get("extension_labels") or {}
        self.ext = {k: tuple(labels.get(k) or ()) for k in ("names", "prefixes", "suffixes")}

    # ------------------------------------------------------------------ values
    def value(self, raw: Any, path: str, owner: Optional[Elem], what: str) -> Val:
        if raw is None or isinstance(raw, (bool, int, float)):
            return Val(raw)
        if isinstance(raw, T.Quoted) or not isinstance(raw, str):
            return Val(_plain(raw))
        key = path.split(".")[-1]
        if key in _WORDS:
            return Val(str(self.vars[raw]["val"].value) if raw in self.vars else str(raw))
        try:
            text, deferred = T.expression_text(raw)
            tree = self.parse(text, deferred)
            if deferred:
                return Val(None, tree, raw)
            return Val(self.work_out(tree, owner), None, raw)
        except F.FormulaError as e:
            if owner is not None and path.split(".")[0] not in _NUMERIC and path != "length":
                return Val(str(raw))
            raise ConversionError(f"{what}: {e}") from e

    def parse(self, text: Any, deferred: bool = False) -> tuple:
        """An expression as a formula. A random error has no place in a design: random numbers are their mean."""
        tree = F.parse(text)

        def mean(t: tuple) -> tuple:
            if t[0] == "call" and t[1] in ("random", "random_gauss"):
                if deferred:
                    raise F.FormulaError("a live expression may not use random numbers")
                self.notes["random numbers are taken at their mean: a design has no random errors"] += 1
                return ("num", 0.5 if t[1] == "random" else 0.0)
            if t[0] == "call":
                return ("call", t[1], [mean(x) for x in t[2]])
            return tuple(mean(x) if isinstance(x, tuple) else x for x in t)

        return T.fold(mean(tree))

    def work_out(self, tree: tuple, owner: Optional[Elem] = None, extra: Optional[dict] = None) -> Any:
        def name(n: str):
            if extra and n in extra:
                return extra[n]
            if n in self.vars:
                return self._variable(n)
            if n in T.CONSTANTS:
                return T.CONSTANTS[n]
            raise F.FormulaError(f"{n} is not defined before it is used")

        def settle(t: tuple) -> tuple:
            if t[0] == "call" and t[1] in ("mass_of", "charge_of", "anomalous_moment_of"):
                what = F.evaluate_tree(t[2][0], name, self._ref(owner)) if t[2] else ""
                return ("num", T.particle_call(t[1], what))
            if t[0] == "call":
                return ("call", t[1], [settle(x) for x in t[2]])
            return tuple(settle(x) if isinstance(x, tuple) else x for x in t)

        return F.evaluate_tree(settle(tree), name, self._ref(owner))

    def _once(self, key: tuple, work):
        if key in self._busy:
            raise F.FormulaError(f"{key[-1]} depends on itself")
        self._busy.append(key)
        try:
            return work()
        finally:
            self._busy.pop()

    def _variable(self, n: str) -> Any:
        v = self.vars[n]["val"]
        return v.value if v.tree is None else self._once(("variable", n), lambda: self.work_out(v.tree))

    def _ref(self, owner: Optional[Elem]):
        def ref(name: str, path: str):
            if name == "SELF":
                if owner is None:
                    raise F.FormulaError("SELF is used where there is no element")
                return self.parameter(owner, path)
            hits = self.elements(name)
            if len(hits) != 1:
                raise F.FormulaError(f"{name}>{path} names {len(hits) or 'no'} element{'s' if hits else ''}")
            return self.parameter(hits[0], path)
        return ref

    def rows(self) -> list[tuple]:
        if self.expanded:
            return [(n, row) for n, row in self.branches.items()]
        return [("", list(self.defs.values()))]

    def elements(self, text: str) -> list[Elem]:
        """What a name matches now: definitions before the branches are expanded (uses in a line when the name
        says which line), elements of the branches after."""
        if not self.expanded and ">>" in text:
            return self.match.find(text, [(n, self._uses(n)) for n in self.lines])
        return self.match.find(text, self.rows())

    def _uses(self, line: str, above: tuple = ()) -> list[Elem]:
        if line in above:
            return []
        out = []
        for i in self.lines[line].items:
            out += self._uses(i.elem.name, (*above, line)) if i.elem.name in self.lines else [i.elem]
        for e in out:
            e.kind = e.kind or (self.defs[e.name].kind if e.name in self.defs else None)
        return out

    def number(self, v: Optional[Val], owner: Optional[Elem]) -> Any:
        return None if v is None else v.value if v.tree is None else self.work_out(v.tree, owner)

    def parameter(self, e: Elem, path: str) -> Any:
        """A parameter's value, from the one that says the same thing when it is not the one given."""
        if path in e.params:
            return self._once((id(e), f"{e.name}>{path}"), lambda: self.number(e.params[path], e))
        m = re.fullmatch(r"(\w+\.[KBE][ns]\d+)(L?)", path)
        if m:
            other = m.group(1) + ("" if m.group(2) else "L")
            if other in e.params:
                x, length = self.parameter(e, other), self.parameter(e, "length")
                if m.group(2):
                    return x * length
                if length:
                    return x / length
            elif not any(x in e.params for x in E.one_of(path)):
                return 0.0
            raise F.FormulaError(f"{e.name}>{path} is not known where it is used")
        if e.kind == "Bend" and path in ("BendP.angle_ref", "length"):
            return E.read_element("Bend", self.settled(e)).physics["angle" if path != "length" else "length"]
        if path == "length" or path.split(".")[0] in _NUMERIC:
            return 0.0
        raise F.FormulaError(f"{e.name} has no {path}")

    def settled(self, e: Elem) -> dict:
        """The element's parameters with every live formula worked out beside it."""
        return {k: v if v.tree is None else Val(self.parameter(e, k), v.tree, v.text) for k, v in e.params.items()}

    # ------------------------------------------------------------------ the facility list
    def walk(self, entries: Any) -> None:
        for entry in entries or []:
            if isinstance(entry, str):
                self.skipped.append(entry[:60])
                continue
            if not isinstance(entry, dict):
                raise ConversionError(f"{self.filename}: each entry of the facility list is a name with its content")
            for name, body in entry.items():
                self.entry(str(name), body)

    def is_extension(self, name: str, body: Any) -> bool:
        return (isinstance(body, dict) and "extension" in body) or name in self.ext["names"] or any(
            name.startswith(x) for x in self.ext["prefixes"]) or any(name.endswith(x) for x in self.ext["suffixes"])

    def entry(self, name: str, body: Any) -> None:
        if name in ("constants", "variables"):
            for row in body or []:
                for n, raw in (row.items() if isinstance(row, dict) else [(str(row), None)]):
                    self.define(str(n), raw, name == "constants")
        elif name == "set":
            self.set(body.get("parameter"), body.get("value"))
        elif name == "sets":
            for row in body or []:
                for target, raw in row.items():
                    self.set(target, raw)
        elif name == "use":
            self.use = str(body)
        elif name == "superimpose":
            self.superimpose.append(body)
            if self.expanded:
                self.place_over(body)
        elif name == "random_seed":
            pass
        elif not isinstance(body, dict) or self.is_extension(name, body):
            self.notes[f"extension data is left out: {name}"] += 1
        else:
            kind = str(body.get("kind") or "")
            if kind in ("Constant", "Variable"):
                self.define(name, body.get("value"), kind == "Constant")
            elif kind == "BeamLine":
                self.lines[name] = self.line(name, body)
            elif kind == "Lattice":
                self.lattices[name] = body.get("branches") or []
                for row in self.lattices[name]:
                    for n, b in row.items() if isinstance(row, dict) else ():
                        if isinstance(b, dict) and b.get("line") is not None:      # a line written in its place
                            self.lines[str(n)] = self.line(str(n), b)
            elif kind == "Controller":
                self.controller(name, body)
            elif kind.endswith("P"):
                self.groups[name] = self.group(body, None, name)
            elif kind == "Girder":
                self.root.setdefault("girders", {})
                self.root["girders"] = {**(self.root["girders"] or {}), name: body}
            else:
                e = self.element(name, body)
                if not e.kind:
                    raise ConversionError(f"{name} has no kind")
                self.defs[name] = e

    def define(self, name: str, raw: Any, constant: bool) -> None:
        if name in self.vars:
            if self.vars[name]["raw"] != raw:
                raise ConversionError(f"{name} is defined twice with different values")
            return
        self.vars[name] = {"val": self.value(raw if raw is not None else 0, "", None, name), "constant": constant,
                           "raw": raw}

    def group(self, body: dict, owner: Optional[Elem], what: str) -> dict:
        out: dict[str, Val] = {}
        source = body.get("inherit")
        if source is not None:
            other, group = T.split_parameter(str(source))
            if group is None and other in self.groups:
                out = dict(self.groups[other])
            else:
                hits = self.elements(other)
                if len(hits) != 1:
                    raise ConversionError(f"{what} inherits from {source}, which is not one element or group")
                out = {k.split(".", 1)[1]: v for k, v in hits[0].params.items() if k.startswith(f"{group}.")}
        own = {str(k): self.value(v, f"{what.split(' ')[-1]}.{k}", owner, f"{what}.{k}") for k, v in body.items()
               if k not in ("inherit", "kind")}
        return {**out, **own}

    def element(self, name: str, body: Optional[dict]) -> Elem:
        body = body or {}
        if not isinstance(body, dict):
            raise ConversionError(f"{name}: an element's content is a set of parameters")
        e = Elem(name, str(body["kind"]) if body.get("kind") else None)
        if body.get("inherit") is not None:
            hits = self.elements(str(body["inherit"]))
            if len(hits) != 1:
                raise ConversionError(f"{name} inherits from {body['inherit']}, which is not one element")
            e.kind, e.params, e.members = e.kind or hits[0].kind, dict(hits[0].params), list(hits[0].members)
        # `SELF>length` may be used by any other parameter, so the length comes first.
        for k, raw in sorted(body.items(), key=lambda kv: kv[0] != "length"):
            if k in _ITEM:
                continue
            if self.is_extension(k, raw):
                self.notes["elements carry extension data, which is left out"] += 1
            elif isinstance(raw, dict) and k.endswith("P"):
                own = {f"{k}.{x}": v for x, v in self.group(raw, e, f"{name} {k}").items()}
                e.params = E.merge(e.params, own)
            else:
                e.params = E.merge(e.params, {k: self.value(raw, k, e, f"{name}: {k}")})
        if isinstance(body.get("elements"), dict) and e.kind == "UnionEle":
            e.members = [self.element(str(n), b) if b else self._defined(str(n)) for n, b in body["elements"].items()]
        elif isinstance(body.get("elements"), list) and e.kind == "UnionEle":
            e.members = [self.element(str(n), b) if b else self._defined(str(n)) for row in body["elements"]
                         for n, b in (row.items() if isinstance(row, dict) else [(row, None)])]
        return e

    def _defined(self, name: str) -> Elem:
        if name not in self.defs:
            raise ConversionError(f"{name} is used and not defined")
        return self.defs[name]

    def line(self, name: str, body: dict) -> Line:
        items = []
        for raw in body.get("line") or []:
            rows = list(raw.items()) if isinstance(raw, dict) else [(raw, None)]
            for n, b in rows:
                b = b if isinstance(b, dict) else {}
                e = self.element(str(n), b)
                item = Item(e, bool(e.kind))
                for key in ("repeat", "direction"):
                    v = self.value(b.get(key, 1), key, None, f"{name}: {key}").value
                    if not isinstance(v, (int, float)) or int(v) != v or (key == "direction" and v not in (1, -1)):
                        raise ConversionError(f"{name}: the {key} of {n} is {v}")
                    setattr(item, key, int(v))
                if isinstance(b.get("placement"), dict):
                    item.placement = dict(b["placement"])
                    item.placement["offset"] = self.value(b["placement"].get("offset") or 0, "length", e,
                                                          f"{name}: the offset of {n}")
                if item.defines:
                    self.defs[e.name] = e
                items.append(item)
        length = body.get("length")
        return Line(name, items, body.get("periodic"), bool(body.get("multipass")),
                    str(body["zero_point"]) if body.get("zero_point") else None,
                    self.value(length, "length", None, f"{name}: length") if length is not None else None)

    def controller(self, name: str, body: dict) -> None:
        kind = str(body.get("control_type") or "ABSOLUTE").lower()
        if kind not in ("absolute", "relative"):
            raise ConversionError(f"{name}: the control type is ABSOLUTE or RELATIVE, not {kind.upper()}")
        raw = {str(n): v for row in body.get("variables") or [] for n, v in (
            row.items() if isinstance(row, dict) else [(row, None)])}
        done: dict[str, float] = {}

        def initial(n: str, above: tuple = ()) -> float:
            if n in done:
                return done[n]
            if n in above:
                raise F.FormulaError(f"{n} depends on itself")
            if raw[n] is None or isinstance(raw[n], (int, float)):
                done[n] = float(raw[n] or 0)
            else:
                tree = self.parse(T.expression_text(raw[n])[0])
                done[n] = float(self.work_out(tree, None, {x: initial(x, (*above, n)) for x in F.names(tree) if x in raw}))
            return done[n]

        try:
            for n in raw:
                initial(n)
            controls = [(str(c["parameter"]), self.parse(T.expression_text(str(c["expression"]))[0], True))
                        for c in body.get("controls") or []]
        except (F.FormulaError, KeyError) as e:
            raise ConversionError(f"the controller {name}: {e}") from e
        meta = body.get("MetaP") or {}
        self.controllers[name] = Knob(name, kind, done, controls, _plain(meta.get("description")) or None)

    def set(self, target: Any, raw: Any) -> None:
        who, path = T.split_parameter(str(target))
        text = f"set {target}"
        if path is None:
            raise ConversionError(f"{text}: it does not say which parameter")
        if who in self.controllers and path in self.controllers[who].variables:
            v = self.controllers[who].variables
            tree = self.parse(raw if isinstance(raw, (int, float)) else str(raw))
            v[path] = float(self.work_out(tree, None, {"PARAMETER": v[path]}))
            return
        for e in self.elements(who):
            try:
                if isinstance(raw, str) and not isinstance(raw, T.Quoted) and path.split(".")[-1] not in _WORDS:
                    source, deferred = T.expression_text(raw)
                    tree = self.parse(source, deferred)
                    if "PARAMETER" in F.names(tree):
                        now = self.parameter(e, path)
                        val = Val(self.work_out(tree, e, {"PARAMETER": now}), None, raw)
                    else:
                        val = Val(None, tree, raw) if deferred else Val(self.work_out(tree, e), None, raw)
                else:
                    val = self.value(raw, path, e, text)
            except F.FormulaError as err:
                raise ConversionError(f"{text}: {err}") from err
            e.params = E.merge(e.params, {path: val})
            if self.expanded and path in ("length", "BendP.L_chord", "BendP.L_rectangle"):
                self.notes["a length is set after the lines are laid out: positions are as before it"] += 1

    # ------------------------------------------------------------------ lines into branches
    def lay(self, name: str, above: tuple = ()) -> tuple[list[Elem], float, float]:
        """A line's elements with where each starts in it, its length, and where its zero point is."""
        if name in above:
            raise ConversionError(f"the line {name} contains itself")
        line = self.lines[name]
        out: list[Elem] = []
        spans: list[tuple] = []                       # (name, start, end, zero point) of each item placed so far
        for item in line.items:
            for _copy in range(abs(item.repeat)):
                body, length, zero = self._item(item, (*above, name))
                if item.repeat < 0:
                    body = [_moved(e, length - e.start - e.length) for e in reversed(body)]
                    zero = length - zero
                start = spans[-1][2] if spans else 0.0
                if item.placement and _copy == 0:
                    start = self._start(item, spans, length, zero, name)
                spans.append((item.elem.name, start, start + length, start + zero))
                for e in body:
                    e.start += start
                out += body
        length = spans[-1][2] if spans else 0.0
        if line.length is not None:
            length = float(self.number(line.length, None))
        zero = next((s for n, s, _e, _z in spans if n == line.zero_point), 0.0)
        if line.multipass:
            for i, e in enumerate(out):
                if e.physical is None:
                    e.physical = (name, i)
        for e in out:
            e.lines = (*e.lines, name)
        return out, length, zero

    def _item(self, item: Item, above: tuple) -> tuple[list[Elem], float, float]:
        n = item.elem.name
        if n in self.lines and not item.defines:
            body, length, zero = self.lay(n, above)
            if item.direction < 0:
                body = [_moved(e, length - e.start - e.length, turn=True) for e in reversed(body)]
                zero = length - zero
            return body, length, zero
        base = item.elem if item.defines else self._defined(n)
        e = Elem(n, base.kind, base.params if item.defines else E.merge(base.params, item.elem.params),
                 list(base.members), defined=n, reversed=item.direction < 0)
        self.count += 1
        if self.count > MAX_ELEMENTS:
            raise ConversionError(f"the lattice expands to more than {MAX_ELEMENTS} elements")
        try:
            e.length = float(self.parameter(e, "length") or 0.0)
        except F.FormulaError as err:
            raise ConversionError(f"{n}: length: {err}") from err
        out = [e]
        for m in e.members:                                      # centred on the element that holds them
            x = Elem(m.name, m.kind, m.params, defined=m.name, reversed=e.reversed, inside=e)
            x.length = float(self.parameter(x, "length") or 0.0)
            x.start = (e.length - x.length) / 2 + float(self.parameter(x, "BodyShiftP.z_offset") or 0.0)
            out.append(x)
        return out, e.length, 0.0

    def _start(self, item: Item, spans: list, length: float, zero: float, line: str) -> float:
        p = item.placement or {}
        base = p.get("base_item")
        if base is None:
            span = spans[-1] if spans else ("", 0.0, 0.0, 0.0)
        else:
            who, _, nth = str(base).partition("#")
            hits = [s for s in spans if self.match.name(who.split(">>")[-1], s[0])]
            if not hits or (nth and int(nth) > len(hits)):
                raise ConversionError(f"{line}: {item.elem.name} is placed from {base}, which is not before it in the line")
            span = hits[int(nth) - 1 if nth else -1]
        return _point(p.get("from_point"), "EXIT_END", span[1], span[2], span[3]) + float(
            self.number(p["offset"], item.elem)) - _point(p.get("to_point"), "ENTRANCE_END", 0.0, length, zero)

    def place_over(self, body: dict) -> None:
        """A superposition: an element put over every one its base names, without lengthening the line."""
        p = body.get("placement") or {}
        name = str(body.get("place"))
        base = self._defined(name)
        offset = self.value(p.get("offset") or 0, "length", None, f"superimpose {name}")
        for branch, row in self.branches.items():
            for at in self.match.find(str(p.get("base_item") or ""), [(branch, row)]) if p.get("base_item") else []:
                e = Elem(name, base.kind, dict(base.params), list(base.members), at.lines, defined=name)
                e.length = float(self.parameter(e, "length") or 0.0)
                e.start = _point(p.get("from_point"), "EXIT_END", at.start, at.start + at.length, at.start) + float(
                    self.number(offset, None)) - _point(p.get("to_point"), "ENTRANCE_END", 0.0, e.length, 0.0)
                i = next((i for i, x in enumerate(row) if x.start > e.start + 1e-12), len(row))
                row.insert(max(i, row.index(at) + 1) if abs(e.start - at.start) < 1e-12 else i, e)

    def branch(self, name: str, line: str, periodic: Optional[bool]) -> None:
        if line not in self.lines:
            raise ConversionError(f"the branch {name} uses the line {line}, which is not defined")
        row, _length, _zero = self.lay(line)
        self.branches[name] = row
        self.lengths[name] = _length
        self.periodic[name] = periodic if periodic is not None else self.lines[line].periodic

    def expand(self, choice: Optional[str]) -> None:
        self.lengths: dict[str, float] = {}
        roots: list[tuple] = []
        lattice = choice if choice in self.lattices else self.use if self.use in self.lattices else \
            next(reversed(self.lattices), None)
        if choice and choice in self.lines and choice not in self.lattices:
            roots = [(choice, choice, None)]
        elif lattice:
            for b in self.lattices[lattice]:
                for n, body in (b.items() if isinstance(b, dict) else [(b, None)]):
                    body = body or {}
                    roots.append((str(n), str(body.get("inherit") or n), body.get("periodic")))
            if choice and choice != lattice:
                roots = [r for r in roots if r[0] == choice]
        else:
            inner = {i.elem.name for line in self.lines.values() for i in line.items}
            roots = [(n, n, None) for n in self.lines if n not in inner] or [(n, n, None) for n in self.lines]
        if not roots:
            raise ConversionError(f"{self.filename}: no beam line {choice or ''} to read" if self.lines else
                                  f"{self.filename}: it defines no beam line")
        for r in roots:
            self.branch(*r)
        self.forks: list[tuple] = []
        for n in list(self.branches):
            self._forks(n)
        self.expanded = True
        for body in self.superimpose:
            self.place_over(body)

    def _forks(self, branch: str) -> None:
        for e in [x for x in self.branches[branch] if x.kind == "Fork"]:
            line = str(_get(e, "ForkP.to_line") or "")
            new = e.params["ForkP.new_branch"].value if "ForkP.new_branch" in e.params else "SELF"
            if not line:
                raise ConversionError(f"the fork {e.name} does not say where it leads")
            to = line if new in (None, "SELF") else str(new)
            if to not in self.branches:
                if new is None and line not in self.lines:
                    raise ConversionError(f"the fork {e.name} leads to {line}, which is not a branch")
                self.branch(to, line, None)
                self.forks.append((branch, e, to, True))
                self._forks(to)
            else:
                self.forks.append((branch, e, to, False))


def _point(where: Any, default: str, start: float, end: float, zero: float) -> float:
    where = str(where or default)
    if where not in ("ENTRANCE_END", "CENTER", "EXIT_END", "ZERO_POINT"):
        raise ConversionError(f"{where} is not a point PALS places from")
    return {"ENTRANCE_END": start, "CENTER": (start + end) / 2, "EXIT_END": end, "ZERO_POINT": zero}[where]


def _moved(e: Elem, start: float, turn: bool = False) -> Elem:
    e.start = start
    if turn:
        e.reversed = not e.reversed
    return e


def _get(e: Elem, path: str) -> Any:
    v = e.params.get(path)
    return v.value if v is not None else None


def _plain(x: Any) -> Any:
    """Values as JSON has them: no marks of how the file quoted them."""
    if isinstance(x, dict):
        return {str(k): _plain(v) for k, v in x.items()}
    if isinstance(x, list):
        return [_plain(v) for v in x]
    return str(x) if isinstance(x, str) else x


# --------------------------------------------------------------------------- the canonical document

class _Build:
    PROBE = "__value__"

    def __init__(self, f: _File, options: Options, known: set, made: set):
        self.f, self.o, self.known, self.made = f, options, known, made
        self.ids: dict[Any, str] = {}
        self.taken: set[str] = set()
        self.elem_id: dict[int, str] = {}
        self.place_id: dict[int, str] = {}
        self.momentum: dict[int, Optional[tuple]] = {}
        self.components: dict[str, dict] = {}
        self.beams: list[dict] = []
        self.lost = Counter()

    def skip(self, e: Elem) -> bool:
        if e.kind == "BeginningEle" or e.name in self.made:
            return True
        if e.name in self.known:
            return False
        # A drift that says something of itself is a thing in the beam line: a valve, a vacuum chamber.
        plain = e.kind == "Drift" and not any(k.startswith(("MetaP", "ApertureP")) for k in e.params) and (
            hint(e.name, "drift", self.o) == "drift")
        return (plain and not self.o.keep_drifts) or (
            e.kind in ("Marker", "Placeholder") and not self.o.keep_markers and "MetaP.component_type" not in e.params)

    def document(self) -> dict:
        f = self.f
        stem = re.sub(r"[^A-Za-z0-9._-]+", "-", re.sub(r"(\.pals)?\.(ya?ml)$", "", PurePath(
            f.filename or "model").name, flags=re.I)).strip("-") or "model"
        model = self.o.model_id or stem.lower()
        file = PurePath(f.filename or "").name
        for name in f.branches:
            self.reference(name)
        for name, row in f.branches.items():
            self.identify(name, row)
        system = self.o.system_id or model
        out: dict = {"schema_version": "argus.beam-model/2",
                     "model": {k: v for k, v in {"id": model, "name": self.o.model_name or f"{stem} ({file})",
                                                 "source": f"pals file {file}", "version": self.o.version,
                                                 "simulator": "pals"}.items() if v},
                     "systems": [], "beams": self.beams, "paths": [], "connections": [], "components": [], "datasets": []}
        rings, bends = [], []
        for name, row in f.branches.items():
            path, dataset, placed, closure = self.path(name, row, system, file)
            if not path["placements"]:
                f.notes[f"the branch {name} has no elements to keep"] += 1
            out["paths"].append(path)
            out["datasets"].append(dataset)
            rings.append(path["topology"] == "closed")
            bends.append((name, len(path["placements"]), rings[-1], total_bend(placed), closure))
        kind = self.o.system_kind or ("Storage ring" if len(rings) == 1 and rings[0] else "Other")
        out["systems"] = [{"id": system, "name": self.o.model_name or stem, "kind": kind,
                           "beams": [b["id"] for b in self.beams]}]
        for b in self.beams:
            b["systems"] = [system]
        out["components"] = list(self.components.values())
        self.connections(out)
        self.girders(out)
        self.knobs(out)
        self.adjustments(out)
        out["provenance"] = {"converter": "pals", "sources": [{"file": file, "format": "pals"}]}
        uses = Counter(e.defined for row in f.branches.values() for e in row if id(e) in self.elem_id)
        definitions = []
        for c in out["components"]:
            d = c.pop("_defined", None)
            if d and uses[d] > 1:
                c["definition"] = d
                if d not in [x["id"] for x in definitions]:
                    definitions.append({"id": d, "type": c["type"], "native": {"format": "pals", "type": c["native"]["type"],
                                                                               "name": d}})
        if definitions:
            out["definitions"] = definitions
        one = len(bends) == 1
        out["conversion"] = {
            "converter": "pals", "file": file, "elements": len(out["components"]),
            "total_bend": round(sum(b[3] for b in bends), 9), "ring": one and bends[0][2],
            "survey_closure_m": bends[0][4] if one else None,
            **({} if one else {"placements": sum(b[1] for b in bends),
                               "paths": [{"id": b[0], "elements": b[1], "ring": b[2], "total_bend": b[3]} for b in bends],
                               "sequences": list(f.branches)}),
        }
        return {k: v for k, v in out.items() if v or k in ("paths", "components", "systems", "beams")}

    # ------------------------------------------------------------------ the beam along a branch
    def reference(self, name: str) -> None:
        f, row = self.f, self.f.branches[name]
        first = next((e for e in row if e.kind == "BeginningEle"), None)
        species = pc = energy = None
        if first is not None:
            species = _get(first, "ReferenceP.species_ref")
            pc, energy = (f.parameter(first, f"ReferenceP.{k}") if f"ReferenceP.{k}" in first.params else None
                          for k in ("pc_ref", "E_tot_ref"))
        if species is None and pc is None and energy is None:
            fork = next(((b, e) for b, e, to, new in f.forks if to == name and new and
                         _get(e, "ForkP.propagate_reference") is not False), None)
            if fork and self.momentum.get(id(fork[1])):
                species, pc, energy = self.momentum[id(fork[1])]
        species = self.o.species or species
        try:
            mass = T.particle(str(species))[1] if species else None
        except F.FormulaError:
            mass = None
            f.notes[f"the mass of {species} is not known, so its momentum is not worked out"] += 1
        if self.o.reference_energy:
            energy, pc = self.o.reference_energy * 1e9, None

        def pc_of(e):
            return math.sqrt(e * e - mass * mass) if mass is not None and e and e > mass else None

        given_pc = pc
        if pc is None and energy:
            pc = pc_of(energy)
        elif pc and energy is None and mass is not None:
            energy = math.hypot(pc, mass)
        self.start = getattr(self, "start", {})
        beam = {k: v for k, v in {
            "kind": "photon" if species == "photon" else "particle", "species": _OURS.get(str(species), species and str(species)),
            "charge": T.particle(str(species))[0] if mass is not None else None,
            "rest_mass": mass / 1e6 if mass else None, "reference_energy": energy / 1e9 if energy else None,
            "reference_momentum": given_pc / 1e9 if given_pc else None}.items() if v is not None}
        self.start[name] = None
        if species or energy:
            hit = next((b for b in self.beams if {k: v for k, v in b.items() if k != "id"} == beam), None)
            if hit is None:
                hit = {"id": "beam" if not self.beams else f"beam{len(self.beams) + 1}", **beam}
                self.beams.append(hit)
            self.start[name] = hit["id"]
        for e in row:
            self.momentum[id(e)] = (species, pc, energy)
            gain = None
            for path in ("RFP.dE_ref", "ReferenceChangeP.dE_ref"):
                if path in e.params:
                    gain = f.parameter(e, path)
            if gain and energy:
                energy += gain
                pc = pc_of(energy)
            for path in ("ReferenceChangeP.E_tot_ref", "ReferenceChangeP.pc_ref"):
                if path in e.params and mass is not None:
                    x = f.parameter(e, path)
                    energy, pc = (x, pc_of(x)) if "E_tot" in path else (math.hypot(x, mass), x)

    def read(self, e: Elem, params: Optional[dict] = None) -> E.Read:
        species, pc, _energy = self.momentum.get(id(e)) or (None, None, None)
        try:
            charge = T.particle(str(species))[0] if species else None
        except F.FormulaError:
            charge = None
        try:
            return E.read_element(e.kind or "", params if params is not None else self.f.settled(e),
                                  (pc, charge) if pc and charge else None)
        except F.FormulaError as err:
            raise ConversionError(f"{e.name}: {err}") from err
        except (TypeError, ValueError, KeyError, IndexError, AttributeError) as err:
            raise ConversionError(f"{e.name}: a parameter is not what PALS says it is ({err})") from err

    # ------------------------------------------------------------------ paths and components
    def identify(self, branch: str, row: list[Elem]) -> None:
        for e in row:
            if self.skip(e):
                continue
            key = e.physical if e.physical is not None else id(e)
            if key not in self.ids:
                ident, n = e.name, 2
                while ident in self.taken:
                    ident, n = f"{e.name}#{n}", n + 1
                self.taken.add(ident)
                self.ids[key] = ident
            self.elem_id[id(e)] = self.ids[key]
        seen: Counter = Counter()
        for e in row:
            if id(e) in self.elem_id:
                ident = self.elem_id[id(e)]
                seen[ident] += 1
                self.place_id[id(e)] = ident if seen[ident] == 1 else f"{ident}@{seen[ident]}"

    def path(self, name: str, row: list[Elem], system: str, file: str) -> tuple:
        f = self.f
        placed, kept, placements, values = [], [], [], {}
        for e in row:
            if self.skip(e):
                if e.kind == "Bend":
                    placed.append(Placed(e.name, "dipole", e.start, e.length, "Bend", {}, self.read(e).physics))
                continue
            r = self.read(e)
            for n in r.notes:
                f.notes[n] += 1
            ident, pid = self.elem_id[id(e)], self.place_id[id(e)]
            native = {k: _plain(v.value if v.tree is None else f.parameter(e, k)) for k, v in e.params.items()}
            if ident not in self.components:
                self.components[ident] = self.component(e, ident, r, file)
            p = {"component": ident, **({"id": pid} if pid != ident else {}), **({"reversed": True} if e.reversed else {})}
            placements.append(p if len(p) > 1 else ident)
            v: dict = {"s": round(e.start, 9), "physics": r.physics,
                       "native": {"source": "pals", "type": e.kind, "name": e.name, "parameters": native}}
            formulas = {k: t for k, tree in r.expressions.items() if (t := self.formula(tree, e)) is not None}
            if formulas:
                v["expressions"] = formulas
            v["provenance"] = {k: {"source": "pals", "file": file, "symbol": path, **({"expression": text} if text else {})}
                               for k, (path, text) in r.written.items() if k in r.physics}
            values[pid] = {k: x for k, x in v.items() if x not in ({}, [])}
            placed.append(Placed(e.name, "dipole" if e.kind == "Bend" else "other", e.start, e.length, e.kind or "", {},
                                 r.physics))
            kept.append((len(placed) - 1, pid))
            if e.kind in ("Patch", "FloorShift"):
                f.notes["a patch moves the reference trajectory: the layout drawn here goes straight through it"] += 1
        length = f.lengths[name]
        first = next((e for e in row if e.kind == "BeginningEle"), None)
        floor = {to: x for k, to in FLOOR.items() if first and isinstance(
            x := f.number(first.params[f"FloorP.{k}"], first) if f"FloorP.{k}" in first.params else None, (int, float))}
        geometry, end = survey(placed, length, floor)
        for i, pid in kept:
            values[pid]["geometry"] = geometry[i]
        periodic = f.periodic[name]
        bend = abs(abs(total_bend(placed)) - 2 * math.pi) < 0.01
        closed = {"closed": True, "open": False}.get(self.o.topology, bool(periodic) if periodic is not None else bend)
        path = {"id": name, "name": name, "system": system, "topology": "closed" if closed else "open",
                "placements": placements, "length": round(length, 9),
                **({"beams": [self.start[name]]} if self.start.get(name) and len(f.branches) > 1 else {})}
        dataset: dict = {"id": f"{name}-design", "name": f"{name} from {file}", "kind": "design", "path": name,
                         "simulator": "pals", "values": values}
        initial: dict = {}
        for k, v in (first.params if first else {}).items():
            group, _, key = k.partition(".")
            x = f.number(v, first)
            if group == "TwissP" and x is not None:
                to, factor = E.OPTICS.get(key, (key, 1))
                initial.setdefault("optics", {})[to] = x * factor if isinstance(x, (int, float)) else x
            elif group in ("ParticleP", "FloorP") and x is not None:
                initial.setdefault("orbit" if group == "ParticleP" else "floor", {})[key] = x
        if initial:
            dataset["initial"] = initial
        if f.root.get("phase_space_coordinates"):
            dataset["configuration"] = {"phase_space_coordinates": str(f.root["phase_space_coordinates"])}
        return path, dataset, placed, closure(end, floor) if closed else None

    def component(self, e: Elem, ident: str, r: E.Read, file: str) -> dict:
        kind = e.kind or ""
        if kind not in E.KINDS:
            self.f.notes[f"{kind} is not a kind PALS has: kept as a generic component"] += 1
        said = str(_get(e, "MetaP.component_type") or "")
        type_ = V.normalise_type(said if said in V.TYPES else hint(e.name, E.KINDS.get(kind, "generic"), self.o))
        out = {"id": ident, "type": type_, "native": {"format": "pals", "type": kind, "name": e.name, "file": file},
               **r.component, "_defined": e.defined}
        if type_ in OBSERVES:
            out["observes"] = list(OBSERVES[type_])
        if e.inside is not None and id(e.inside) in self.elem_id:
            out["contained_in"] = self.elem_id[id(e.inside)]
        return out

    # ------------------------------------------------------------------ formulas in canonical terms
    def probe(self, e: Elem, path: str) -> Optional[tuple]:
        """What a PALS parameter is here: (canonical name, its value as a formula of the PALS one)."""
        try:
            p = E.merge(self.f.settled(e), {path: Val(1.0, ("name", self.PROBE))})
            hits = [(k, t) for k, t in self.read(e, p).expressions.items() if self.PROBE in F.names(t)]
        except (ConversionError, F.FormulaError):
            return None
        return hits[0] if len(hits) == 1 else None

    def formula(self, tree: tuple, owner: Optional[Elem]) -> Optional[str]:
        """A live formula with its references in canonical terms, or None when it has nothing left to follow or
        names something the canonical model does not hold: then the number stays, and the report says so."""
        try:
            out = self._canonical(tree, owner)
        except F.FormulaError as e:
            self.lost[f"a formula is kept as its number: {e}"] += 1
            return None
        return None if E.constant(out) else F.text(out)

    def _canonical(self, t: tuple, owner: Optional[Elem]) -> tuple:
        if t[0] == "ref":
            hits = [owner] if t[1] == "SELF" and owner is not None else self.f.elements(t[1])
            if len(hits) != 1 or id(hits[0]) not in self.elem_id:
                raise F.FormulaError(f"{t[1]}>{t[2]} is not one component's value")
            found = self.probe(hits[0], t[2])
            if found is None:
                raise F.FormulaError(f"{t[2]} has no name in the canonical model")
            key, back = found
            at = lambda x: F.evaluate_tree(back, lambda _n: x, lambda _c, _p: 0.0)  # noqa: E731
            plus, factor = at(0.0), at(1.0) - at(0.0)
            ref: tuple = ("ref", "SELF" if t[1] == "SELF" else F.quote(self.elem_id[id(hits[0])]), key)
            if plus:
                ref = ("bin", "-", ref, ("num", plus)) if plus > 0 else ("bin", "+", ref, ("num", -plus))
            return T.scaled(ref, 1 / factor) if factor else ref
        if t[0] == "call":
            if t[1] in ("mass_of", "charge_of", "anomalous_moment_of"):
                return ("num", self.f.work_out(t, owner))
            return ("call", t[1], [self._canonical(x, owner) for x in t[2]])
        return tuple(self._canonical(x, owner) if isinstance(x, tuple) else x for x in t)

    # ------------------------------------------------------------------ what joins and drives
    def connections(self, out: dict) -> None:
        f = self.f
        for branch, e, to, _new in f.forks:
            row = f.branches[branch]
            dest = _get(e, "ForkP.destination_element")
            target = None
            if dest:
                hits = self.f.match.find(str(dest), [(to, f.branches[to])])
                if len(hits) != 1:
                    raise ConversionError(f"the fork {e.name} leads to {dest}, which is not one element of {to}")
                target = hits[0]
            if not any(id(x) in self.elem_id for x in f.branches[to]):
                f.notes[f"the fork {e.name} leads to {to}, which has no elements to keep"] += 1
                continue
            start = target is None or not any(id(x) in self.elem_id for x in f.branches[to][:f.branches[to].index(target)])
            later = [x for x in row[row.index(e) + 1:] if id(x) in self.elem_id]
            a, b = self._near(row, e, -1), None if start else self._near(f.branches[to], target, 1)
            kind = "branch" if later else "continue" if start else "merge"
            out["connections"].append({
                "kind": kind, "from": {"path": branch, **({"component": a} if a and kind == "branch" else {})},
                "to": {"path": to, **({"component": b} if b else {})}})

    def _near(self, row: list[Elem], e: Elem, step: int) -> Optional[str]:
        """An element's placement, or the nearest one kept when it only marks the place."""
        i = row.index(e)
        while 0 <= i < len(row):
            if id(row[i]) in self.place_id:
                return self.place_id[id(row[i])]
            i += step
        return None

    def girders(self, out: dict) -> None:
        for name, body in (self.f.root.get("girders") or {}).items():
            e = self.f.element(str(name), body or {})
            e.kind = "Girder"
            held = [x for x in self.f.elements(str(_get(e, "GirderP.elements") or "")) if id(x) in self.elem_id]
            ident = str(name)
            while ident in self.taken:
                ident += "_girder"
            self.taken.add(ident)
            c = self.component(e, ident, E.read_element("Girder", e.params), PurePath(self.f.filename).name)
            c.pop("_defined")
            out["components"].append(c)
            for x in held:
                self.components[self.elem_id[id(x)]].setdefault("mounted_on", ident)

    def knobs(self, out: dict) -> None:
        f = self.f
        for name, v in f.vars.items():
            row = {"id": name, "value": _plain(f._variable(name))}
            if v["val"].tree is not None:
                text = self.formula(v["val"].tree, None)
                if text and not F.references(F.parse(text)):
                    row["expression"] = text
                elif text:
                    self.lost["a variable that follows an element's value is kept as its number"] += 1
            if v["constant"]:
                row["constant"] = True
            out.setdefault("variables", []).append(row)
        for k in f.controllers.values():
            controls, seen = [], set()
            for target, tree in k.controls:
                who, path = T.split_parameter(target)
                if who in f.controllers and path in f.controllers[who].variables:
                    text = F.text(self._canonical(tree, None))
                    controls.append({"controller": who, "parameter": path, "expression": text})
                    continue
                hits = [e for e in f.elements(who) if id(e) in self.elem_id]
                if not hits:
                    self.lost[f"the controller {k.name} drives {target}, which is on no path"] += 1
                for e in hits:
                    found = self.probe(e, path or "")
                    ident = self.elem_id[id(e)]
                    if found is None:
                        self.lost[f"the controller {k.name} drives {path}, which has no name in the canonical model"] += 1
                        continue
                    if (ident, found[0]) in seen:
                        continue
                    seen.add((ident, found[0]))
                    controls.append({"component": ident, "parameter": found[0], "expression": F.text(
                        _put(found[1], self.PROBE, self._canonical(tree, None)))})
            out.setdefault("controllers", []).append({
                "id": k.name, "type": k.type, "variables": [{"id": n, "value": x} for n, x in k.variables.items()],
                "controls": controls, **({"description": str(k.description)} if k.description else {})})

    def adjustments(self, out: dict) -> None:
        for block in self.f.root.get("adjustments") or []:
            vary, targets = [], []
            for row in (block.get("optimize") if isinstance(block, dict) else None) or []:
                v, t = row.get("vary"), row.get("target")
                if v:
                    who, path = T.split_parameter(str(v.get("parameter")))
                    names: dict[str, list] = {}
                    for e in self.f.elements(who):
                        found = self.probe(e, path or "") if id(e) in self.elem_id else None
                        if found and self.elem_id[id(e)] not in names.setdefault(found[0], []):
                            names[found[0]].append(self.elem_id[id(e)])
                    vary += [{"components": c, "parameter": k, **_weight(self.f, v)} for k, c in names.items()]
                if t:
                    who, path = T.split_parameter(str(t.get("parameter")))
                    row = {"value": self.f.value(t.get("value"), "length", None, "an adjustment").value, **_weight(self.f, t)}
                    if t.get("branch"):
                        row["path"] = str(t["branch"])
                    if path is None:
                        targets.append({"quantity": _plane(who), **row})
                        continue
                    for e in self.f.elements(who):
                        if id(e) in self.elem_id:
                            key = path.split(".")[-1]
                            targets.append({"quantity": E.OPTICS.get(key, (key,))[0], "component": self.elem_id[id(e)], **row})
            if vary or targets:
                out.setdefault("adjustments", []).append({"vary": vary, "targets": targets})


def _plane(name: str) -> str:
    """`tune_a` is `tune_x`: without coupling the first mode is the horizontal plane."""
    return re.sub(r"_([abc])$", lambda m: {"a": "_x", "b": "_y", "c": "_z"}[m.group(1)], name)


def _weight(f: _File, row: dict) -> dict:
    return {"weight": f.value(row["weight"], "length", None, "an adjustment").value} if row.get("weight") is not None else {}


def _put(tree: tuple, name: str, value: tuple) -> tuple:
    if tree == ("name", name):
        return value
    if tree[0] == "neg":
        return T.scaled(_put(tree[1], name, value), -1)
    if tree[0] == "call":
        return ("call", tree[1], [_put(x, name, value) for x in tree[2]])
    return tuple(_put(x, name, value) if isinstance(x, tuple) else x for x in tree)


# --------------------------------------------------------------------------- reading a file

def parse(text: str, filename: str) -> tuple[dict, Optional[dict]]:
    """A file's PALS node, and the ARGUS model it carries when ARGUS wrote it."""
    data = T.read_yaml(text)
    root = data.get("PALS") if isinstance(data, dict) else None
    if not isinstance(root, dict):
        raise ConversionError(f"{filename}: a PALS file has a PALS: node at its root")
    held = root.pop(EXTENSION, None)
    return root, _plain(held) if isinstance(held, dict) else None


def read(root: dict, filename: str, options: Options, *, made: Optional[set] = None,
         known: Optional[set] = None) -> dict:
    """The canonical document of a PALS node. `made` names what ARGUS adds to write a lattice (its drifts and forks),
    left out here; `known` what is a component whatever it looks like."""
    _no_other_files(root, filename)
    f = _File(root, filename)
    try:
        f.walk(root.get("facility"))
        f.expand(options.beamline or None)
        f.walk(root.get("post_expansion"))
        b = _Build(f, options, known or set(), made or set())
        doc = b.document()
    except F.FormulaError as e:
        raise ConversionError(f"{filename}: {e}") from e
    except RecursionError as e:
        raise ConversionError(f"{filename}: it is nested too deeply") from e
    if any(c["type"] == "absolute" for c in doc.get("controllers") or []):
        _drive(doc)
    c = doc["conversion"]
    c["notes"] = [f"{n} ({k}×)" if k > 1 else n for n, k in [*f.notes.items(), *b.lost.items()]][:50]
    if f.skipped:
        c["not_executed"] = f.skipped[:20]
    for key in ("variables", "controllers"):
        if doc.get(key):
            c[key] = len(doc[key])
    return doc


def _drive(doc: dict) -> None:
    """What the absolute controllers set, in the numbers."""
    try:
        body = {k: v for k, v in doc.items() if k != "conversion"}
        for ch in F.evaluate(Document.model_validate(body)).changes:
            if ch.dataset:
                d = next(x for x in doc["datasets"] if x["id"] == ch.dataset)
                d["values"][ch.component].setdefault("physics", {})[ch.parameter] = ch.after
    except (F.FormulaError, ValueError) as e:
        raise ConversionError(f"the controllers cannot be worked out: {e}") from e


def _no_other_files(x: Any, filename: str) -> None:
    if isinstance(x, dict):
        for key in ("include", "load"):
            if key in x:
                raise ConversionError(f"{filename}: it is split into several files ({key}: {_plain(x[key])}). "
                                      "ARGUS reads one: join them first")
        for v in x.values():
            _no_other_files(v, filename)
    elif isinstance(x, list):
        for v in x:
            _no_other_files(v, filename)


def convert_pals(text: str, filename: str, options: Options) -> dict:
    root, held = parse(text, filename)
    if held and isinstance(held.get("document"), dict) and not options.beamline:
        from app.beam_converters._pals_back import restore
        return restore(root, filename, options, held)
    if options.output == "1":
        raise ConversionError("a PALS file is read as argus.beam-model/2 only")
    return read(root, filename, options)


register(Converter(name="pals", label="PALS lattice (.pals.yaml)", extensions=(".pals.yaml", ".pals.yml", ".yaml", ".yml"),
                   detect=lambda t: bool(re.search(r"^PALS\s*:", t, re.M)), convert=convert_pals))

