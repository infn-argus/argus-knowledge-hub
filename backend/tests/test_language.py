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
from app.ledger.queues import QUEUES
from app.services.quotas import BY_KEY
from app.services.service_portal import REQUESTER_STATUS
from app.services.plan_layers import LAYERS
from app.i18n import _language, built_in, notifications, tr
from app.services.notify import EDIT_FIELDS, EMAIL_CATEGORIES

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
    return out | notifications.TEXTS | {label for _, label, _ in LAYERS} | {q[0] for q in QUEUES.values()} \
        | {x for q in BY_KEY.values() for x in (q.label, q.what)} \
        | set(REQUESTER_STATUS.values()) | {label for label, _ in EMAIL_CATEGORIES.values()}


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


def test_how_an_activity_repeats_is_said_in_the_language():
    from datetime import datetime

    from app.services.recurrence import describe, parse
    first = datetime(2026, 12, 15, 9, 0)
    said = {"FREQ=WEEKLY;BYDAY=TU": ("every Tuesday at 09:00", "ogni martedì alle 09:00"),
            "FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,TH;COUNT=5": ("every 2 weeks on Monday, Thursday at 09:00, 5 times",
                                                             "ogni 2 settimane, lunedì, giovedì alle 09:00, 5 volte"),
            "FREQ=DAILY": ("every day at 09:00", "ogni giorno alle 09:00"),
            "FREQ=MONTHLY;BYMONTHDAY=7": ("monthly on day 7 at 09:00", "ogni mese, il giorno 7 alle 09:00")}
    for rule, (en, it) in said.items():
        assert describe(parse(rule), first) == en
        token = _language.set("it")
        try:
            assert describe(parse(rule), first) == it
        finally:
            _language.reset(token)


def test_a_notification_is_read_in_the_language_of_who_reads_it():
    leak = "Vacuum: gauge VG-01 reads high"
    said = {("assigned", f"Assigned to you: {leak}"): f"Assegnata a te: {leak}",
            ("transitioned", f"{leak}: new → in_progress"): f"{leak}: nuova → in corso",
            ("transitioned", f"The requester reopened {leak}"): f"Chi ha fatto la richiesta ha riaperto {leak}",
            ("updated", f"{leak}: title, due date changed"): f"{leak}: modifiche a titolo, scadenza",
            ("document_changed", "PROC-0001 Pump: how to: revision 2 sent for review"): "PROC-0001 Pump: how to: revisione 2 inviata in revisione",
            ("document_changed", "PROC-0001 Pump: something new"): "PROC-0001 Pump: something new",
            ("a_new_kind", "Something else"): "Something else"}
    for (kind, title), italian in said.items():
        assert notifications.said(title, kind) == title
        token = _language.set("it")
        try:
            assert notifications.said(title, kind) == italian
        finally:
            _language.reset(token)
    assert set(EDIT_FIELDS.values()) == set(notifications.FIELDS)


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


def test_every_package_and_what_it_defines_is_described_in_italian():
    import yaml
    names = json.loads((APP / "i18n" / "names.it.json").read_text(encoding="utf-8"))
    said: set[str] = set()

    def walk(x):
        if isinstance(x, dict):
            if isinstance(x.get("description"), str):
                said.add(" ".join(x["description"].split()))
            for v in x.values():
                walk(v)
        elif isinstance(x, list):
            for v in x:
                walk(v)
    files = sorted((APP.parent / "packages").glob("*/*.yaml"))
    assert files
    for f in files:
        walk(yaml.safe_load(f.read_text(encoding="utf-8")))
    assert sorted(d for d in said if d and d not in names) == []
    token = _language.set("it")
    try:
        assert built_in("A bending\n  magnet.") == "Un magnete che curva il fascio."
    finally:
        _language.reset(token)
