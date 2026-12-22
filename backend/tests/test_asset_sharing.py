"""Assets shared inside a site (docs/sites.md, "Sharing assets"): who sees them, where that ends, and that seeing is
all it gives."""
import uuid

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select

from app.auth import OidcIdentity, get_identity
from app.main import app
from app.models.access_event import AccessEvent
from app.models.asset import Asset, Relation
from app.models.rack import RackMounting
from app.models.sharing import AssetShareReach
from app.services import indoor, sites
from app.services.visibility import asset_visible_in
from tests.test_sites import lab, make, seen_from  # noqa: F401


@pytest.fixture()
def call(lab):  # noqa: F811
    app.dependency_overrides[get_identity] = lambda: OidcIdentity(user=lab["admin"])
    client = TestClient(app)

    def go(method, path, ws, **kw):
        lab["db"].commit()
        r = client.request(method, path, headers={"X-Workspace-Id": lab["ids"][ws]}, **kw)
        lab["db"].expire_all()
        return r
    yield go
    app.dependency_overrides.pop(get_identity, None)


def sees(lab, ws, rec) -> bool:  # noqa: F811
    """By the list's clause and by the single-record rule, which must agree."""
    db, w = lab["db"], lab["ids"][ws]
    db.expire_all()
    listed, one = rec.uid in seen_from(db, w), asset_visible_in(rec, w)
    assert listed == one
    return listed


def share(call, ws, *records, to=None, inside=False):
    r = call("POST", "/v1/asset-shares", ws, json={"record_uids": [r.uid for r in records], "to": to, "everything_inside": inside})
    assert r.status_code == 201, r.text
    return r.json()


def test_one_asset_with_one_workspace_to_look_at_only(lab, call):  # noqa: F811
    ids, pump = lab["ids"], lab["rec"]["sparc_pump"]
    share(call, "sparc", pump, to=[ids["btf"]])
    assert sees(lab, "btf", pump) and not sees(lab, "lnf", pump) and not sees(lab, "other", pump)
    assert call("GET", f"/v1/assets/{pump.uid}", "btf").status_code == 200
    assert pump.uid in {a["uid"] for a in call("GET", "/v1/assets", "btf").json()}
    assert call("PUT", f"/v1/assets/{pump.uid}", "btf", json={"name": "taken"}).status_code in (403, 404)
    assert call("DELETE", f"/v1/assets/{pump.uid}", "btf").status_code in (403, 404)
    assert call("POST", "/v1/asset-shares", "btf", json={"record_uids": [pump.uid]}).status_code == 422    # not theirs to share
    assert call("GET", f"/v1/assets/{pump.uid}/shares", "btf").json() is None                 # nor to know who else sees it
    # Sharing it again says nothing new.
    assert share(call, "sparc", pump, to=[ids["btf"]])["shared"] == 0


def test_the_whole_site_also_who_joins_later_and_nobody_outside(lab, call):  # noqa: F811
    db, ids, panel = lab["db"], lab["ids"], lab["rec"]["lnf_pump"]
    share(call, "lnf", panel)
    assert sees(lab, "sparc", panel) and sees(lab, "btf", panel) and not sees(lab, "other", panel)
    sites.set_site(db, ids["other"], ids["lnf"])
    db.commit()
    assert sees(lab, "other", panel)
    sites.set_site(db, ids["other"], None)
    db.commit()
    assert not sees(lab, "other", panel)
    r = call("POST", "/v1/asset-shares", "lnf", json={"record_uids": [panel.uid], "to": [ids["other"]]})
    assert r.status_code == 422 and "not at this site" in r.text
    own = make(db, ids["other"], "Vacuum Pump", "Alone")
    assert call("POST", "/v1/asset-shares", "other", json={"record_uids": [own.uid]}).status_code == 422
    assert call("GET", f"/v1/assets/{own.uid}/shares", "other").json() is None


def test_everything_in_a_place_follows_what_is_put_in_and_taken_out(lab, call):  # noqa: F811
    db, r = lab["db"], lab["rec"]
    indoor.place(db, r["hall"], place_uid=r["building"].uid, actor="t")
    indoor.place(db, r["sparc_pump"], place_uid=r["hall"].uid, actor="t")
    share(call, "lnf", r["building"], inside=True)
    assert not sees(lab, "btf", r["lnf_pump"])
    indoor.place(db, r["lnf_pump"], place_uid=r["hall"].uid, actor="t")
    db.commit()
    assert sees(lab, "btf", r["lnf_pump"])
    assert not sees(lab, "btf", r["sparc_pump"])                    # SPARC's, in LNF's hall: not LNF's to share
    # What is mounted in a rack there counts as inside.
    rack, unit = make(db, lab["ids"]["lnf"], "Rack", "R1"), make(db, lab["ids"]["lnf"], "Vacuum Pump", "Unit")
    indoor.place(db, rack, place_uid=r["hall"].uid, actor="t")
    db.add(RackMounting(uid=str(uuid.uuid4()), workspace_id=lab["ids"]["lnf"], rack_uid=rack.uid, asset_uid=unit.uid,
                        start_u=1, height_u=1, state="confirmed"))
    db.commit()
    assert sees(lab, "btf", unit)
    indoor.remove(db, r["lnf_pump"], "t")
    db.commit()
    assert not sees(lab, "btf", r["lnf_pump"])
    # The hall taken out of the building takes what is in it along.
    indoor.remove(db, r["hall"], "t")
    db.commit()
    assert not sees(lab, "btf", unit)


def test_a_facility_shares_its_own_equipment_in_the_laboratorys_room(lab, call):  # noqa: F811
    db, r = lab["db"], lab["rec"]
    for k in ("sparc_pump", "btf_pump"):
        indoor.place(db, r[k], place_uid=r["hall"].uid, actor="t")
    view = call("GET", f"/v1/assets/{r['hall'].uid}/shares", "sparc").json()
    assert view["own"] is False and view["place"] is True and {w["id"] for w in view["workspaces"]} == {lab["ids"]["lnf"], lab["ids"]["btf"]}
    share(call, "sparc", r["hall"], to=[lab["ids"]["lnf"]], inside=True)
    assert sees(lab, "lnf", r["sparc_pump"]) and not sees(lab, "btf", r["sparc_pump"]) and not sees(lab, "lnf", r["btf_pump"])
    [s] = call("GET", f"/v1/assets/{r['sparc_pump'].uid}/shares", "sparc").json()["shares"]
    assert s["here"] is False and s["record"]["uid"] == r["hall"].uid and s["records"] == 1      # why it is seen


def test_a_restricted_record_is_never_shared(lab, call):  # noqa: F811
    db, pump = lab["db"], lab["rec"]["sparc_pump"]
    share(call, "sparc", pump)
    assert sees(lab, "btf", pump)
    pump.attributes = {**(pump.attributes or {}), "classification": "restricted:costs"}
    db.commit()
    from app.services.visibility import Grants, visible_assets_clause
    everything = Grants.all()
    assert not asset_visible_in(pump, lab["ids"]["btf"], everything)
    assert pump.uid not in set(db.scalars(select(Asset.uid).where(visible_assets_clause(lab["ids"]["btf"], everything))))
    assert pump.uid in set(db.scalars(select(Asset.uid).where(visible_assets_clause(lab["ids"]["sparc"], everything))))


def test_a_shared_rack_is_looked_at_not_filled(lab, call):  # noqa: F811
    db, r = lab["db"], lab["rec"]
    rack = make(db, lab["ids"]["sparc"], "Rack", "SPARC rack")
    share(call, "sparc", rack, to=[lab["ids"]["btf"]])
    assert sees(lab, "btf", rack)
    with pytest.raises(indoor.IndoorError):
        indoor.place(db, r["btf_pump"], place_uid=rack.uid, actor="t")
    db.rollback()


def test_stopping_lists_what_is_related_then_stops_and_is_recorded(lab, call):  # noqa: F811
    db, ids, r = lab["db"], lab["ids"], lab["rec"]
    [one] = share(call, "lnf", r["lnf_pump"], to=[ids["btf"]])["ids"]
    db.add(Relation(workspace_id=ids["btf"], from_asset_uid=r["btf_pump"].uid, to_asset_uid=r["lnf_pump"].uid, relation_type="fed from"))
    assert call("DELETE", f"/v1/asset-shares/{one}", "sparc").status_code == 404                # another workspace's share
    first = call("DELETE", f"/v1/asset-shares/{one}", "lnf").json()
    assert first["preview"] and [x["uid"] for x in first["related"]] == [r["btf_pump"].uid] and sees(lab, "btf", r["lnf_pump"])
    # Seen by another share too: nothing would be lost.
    [all_] = share(call, "lnf", r["lnf_pump"])["ids"]
    assert call("DELETE", f"/v1/asset-shares/{one}", "lnf").json().get("stopped") and sees(lab, "btf", r["lnf_pump"])
    assert call("DELETE", f"/v1/asset-shares/{all_}?confirm=true", "lnf").json()["stopped"]
    assert not sees(lab, "btf", r["lnf_pump"])
    kinds = list(db.scalars(select(AccessEvent.kind).where(AccessEvent.workspace_id == ids["lnf"]).order_by(AccessEvent.id)))
    assert [k for k in kinds if k.startswith("asset.")] == ["asset.shared", "asset.shared", "asset.unshared", "asset.unshared"]


def test_a_record_moved_to_another_workspace_is_no_longer_shared_by_the_old_one(lab, call):  # noqa: F811
    db, ids, pump = lab["db"], lab["ids"], lab["rec"]["sparc_pump"]
    share(call, "sparc", pump, to=[ids["lnf"]])
    assert sees(lab, "lnf", pump)
    pump.workspace_id = ids["btf"]
    db.commit()
    assert not sees(lab, "lnf", pump)
    assert db.scalar(select(AssetShareReach.asset_uid).where(AssetShareReach.asset_uid == pump.uid)) is None


def test_whoever_sees_a_record_can_read_what_its_fields_are_called(lab, call):  # noqa: F811
    pump, building = lab["rec"]["sparc_pump"], lab["rec"]["building"]
    assert call("GET", f"/v1/assets/{pump.uid}/type", "btf").status_code == 404
    share(call, "sparc", pump, to=[lab["ids"]["btf"]])
    chain = call("GET", f"/v1/assets/{pump.uid}/type", "btf").json()
    assert [t["name"] for t in chain][:2] == ["Vacuum Pump", "Asset"] and chain[-1]["name"] == "Item"
    assert "argus_lifecycle" in {a["key"] for t in chain for a in t["attributes"]}
    assert call("GET", f"/v1/assets/{pump.uid}/type", "other").status_code == 404
    assert call("GET", f"/v1/assets/{building.uid}/type", "sparc").json()[0]["name"] == "Building"      # a place of the site
