"""PUT /v1/me/language: the language of the interface, kept with the account."""
import secrets

import pytest
from fastapi import Depends
from fastapi.testclient import TestClient

from app.auth import OidcIdentity, PatIdentity, get_identity
from app.db import Base, SessionLocal, engine, get_db
from app.main import app
from app.models.user import User

client = TestClient(app)


@pytest.fixture()
def person():
    Base.metadata.create_all(engine)
    uid = f"lang-{secrets.token_hex(4)}"
    with SessionLocal() as db:
        db.add(User(id=uid, email=f"{uid}@test.local", name="Reader"))
        db.commit()

    # As the real one does: the person read in the request's own session.
    def identity(db=Depends(get_db)):
        return OidcIdentity(user=db.get(User, uid), claims={})
    app.dependency_overrides[get_identity] = identity
    yield uid
    app.dependency_overrides.pop(get_identity, None)
    with SessionLocal() as db:
        db.delete(db.get(User, uid))
        db.commit()


def test_none_is_chosen_at_first_and_the_choice_is_kept(person):
    assert client.get("/v1/me").json()["language"] is None
    for code in ("it", "zh", "en"):
        assert client.put("/v1/me/language", json={"language": code}).status_code == 204
        assert client.get("/v1/me").json()["language"] == code


def test_a_language_the_interface_does_not_have_is_refused(person):
    client.put("/v1/me/language", json={"language": "fr"})
    for bad in ("pt", "IT", "", None):
        assert client.put("/v1/me/language", json={"language": bad}).status_code == 422
    assert client.get("/v1/me").json()["language"] == "fr"


def test_a_personal_token_keeps_it_with_its_person(person):
    from app.auth import hash_token
    from app.models.api_token import ApiToken
    app.dependency_overrides.pop(get_identity)
    raw = f"argus_pat_{secrets.token_urlsafe(16)}"
    with SessionLocal() as db:
        db.add(ApiToken(kind="personal", user_id=person, token_hash=hash_token(raw), label="mine"))
        db.commit()
    mine = {"Authorization": f"Bearer {raw}"}
    assert client.put("/v1/me/language", json={"language": "de"}, headers=mine).status_code == 204
    assert client.get("/v1/me", headers=mine).json()["language"] == "de"
    with SessionLocal() as db:
        assert db.get(User, person).language == "de"


def test_a_workspace_token_has_no_account_to_keep_it_with(person):
    app.dependency_overrides[get_identity] = lambda: PatIdentity(workspace_id="any")
    assert client.put("/v1/me/language", json={"language": "it"}).status_code == 403
