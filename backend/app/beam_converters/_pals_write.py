"""The canonical beam model written as PALS (https://pals-project.readthedocs.io).

One lattice, with a branch for each path. Every element is defined once and its lines name it; gaps become
drifts; an element on several paths, or gone through twice, is a one-element multipass line, which is how PALS
says "the same physical element". What PALS has no place for is counted in the report. Unless asked not to,
the file carries the ARGUS model whole in one declared extension, so that reading it back loses nothing.
"""
from __future__ import annotations

import hashlib
import json
import re
from collections import Counter
from typing import Any, Optional

from app.beam_converters import _pals_elements as E
from app.beam_converters import _pals_text as T
from app.beam_converters._pals_text import Flow, Plain
from app.beam_model_core import formulas as F
from app.beam_model_core import vocabulary as V
from app.beam_model_core.schema import Dataset, Document, Path, Placement
from app.beam_model_core.survey import FLOOR

EXTENSION = "argus_model"
_TOL = 5e-9                              # positions are kept to 1e-9 m
_SPECIES = {"antiproton": "anti-proton", "antimuon": "anti-muon"}
_RENAMED = {"ceil": "ceiling", "round": "nint"}


# What PALS cannot say, by code: the page has these in the person's language.
LOST = {
    "type": "the type {type}: other programs see a {kind}", "parameter": "the parameter {name}",
    "aperture": "more than one aperture, or one along part of it", "formula": "a formula: its number is written",
    "variable": "the unit or description of a variable", "second_beam": "second_beam",
    "wavelength": "the beam's wavelength", "join_note": "a note on how two paths join",
    "inside": "what a component is inside of", "mounted": "what a component is mounted on",
    "controlled": "a value a controller drives", "adjusted": "part of what a simulation should match",
    "dataset": "a dataset not written", "fields": "quantities along the path",
    "optics": "optics computed along the path: a simulation works them out again",
    "path_aperture": "apertures along a path", "off_path": "a component on no path", "states": "a component's states",
    "measures": "what a diagnostic measures", "material": "a component's material", "tags": "tags",
    "survey": "survey points", "equipment": "links to equipment",
}


class _Lost:
    """What PALS cannot say, counted, with the first few places."""

    def __init__(self):
        self.rows: dict[str, dict] = {}

    def add(self, code: str, where: str = "", **values: str) -> None:
        what = LOST[code].format(**values)
        row = self.rows.setdefault(what, {"code": code, **({"values": values} if values else {}), "what": what,
                                          "count": 0, "examples": []})
        row["count"] += 1
        if where and len(row["examples"]) < 5 and where not in row["examples"]:
            row["examples"].append(where)


def fingerprint(root: dict) -> str:
    """The PALS part of a file, whatever its spacing and comments: to tell whether anyone changed it."""
    return hashlib.sha256(json.dumps(root, sort_keys=False, default=str).encode()).hexdigest()


def dataset_for(doc: Document, path: Path, wanted: Optional[list[str]]) -> Optional[Dataset]:
    """The dataset a path is written from: the one asked for, else its design."""
    keys = {k for p in path.placement_list() for k in (p.component, p.id) if k}
    rows = [d for d in doc.datasets if d.path in (None, path.id) and any(
        k in d.values and (d.values[k].physics or d.values[k].s is not None) for k in keys)]
    for d in rows:
        if wanted and d.id in wanted:
            return d
    if doc.model.dataset and any(d.id == doc.model.dataset for d in rows):
        return next(d for d in rows if d.id == doc.model.dataset)
    order = {"design": 0, "nominal": 1}
    full = [d for d in rows if any(v.physics for v in d.values.values())] or rows
    return min(full, key=lambda d: order.get(d.kind, 2)) if full else None


class _Writer:
    def __init__(self, doc: Document, wanted: Optional[list[str]]):
        self.doc, self.lost = doc, _Lost()
        self.names, self.made = T.Names(), []
        self.components = {c.id: c for c in doc.components}
        self.definitions = {d.id: d for d in doc.definitions}
        self.datasets = {p.id: dataset_for(doc, p, wanted) for p in doc.paths}
        self.name = {c.id: "" for c in doc.components}
        # Variables first: their names are in every formula.
        self.vars = {v.id: self.names.of(v.id) for v in doc.variables}
        self.name = {c.id: self.names.of(c.id) for c in doc.components}
        self.path_name = {p.id: self.names.of(p.id) for p in doc.paths}
        self.knob = {c.id: self.names.of(c.id) for c in doc.controllers}
        self.uses = Counter(pl.component for p in doc.paths for pl in p.placement_list())
        self.elements: dict[str, dict] = {}                  # component → {kind, params, placed}
        self.lines: dict[str, str] = {}                      # shared component → its one-element line
        self.at: dict[tuple, str] = {}                       # (path, placement) → how a name finds it
        self.post: list[dict] = []
        self.marks: dict[tuple, list] = {}                   # (path, placement id or end) → what is put there
        self.targets: dict[tuple, str] = {}                  # (path, placement id) → the marker a fork leads to

    # ------------------------------------------------------------------ one placement's values
    def values(self, path: Path, pl: Placement) -> tuple[dict, dict, Any]:
        """Physics, formulas and the dataset row of one placement: the dataset's, over the component's, over
        its definition's."""
        c = self.components[pl.component]
        d = self.datasets[path.id]
        row = (d.values.get(pl.id or "") or d.values.get(pl.component)) if d else None
        physics: dict = {}
        formulas: dict = {}
        for owner in (self.definitions.get(c.definition) if c.definition else None, c):
            if owner is None:
                continue
            for k, v in owner.parameters.items():
                formulas.pop(k, None)
                physics[k] = v
            formulas.update(owner.expressions)
        if row is not None:
            for k, v in row.physics.items():
                formulas.pop(k, None)
                physics[k] = v
            formulas.update(row.expressions)
            native = row.native or c.native
        else:
            native = c.native
        if not isinstance(physics.get("length"), (int, float)):
            physics["length"] = pl.length if pl.length is not None else \
                c.geometry.length if c.geometry and c.geometry.length is not None else 0.0
        native = native.model_dump(mode="json", exclude_none=True) if native else {}
        if (row.native if row else None) and c.native and c.native.type and not native.get("type"):
            native["type"] = c.native.type
        return E.modern(physics, native), formulas, (row, native)

    def element(self, path: Path, pl: Placement) -> dict:
        c = self.components[pl.component]
        physics, formulas, (_row, native) = self.values(path, pl)
        length = float(physics.get("length") or 0.0)
        type_ = V.normalise_type(c.type or (self.definitions[c.definition].type if c.definition in self.definitions
                                            else "generic") or "generic")
        kind = E.kind_of(type_, physics, length, native)
        vertical = "vertical" in " ".join([*(c.capabilities or []), *(c.tags or [])]).lower() or \
            str(native.get("type") or "").upper() in ("VKICKER", "VKICK", "VCOR", "VCORRECTOR")
        params, placed, lost = E.write_element(
            kind, physics, vertical=vertical, component=c.model_dump(mode="json", exclude_none=True),
            boundaries=[b.model_dump(mode="json", exclude_none=True) for b in [
                *c.boundaries, *(b for b in self.doc.boundaries if b.component == c.id and not b.path)]],
            native=native, length=length)
        if type_ != V.normalise_type(E.KINDS[kind]):
            params["MetaP.component_type"] = type_
        if self.name[c.id] != c.id:
            params["MetaP.ID"] = c.id
        for k in lost:
            if k == "boundaries":
                self.lost.add("aperture", c.id)
            else:
                self.lost.add("parameter", c.id, name=k)
        return {"kind": kind, "params": params, "placed": placed, "length": length, "formulas": formulas,
                "type": type_, "vertical": vertical}

    # ------------------------------------------------------------------ formulas in PALS terms
    def tree(self, t: tuple, own: Optional[str], local: frozenset = frozenset()) -> tuple:
        if t[0] == "ref":
            ident = own if t[1] == "SELF" else F.component_id(t[1])
            nth = re.fullmatch(r"(.*)#(\d+)", ident or "")
            e = self.elements.get(ident or "")
            if e is None and nth:
                ident = nth.group(1)
                e = self.elements.get(ident)
            where = e and (e["placed"].get(t[2]) or E.path_of(t[2], e["kind"], e["vertical"]))
            if not where:
                raise F.FormulaError(f"{t[1]}>{t[2]} has no place in PALS")
            ref = ("ref", "SELF" if t[1] == "SELF" else self.name[ident], where[0])
            return T.scaled(ref, 1 / where[1])
        if t[0] == "name":
            if t[1] in local:
                return t
            return ("name", self.vars.get(t[1], t[1]))
        if t[0] == "call":
            args = [self.tree(x, own, local) for x in t[2]]
            if t[1] == "log10":
                return ("bin", "/", ("call", "log", args), ("call", "log", [("num", 10)]))
            return ("call", _RENAMED.get(t[1], t[1]), args)
        return tuple(self.tree(x, own, local) if isinstance(x, tuple) else x for x in t)

    def live(self, params: dict, e: dict, ident: str) -> dict:
        """The parameters with those that follow a formula written as one."""
        out = dict(params)
        for key, text in e["formulas"].items():
            where = e["placed"].get(key) or E.path_of(key, e["kind"], e["vertical"])
            try:
                if not where:
                    raise F.FormulaError("no place in PALS")
                tree = T.scaled(self.tree(F.parse(text), ident), where[1])
            except F.FormulaError:
                self.lost.add("formula", f"{ident}>{key}")
                continue
            out[where[0]] = Plain(f"expr({F.text(tree)})")
        return out

    # ------------------------------------------------------------------ the file
    def write(self) -> tuple[dict, dict]:
        doc = self.doc
        rows: dict[str, list] = {}
        uses: Counter = Counter()
        for p in doc.paths:
            seen: Counter = Counter()
            here = Counter(pl.component for pl in p.placement_list())
            for pl in p.placement_list():
                seen[pl.component] += 1
                pid = pl.id or (pl.component if seen[pl.component] == 1 else f"{pl.component}#{seen[pl.component]}")
                rows.setdefault(p.id, []).append((pl, pid))
                n = self.name[pl.component]
                self.at[(p.id, pid)] = f"{self.path_name[p.id]}>>{n}" + (
                    f"#{seen[pl.component]}" if here[pl.component] > 1 else "")
                e = self.element(p, pl)
                uses[pl.component] += 1
                self.elements.setdefault(pl.component, e)
                e["pid"], e["path"] = pid, p.id
                self.elements[pl.component].setdefault("others", []).append(e)
        self.connections()
        facility: list = [*self.variables()]
        for ident, e in self.elements.items():
            n = self.name[ident]
            facility.append({n: _grouped(e["kind"], self.live(e["params"], e, ident))})
            if "MetaP.component_type" in e["params"] and (e["type"] not in E.EXACT or e["kind"] in ("Drift", "Marker")):
                self.lost.add("type", ident, type=e["type"], kind=e["kind"])
            if uses[ident] > 1:
                self.lines[ident] = self.names.of(f"{n}_shared")
                facility.append({self.lines[ident]: {"kind": Plain("BeamLine"), "multipass": True, "line": [Plain(n)]}})
            self.differences(ident, e)
        for p in doc.paths:
            facility += self.line(p, rows.get(p.id, []))
        facility += self.controllers()
        lattice = self.names.of(re.sub(r"[^A-Za-z0-9_]", "_", doc.model.id) + "_lattice")
        facility += [{lattice: {"kind": Plain("Lattice"), "branches": [Plain(self.path_name[p.id]) for p in doc.paths]}},
                     {"use": Plain(lattice)}]
        root: dict = {"version": None}
        girders = self.girders()
        if girders:
            root["girders"] = girders
        adjustments = self.adjustments()
        if adjustments:
            root["adjustments"] = adjustments
        root["facility"] = facility
        if self.post:
            root["post_expansion"] = self.post
        self.leftovers()
        return root, {"elements": len(self.elements), "paths": [
            {"id": p.id, "dataset": self.datasets[p.id].id if self.datasets[p.id] else None, "elements": len(rows.get(p.id, []))}
            for p in doc.paths]}

    def variables(self) -> list:
        out = []
        for v in self.doc.variables:
            value: Any = v.value if v.value is not None else 0
            if v.expression:
                try:
                    value = Plain(f"expr({F.text(self.tree(F.parse(v.expression), None))})")
                except F.FormulaError:
                    self.lost.add("formula", v.id)
            out.append({self.vars[v.id]: {"kind": Plain("Constant" if v.constant else "Variable"), "value": value}})
            if v.unit or v.description:
                self.lost.add("variable", v.id)
        return out

    def differences(self, ident: str, first: dict) -> None:
        """What a shared element is on its other passes, set on each after expansion."""
        base = self.live(first["params"], first, ident)
        for e in first["others"][1:]:
            own = self.live(e["params"], e, ident)
            for path in [*own, *(k for k in base if k not in own)]:
                now, then = own.get(path), base.get(path)
                if type(now) is type(then) and now == then or not isinstance(now, str) and F.same(now, then):
                    continue
                if now is None:
                    if not isinstance(then, (int, float, Plain)):
                        continue
                    now = 0
                self.post.append({"set": {"parameter": Plain(f"{self.at[(e['path'], e['pid'])]}>{path}"), "value": _value(now)}})

    # ------------------------------------------------------------------ lines
    def helper(self, base: str) -> str:
        n = self.names.of(base)
        self.made.append(n)
        return n

    def line(self, p: Path, rows: list) -> list:
        items: list = [{self.helper(f"{self.path_name[p.id]}_begin"): self.beginning(p)}]
        drifts: list = []
        cursor = covered = 0.0
        d = self.datasets[p.id]

        def drift(length: float, offset: float = 0.0) -> None:
            n = self.helper(f"{self.path_name[p.id]}_d{len(drifts) + 1}")
            drifts.append({n: {"kind": Plain("Drift"), "length": round(length, 9)}})
            items.append({n: {"placement": {"offset": offset}}} if offset else Plain(n))

        for mark in self.marks.get((p.id, None), []):
            items.append(mark)
        for pl, pid in rows:
            c = pl.component
            row = (d.values.get(pl.id or "") or d.values.get(c)) if d else None
            s = row.s if row is not None and row.s is not None else pl.s
            # An element shared by two paths has one length: the first one's.
            length = self.elements[c]["length"] if self.elements[c]["kind"] not in E.NO_LENGTH else 0.0
            offset = 0.0
            if s is not None:
                if s > covered + _TOL:
                    drift(s - covered, round(covered - cursor, 9) if abs(covered - cursor) > _TOL else 0.0)
                    cursor = covered = covered + round(s - covered, 9)
                elif abs(s - cursor) > _TOL:
                    offset = round(s - cursor, 9)
            if (p.id, pid) in self.targets:
                mark = {self.targets[(p.id, pid)]: {"kind": Plain("Marker"), **({"placement": {"offset": offset}} if offset
                                                                                else {})}}
                items.append(mark)
                cursor, offset = cursor + offset, 0.0
            use = self.lines.get(c, self.name[c])
            extra = {**({"direction": -1} if pl.reversed else {}), **({"placement": {"offset": offset}} if offset else {})}
            items.append({use: extra} if extra else Plain(use))
            cursor += offset + length
            covered = max(covered, cursor)
            items += self.marks.get((p.id, pid), [])
        if p.length is not None and p.length > covered + _TOL:
            drift(p.length - covered, round(covered - cursor, 9) if abs(covered - cursor) > _TOL else 0.0)
        elif abs(covered - cursor) > _TOL:                              # end the line where its last metal ends
            n = self.helper(f"{self.path_name[p.id]}_end")
            items.append({n: {"kind": Plain("Marker"), "placement": {"offset": round(covered - cursor, 9)}}})
        items += self.marks.get((p.id, "end"), [])
        body: dict = {"kind": Plain("BeamLine")}
        if p.topology == "closed":
            body["periodic"] = True
        return [*drifts, {self.path_name[p.id]: {**body, "line": items}}]

    def beginning(self, p: Path) -> dict:
        out: dict = {}
        ids = p.beams or next((s.beams for s in self.doc.systems if s.id == p.system), []) or \
            [b.id for b in self.doc.beams if p.system in b.systems] or [b.id for b in self.doc.beams][:1]
        beam = next((b for b in self.doc.beams if b.id in ids), None)
        if len(ids) > 1:
            self.lost.add("a second beam on one path", p.id)
        if beam is not None:
            species = "photon" if beam.kind == "photon" else beam.species
            if species:
                name = _SPECIES.get(species, T.SPECIES.get(species.lower(), species))
                out["ReferenceP.species_ref"] = Plain(name) if re.fullmatch(r"[A-Za-z][\w-]*", name) else name
            if beam.reference_momentum:
                out["ReferenceP.pc_ref"] = beam.reference_momentum * 1e9
            elif beam.reference_energy:
                out["ReferenceP.E_tot_ref"] = beam.reference_energy * 1e9
            if beam.wavelength is not None:
                self.lost.add("wavelength", beam.id)
        d = self.datasets[p.id]
        initial = d.initial.model_dump(mode="json", exclude_none=True) if d and d.initial else {}
        back = {v[0]: (k, 1 / v[1]) for k, v in E.OPTICS.items()}
        for k, v in (initial.get("optics") or {}).items():
            name, factor = back.get(k, (k, 1))
            out[f"TwissP.{name}"] = v * factor if isinstance(v, (int, float)) else v
        if not initial.get("floor") and d and (first := next(iter(p.placement_list()), None)):
            row = d.values.get(first.id or first.component)
            at = row.geometry.model_dump(exclude_none=True) if row and row.geometry and not row.s else {}
            floor = {k: at[to] for k, to in FLOOR.items() if at.get(to)}
            out.update({f"FloorP.{k}": v for k, v in ({**floor, "user_set": True} if floor else {}).items()})
        for group, key in (("ParticleP", "orbit"), ("FloorP", "floor")):
            out.update({f"{group}.{k}": v for k, v in (initial.get(key) or {}).items()})
        return _grouped("BeginningEle", out)

    # ------------------------------------------------------------------ joins
    def pid(self, path: str, ident: str) -> Optional[str]:
        p = next((p for p in self.doc.paths if p.id == path), None)
        if p is None:
            return None
        seen: Counter = Counter()
        for pl in p.placement_list():
            seen[pl.component] += 1
            pid = pl.id or (pl.component if seen[pl.component] == 1 else f"{pl.component}#{seen[pl.component]}")
            if ident in (pid, pl.component):
                return pid
        return None

    def connections(self) -> None:
        for c in self.doc.connections:
            a, b = c.from_, c.to
            if a.path not in self.path_name or b.path not in self.path_name:
                continue
            fork = {"to_line": Plain(self.path_name[b.path])}
            into = self.pid(b.path, b.component) if b.component else None
            if into:
                key = (b.path, into)
                if key not in self.targets:
                    self.targets[key] = self.helper(f"{self.path_name[b.path]}_at_{self.name[b.component] if b.component in self.name else 'x'}")
                fork["destination_element"] = Plain(self.targets[key])
            fork["new_branch"] = None
            n = self.helper(f"{self.path_name[a.path]}_to_{self.path_name[b.path]}")
            at = self.pid(a.path, a.component) if a.component else "end"
            self.marks.setdefault((a.path, at or "end"), []).append({n: {"kind": Plain("Fork"), "ForkP": fork}})
            if c.note:
                self.lost.add("join_note", f"{a.path} → {b.path}")

    def girders(self) -> dict:
        out: dict = {}
        held: dict[str, list] = {}
        for c in self.doc.components:
            if c.mounted_on and c.id in self.elements:
                held.setdefault(c.mounted_on, []).append(self.name[c.id])
            if c.contained_in:
                self.lost.add("inside", c.id)
        for ident, names in held.items():
            if ident not in self.components or ident in self.elements:
                self.lost.add("mounted", ident)
                continue
            g = self.components[ident]
            params, _placed, _lost = E.write_element("Girder", {}, component=g.model_dump(mode="json", exclude_none=True))
            out[self.name[ident]] = _grouped("Girder", {"GirderP.elements": Plain(", ".join(names)), **params})
            if V.normalise_type(g.type or "girder") != "girder":
                self.lost.add("type", ident, type=str(g.type), kind="Girder")
        self.held = set(held)
        return out

    # ------------------------------------------------------------------ knobs
    def controllers(self) -> list:
        out = []
        knobs = {c.id: c for c in self.doc.controllers}
        for c in self.doc.controllers:
            own = frozenset(v.id for v in c.variables)
            controls = []
            for x in c.controls:
                try:
                    tree = self.tree(F.parse(x.expression), x.component, own)
                    if x.controller:
                        if x.controller not in knobs:
                            raise F.FormulaError("no such controller")
                        controls.append({"parameter": Plain(f"{self.knob[x.controller]}>{x.parameter}"),
                                         "expression": Plain(F.text(tree))})
                        continue
                    ident = x.component
                    scope, base = "", self.pid_component(ident)
                    if x.dataset:
                        used = [p for p, d in self.datasets.items() if d is not None and d.id == x.dataset]
                        if not used:
                            continue                                    # it drives a dataset that is not written
                        scope = f"{self.path_name[used[0]]}>>" if len(self.doc.paths) > 1 else ""
                    e = self.elements.get(base or "")
                    where = e and (e["placed"].get(x.parameter) or E.path_of(x.parameter, e["kind"], e["vertical"]))
                    if not where:
                        raise F.FormulaError("no place in PALS")
                    controls.append({"parameter": Plain(f"{scope}{self.name[base]}>{where[0]}"),
                                     "expression": Plain(F.text(T.scaled(tree, where[1])))})
                except F.FormulaError:
                    self.lost.add("controlled", f"{c.id}: {x.component or x.controller}>{x.parameter}")
            body: dict = {"kind": Plain("Controller"), "control_type": Plain(c.type.upper()),
                          "variables": [{v.id: v.value if v.value is not None else 0} for v in c.variables]}
            if c.description:
                body["MetaP"] = {"description": c.description}
            out.append({self.knob[c.id]: {**body, "controls": controls}})
        return out

    def pid_component(self, ident: Optional[str]) -> Optional[str]:
        if ident in self.elements:
            return ident
        return next((pl.component for p in self.doc.paths for pl in p.placement_list() if pl.id == ident), None)

    def adjustments(self) -> list:
        out = []
        back = {v[0]: k for k, v in E.OPTICS.items()}
        for a in self.doc.adjustments:
            rows = []
            for v in a.vary:
                groups: dict[str, list] = {}
                for c in v.components:
                    e = self.elements.get(c)
                    where = e and (e["placed"].get(v.parameter) or E.path_of(v.parameter, e["kind"], e["vertical"]))
                    if where:
                        groups.setdefault(where[0], []).append(self.name[c])
                    else:
                        self.lost.add("adjusted", f"{c}>{v.parameter}")
                rows += [{"vary": {"parameter": Plain(f"{', '.join(n)}>{path}"), **_given(weight=v.weight)}}
                         for path, n in groups.items()]
            for t in a.targets:
                if t.component:
                    if t.component not in self.elements:
                        self.lost.add("adjusted", t.component)
                        continue
                    name = f"{self.name[t.component]}>TwissP.{back.get(t.quantity, t.quantity)}"
                else:
                    name = re.sub(r"_([xyz])$", lambda m: {"x": "_a", "y": "_b", "z": "_c"}[m.group(1)], t.quantity)
                rows.append({"target": {"parameter": Plain(name), "value": t.value, **_given(
                    weight=t.weight, branch=Plain(self.path_name[t.path]) if t.path in self.path_name else None)}})
            if rows:
                out.append({"optimize": rows})
        return out

    def leftovers(self) -> None:
        doc = self.doc
        chosen = {d.id for d in self.datasets.values() if d}
        for d in doc.datasets:
            if d.id not in chosen:
                self.lost.add("dataset", d.id)
            else:
                if d.fields:
                    self.lost.add("fields", d.id)
                if any(v.optics for v in d.values.values()):
                    self.lost.add("optics", d.id)
            if d.boundaries:
                self.lost.add("path_aperture", d.id)
        for c in doc.components:
            if c.id not in self.elements and c.id not in self.held:
                self.lost.add("off_path", c.id)
            for k in ("states", "measurement_model", "material", "observes", "tags", "fiducials"):
                if getattr(c, k):
                    self.lost.add({"measurement_model": "measures", "observes": "measures", "fiducials": "survey"}.get(k, k), c.id)
        for b in doc.boundaries:
            if b.path:
                self.lost.add("path_aperture", b.id or b.path)
        if doc.external_bindings:
            for b in doc.external_bindings:
                self.lost.add("equipment", b.component)


def _given(**kw: Any) -> dict:
    return {k: v for k, v in kw.items() if v is not None}


def _value(v: Any) -> Any:
    if isinstance(v, E._Word):
        return Plain(v)
    if isinstance(v, (dict, list)):
        return Flow(v)
    return v


# Parameters whose text is one of PALS's own words, so written without quotes.
_WORDS = {"location", "shape", "zero_phase", "cavity_type", "ref_geometry", "multipole_geometry", "ref_coords"}


def _grouped(kind: str, params: dict) -> dict:
    out: dict = {"kind": Plain(kind)}
    for path, v in params.items():
        group, _, key = path.partition(".")
        v = Plain(v) if key in _WORDS and isinstance(v, str) else _value(v)
        if key:
            out.setdefault(group, {})[key] = v
        else:
            out[group] = v
    return out


def names(w: _Writer) -> dict:
    """What each thing of the model is called in the file."""
    return {"components": {c: n for c, n in w.name.items() if c in w.elements or c in w.held},
            "paths": w.path_name, "variables": w.vars, "controllers": w.knob}


def write(doc: Document, *, datasets: Optional[list[str]] = None, argus: bool = True) -> dict:
    """The model as a PALS file: {filename, content, report}."""
    w = _Writer(doc, datasets)
    root, counts = w.write()
    head = [f"Written by ARGUS from the beam model {doc.model.id}.",
            f"PALS (Particle Accelerator Lattice Standard) as of {T.PALS_DATE}, commit {T.PALS_COMMIT}: "
            "PALS has no version number yet."]
    text = T.write_yaml({"PALS": root})
    if argus:
        body = doc.to_json()
        ext: dict = {"extension": True, "format": body["schema_version"],
                     "written": fingerprint(T.read_yaml(text)["PALS"]),
                     "datasets": Flow({p: d.id for p, d in w.datasets.items() if d}),
                     "made": Flow(w.made),
                     "names": {k: Flow({i: n for i, n in v.items() if i != n}) for k, v in names(w).items()},
                     "document": {k: [Flow(x) for x in v] if isinstance(v, list) and v else Flow(v) for k, v in body.items()}}
        text = text.replace("  version: null\n", "  version: null\n  extension_labels:\n    names: [\"%s\"]\n" % EXTENSION, 1)
        text += T.write_yaml({EXTENSION: ext}, 1)
        head.append(f"The block {EXTENSION}, at the end, is the whole ARGUS model: other programs skip it.")
    safe = re.sub(r"[^A-Za-z0-9._-]+", "-", doc.model.id)
    return {"filename": f"{safe}.pals.yaml", "content": "".join(f"# {x}\n" for x in head) + text,
            "report": {"standard": "PALS", "commit": T.PALS_COMMIT, "date": T.PALS_DATE, **counts,
                       "argus_model": argus, "lost": sorted(w.lost.rows.values(), key=lambda r: -r["count"])}}
