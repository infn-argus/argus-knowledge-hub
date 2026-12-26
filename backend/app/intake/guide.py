"""Guiding a person to a correct entry, with no model involved (§23.4, §23.11).

Each check says what is wrong or worth knowing, on which field, and how to
fix it; `next` is the one question worth asking now. The checks are the
rules the save would enforce anyway (required fields, identifier
uniqueness, the incident time) and the ones it cannot enforce but a
careful colleague would point out (a channel name typed as equipment, a
ticket that has probably been reported already).

Only what the person may read is ever named. A duplicate they cannot see
is reported as taken, never shown (I-ACL-1).
"""
from __future__ import annotations

import re
from difflib import SequenceMatcher
from typing import Optional

from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from app.i18n import built_in, tr
from app.intake import secrets
from app.models.asset import Asset
from app.models.schema import Schema

ERROR, WARNING, INFO, OK = "error", "warning", "info", "ok"
# What a control channel or PV looks like: LNF device codes (GUNSIP01,
# QUATB002, AC1HCR01) and colon-separated PV names (SPARC:VAC:GUNSIP01).
CHANNEL = re.compile(r"^(?=.*\d)[A-Z][A-Z0-9]{3,11}\d{2,3}$")
PV = re.compile(r"^[A-Z0-9_-]+(:[A-Z0-9_-]+){2,}$", re.I)
EQUIPMENT_ROOT, FUNCTIONAL_ROOT, CONTROL_ROOT = "Asset", "Functional Element", "Control Item"


def _check(level: str, message: str, field: Optional[str] = None, *, fix: Optional[dict] = None,
           links: Optional[list] = None, id: Optional[str] = None) -> dict:
    out = {"id": id or (field or "general"), "level": level, "message": message, "field": field}
    if fix:
        out["fix"] = fix
    if links:
        out["links"] = links
    return out


def _result(kind: str, checks: list[dict], steps: list[dict], questions: dict) -> dict:
    blocking = [c for c in checks if c["level"] == ERROR]
    nxt = None
    for c in blocking + [c for c in checks if c["level"] == WARNING]:
        if c.get("field") in questions:
            nxt = {"field": c["field"], "question": questions[c["field"]]}
            break
    return {"kind": kind, "ready": not blocking, "checks": checks, "steps": steps, "next": nxt}


def _words(text: str) -> list[str]:
    return [w for w in re.findall(r"[A-Za-z0-9]{4,}", text or "")][:6]


def _similarity(a: str, b: str) -> float:
    a, b = (a or "").lower().strip(), (b or "").lower().strip()
    if not a or not b:
        return 0.0
    ta, tb = set(re.findall(r"\w+", a)), set(re.findall(r"\w+", b))
    jaccard = len(ta & tb) / len(ta | tb) if ta | tb else 0.0
    return max(SequenceMatcher(None, a, b).ratio(), jaccard)


def _similar(rows, text: str, attr: str, threshold: float = 0.6, limit: int = 5) -> list:
    scored = [(r, _similarity(text, getattr(r, attr))) for r in rows]
    return [r for r, s in sorted(scored, key=lambda x: -x[1]) if s >= threshold][:limit]


# --------------------------------------------------------------------------- assets

LEDGER_POSITION = "Equipment Position"


def lineage(db: Session, schema: Schema) -> list[str]:
    names, seen, cur = [], set(), schema
    while cur is not None and cur.uid not in seen:
        seen.add(cur.uid)
        names.append(cur.name)
        cur = db.get(Schema, cur.parent_schema_uid) if cur.parent_schema_uid else None
    return names


def nature(db: Session, schema: Schema) -> str:
    """equipment | position | control | other: what a record of this type is."""
    names = lineage(db, schema)
    if EQUIPMENT_ROOT in names:
        return "equipment"
    # The ledger's own Position type (app.ledger.sources) sits outside the catalogue tree.
    if FUNCTIONAL_ROOT in names or (names and names[0] == LEDGER_POSITION):
        return "position"
    if CONTROL_ROOT in names:
        return "control"
    return "other"


def _usable(schema: Optional[Schema], workspace_id: str) -> bool:
    return schema is not None and schema.applies_to == "objects" and (
        schema.workspace_id == workspace_id or schema.is_global)


def _concrete_kinds(db: Session, schema: Schema, workspace_id: str, limit: int = 8) -> list[dict]:
    rows = [s for s in db.scalars(select(Schema).where(
        Schema.applies_to == "objects", Schema.is_concrete.is_(True),
        or_(Schema.workspace_id == workspace_id, Schema.is_global.is_(True))))]
    out = [s for s in rows if schema.name in lineage(db, s)[1:]]
    return [{"uid": s.uid, "name": s.name} for s in sorted(out, key=lambda s: s.name)[:limit]]


def _link(a: Asset) -> dict:
    return {"uid": a.uid, "key": a.key, "name": a.name, "path": f"/assets/{a.uid}"}


def guide_asset(db: Session, workspace_id: str, draft: dict, grants=None) -> dict:
    from app.ledger.cutover import authoritative
    from app.ledger.identity import _holders, strong_identifiers
    from app.services.attribute_validation import check_attributes, effective_attributes, is_required
    from app.services.visibility import asset_visible_in, visible_assets_clause
    checks: list[dict] = []
    questions = {
        "schema_uid": tr("What is it? For example an ion pump, a power supply, or a place in the machine."),
        "name": tr("What do people call it?"),
        "key": tr("Does it carry an identifier, such as a label? Otherwise leave the key blank and one is made."),
        "attributes.serial": tr("What is its serial number? It is usually on the nameplate."),
        "attributes.manufacturer": tr("Who made it?"),
        "attributes.equipment_class": tr("What kind of equipment is it, in a word or two?"),
    }
    name, key = (draft.get("name") or "").strip(), (draft.get("key") or "").strip()
    own = draft.get("uid")                       # editing: the record is not its own duplicate
    attrs = dict(draft.get("attributes") or {})
    schema = db.get(Schema, draft.get("schema_uid")) if draft.get("schema_uid") else None
    kind = None
    steps = {"type": False, "identity": False, "identifiers": None, "details": False, "duplicates": True}

    # 1. What it is.
    if schema is None:
        checks.append(_check(ERROR, tr("Choose what this is."), "schema_uid"))
    elif not _usable(schema, workspace_id):
        checks.append(_check(ERROR, tr("This type cannot be used in this workspace."), "schema_uid"))
        schema = None
    elif not schema.is_concrete:
        kinds = _concrete_kinds(db, schema, workspace_id)
        checks.append(_check(ERROR, tr("{type} is a category. Choose one of its kinds: {kinds}.", type=built_in(schema.name),
                                kinds=", ".join(built_in(k["name"]) for k in kinds)) if kinds
                             else tr("{type} is a category. Choose one of its kinds.", type=built_in(schema.name)),
                             "schema_uid", fix={"field": "schema_uid", "options": kinds} if kinds else None))
    else:
        steps["type"] = True
        kind = nature(db, schema)
        explain = {
            "equipment": tr("{type}: a physical unit, the box with a serial number. Where it is installed is recorded "
                            "separately, as an Installation at a Position, so the unit keeps its history when it moves.",
                            type=built_in(schema.name)),
            "position": tr("{type}: a place or function in the machine. It stays when the equipment filling it is swapped.",
                           type=built_in(schema.name)),
            "control": tr("{type}: a control-system record, not a physical unit.", type=built_in(schema.name)),
        }.get(kind)
        if explain:
            checks.append(_check(INFO, explain, "schema_uid", id="nature"))

    # 2. Name and key.
    if not name:
        checks.append(_check(ERROR, tr("Give it a name."), "name"))
    if not key:
        from app.services import asset_keys
        checks.append(_check(INFO, tr("It will get the key {key} when saved, unless you type one, such as the label on it.",
                                   key=asset_keys.preview(db, workspace_id, schema)), "key", id="generated-key"))
    else:
        taken = db.scalar(select(Asset).where(Asset.key == key))
        if taken is not None and taken.uid != own:
            if asset_visible_in(taken, workspace_id, grants):
                checks.append(_check(ERROR, tr("The key {key} already belongs to {name}. Is this the same thing? Open it "
                                               "instead of creating a second record.", key=key, name=taken.name), "key",
                                     links=[_link(taken)]))
            else:
                checks.append(_check(ERROR, tr("The key {key} is already taken.", key=key), "key"))
    if name and not any(c["field"] in ("name", "key") and c.get("level") != INFO for c in checks):
        steps["identity"] = True

    # A channel or PV typed as a physical unit (§23.5).
    if kind == "equipment":
        for label, value in (("name", name), ("key", key)):
            if value and (CHANNEL.match(value) or PV.match(value)):
                channel = db.scalar(select(Asset).where(Asset.key == value, Asset.type.in_(
                    ("Control Device", "IOC")), visible_assets_clause(workspace_id, grants)))
                checks.append(_check(
                    WARNING, tr("“{value}” looks like a control-channel name. A channel names a place in the machine (a "
                                "Position), not the unit installed there. Give the unit its own name or label, and record "
                                "where it is installed separately.", value=value), label, id=f"channel-{label}",
                    links=[_link(channel)] if channel else None))
                break

    # 3. Other Equipment needs a class (I-CAT-1).
    if schema is not None and schema.name == "Other Equipment":
        from app.services import equipment_classes as ec
        cls = attrs.get("equipment_class")
        if not cls or cls == ec.UNCLASSIFIED:
            options = [c.name for c in ec.vocabulary(db) if c.status == "active" and c.name != ec.UNCLASSIFIED]
            checks.append(_check(WARNING, tr("Say what kind of equipment it is. Unclassified equipment is hard to find and "
                                             "counts against the catalogue."), "attributes.equipment_class",
                                 fix={"field": "attributes.equipment_class", "options": options[:20]} if options else None))

    # 4. Required and invalid attributes.
    if schema is not None and schema.is_concrete:
        required_missing = []
        for attr in effective_attributes(db, schema):
            k = attr.get("key") or attr.get("name")
            if attr.get("required") and attrs.get(k) in (None, "", []):
                required_missing.append(k)
                questions.setdefault(f"attributes.{k}", tr("What is its {field}?", field=built_in(attr.get("name") or k)))
                checks.append(_check(ERROR, tr("{field} is required.", field=built_in(attr.get("name") or k)), f"attributes.{k}"))
        for msg in check_attributes(db, schema, {k: v for k, v in attrs.items() if v not in (None, "")},
                                    workspace_id, Asset, exclude_uid=own, skip_unique=False):
            if not is_required(msg):
                checks.append(_check(ERROR, msg, None, id=f"attr-{len(checks)}"))
        steps["details"] = not required_missing

    # 5. Identifiers: normalized, and not held by another record (I-ID-1, D4).
    if kind == "equipment":
        steps["identifiers"] = False
        mac = attrs.get("mac")
        if isinstance(mac, str) and mac.strip() and mac != mac.strip().lower().replace("-", ":"):
            checks.append(_check(INFO, tr("MAC addresses are stored lower case with colons."), "attributes.mac",
                                 fix={"field": "attributes.mac", "value": mac.strip().lower().replace("-", ":")}))
        for field in ("serial", "inventory_number"):
            v = attrs.get(field)
            if isinstance(v, str) and v != v.strip():
                checks.append(_check(INFO, tr("Leading or trailing spaces removed."), f"attributes.{field}",
                                     fix={"field": f"attributes.{field}", "value": v.strip()}))
        ids = strong_identifiers(attrs, schema.name if schema is not None else None)
        if attrs.get("serial") and not attrs.get("manufacturer"):
            checks.append(_check(WARNING, tr("A serial number identifies a unit only together with its manufacturer. "
                                             "Add the manufacturer."), "attributes.manufacturer"))
        if attrs.get("serial") and not attrs.get("manufacturer") and isinstance(attrs["serial"], str):
            # Not yet an identifier, but the same number on another record of this workspace is worth a look
            # before the manufacturer is filled in.
            same = [h for h in db.scalars(select(Asset).where(
                Asset.workspace_id == workspace_id, Asset.attributes["serial"].astext == attrs["serial"].strip(),
                Asset.record_status != "Retired").limit(4)) if h.uid != own]
            if same:
                checks.append(_check(WARNING, tr("{name} has the same serial number. If it is the same unit, open it; a unit "
                                                 "has one record.", name=same[0].name), "attributes.serial",
                                     links=[_link(h) for h in same[:3]], id="serial-seen"))
        if not ids and not attrs.get("serial"):
            checks.append(_check(WARNING, tr("No serial number or inventory number yet. Without one, this unit cannot be told "
                                             "apart from others of the same model. Add it if the unit has a label."), "attributes.serial", id="identifiers"))
        strict = authoritative(db, workspace_id, "objects")
        for ident, value in ids:
            holders = _holders(db, ident, value, exclude=own)
            if not holders:
                continue
            seen = [h for h in holders if asset_visible_in(h, workspace_id, grants)]
            label = built_in(ident.replace("_", " ").capitalize())
            label = label[0].lower() + label[1:]
            shown = value.split("|")[-1]
            if seen:
                checks.append(_check(ERROR if strict else WARNING,
                                     tr("{name} already has {label} {value}. If it is the same unit, open it; a unit has "
                                        "one record.", name=seen[0].name, label=label, value=shown)
                                     + ("" if strict else " " + tr("Saving anyway opens a duplicate review.")), f"attributes.{ident}", links=[_link(h) for h in seen[:3]],
                                     id=f"ident-{ident}"))
            else:
                checks.append(_check(ERROR if strict else WARNING, tr("The {label} {value} is already recorded on a record you cannot see. Ask its "
                                        "owner before creating another.", label=label, value=shown),
                                     f"attributes.{ident}", id=f"ident-{ident}"))
        steps["identifiers"] = bool(ids) and not any(c["id"].startswith("ident-") for c in checks)
        # The same number on another record is as much "already recorded" as the same name.
        if any(c["id"].startswith("ident-") or c["id"] == "serial-seen" for c in checks):
            steps["duplicates"] = False

    # 6. Probably already recorded.
    if name and schema is not None:
        rows = list(db.scalars(select(Asset).where(
            visible_assets_clause(workspace_id, grants), Asset.type == schema.name,
            Asset.record_status.notin_(("Retired", "Merged")),
            or_(*[Asset.name.ilike(f"%{w}%") for w in _words(name)] or [Asset.name.ilike(name)])).limit(200)))
        rows = [r for r in rows if r.key != key and r.uid != own]
        similar = _similar(rows, name, "name", threshold=0.75)
        if similar:
            steps["duplicates"] = False
            checks.append(_check(WARNING, tr("Similar records already exist. Check it is not one of these."),
                                 "name", links=[_link(a) for a in similar], id="similar"))

    order = [("type", tr("What it is")), ("identity", tr("Name and key")),
             ("identifiers", tr("Serial or inventory number")),
             ("details", tr("Required details")), ("duplicates", tr("Not already recorded"))]
    step_list = [{"id": i, "label": label, "done": steps[i]} for i, label in order if steps[i] is not None]
    out = _result("asset", checks, step_list, questions)
    # A network port is offered for equipment that is on a network (services/network_companions).
    from app.models.schema import Schema as _Schema
    from app.services import network_companions
    out["network_port"] = network_companions.offer(
        db, workspace_id, db.get(_Schema, draft.get("schema_uid")) if draft.get("schema_uid") else None)
    return out


# --------------------------------------------------------------------------- tickets

def guide_ticket(db: Session, workspace_id: str, draft: dict, grants=None) -> dict:
    from app.ledger.tickets import OccurrenceRequired, is_incident_type, validate_occurrence
    from app.models.issue import Issue
    from app.services.attribute_validation import check_attributes, is_required
    from app.services.visibility import asset_visible_in, visible_issues_clause
    checks: list[dict] = []
    questions = {
        "title": tr("In one line, what is wrong?"),
        "description": tr("What did you see, when, and what have you already tried?"),
        "asset_uid": tr("Which equipment or place is affected?"),
        "attributes.occurred_from": tr("When did it happen? The day is enough if you do not know the time."),
        "schema_uid": tr("What kind of ticket is it: a fault, a request, a task?"),
    }
    title, description = (draft.get("title") or "").strip(), (draft.get("description") or "").strip()
    attrs = dict(draft.get("attributes") or {})
    schema = db.get(Schema, draft.get("schema_uid")) if draft.get("schema_uid") else None
    steps = {"what": bool(title), "detail": len(description) >= 20, "subject": bool(draft.get("asset_uid")),
             "when": True, "duplicates": True}

    if not title:
        checks.append(_check(ERROR, tr("Say in one line what is wrong."), "title"))
    if len(description) < 20:
        checks.append(_check(WARNING, tr("Describe what you saw, when it started, and what you already tried. "
                             "It is what the person picking this up needs first."), "description"))
    kinds = db.scalar(select(Schema.uid).where(Schema.applies_to == "tickets", or_(
        Schema.workspace_id == workspace_id, Schema.is_global.is_(True))).limit(1))
    if schema is None and kinds:
        checks.append(_check(WARNING, tr("Choose the kind of ticket, so it follows the right workflow."),
                             "schema_uid"))
    if schema is not None and is_incident_type(db, schema.uid):
        steps["when"] = False
        try:
            validate_occurrence(db, schema.uid, attrs)
            steps["when"] = True
        except OccurrenceRequired:
            checks.append(_check(ERROR, tr("Say when the incident happened. The day is enough if you do not know the time."),
                                 "attributes.occurred_from"))
    if schema is not None:
        for msg in check_attributes(db, schema, {k: v for k, v in attrs.items() if v not in (None, "")},
                                    workspace_id, Issue, skip_unique=True):
            if not is_required(msg):
                checks.append(_check(ERROR, msg, None, id=f"attr-{len(checks)}"))

    if not draft.get("asset_uid"):
        from app.services.text_links import objects_mentioned
        found = objects_mentioned(db, workspace_id, title, description)
        links = []
        for f in found[:5]:
            a = db.get(Asset, f["uid"])
            if a is not None and asset_visible_in(a, workspace_id, grants):
                links.append({**_link(a), "matched_on": f["matched_on"]})
        checks.append(_check(WARNING, tr("Say which equipment or place is affected, so the ticket appears on its "
                             "record and in its history.") + (" " + tr("The report mentions:") if links else ""),
                             "asset_uid", links=links or None,
                             fix={"field": "asset_uid", "options": links} if links else None))
    else:
        a = db.get(Asset, draft["asset_uid"])
        if a is None or not asset_visible_in(a, workspace_id, grants):
            checks.append(_check(ERROR, tr("The affected record does not exist here."), "asset_uid"))
            steps["subject"] = False

    if title:
        rows = list(db.scalars(select(Issue).where(
            Issue.workspace_id == workspace_id, visible_issues_clause(grants), Issue.deleted_at.is_(None),
            Issue.closed_at.is_(None),
            or_(*[Issue.title.ilike(f"%{w}%") for w in _words(title)] or [Issue.title.ilike(title)])).limit(200)))
        if draft.get("asset_uid"):
            same = [r for r in rows if r.asset_uid == draft["asset_uid"]]
            rows = same + [r for r in rows if r not in same]
        rows = [r for r in rows if r.uid != draft.get("uid")]
        similar = _similar(rows, title, "title", threshold=0.6)
        if similar:
            steps["duplicates"] = False
            checks.append(_check(WARNING, tr("Open tickets look similar. If one is the same problem, add to it "
                                 "instead of opening another."), "title", id="similar",
                                 links=[{"uid": i.uid, "key": i.uid[:8], "name": i.title,
                                         "path": f"/tickets/{i.uid}"} for i in similar]))

    found = secrets.scan(f"{title}\n{description}")
    if found:
        checks.append(_check(ERROR, tr("The text contains what looks like a password or key. Remove it: "
                             "secrets are never stored in tickets."), "description", id="secret"))

    order = [("what", tr("What is wrong")), ("detail", tr("What you saw")), ("subject", tr("What is affected")),
             ("when", tr("When it happened")), ("duplicates", tr("Not already reported"))]
    return _result("ticket", checks, [{"id": i, "label": l, "done": steps[i]} for i, l in order], questions)


# --------------------------------------------------------------------------- documents

def guide_document(db: Session, workspace_id: str, draft: dict, grants=None) -> dict:
    from app.models.document import Document
    from app.services.document_codes import next_code
    checks: list[dict] = []
    questions = {
        "title": tr("What is the document called?"),
        "document_type_uid": tr("What kind of document is it: a procedure, a drawing, a report?"),
        "body_markdown": tr("What should it say? Describe it and a draft can be written for you."),
    }
    title = (draft.get("title") or "").strip()
    body = draft.get("body_markdown") or ""
    type_uid, code = draft.get("document_type_uid"), (draft.get("code") or "").strip()
    steps = {"title": bool(title), "type": bool(type_uid), "content": bool(body.strip()), "duplicates": True,
             "safe": True}

    if not title:
        checks.append(_check(ERROR, tr("Give the document a title."), "title"))
    if not type_uid:
        checks.append(_check(WARNING, tr("Choose the kind of document. It sets its code, its approval route and "
                             "how long it is kept."), "document_type_uid"))
    elif db.get(Schema, type_uid) is None:
        checks.append(_check(ERROR, tr("That document type does not exist."), "document_type_uid"))
    if code:
        if db.scalar(select(Document.uid).where(Document.code == code, Document.uid != (draft.get("uid") or ""))):
            checks.append(_check(ERROR, tr("The code {code} is already used. Leave it empty to get the next "
                                                "free one.", code=code), "code"))
    else:
        checks.append(_check(INFO, tr("It will be numbered {code}.", code=next_code(db, workspace_id, type_uid)), "code",
                             id="code-preview"))
    if not body.strip():
        checks.append(_check(INFO, tr("The document has no content yet."), "body_markdown"))

    if title:
        rows = list(db.scalars(select(Document).where(
            Document.workspace_id == workspace_id, Document.confidentiality != "riservato",
            or_(*[Document.title.ilike(f"%{w}%") for w in _words(title)] or [Document.title.ilike(title)])
        ).limit(200)))
        rows = [r for r in rows if r.uid != draft.get("uid")]
        similar = _similar(rows, title, "title", threshold=0.7)
        if similar:
            steps["duplicates"] = False
            checks.append(_check(WARNING, tr("Documents with similar titles exist. If one of them is this "
                                 "document, add a revision to it instead."), "title", id="similar",
                                 links=[{"uid": d.uid, "key": d.code, "name": d.title,
                                         "path": f"/documents/{d.uid}"} for d in similar]))

    if secrets.scan(f"{title}\n{body}"):
        steps["safe"] = False
        checks.append(_check(ERROR, tr("The document contains what looks like a password or key. Remove it: "
                             "secrets are never stored in documents."), "body_markdown", id="secret"))
    if body.strip():
        from app.services.text_links import objects_mentioned
        from app.services.visibility import asset_visible_in
        links = []
        for f in objects_mentioned(db, workspace_id, title, body)[:8]:
            a = db.get(Asset, f["uid"])
            if a is not None and asset_visible_in(a, workspace_id, grants):
                links.append(_link(a))
        if links:
            checks.append(_check(INFO, tr("It mentions these records. Link the ones it describes."), None,
                                 id="mentions", links=links))

    order = [("title", tr("Title")), ("type", tr("Kind of document")), ("content", tr("Content")),
             ("duplicates", tr("Not already recorded")), ("safe", tr("No secrets"))]
    return _result("document", checks, [{"id": i, "label": l, "done": steps[i]} for i, l in order], questions)


GUIDES = {"asset": guide_asset, "ticket": guide_ticket, "document": guide_document}
