"""The Geometry Library's resolver (docs/3d-architecture.md §3.1): for an entity and a representation, the first
geometry that exists of

    1. a definition on the record itself            (scope asset)
    2. a definition on its product model            (scope product_model, through its `instance of` relation)
    3. a definition on its type, up the type tree   (scope asset_type)
    4. the built-in template for what it is         (parametric: a rack, a desk, a beam element…)
    5. the generic box of its layer                 (generic)

Only confirmed definitions count, and a product model's only when the viewer may see that model. Definitions are
read in a few queries per scene (`prefetch`), not per entity.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Callable, Iterable, Optional

from app.scene import expr, fit, models, templates
from app.scene.bounds import bounds


# The built-in template of a type (and of the types below it), with the attributes it reads from the record.
TYPE_TEMPLATES: dict[str, tuple[str, tuple[str, ...]]] = {
    "Air Conditioner": ("air_conditioner", ("unit_kind",)),
    "Radiator": ("radiator", ("n_sections",)),
    "Boiler": ("boiler", ()),
    "Fan Coil Unit": ("fan_coil", ()),
    "Distribution Panel": ("distribution_panel", ()), "Fire Alarm Panel": ("distribution_panel", ()),
    "Emergency Lighting Unit": ("emergency_light", ()),
}


# As such things are built, where the scene is looked at closely (the `detailed` representation): by the built-in
# template of the usual drawing, or by type.
DETAILED = {"beam_element": "beam_element_detailed", "rack": "rack_detailed", "rack_unit": "rack_unit_detailed",
            "desk": "desk_detailed"}
DETAILED_TYPES = {
    "Klystron": "klystron_detailed", "Modulator": "modulator_detailed", "RF Station": "rf_station_detailed",
    "Waveguide Section": "waveguide_detailed", "Low-Level RF Unit": "cabinet_detailed", "Power Supply": "cabinet_detailed",
    "Vacuum Controller": "cabinet_detailed", "Ion Pump": "ion_pump_detailed", "Vacuum Valve": "vacuum_valve_detailed",
    "Vacuum Gauge": "vacuum_gauge_detailed", "Optical Table": "optical_table_detailed", "Laser System": "laser_detailed",
    "Laser Oscillator": "laser_detailed", "Tank": "tank_detailed", "Dewar": "tank_detailed",
    "Shielding Element": "shielding_detailed", "Camera": "camera_detailed",
    "Survey Reference Point": "survey_point_detailed", "Switchboard": "cabinet_detailed", "UPS": "cabinet_detailed",
    "Electronics Crate": "cabinet_detailed", "Interlock Unit": "cabinet_detailed", "PLC": "cabinet_detailed",
    "Fire Extinguisher": "extinguisher_detailed", "Safety Equipment": "emergency_stop_detailed",
    "HVAC Equipment": "cooling_unit_detailed", "Fire Suppression System": "tank_detailed",
    "Chiller": "chiller_detailed", "Water Pump": "pump_detailed", "Heat Exchanger": "heat_exchanger_detailed",
    "Transformer": "transformer_detailed", "Air Handling Unit": "air_handler_detailed",
    "Distribution Panel": "distribution_panel_detailed", "Fire Alarm Panel": "fire_panel_detailed", "Door": "door_detailed",
}
DETAILED_KINDS = {("IT Peripheral", "peripheral_kind", "display wall"): "video_wall_detailed"}   # by what a record says it is
DETAILED_READS = {"door_detailed": ("door_kind",)}      # the attributes a detailed template reads from the record
NOT_ON_A_POST = {"Door", "Overhead Crane"}       # what a small device's stand would misrepresent


@dataclass
class Resolved:
    template: Optional[dict]                 # the template evaluated, or None for literal parts
    params: dict[str, Any]
    resolved_from: str                       # asset | product_model | asset_type | parametric | generic
    representation: str = "schematic"
    definition: Optional[dict] = None        # {"uid", "version", "scope", "target"} when from a definition
    parts: Optional[list] = None             # literal parts of a definition, instead of a template
    dims: Optional[dict] = None              # a definition's own dimensions, over the template's
    points: list = field(default_factory=list)
    materials: Optional[dict] = None
    model: Optional[dict] = None             # an uploaded model (models.py), drawn instead of the template's parts

    def compiled_parts(self) -> list[dict]:
        if self.model:
            return [models.part(self.model, self.template["id"], bounds(templates.parts(self.template, self.params)), self.dims)]
        if self.parts is not None:
            return list(self.parts)
        parts = templates.parts(self.template, self.params)
        if self._sized():
            box = bounds(parts)
            if box:
                parts = fit.fitted(parts, self.dims, box, self.template["id"] in fit.CENTRED)
        body = (self.materials or {}).get("default") or {}
        if body.get("colour") and parts:
            big = max((p for p in parts if "size" in p), key=lambda p: p["size"][0] * p["size"][1] * p["size"][2], default=None)
            if big is not None:                       # its body: the largest of its parts
                parts = [{**p, "colour": body["colour"]} if p is big else p for p in parts]
        return parts

    def _sized(self) -> bool:
        return bool(self.dims) and self.template is not None and self.template["id"] not in fit.OWN_MEASURE

    def compiled_dims(self) -> Optional[dict]:
        if self.model:
            return dict(zip(("w", "h", "d"), self.compiled_parts()[0]["size"]))
        own = templates.dims(self.template, self.params) if self.template else None
        if self.dims and (self.template is None or self._sized()):
            return {**(own or {}), **{k: float(self.dims[k]) for k in ("w", "h", "d") if self.dims.get(k)}}
        return own

    def ref(self) -> str:
        return templates.ref(self.template) if self.template and not self.model else f"definition:{self.definition['uid']}"


class Library:
    """Resolves geometry for the records of one scene. Without a database (fixtures), only 4 and 5 apply."""

    def __init__(self, db=None, may: Optional[Callable] = None):
        self.db, self.may = db, may
        self._assets: dict[str, Any] = {}
        self._defs: dict[tuple[str, str, str, str], Any] = {}      # (scope, workspace, target, representation)
        self._model_of: dict[str, str] = {}
        self._lineage: dict[str, list[tuple[str, str]]] = {}        # asset uid → [(workspace, type name)]
        self._files: set[str] = set()                               # the uploaded models that are still there

    # ------------------------------------------------------------------ loading

    def prefetch(self, uids: Iterable[str]) -> None:
        if self.db is None:
            return
        from sqlalchemy import select

        from app.models.asset import Asset, Relation
        from app.models.geometry import GeometryDefinition
        from app.models.schema import Schema

        uids = {u for u in uids if u and u not in self._assets}
        if not uids:
            return
        for a in self.db.scalars(select(Asset).where(Asset.uid.in_(uids))):
            self._assets[a.uid] = a
        for r in self.db.scalars(select(Relation).where(Relation.from_asset_uid.in_(uids),
                                                       Relation.relation_type == "instance of")):
            self._model_of.setdefault(r.from_asset_uid, r.to_asset_uid)
        schemas: dict[str, Any] = {}
        for uid in uids:
            a = self._assets.get(uid)
            chain, seen, sid = [], set(), a.schema_uid if a else None
            while sid and sid not in seen:
                seen.add(sid)
                s = schemas.get(sid) or self.db.get(Schema, sid)
                if s is None:
                    break
                schemas[sid] = s
                chain.append((s.workspace_id, s.name))
                sid = s.parent_schema_uid
            if a is not None and not chain and a.type:
                chain = [(a.workspace_id, a.type)]
            self._lineage[uid] = chain
        targets = uids | set(self._model_of.values()) | {name for c in self._lineage.values() for _, name in c}
        for d in self.db.scalars(select(GeometryDefinition).where(GeometryDefinition.state == "confirmed",
                                                                  GeometryDefinition.target.in_(targets))):
            self._defs[(d.scope, d.workspace_id, d.target, d.representation)] = d
        files = {f for d in self._defs.values() if (f := ((d.body or {}).get("model") or {}).get("attachment"))} - self._files
        if files:
            from app.models.attachment import Attachment
            self._files |= set(self.db.scalars(select(Attachment.uid).where(Attachment.uid.in_(files))))
        models = set(self._model_of.values()) - set(self._assets)
        for a in self.db.scalars(select(Asset).where(Asset.uid.in_(models))) if models else ():
            self._assets[a.uid] = a

    # ------------------------------------------------------------------ resolving

    def resolve(self, uid: Optional[str], template_id: str, params: dict[str, Any],
                representation: str = "schematic") -> Resolved:
        """The geometry of record `uid` (None: not a record), falling back to the built-in `template_id` with
        `params` (the record's own numbers)."""
        if template_id == "generic" and uid:
            template_id, params = self._of_type(uid) or (template_id, params)
        found = self._definition(uid, representation) if uid else None
        if found is not None:
            d, level = found
            return self._from_definition(d, level, uid, template_id, params, representation)
        # Nothing defined for this representation: the built-in template, in its own (schematic) representation.
        tpl = templates.get(template_id)
        return Resolved(tpl, params, "generic" if template_id == "generic" else "parametric", tpl["representation"])

    def detail(self, uid: Optional[str], res: Resolved) -> Optional[Resolved]:
        """The detailed drawing of what `res` draws, when there is one. What was given a size, a model or a drawing of
        its own is drawn as that says, near or far."""
        if res.definition is not None or res.template is None:
            return None
        tid, params = DETAILED.get(res.template["id"]), res.params
        if tid is None and res.template["id"] in ("generic", "distribution_panel"):
            tid = next((DETAILED_TYPES[n] for _, n in self._lineage.get(uid or "", []) if n in DETAILED_TYPES), None)
            values = getattr(self._assets.get(uid or ""), "attributes", None) or {}
            tid = next((t for (n, k, v), t in DETAILED_KINDS.items() if str(values.get(k) or "").strip().lower() == v
                        and any(n == x for _, x in self._lineage.get(uid or "", []))), tid)
            params = {k: values[k] for k in DETAILED_READS.get(tid, ()) if values.get(k) is not None}
            if tid is None and uid and res.template["id"] == "generic" and res.params.get("layer") == "devices" and \
                    not NOT_ON_A_POST & {n for _, n in self._lineage.get(uid, [])}:
                tid = "instrument_detailed"
        return Resolved(templates.get(tid), params, res.resolved_from, "detailed") if tid else None

    def _of_type(self, uid: str) -> Optional[tuple[str, dict]]:
        """The template of the record's type, the nearest one up the type tree, with the record's own values."""
        a = self._assets.get(uid)
        for _, name in self._lineage.get(uid, []):
            if name in TYPE_TEMPLATES:
                tid, keys = TYPE_TEMPLATES[name]
                values = (a.attributes or {}) if a is not None else {}
                own = {k: values[k] for k in keys if values.get(k) is not None}
                if isinstance(own.get("unit_kind"), str):       # "Outdoor unit" on a record, `outdoor` in the template
                    own["unit_kind"] = own["unit_kind"].strip().lower().split(" ")[0]
                return tid, own
        return None

    def _definition(self, uid: str, representation: str):
        a = self._assets.get(uid)
        if a is None:
            return None
        d = self._defs.get(("asset", a.workspace_id, uid, representation))
        if d is not None:
            return d, "asset"
        model = self._model_of.get(uid)
        m = self._assets.get(model) if model else None
        if m is not None and m.deleted_at is None and (self.may is None or self.may(m)):
            d = self._defs.get(("product_model", m.workspace_id, model, representation))
            if d is not None:
                return d, "product_model"
        for ws, name in self._lineage.get(uid, []):
            d = self._defs.get(("asset_type", ws, name, representation)) or \
                self._defs.get(("asset_type", a.workspace_id, name, representation))
            if d is not None:
                return d, "asset_type"
        return None

    def _from_definition(self, d, level: str, uid: str, template_id: str, params: dict, representation: str) -> Resolved:
        a = self._assets.get(uid)
        record = {"uid": a.uid, "key": a.key, "name": a.name, "type": a.type, "attributes": a.attributes or {}} if a else {}
        body = d.body or {}
        meta = {"uid": d.uid, "version": d.version, "scope": d.scope, "target": d.target}
        common = dict(resolved_from=level, representation=representation, definition=meta, dims=d.dims,
                      points=list(d.points or []), materials=d.materials)
        if "parts" in body:
            return Resolved(None, {}, parts=_checked_parts(body["parts"]), **common)
        tpl = templates.get(body.get("template") or template_id)
        merged = dict(params) if tpl["id"] == template_id else {}
        env = {"record": record, "default": params}
        for k, v in (body.get("params") or {}).items():
            merged[k] = expr.evaluate(v[1:], env) if isinstance(v, str) and v.startswith("=") else v
        model = body.get("model")
        if model and tpl["id"] not in models.KEEPS_OWN and model.get("attachment") in self._files:
            common["model"] = model              # its file deleted: drawn as it would be without one
        return Resolved(tpl, merged, **common)


def _checked_parts(parts: list) -> list[dict]:
    out = []
    for p in parts or []:
        if not isinstance(p, dict) or p.get("prim") not in templates.PRIMS:
            raise templates.TemplateError("a definition's part needs a known prim")
        out.append(dict(p))
    return out
