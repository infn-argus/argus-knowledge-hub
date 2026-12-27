"""A PALS file ARGUS wrote, read back: the ARGUS model it carries, with what was changed in the PALS part since.

The PALS part is compared with what ARGUS writes for the model it carries, both read the same way: only what
differs is a change someone made. It is applied to the model; everything else stays as the model has it.
"""
from __future__ import annotations

import copy
import json
from typing import Any, Optional

from pydantic import ValidationError

from app.beam_converters import ConversionError, Options
from app.beam_converters import _pals_text as T
from app.beam_converters._pals_write import EXTENSION, _Writer, fingerprint, names
from app.beam_model_core import formulas as F
from app.beam_model_core.schema import Document
from app.beam_model_core.survey import positions


def restore(root: dict, filename: str, options: Options, held: dict) -> dict:
    from app.beam_converters.pals import read
    try:
        doc = Document.model_validate(held["document"])
        chosen = {str(k): str(v) for k, v in (held.get("datasets") or {}).items()}
        changed = fingerprint({k: v for k, v in root.items() if k != "extension_labels"}) != held.get("written")
        w = _Writer(doc, list(chosen.values()))
        again = w.write()[0] if changed else {}
    except (ValidationError, ConversionError, KeyError, TypeError, ValueError) as e:
        raise ConversionError(f"{filename}: the ARGUS model it carries ({EXTENSION}) cannot be read. Take that block out "
                              f"to read only the PALS part ({str(e).splitlines()[0]})") from e
    out = doc.to_json()
    note: dict = {"converter": "pals", "file": filename, "elements": len(out.get("components") or []),
                  "from_argus": True, "notes": []}
    if changed:
        made = set(w.made) | {str(x) for x in held.get("made") or []}
        plain = Options(**{**options.__dict__, "name_hints": False})
        back = {k: {n: i for i, n in v.items()} for k, v in names(w).items()}
        known = set(back["components"])
        base = read(T.read_yaml(T.write_yaml({"PALS": again}))["PALS"], filename, plain, made=made, known=known)
        fresh = read(root, filename, plain, made=made, known=known)
        patch = _Patch(out, base, fresh, back, chosen)
        changes = patch.apply()
        _relay(out, patch.relaid)
        note["changes"] = changes[:200]
        note["changed"] = len(changes)
        note["notes"] = [x for x in fresh["conversion"]["notes"] if x not in base["conversion"]["notes"]]
    if options.model_id:
        out["model"]["id"] = options.model_id
    if options.model_name:
        out["model"]["name"] = options.model_name
    if options.version:
        out["model"]["version"] = options.version
    out["conversion"] = note
    return out


def _places(values: dict) -> dict:
    return {k: v.get("geometry") for k, v in values.items()}


def _relay(out: dict, datasets: list[str]) -> None:
    """The reference trajectory again, from where it starts: a length or a bend moves all that follows it, and
    the model's own positions may be in another frame than the file's."""
    for ident in datasets:
        try:
            poses = positions(Document.model_validate({k: v for k, v in out.items() if k != "conversion"}), ident)
        except ValueError:                                 # an element without s: the positions stay as they are
            continue
        values = next(d for d in out["datasets"] if d["id"] == ident)["values"]
        for key, pose in poses.items():
            if key in values:
                values[key]["geometry"] = pose


class _Patch:
    def __init__(self, out: dict, base: dict, fresh: dict, names: dict, datasets: dict):
        self.out, self.base, self.fresh, self.names, self.datasets = out, base, fresh, names, datasets
        self.changes: list[str] = []
        self.moved: list[str] = []
        self.relaid: list[str] = []            # datasets whose positions follow a length or a bend that changed

    def ident(self, name: str) -> str:
        """The model's id for a component of the PALS part. A new element keeps its name."""
        return self.names["components"].get(name, name)

    def apply(self) -> list[str]:
        for part in (self.beams, self.components, self.paths, self.values, self.initial, self.knobs, self.joins):
            part()
        return self.changes

    def _by(self, key: str) -> tuple[dict, dict]:
        return tuple({x["id"]: x for x in d.get(key) or []} for d in (self.base, self.fresh))      # type: ignore

    def beams(self) -> None:
        old, new = self._by("beams")
        paths_old, paths_new = self._by("paths")
        for name, p in paths_new.items():
            ident = self.names["paths"].get(name)
            was = old.get(next(iter((paths_old.get(name) or {}).get("beams") or []), "beam"))
            now = new.get(next(iter(p.get("beams") or []), "beam"))
            path = next((x for x in self.out.get("paths") or [] if x["id"] == ident), None)
            if path is None or now is None or {**(was or {}), "id": 0} == {**now, "id": 0}:
                continue
            ids = path.get("beams") or next((s.get("beams") for s in self.out.get("systems") or []
                                             if s["id"] == path.get("system")), None) or [
                b["id"] for b in self.out.get("beams") or []][:1]
            beam = next((b for b in self.out.get("beams") or [] if b["id"] in ids), None)
            if beam is None:
                beam = {"id": "beam"}
                self.out.setdefault("beams", []).append(beam)
            for k in {*now, *(was or {})} - {"id", "systems"}:
                if not _near(now.get(k), (was or {}).get(k)) and beam.get(k) != now.get(k):
                    self.changes.append(f"beam {beam['id']}: {k} {_show(beam.get(k))} → {_show(now.get(k))}")
                    beam.pop(k, None) if now.get(k) is None else beam.update({k: now[k]})

    def components(self) -> None:
        old, new = self._by("components")
        mine = {c["id"]: c for c in self.out.get("components") or []}
        for name, c in new.items():
            ident = self.ident(name)
            if name not in old:
                if ident not in mine:
                    c = copy.deepcopy(c)
                    c.pop("definition", None)
                    self.out.setdefault("components", []).append({**c, "id": ident})
                    self.changes.append(f"{ident}: added ({c['type']})")
                continue
            was = old[name]
            for k in ("name", "description", "aliases", "geometry", "boundaries", "mounted_on"):
                if c.get(k) == was.get(k) or ident not in mine:
                    continue
                m = mine[ident]
                self.changes.append(f"{ident}: {k} changed")
                if k == "geometry":
                    body = ((c.get(k) or {}).get("alignment") or {}).get("body")
                    m.setdefault("geometry", {}).setdefault("alignment", {})["body"] = body or {}
                elif c.get(k) is None:
                    m.pop(k, None)
                else:
                    m[k] = self.ident(c[k]) if k == "mounted_on" else c[k]
        gone = {self.ident(n) for n in old if n not in new}
        for ident in sorted(gone):
            self.changes.append(f"{ident}: no longer on any path")

    def paths(self) -> None:
        old, new = self._by("paths")
        for name, p in new.items():
            ident = self.names["paths"].get(name, name)
            path = next((x for x in self.out.get("paths") or [] if x["id"] == ident), None)
            if path is None:
                p = copy.deepcopy(p)
                self.out.setdefault("paths", []).append({**p, "id": ident, "system": next(
                    (s["id"] for s in self.out.get("systems") or []), None), "placements": [
                    self._placement(x) for x in p["placements"]]})
                self.changes.append(f"path {ident}: added")
                continue
            was = old.get(name)
            if was is None:
                continue
            if p["placements"] != was["placements"]:
                # A place keeps its own id where the element is still there.
                mine: dict[str, list] = {}
                for x in path.get("placements") or []:
                    mine.setdefault(x if isinstance(x, str) else x["component"], []).append(x)
                rows = []
                for x in p["placements"]:
                    y = self._placement(x)
                    c = y if isinstance(y, str) else y["component"]
                    kept = mine[c].pop(0) if mine.get(c) else y
                    if isinstance(y, dict) and isinstance(kept, dict) or bool(
                            isinstance(y, dict) and y.get("reversed")) != bool(isinstance(kept, dict) and kept.get("reversed")):
                        kept = {**({"component": c} if isinstance(kept, str) else kept)}
                        kept.pop("reversed", None)
                        if isinstance(y, dict) and y.get("reversed"):
                            kept["reversed"] = True
                    rows.append(kept)
                path["placements"] = rows
                self.changes.append(f"path {ident}: its elements changed")
            for k in ("length", "topology"):
                if not _near(p.get(k), was.get(k)):
                    self.changes.append(f"path {ident}: {k} {_show(path.get(k))} → {_show(p.get(k))}")
                    path[k] = p[k]
        for name in old:
            if name not in new:
                self.changes.append(f"path {self.names['paths'].get(name, name)}: no longer in the file, kept as it was")

    def _placement(self, x: Any) -> Any:
        return self.ident(x) if isinstance(x, str) else {**{k: v for k, v in x.items() if k != "id"},
                                                         "component": self.ident(x["component"])}

    def values(self) -> None:
        old = {d["path"]: d for d in self.base["datasets"]}
        types = {c["id"]: c for c in self.out.get("components") or []}
        for d in self.fresh["datasets"]:
            was = old.get(d["path"], {"values": {}})
            path = self.names["paths"].get(d["path"], d["path"])
            mine = next((x for x in self.out.get("datasets") or [] if x["id"] == self.datasets.get(path)), None)
            if mine is None and d["values"] == was["values"]:
                continue
            if mine is None:
                mine = {**copy.deepcopy({k: v for k, v in d.items() if k != "values"}), "path": path, "values": {}}
                self.out.setdefault("datasets", []).append(mine)
                self.changes.append(f"dataset {mine['id']}: added")
            keys = self._keys(d["path"], path)
            for pid, v in d["values"].items():
                before = was["values"].get(pid)
                key, comp = keys.get(pid, (self.ident(pid), self.ident(pid)))
                row = mine["values"].get(key) or mine["values"].get(comp)
                if row is None:
                    row = mine["values"].setdefault(key, {})
                if before is None:
                    for k in ("s", "geometry", "physics", "expressions", "provenance"):
                        if v.get(k) is not None:
                            row[k] = copy.deepcopy(v[k])
                    if v.get("expressions"):
                        row["expressions"] = self._formulas(v["expressions"])
                    continue
                self._row(comp, key, row, before, v, types.get(comp) or {})
            if self.moved:
                self.changes.append(f"path {path}: {len(self.moved)} elements at another place, from {self.moved[0]}")
                self.moved = []
            for pid in was["values"]:
                if pid not in d["values"]:
                    key, comp = self._keys(d["path"], path, old=True).get(pid, (pid, pid))
                    mine["values"].pop(key, None)
            if any(v.get("geometry") for v in mine["values"].values()) and (
                    _places(was["values"]) != _places(d["values"])):
                self.relaid.append(mine["id"])

    def _keys(self, name: str, path: str, old: bool = False) -> dict[str, tuple]:
        """Placement ids of the file → (placement id, component) of the model, by order of use."""
        source = self.base if old else self.fresh
        theirs = next((p for p in source["paths"] if p["id"] == name), {"placements": []})["placements"]
        mine: dict[str, list] = {}
        for x in next((p for p in self.out["paths"] if p["id"] == path), {}).get("placements") or []:
            c = x if isinstance(x, str) else x["component"]
            mine.setdefault(c, []).append(x if isinstance(x, str) else x.get("id") or c)
        out = {}
        for x in theirs:
            c = x if isinstance(x, str) else x["component"]
            pid = c if isinstance(x, str) else x.get("id") or c
            ident = self.ident(c)
            out[pid] = (mine[ident].pop(0) if mine.get(ident) else ident, ident)
        return out

    def _formulas(self, rows: dict) -> dict:
        return {k: self._formula(t) for k, t in rows.items()}

    def _formula(self, text: str) -> str:
        back = self.names["variables"]
        return F.text(F.parse(text), lambda n: back.get(n, n), lambda c, p: (
            "SELF" if c == "SELF" else F.quote(self.ident(F.component_id(c)))) + f">{p}")

    def _row(self, comp: str, key: str, row: dict, was: dict, now: dict, component: dict) -> None:
        if not _near(was.get("s"), now.get("s")):
            self.moved.append(key)
            row["s"] = now.get("s")
        a, b = was.get("physics") or {}, now.get("physics") or {}
        ea, eb = was.get("expressions") or {}, now.get("expressions") or {}
        for k in dict.fromkeys([*b, *a]):
            if _near(a.get(k), b.get(k)):
                if ea.get(k) == eb.get(k):
                    continue
            to, value, formula = k, b.get(k), eb.get(k)
            physics = row.setdefault("physics", {})
            held = {**(component.get("parameters") or {}), **physics}
            if k in ("hkick", "vkick") and k not in held and "kick" in held:
                to = "kick"
            before = held.get(to)
            self.changes.append(f"{key}: {to} {_show(before)} → {_show(formula and self._formula(formula) or value)}")
            physics.pop(to, None) if value is None else physics.update({to: value})
            for rows in (row.get("expressions") or {}, component.get("expressions") or {}):
                rows.pop(to, None)
            if value is None and to in (component.get("parameters") or {}):
                component["parameters"].pop(to)
            if formula:
                row.setdefault("expressions", {})[to] = self._formula(formula)
            source = (now.get("provenance") or {}).get(k)
            (row.get("provenance") or {}).pop(to, None)
            row.setdefault("provenance", {})[to] = source or {"source": "pals", "file": self.fresh["conversion"]["file"]}

    def initial(self) -> None:
        old = {d["path"]: d.get("initial") or {} for d in self.base["datasets"]}
        for d in self.fresh["datasets"]:
            now, was = d.get("initial") or {}, old.get(d["path"], {})
            path = self.names["paths"].get(d["path"], d["path"])
            mine = next((x for x in self.out.get("datasets") or [] if x["id"] == self.datasets.get(path)), None)
            if now != was and mine is not None:
                mine["initial"] = {**(mine.get("initial") or {}), **now}
                self.changes.append(f"path {path}: what the beam starts from changed")

    def knobs(self) -> None:
        for key in ("variables", "controllers"):
            old, new = self._by(key)
            mine = {x["id"]: x for x in self.out.get(key) or []}
            for name, x in new.items():
                if x == old.get(name):
                    continue
                ident = self.names[key].get(name, name)
                x = {**copy.deepcopy(x), "id": ident}
                if x.get("expression"):
                    x["expression"] = self._formula(x["expression"])
                for c in x.get("controls") or []:
                    c["expression"] = self._formula(c["expression"])
                    if c.get("component"):
                        c["component"] = self.ident(c["component"])
                    if c.get("controller"):
                        c["controller"] = self.names["controllers"].get(c["controller"], c["controller"])
                if ident in mine:
                    if key == "variables":
                        self.changes.append(f"{ident}: {_show(mine[ident].get('value'))} → {_show(x.get('value'))}")
                        mine[ident].pop("expression", None)
                    else:
                        self.changes.append(f"{ident}: changed")
                    mine[ident].update(x)
                else:
                    self.changes.append(f"{ident}: added")
                    self.out.setdefault(key, []).append(x)
            gone = {self.names[key].get(n, n) for n in old if n not in new}
            if gone:
                self.out[key] = [x for x in self.out[key] if x["id"] not in gone]
                self.changes += [f"{x}: removed" for x in sorted(gone)]
        if self.fresh.get("adjustments") != self.base.get("adjustments"):
            self.changes.append("what a simulation should match changed")
            rows = copy.deepcopy(self.fresh.get("adjustments") or [])
            for a in rows:
                for v in a["vary"]:
                    v["components"] = [self.ident(c) for c in v["components"]]
                for t in a["targets"]:
                    if t.get("component"):
                        t["component"] = self.ident(t["component"])
                    if t.get("path"):
                        t["path"] = self.names["paths"].get(t["path"], t["path"])
            self.out["adjustments"] = rows

    def joins(self) -> None:
        a, b = self.base.get("connections") or [], self.fresh.get("connections") or []
        key = lambda x: json.dumps(x, sort_keys=True)  # noqa: E731
        if sorted(map(key, a)) == sorted(map(key, b)):
            return

        def ours(x: dict) -> dict:
            return {"kind": x["kind"], **{side: {"path": self.names["paths"].get(x[side]["path"], x[side]["path"]),
                    **({"component": self.ident(x[side]["component"])} if x[side].get("component") else {})}
                    for side in ("from", "to")}}
        have = self.out.get("connections") or []
        gone = [ours(x) for x in a if key(x) not in set(map(key, b))]
        kept = [x for x in have if not any(g["from"]["path"] == x["from"]["path"] and g["to"]["path"] == x["to"]["path"]
                                           for g in gone)]
        self.out["connections"] = kept + [ours(x) for x in b if key(x) not in set(map(key, a))]
        self.changes.append("how the paths join changed")


def _near(a: Optional[float], b: Optional[float]) -> bool:
    if isinstance(a, (int, float)) and isinstance(b, (int, float)):
        return abs(a - b) <= 1e-9 * max(1.0, abs(a), abs(b)) if a and b else a == b or abs(a - b) < 1e-15
    return a == b


def _show(v: Any) -> str:
    if v is None:
        return "nothing"
    if isinstance(v, float):
        return f"{v:.9g}"
    return str(v) if isinstance(v, (str, int)) else json.dumps(v)[:80]
