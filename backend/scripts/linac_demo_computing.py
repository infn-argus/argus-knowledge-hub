"""Adds to the Valmora linac demo its GPU cluster and storage, what cools and powers them, its control room, the fire and emergency
equipment, the 3D tour (docs/3d-architecture.md §16) and the ways to walk (§6).

Run inside the API container. The bundle that is distributed, on an EMPTY database (it is migrated here):

    PYTHONPATH=/app python scripts/linac_demo_computing.py <bundle dir> <output dir>

or a workspace the demo was already imported into with its own identifiers:

    PYTHONPATH=/app python scripts/linac_demo_computing.py --into <workspace id>

Run again it changes nothing. The new racks' units are in scripts/demo_rack_layouts/medium-linac.json; the tour is in
scripts/demo_tours/medium-linac.json, the ways in scripts/demo_ways/medium-linac.json. Everything is synthetic.
"""
import json
import shutil
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
INTO = sys.argv[2] if sys.argv[1] == "--into" else None
SRC, OUT = (None, None) if INTO else (Path(sys.argv[1]), Path(sys.argv[2]))
ACTOR = "ARGUS demo authors"
KW = ["synthetic-demo"]
ACC, ADM = "9725cd2b-a190-4a3c-a088-14c6482c1642", "c7d11122-0287-4b0b-bb19-c965474708de"

if not INTO:
    subprocess.run(["alembic", "upgrade", "head"], check=True, cwd="/app", capture_output=True)

from sqlalchemy import select, text  # noqa: E402

from app.bundle import core  # noqa: E402
from app.db import SessionLocal  # noqa: E402
from app.ledger import engine  # noqa: E402
from app.models.asset import Asset, Relation  # noqa: E402
from app.models.document import Document, DocumentRelation, DocumentRevision  # noqa: E402
from app.models.indoor import FloorPlan  # noqa: E402
from app.models.schema import Schema  # noqa: E402
from app.models.tour import FacilityTour  # noqa: E402
from app.models.ways import IndoorWays  # noqa: E402
from app.models.workspace import Workspace  # noqa: E402
from app.services import indoor, plan_layers, rack_layout  # noqa: E402

db = SessionLocal()
bundle = None
if INTO:
    WS = INTO
    assert db.get(Workspace, WS) is not None and db.get(Asset, "vl-kc").workspace_id == WS, "not the linac demo"
else:
    bundle = core.read(SRC)
    WS = bundle.manifest["workspace"]["id"]
    assert db.get(Workspace, WS) is None, "use an empty database"
    rep = core.apply(db, bundle, workspace_id=WS, name=bundle.manifest["workspace"]["name"], actor=ACTOR,
                     people_access=True, dry_run=False, files_root=Path(f"/tmp/{WS}-files"))
    assert rep.view()["ok"], rep.view()
    assert not rep.renamed, rep.renamed[:5]
    db.commit()
    # A new workspace gets the installation's default icons and ticket values; the bundle carries its own.
    for table in ("icons", "global_values"):
        keep = [json.loads(x)["uid"] for x in (SRC / "records" / f"{table}.jsonl").read_text().splitlines() if x.strip()]
        db.execute(text(f"DELETE FROM {table} WHERE workspace_id = :w AND NOT (uid = ANY(:keep))"), {"w": WS, "keep": keep})
    db.commit()
made = {"records": 0, "relations": 0}

# ---- a type of the demo's own: a GPU, a part of its server
if db.scalar(select(Schema.uid).where(Schema.workspace_id == WS, Schema.name == "GPU")) is None:
    parent = db.scalar(select(Schema).where(Schema.workspace_id == WS, Schema.name == "IT Equipment"))

    def field(key, name, kind):
        return {"id": key, "key": key, "name": name, "type": kind, "indexed": False, "multiValue": False,
                "readOnly": False, "required": False, "unique": False}
    db.add(Schema(uid=f"{WS}:argus-object:gpu", workspace_id=WS, name="GPU", applies_to="objects",
                  description="A graphics or accelerator card, a part of the server that holds it.",
                  parent_schema_uid=parent.uid if parent else None, icon_uid=parent.icon_uid if parent else None,
                  attributes=[field("memory_gb", "Memory (GB)", "integer"), field("architecture", "Architecture", "string"),
                              field("max_power_w", "Maximum power (W)", "integer"), field("slot", "Slot", "string")]))
    db.flush()


def asset(uid, key, name, typ, where=None, **attrs):
    if db.get(Asset, uid) is None:
        schema = db.scalar(select(Schema).where(Schema.workspace_id == WS, Schema.name == typ, Schema.applies_to == "objects")) \
            or engine.ensure_type(db, WS, typ)
        db.add(Asset(uid=uid, workspace_id=WS, schema_uid=schema.uid, type=typ, key=key, name=name, record_status="Active",
                     attributes={"argus_keywords": KW, **({"argus_location": where} if where else {}), **attrs}))
        db.flush()
        made["records"] += 1
    return uid


def rel(a, verb, b):
    if db.scalar(select(Relation.id).where(Relation.from_asset_uid == a, Relation.to_asset_uid == b,
                                           Relation.relation_type == verb)) is None:
        assert db.get(Asset, a) and db.get(Asset, b), (a, verb, b)
        db.add(Relation(workspace_id=WS, from_asset_uid=a, to_asset_uid=b, relation_type=verb))
        made["relations"] += 1


def on_plan(uid, plan_uid, place, x, y, rotation=None):
    now = indoor.current(db, uid)
    if now is None or not now.plan_uid:
        plan = db.get(FloorPlan, plan_uid)
        indoor.place(db, db.get(Asset, uid), place_uid=place, level_uid=plan.level_uid, plan_uid=plan.uid, x=x, y=y,
                     rotation=rotation, actor=ACTOR, note="synthetic demo")


# ---- three racks facing the first row across a cold aisle
ROOM = "vl-room-server"
for uid, key, name, x in (("vl-rk-s04", "VL-RK-S04", "Rack S04 — GPU servers 1–4 and their switches", 272),
                          ("vl-rk-s05", "VL-RK-S05", "Rack S05 — GPU servers 5–8 and their switch", 296),
                          ("vl-rk-s06", "VL-RK-S06", "Rack S06 — cluster storage and its switches", 320)):
    asset(uid, key, name, "Rack", ROOM, rack_units=42, power_feed="UPS-SRV and DB-ADM", cooling="in-row, cold aisle")
    on_plan(uid, ADM, ROOM, x, 119, 180)

SWITCHES = [("vl-sw-gpu1", "VL-SW-GPU1", "GPU fabric switch SW-GPU1", "vl-rk-s04", 64, "10.20.0.11"),
            ("vl-sw-gpu2", "VL-SW-GPU2", "GPU fabric switch SW-GPU2", "vl-rk-s05", 64, "10.20.0.12"),
            ("vl-sw-mgt", "VL-SW-MGT", "Management switch SW-MGT", "vl-rk-s04", 48, "10.20.0.13"),
            ("vl-sw-sto1", "VL-SW-STO1", "Storage switch SW-STO1", "vl-rk-s06", 32, "10.20.0.14"),
            ("vl-sw-sto2", "VL-SW-STO2", "Storage switch SW-STO2", "vl-rk-s06", 32, "10.20.0.15")]
for n, (uid, key, name, rack, ports, ip) in enumerate(SWITCHES, start=1):
    asset(uid, key, name, "Switch", rack, n_ports=ports, is_managed=True, ip=ip, manufacturer="Synthetica Networks",
          inventory_number=f"VL-INV-IT-03{n:02d}")
    rel(uid, "connects to", "vl-sw-core")
    rel(uid, "maintained by", "vl-org-it")

for n in range(1, 9):
    rack = "vl-rk-s04" if n <= 4 else "vl-rk-s05"
    host = asset(f"vl-kg{n}", f"VL-K8S-G{n}", f"GPU node vl-k8s-g{n}", "Server", rack, cpu="2 × 64 cores", ram_gb=1024,
                 os="Rocky Linux 9", role="Kubernetes worker with two GPUs", ip=f"10.20.1.{40 + n}", is_virtual=False,
                 inventory_number=f"VL-INV-IT-04{n:02d}", description="4U server, about 2.4 kW with both GPUs busy (synthetic).")
    rel(host, "part of", "vl-kc")
    rel(host, "on segment", "vl-net-ctrl")
    rel(host, "maintained by", "vl-org-it")
    for sw in ("vl-sw-gpu1", "vl-sw-gpu2", "vl-sw-mgt"):
        rel(host, "connects to", sw)
    for g in (1, 2):
        card = asset(f"vl-gpu-{n}-{g}", f"VL-GPU-{n}-{g}", f"GPU {g} of vl-k8s-g{n} (RTX PRO 6000 Blackwell)", "GPU",
                     memory_gb=96, architecture="Blackwell", max_power_w=600, slot=f"PCIe {g}", manufacturer="NVIDIA",
                     model="RTX PRO 6000 Blackwell Server Edition", inventory_number=f"VL-INV-IT-05{2 * n + g - 2:02d}")
        rel(card, "part of", host)
for n in (1, 2, 3):
    node = asset(f"vl-sto-0{n}", f"VL-STO-0{n}", f"Storage node STO-0{n} (datasets and checkpoints)", "Storage System",
                 "vl-rk-s06", capacity_tb=480, protocols=["NFS", "S3"], ip=f"10.20.1.{60 + n}",
                 inventory_number=f"VL-INV-IT-06{n:02d}")
    for sw in ("vl-sw-sto1", "vl-sw-sto2"):
        rel(node, "connects to", sw)
    rel("vl-kc", "hosted on", node)
    rel(node, "maintained by", "vl-org-it")
for sw in ("vl-sw-sto1", "vl-sw-sto2"):
    for fabric in ("vl-sw-gpu1", "vl-sw-gpu2"):
        rel(sw, "connects to", fabric)

# ---- their cooling and their power: two feeds, one behind the UPS and one from the building's board
asset("vl-crac-srv2", "VL-CRAC-SRV2", "Server room in-row cooler CRAC-SRV2", "HVAC Equipment", ROOM, cooling_capacity_kw=35,
      inventory_number="VL-INV-TD-0611")
on_plan("vl-crac-srv2", ADM, ROOM, 294, 100, 180)
rel("vl-ups-srv", "powers", "vl-crac-srv2")
rel("vl-crac-srv2", "maintained by", "vl-org-td")
layout = json.loads((HERE / "demo_rack_layouts" / "medium-linac.json").read_text())
for spec in layout["racks"]:
    if spec["rack"] not in ("vl-rk-s04", "vl-rk-s05", "vl-rk-s06"):
        continue
    rack, short = spec["rack"], spec["rack"][-3:].upper()
    for cooler in ("vl-crac-srv", "vl-crac-srv2"):
        rel(cooler, "cools", rack)
    units = [u["asset"] for u in spec["units"] if "-pdu-" not in u["asset"]]
    for side, feed in (("a", "vl-ups-srv"), ("b", "vl-db-adm")):
        pdu = asset(f"{rack}-pdu-{side}", f"VL-PDU-{short}-{side.upper()}", f"PDU {side.upper()} — {short}",
                    "Power Distribution Unit", rack, serial=f"SYN-PDU-{short}-{side.upper()}",
                    description=f"Rack PDU, feed {side.upper()}, 11 kW (synthetic).")
        rel(feed, "powers", pdu)
        for unit in units:
            rel(pdu, "powers", unit)

# ---- fire and emergency: the server room, and what the linac's floor did not have
asset("vl-fd-4", "VL-FD-4", "Fire detector FD-4 (server room, aspirating)", "Fire Detector", ROOM, detector_type="aspirating",
      alarm_panel="vl-fap-1")
on_plan("vl-fd-4", ADM, ROOM, 326, 134)
asset("vl-fap-1", "VL-FAP-1", "Fire alarm panel FAP-1", "Fire Alarm Panel", "vl-room-control", n_loops=2, n_zones=6)
on_plan("vl-fap-1", ACC, "vl-room-control", 506, 26)
asset("vl-fss-srv", "VL-FSS-SRV", "Server room gas extinguishing system", "Fire Suppression System", ROOM,
      suppression_agent="inert_gas", protected_volume_m3=147, alarm_panel="vl-fap-1",
      description="Releases after two detectors agree and the room is clear (synthetic).")
on_plan("vl-fss-srv", ADM, ROOM, 265, 134)
rel("vl-fss-srv", "protects", ROOM)
EXTINGUISHERS = [("vl-fe-1", "bunker door", ACC, "vl-room-bunker", 474, 144, "co2"),
                 ("vl-fe-2", "klystron gallery", ACC, "vl-room-gallery", 474, 112, "co2"),
                 ("vl-fe-3", "service corridor", ACC, "vl-room-corridor", 54, 26, "powder_abc"),
                 ("vl-fe-4", "control room", ACC, "vl-room-control", 506, 114, "co2"),
                 ("vl-fe-5", "service area", ACC, "vl-room-service", 594, 216, "co2"),
                 ("vl-fe-6", "server room", ADM, ROOM, 326, 156, "clean_agent")]
for uid, where, plan, room, x, y, agent in EXTINGUISHERS:
    asset(uid, uid.upper(), f"Fire extinguisher {uid[3:].upper()} ({where})", "Fire Extinguisher", room, agent=agent,
          capacity_kg=5, inspection_interval_months=6, last_inspection="2026-10-05", next_inspection="2027-04-05",
          last_inspection_result="pass")
    on_plan(uid, plan, room, x, y)
for uid, where, room, x, y, acts in (
        ("vl-es-1", "bunker, gun side", "vl-room-bunker", 46, 144, True), ("vl-es-2", "bunker, dump side", "vl-room-bunker", 440, 144, True),
        ("vl-es-3", "klystron gallery", "vl-room-gallery", 166, 114, True), ("vl-es-4", "control room", "vl-room-control", 575, 112, True)):
    asset(uid, uid.upper(), f"Emergency beam-off button {uid[3:].upper()} ({where})", "Safety Equipment", room,
          inspection_interval_months=12, last_inspection="2026-09-14", next_inspection="2027-09-14", last_inspection_result="pass")
    on_plan(uid, ACC, room, x, y)
    rel(uid, "acts on", "vl-il-pss")
for uid, where, plan, room, x, y in (
        ("vl-el-1", "bunker", ACC, "vl-room-bunker", 260, 144), ("vl-el-2", "klystron gallery", ACC, "vl-room-gallery", 300, 112),
        ("vl-el-3", "service corridor", ACC, "vl-room-corridor", 260, 46), ("vl-el-4", "control room", ACC, "vl-room-control", 640, 112),
        ("vl-el-5", "server room", ADM, ROOM, 295, 156)):
    asset(uid, uid.upper(), f"Emergency light {uid[3:].upper()} ({where})", "Emergency Lighting Unit", room, autonomy_min=60,
          maintained=False)
    on_plan(uid, plan, room, x, y)

# ---- the control room: a video wall, and three rows of five consoles looking at it, each with its big screen
CTL = "vl-room-control"


def moved(uid, was, x, y, rotation=None):
    """From where the demo had it; what somebody has moved since stays."""
    now = indoor.current(db, uid)
    if now is not None and (now.plan_x, now.plan_y) == was:
        indoor.place(db, db.get(Asset, uid), place_uid=now.place_uid, level_uid=now.level_uid, plan_uid=now.plan_uid,
                     x=x, y=y, rotation=rotation, actor=ACTOR, note="synthetic demo")


wall = db.get(Asset, "vl-videowall")
if wall.name == 'Control room video wall (4 × 55")':
    wall.name = "Control room video wall (4 × 2 screens, 8 m wide)"
moved("vl-videowall", (580, 24), 580, 23)
moved("vl-rk-ctrl", (560, 30), 528, 28)
moved("vl-fd-3", (600, 30), 540, 114)
CONSOLES = ["Operator, machine", "Operator, beam", "Operator, RF", "Operator, magnets", "Operator, vacuum",
            "Diagnostics", "Low-level RF and timing", "Laser and photocathode", "Magnet supplies", "Cooling and electrical plant",
            "Shift leader", "Radiation protection and access", "Beam physics", "Controls and IOCs", "Commissioning"]
WERE = {1: (540, 80), 2: (580, 80), 3: (555, 95), 4: (615, 95)}
for n, role in enumerate(CONSOLES, start=1):
    x, y = 532 + 24 * ((n - 1) % 5), 50 + 19 * ((n - 1) // 5)
    ws = asset(f"vl-ws-op{n}", f"VL-WS-OP{n}", f"Operator console OPI-{n} ({role.lower()})", "Workstation", CTL,
               os="Rocky Linux 9", console_group="operations" if n <= 5 else "systems" if n <= 10 else "coordination",
               hostname=f"opi-{n}", workstation_role=f"{role} (Phoebus)", inventory_number=f"VL-INV-CTRL-{n:03d}")
    if n in WERE:
        moved(ws, WERE[n], x, y)
    else:
        on_plan(ws, ACC, CTL, x, y)
    rel(ws, "maintained by", "vl-org-ctrl")
    rel(ws, "connects to", "vl-sw-ctl")
    asset(f"vl-scr-op{n}", f"VL-SCR-OP{n}", f'Wide screen of OPI-{n} (49", curved)', "IT Peripheral", CTL,
          peripheral_kind="monitor", attached_to=ws, inventory_number=f"VL-INV-CTRL-{100 + n}")

# ---- what is mounted where
db.commit()
engine.derive_all(db, [WS])
engine.derive_located_in(db, [WS])
db.commit()
report = rack_layout.apply(db, WS, layout, actor=ACTOR)
assert not report["missing"] and not report["refused"], report
kc = db.get(Asset, "vl-kc")
kc.attributes = {**kc.attributes, "role": "Kubernetes cluster: control services, containerised IOCs, and GPU workers for "
                                          "image analysis and beam models"}

if db.get(Document, "vl-doc-gpu") is None:
    kind = db.get(Document, "vl-doc-it")
    db.add(Document(uid="vl-doc-gpu", workspace_id=WS, code="VL-DR-004", title="GPU cluster and storage: layout, power, cooling and safety",
                    document_type_uid=kind.document_type_uid, owner_user_id=kind.owner_user_id, confidentiality=kind.confidentiality))
    db.flush()
    db.add(DocumentRevision(uid="vl-doc-gpu-r1", document_uid="vl-doc-gpu", revision_number=1, state="published",
                            authored_by=kind.owner_user_id, body_markdown="""> **Synthetic demo content.** The Valmora linac, its people, suppliers and figures are fictional.

# GPU cluster and storage: layout, power, cooling and safety

- **Servers**: eight GPU nodes, `VL-K8S-G1` to `G8`, two Blackwell GPUs each (16 in all), workers of the cluster
  `vl-k8s`. `VL-K8S-N1` to `N3` stay its control nodes.
- **Racks**: S04 holds nodes 1–4, S05 nodes 5–8, S06 the storage. They face S01–S03 across a cold aisle.
- **Network**: every GPU node is on both fabric switches (`SW-GPU1`, `SW-GPU2`) and on the management switch. The
  storage nodes are on both storage switches. One switch of a pair can stop without stopping the cluster.
- **Power**: about 19 kW for the GPU nodes at full load, 24 kW for the three racks. Each rack has PDU A behind UPS-SRV
  and PDU B from the building's board DB-ADM.
- **Cooling**: CRAC-SRV (25 kW) and CRAC-SRV2 (35 kW). With the larger one stopped, limit the GPU nodes to four.
- **Fire**: aspirating detector FD-4, inert gas extinguishing. Leave the room when the release alarm sounds.
"""))
    db.flush()
    db.get(Document, "vl-doc-gpu").current_revision_uid = "vl-doc-gpu-r1"
    for uid in ("vl-kc", "vl-rk-s04", "vl-rk-s05", "vl-rk-s06", "vl-crac-srv2", "vl-ups-srv", "vl-fss-srv"):
        db.add(DocumentRelation(workspace_id=WS, from_document_uid="vl-doc-gpu", to_type="asset", to_uid=uid, relation_type="describes"))

# ---- the tour, when there is none by that identifier
tour_file = HERE / "demo_tours" / "medium-linac.json"
tour = json.loads(tour_file.read_text()) if tour_file.exists() else None
if tour and db.get(FacilityTour, tour["uid"]) is None:
    db.add(FacilityTour(workspace_id=WS, published=True, created_by=ACTOR, updated_by=ACTOR, **tour))

# ---- the ways to walk on its four plans, where nobody has drawn any
ways_file = HERE / "demo_ways" / "medium-linac.json"
for plan_uid, drawn in (json.loads(ways_file.read_text()) if ways_file.exists() else {}).items():
    if db.scalar(select(IndoorWays.uid).where(IndoorWays.plan_uid == plan_uid).limit(1)) is None and db.get(FloorPlan, plan_uid) is not None:
        db.add(IndoorWays(uid=f"vl-ways-{plan_uid[:8]}", workspace_id=WS, plan_uid=plan_uid, version=1, confirmed_by=ACTOR, **drawn))
db.commit()

# ---- the drawings' room names clear of the new points
from demo_plan_drawing import redraw  # noqa: E402
for uid in (ACC, ADM):
    plan = db.get(FloorPlan, uid)
    path = Path(plan.storage_path)
    if not path.exists():
        print(f"{plan.name}: its drawing is not here, left as it is")
        continue
    svg = path.read_text()
    drawn = redraw(svg, plan_layers.drawn_over(db, plan))
    if drawn != svg:
        path.write_text(drawn)
        print(f"{plan.name}: redrawn")
print("made:", made, "| racks:", len(report["changed"]), "changes")

if not INTO:
    demo = bundle.manifest["demo"]
    links = {s["link"] for s in demo["steps"]}
    new = [{"link": f"/plans/{ACC}/3d?tour={tour['uid']}&stop=1", "title": "Walk through it in 3D",
            "text": "The machine as a tour in 3D: from the gun to the dump, to the klystrons and to the server room. At any "
                    "stop, walk on by yourself."}] if tour else []
    new += [{"link": f"/plans/{ACC}/3d?from=vl-ws-op1&to=vl-rk-s04", "title": "Find the way",
             "text": "On foot from the control room to the GPU racks in the next building: how far it is, by which doors, and "
                     "what restricted areas it goes through. Click anything and ask How do I get there?"}]
    new += [{"link": "/racks/vl-rk-s04", "title": "The GPU cluster",
             "text": "Eight servers with two GPUs each, their switches and storage in three racks: what powers each unit, "
                     "from two feeds, and what cools the room."}]
    at = 3
    for s in new:
        if s["link"] in links:
            at = next(k for k, x in enumerate(demo["steps"]) if x["link"] == s["link"]) + 1
        else:
            demo["steps"].insert(at, s)
            at += 1
    if OUT.exists():
        shutil.rmtree(OUT)
    core.export(db, WS, OUT, actor=ACTOR, demo=demo)
    print("exported:", OUT)
db.close()
