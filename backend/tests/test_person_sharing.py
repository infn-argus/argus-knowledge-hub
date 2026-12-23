"""Assets shared with named people and groups (docs/sites.md, "Sharing with people"): who sees them, and that they open nothing else."""
import secrets
import uuid

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select

from app.auth import OidcIdentity, PatIdentity, TokenScope, get_identity
from app.main import app
from app.models.access_event import AccessEvent
from app.models.attachment import Attachment
from app.models.group import Group, GroupMember
from app.models.schema import Schema
from app.models.sharing import AssetShareReach
from app.models.user import User
from app.services import indoor, sites
from tests.test_asset_sharing import sees
from tests.test_sites import lab, make  # noqa: F401


@pytest.fixture()
def world(lab):  # noqa: F811
    """`as_(who, method, path, ws)`: a call by the administrator or by somebody with no role anywhere."""
    db = lab["db"]
    guest = User(id=str(uuid.uuid4()), email=f"Guest-{secrets.token_hex(3)}@Example.org", email_verified=True)
    db.add(guest)
    db.commit()
    people = {"admin": lab["admin"], "guest": guest}
    client = TestClient(app)

    def as_(who, method, path, ws=None, **kw):
        db.commit()
        identity = people[who] if not isinstance(people[who], User) else OidcIdentity(user=people[who])
        app.dependency_overrides[get_identity] = lambda: identity
        r = client.request(method, path, headers={"X-Workspace-Id": lab["ids"][ws]} if ws else {}, **kw)
        db.expire_all()
        return r
    yield {**lab, "guest": guest, "as": as_, "people": people}
    app.dependency_overrides.pop(get_identity, None)


def give(w, *records, email=None, inside=False, ws="lnf"):
    r = w["as"]("admin", "POST", "/v1/asset-shares/people", ws, json={
        "record_uids": [x.uid for x in records], "emails": [email or w["guest"].email], "everything_inside": inside})
    assert r.status_code == 201, r.text
    return r.json()


def mine(w) -> set[str]:
    r = w["as"]("guest", "GET", "/v1/shared-with-me")
    assert r.status_code == 200, r.text
    return {x["uid"] for x in r.json()["records"]}


def test_a_person_with_no_role_sees_that_record_and_nothing_else(world):
    pump, other = world["rec"]["lnf_pump"], world["rec"]["btf_pump"]
    assert mine(world) == set()
    assert give(world, pump)["shared"] == 1
    assert give(world, pump) == {"shared": 0, "already": 1, "ids": []}
    assert mine(world) == {pump.uid}
    one = world["as"]("guest", "GET", f"/v1/shared-with-me/{pump.uid}").json()
    assert (one["name"], one["workspace"]["id"]) == (pump.name, world["ids"]["lnf"])
    assert world["as"]("guest", "GET", f"/v1/shared-with-me/{other.uid}").status_code == 404
    # The workspace stays closed to them, and the other workspaces of the site see no more than before.
    assert world["as"]("guest", "GET", f"/v1/assets/{pump.uid}", "lnf").status_code == 403
    assert world["as"]("guest", "GET", "/v1/assets", "btf").status_code == 403
    assert not sees(world, "btf", pump)
    assert world["db"].scalar(select(AssetShareReach).where(AssetShareReach.asset_uid == pump.uid)) is None


def test_everything_in_a_place_follows_what_is_put_in_it(world):
    hall, pump = world["rec"]["hall"], world["rec"]["lnf_pump"]
    btf = world["rec"]["btf_pump"]
    give(world, hall, inside=True)
    assert mine(world) == {hall.uid}
    for a in (pump, btf):
        indoor.place(world["db"], a, place_uid=hall.uid, actor="t")
    world["db"].commit()
    assert mine(world) == {hall.uid, pump.uid}                       # never another workspace's in the same hall


def test_only_a_verified_address_counts(world):
    give(world, world["rec"]["lnf_pump"])
    for value, seen in ((None, 0), (False, 0), (True, 1)):
        world["guest"].email_verified = value
        assert len(mine(world)) == seen
        said = world["as"]("guest", "GET", "/v1/shared-with-me").json()
        assert said["verified"] is bool(value)
    world["guest"].active = False
    assert mine(world) == set()


def test_shared_before_their_first_sign_in(world):
    pump = world["rec"]["lnf_pump"]
    give(world, pump, email="  New.Person@Example.org ")
    people = world["as"]("admin", "GET", f"/v1/assets/{pump.uid}/shares", "lnf").json()["people"]
    assert [(p["email"], p["reaches"], p["here"]) for p in people] == [("new.person@example.org", 0, True)]
    world["guest"].email = "new.person@example.org"
    assert mine(world) == {pump.uid}


def test_a_restricted_record_and_restricted_fields_are_never_shown(world):
    db, pump = world["db"], world["rec"]["lnf_pump"]
    schema = db.get(Schema, pump.schema_uid)
    schema.attributes = [*(schema.attributes or []), {"key": "t_price", "name": "Price", "type": "float", "restricted": "costs"},
                         {"key": "t_flow", "name": "Flow", "type": "float"}, {"key": "t_near", "name": "Near", "type": "reference"},
                         {"key": "t_who", "name": "Keeper", "type": "user"}]
    near = make(db, world["ids"]["lnf"], "Vacuum Pump", "Secret neighbour")
    pump.attributes = {"t_price": 10, "t_flow": 3.5, "t_near": near.uid, "t_who": world["admin"].id, "stray": "x"}
    give(world, pump)

    def shown():
        return {f["key"]: f for f in world["as"]("guest", "GET", f"/v1/shared-with-me/{pump.uid}").json()["fields"]}
    assert set(shown()) == {"t_flow"} and shown()["t_flow"]["name"] == "Flow"
    give(world, near)
    assert shown()["t_near"]["records"] == [{"uid": near.uid, "name": near.name}] and shown()["t_near"]["value"] is None
    pump.attributes = {**pump.attributes, "classification": "restricted:costs"}
    assert mine(world) == {near.uid}
    assert world["as"]("guest", "GET", f"/v1/shared-with-me/{pump.uid}").status_code == 404


def test_files_of_what_is_shared_only(world, tmp_path):
    db, files = world["db"], {}
    for key in ("lnf_pump", "btf_pump"):
        a, path = world["rec"][key], tmp_path / key
        path.write_bytes(key.encode())
        files[key] = Attachment(uid=str(uuid.uuid4()), workspace_id=a.workspace_id, asset_uid=a.uid, filename=f"{key}.txt",
                                mime_type="text/plain", file_size=8, storage_path=str(path))
        db.add(files[key])
    give(world, world["rec"]["lnf_pump"])
    uid = {k: f.uid for k, f in files.items()}
    one = world["as"]("guest", "GET", f"/v1/shared-with-me/{world['rec']['lnf_pump'].uid}").json()
    assert [f["uid"] for f in one["files"]] == [uid["lnf_pump"]]
    assert world["as"]("guest", "GET", f"/v1/shared-with-me/files/{uid['lnf_pump']}").content == b"lnf_pump"
    assert world["as"]("guest", "GET", f"/v1/shared-with-me/files/{uid['btf_pump']}").status_code == 404


def test_who_may_share_stop_and_read(world):
    pump, foreign = world["rec"]["lnf_pump"], world["rec"]["btf_pump"]
    body = {"record_uids": [pump.uid], "emails": ["a@example.org"]}
    assert world["as"]("guest", "POST", "/v1/asset-shares/people", "lnf", json=body).status_code == 403
    assert world["as"]("admin", "POST", "/v1/asset-shares/people", "lnf", json={**body, "emails": ["nobody"]}).status_code == 422
    assert world["as"]("admin", "POST", "/v1/asset-shares/people", "lnf",
                       json={**body, "record_uids": [foreign.uid]}).status_code == 404
    sid = give(world, pump)["ids"][0]
    assert world["as"]("admin", "DELETE", f"/v1/asset-shares/people/{sid}", "btf").status_code == 404
    assert mine(world) == {pump.uid}
    # A robot's token, or a personal one tied to a workspace, is not that person.
    for identity in (PatIdentity(workspace_id=world["ids"]["lnf"]),
                     OidcIdentity(user=world["guest"], token=TokenScope(workspace_id=world["ids"]["lnf"]))):
        world["people"]["guest"], was = identity, world["people"]["guest"]
        assert world["as"]("guest", "GET", "/v1/shared-with-me").status_code == 403
        world["people"]["guest"] = was
    assert world["as"]("admin", "DELETE", f"/v1/asset-shares/people/{sid}", "lnf").json()["stopped"] is True
    assert mine(world) == set()
    kinds = [e.kind for e in world["db"].scalars(select(AccessEvent).where(AccessEvent.workspace_id == world["ids"]["lnf"])
                                                 .order_by(AccessEvent.id))]
    assert [k for k in kinds if k.startswith("asset.")] == ["asset.shared", "asset.unshared"]


def test_it_ends_when_the_record_moves_or_the_workspace_leaves_the_site(world):
    db, pump = world["db"], world["rec"]["btf_pump"]
    give(world, pump, ws="btf")
    assert mine(world) == {pump.uid}
    sites.set_site(db, world["ids"]["btf"], None)
    assert mine(world) == set()
    sites.set_site(db, world["ids"]["btf"], world["ids"]["lnf"])
    assert mine(world) == {pump.uid}
    pump.workspace_id = world["ids"]["sparc"]
    assert mine(world) == set()


def test_a_group_is_whoever_is_in_it_now(world):
    db, pump, site = world["db"], world["rec"]["lnf_pump"], world["ids"]["lnf"]
    group = Group(uid=str(uuid.uuid4()), name="Vacuum service", home_site_id=site)
    foreign = Group(uid=str(uuid.uuid4()), name="Elsewhere", home_site_id=world["ids"]["other"])
    db.add_all([group, foreign])

    def to(*groups, emails=()):
        return world["as"]("admin", "POST", "/v1/asset-shares/people", "lnf", json={
            "record_uids": [pump.uid], "group_uids": [g.uid for g in groups], "emails": list(emails)})
    assert to(foreign).status_code == 422 and to().status_code == 422
    assert to(group, emails=["b@example.org"]).json()["shared"] == 2
    assert to(group).json() == {"shared": 0, "already": 1, "ids": []}

    def said():
        r = world["as"]("admin", "GET", f"/v1/assets/{pump.uid}/shares", "lnf").json()["people"]
        return next((p["group"]["name"], p["reaches"], p["in_force"]) for p in r if p["group"])
    assert mine(world) == set() and said() == ("Vacuum service", 0, True)
    member = GroupMember(group_uid=group.uid, user_id=world["guest"].id)
    db.add(member)
    world["guest"].email_verified = None                 # in the group by who they are, not by an address
    assert mine(world) == {pump.uid} and said()[1] == 1
    assert world["as"]("guest", "GET", f"/v1/assets/{pump.uid}", "lnf").status_code == 403
    group.active = False
    assert mine(world) == set()
    group.active, group.home_site_id = True, world["ids"]["other"]                  # given to another site
    assert mine(world) == set() and said()[2] is False
    group.home_site_id = site
    assert mine(world) == {pump.uid}
    db.delete(member)
    assert mine(world) == set()
    db.delete(group)
    db.delete(foreign)
    db.commit()
