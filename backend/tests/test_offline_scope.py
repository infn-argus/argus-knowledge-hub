"""What tells a device that its saved copies may no longer be shown (docs/3d-architecture.md §9.6)."""
import secrets
from datetime import datetime, timezone

from fastapi.testclient import TestClient

from app.auth import OidcIdentity, grants_of, scope_fingerprint
from app.db import SessionLocal
from app.main import app
from app.models.role import Role, RoleBinding
from app.models.user import User
from app.models.workspace import Workspace
from app.services.visibility import Grants
from tests.test_indoor import _unit, png
from tests.test_spatial import world  # noqa: F401

client = TestClient(app)


def _grants(classes=(), scope=""):
    g = Grants(classes)
    g.scope = scope
    return g


def test_the_fingerprint_changes_with_what_the_viewer_may_do_and_says_none_of_it():
    seen = [scope_fingerprint(g) for g in (_grants(), _grants(["radiation"]), _grants((), "objects:read"),
                                           _grants((), "objects:modify,read"), Grants.all())]
    assert len(set(seen)) == len(seen)
    assert scope_fingerprint(_grants(["b", "a"], "x")) == scope_fingerprint(_grants(["a", "b"], "x"))
    assert all(len(f) == 16 and "read" not in f for f in seen)


def test_it_changes_when_a_role_is_taken_away_or_says_less():
    ws, db = f"scope-{secrets.token_hex(3)}", SessionLocal()
    db.add_all([Workspace(id=ws, name=ws), User(id=f"u-{ws}", email=f"u@{ws}.example", name="Reader"),
                Role(id=f"r-{ws}", name="Reader", permissions={"objects": ["read"], "tickets": ["read"]})])
    db.flush()
    db.add(RoleBinding(workspace_id=ws, subject_type="user", subject_id=f"u-{ws}", role_id=f"r-{ws}",
                       created_at=datetime.now(timezone.utc)))
    db.flush()
    try:
        who = OidcIdentity(user=db.get(User, f"u-{ws}"))
        now = lambda: scope_fingerprint(grants_of(db, who, ws))  # noqa: E731
        whole = now()
        assert now() == whole
        db.get(Role, f"r-{ws}").permissions = {"objects": ["read"]}
        db.flush()
        less = now()
        db.query(RoleBinding).filter(RoleBinding.workspace_id == ws).delete()
        db.flush()
        assert len({whole, less, now()}) == 3
    finally:
        db.rollback()
        db.close()


def test_answers_carry_it_and_an_unchanged_drawing_is_not_sent_again(world):  # noqa: F811
    h = world["headers"]
    up = client.post(f"/v1/assets/{_unit(world, 'BLD-O', 'Building')}/plans", headers=h, data={"name": "Ground"},
                     files={"file": ("g.png", png(), "image/png")}).json()
    url = f"/v1/plans/{up['uid']}/image"
    first = client.get(url, headers=h)
    assert first.status_code == 200 and first.headers["etag"] and len(first.headers["x-argus-scope"]) == 16
    again = client.get(url, headers={**h, "If-None-Match": first.headers["etag"]})
    assert (again.status_code, again.content) == (304, b"") and again.headers["x-argus-scope"] == first.headers["x-argus-scope"]
    assert client.get(url, headers={**h, "If-None-Match": '"older"'}).content == first.content
    # A refusal says it as well: that is when it matters. Nobody recognised, nothing said.
    refused = client.get("/v1/plans/none/scene3d", headers=h)
    assert refused.status_code == 404 and refused.headers["x-argus-scope"] == first.headers["x-argus-scope"]
    for who in ({}, {"Authorization": "Bearer ran-out"}):
        assert "x-argus-scope" not in client.get(url, headers=who).headers
