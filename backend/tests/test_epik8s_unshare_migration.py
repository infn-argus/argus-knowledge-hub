"""The data correction that takes the "shared with every workspace" flag off IT equipment an EPIK8s import kept in
the beamline's own workspace (alembic 4a7d2c9e1b35), and leaves it where another workspace needs it."""
import importlib.util
import secrets
import uuid
from pathlib import Path

from sqlalchemy import text

from app.db import SessionLocal
from app.models.asset import Asset, Relation
from app.models.import_config import ImportConfig
from app.models.schema import Schema
from app.models.workspace import Workspace

MIGRATION = Path(__file__).resolve().parents[1] / "alembic/versions/4a7d2c9e1b35_epik8s_own_equipment_unshared.py"


def _unshare_sql() -> str:
    spec = importlib.util.spec_from_file_location("m4a7d", MIGRATION)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod.UNSHARE


def test_own_equipment_stops_being_shared_and_what_others_use_stays():
    t = secrets.token_hex(3)
    own, kept, other, plain = f"un-own-{t}", f"un-it-{t}", f"un-far-{t}", f"un-plain-{t}"
    db = SessionLocal()
    try:
        db.add_all([Workspace(id=w, name=w) for w in (own, kept, other, plain)])
        db.flush()
        db.add(Schema(uid=f"un-sc-{t}", workspace_id=own, name="Serial Converter", attributes=[], is_global=True))
        db.flush()
        db.add_all([
            ImportConfig(uid=str(uuid.uuid4()), workspace_id=own, name="epik8s", source="epik8s",
                         params={"it_workspace": own}),
            ImportConfig(uid=str(uuid.uuid4()), workspace_id=kept, name="epik8s", source="epik8s",
                         params={"it_workspace": f"site-it-{t}"}),
        ])

        def box(ws, name, source="EPIK8s", uid=None):
            a = Asset(uid=uid or f"epik8s-{secrets.token_hex(6)}", workspace_id=ws, schema_uid=f"un-sc-{t}", key=f"{name}-{t}",
                      name=name, type="Serial Converter", is_global=True, attributes={"argus_source": source})
            db.add(a)
            return a
        lone = box(own, "lone")
        linked = box(own, "linked")
        theirs = box(other, "theirs", uid=f"x-{secrets.token_hex(6)}")
        elsewhere_it = box(kept, "elsewhere")
        manual = box(plain, "manual")
        by_hand = box(own, "by-hand", source="manual")
        db.flush()
        db.add(Relation(workspace_id=other, from_asset_uid=theirs.uid, relation_type="connects to", to_asset_uid=linked.uid))
        db.flush()
        db.execute(text(_unshare_sql()))
        db.expire_all()
        flags = {a.name: db.get(Asset, a.uid).is_global for a in (lone, linked, elsewhere_it, manual, by_hand)}
        assert flags == {"lone": False,           # its beamline's own, nobody else's
                         "linked": True,          # another workspace links to it
                         "elsewhere": True,       # that import keeps IT equipment in another workspace
                         "manual": True,          # no EPIK8s import there
                         "by-hand": True}         # not made by the import
    finally:
        db.rollback()
        db.close()
