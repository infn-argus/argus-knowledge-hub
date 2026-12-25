"""The language of what the server says (app/i18n): every text marked for translation has its Italian, with the same
values in it, and a request is answered in the language it names."""
import ast
import json
import re
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

import app
from app import help as guide
from app.i18n import _language, built_in, tr

APP = Path(app.__file__).parent
ITALIAN = json.loads((APP / "i18n" / "it.json").read_text(encoding="utf-8"))


@pytest.fixture
def client():
    from app.auth import OidcIdentity, get_identity
    from app.main import app as api
    from app.models.user import User
    api.dependency_overrides[get_identity] = lambda: OidcIdentity(User(id="u", email="u@example.org", name="U"))
    yield TestClient(api)
    api.dependency_overrides.pop(get_identity, None)


def _marked() -> set[str]:
    out = set()
    for path in APP.rglob("*.py"):
        text = path.read_text(encoding="utf-8")
        if "app.i18n" not in text:
            continue
        for node in ast.walk(ast.parse(text)):
            if isinstance(node, ast.Call) and getattr(node.func, "id", None) == "tr" and node.args \
                    and isinstance(node.args[0], ast.Constant):
                out.add(node.args[0].value)
    return out


def test_every_marked_text_is_in_italian_and_none_is_left_over():
    guide_texts = {x for t in guide._topics("en") for x in (t.title, t.summary)}
    marked = _marked()
    assert marked - set(ITALIAN) == set()
    assert {t.title for t in guide._topics("en")} - set(ITALIAN) == set()
    assert set(ITALIAN) - marked - guide_texts == set()
    for text, said in ITALIAN.items():
        assert sorted(re.findall(r"\{\w+\}", text)) == sorted(re.findall(r"\{\w+\}", said)), text


def test_a_text_and_a_type_name_follow_the_language():
    token = _language.set("it")
    try:
        assert tr("The key {key} is already taken.", key="B12") == "La chiave B12 è già in uso."
        assert built_in("Ion Pump") == "Pompa ionica"
        assert built_in("Pumping speed (l/s)") == "Velocità di pompaggio (l/s)"
        assert built_in("My own type") == "My own type"
    finally:
        _language.reset(token)
    assert tr("The key {key} is already taken.", key="B12") == "The key B12 is already taken."


def test_the_guide_is_in_the_language_asked_for_with_english_for_what_is_not_translated(client):
    english = client.get("/v1/help/getting-started").json()
    italian = client.get("/v1/help/getting-started", headers={"X-ARGUS-Language": "it"}).json()
    assert (english["language"], italian["language"]) == ("en", "it")
    assert english["title"] == "Getting started" and italian["title"] == "Primi passi"
    other = client.get("/v1/help/racks", headers={"X-ARGUS-Language": "it"}).json()
    assert other["language"] == "en" and other["title"] == "Armadi"
    assert [t["slug"] for t in client.get("/v1/help").json()] == \
        [t["slug"] for t in client.get("/v1/help", headers={"X-ARGUS-Language": "it"}).json()]
    assert client.get("/v1/help/getting-started", headers={"X-ARGUS-Language": "xx"}).json()["language"] == "en"
