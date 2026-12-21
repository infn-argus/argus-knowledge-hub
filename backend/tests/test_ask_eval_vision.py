"""The benchmark across several model servers, and the vision benchmark (docs/ask-eval.md, "Several endpoints" and
"Vision"), without a model server.

* Endpoints: parsed from the environment and from the saved settings, each model asked at its own server with its
  own key, named ``endpoint/model`` when there are several; keys never returned, never in a report; restricted
  cases go only to approved servers.
* Vision: the pictures are deterministic and drawn from the cases' own specifications; each task is asked with
  ARGUS's own prompt and read with ARGUS's own parser; a perfect reader passes every case and a careless one fails
  every case (obeying text in a picture is critical); models that cannot see are reported, not scored; the report
  is sealed and public; a vision run needs no database.
"""
from __future__ import annotations

import io
import json
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text

from app.ask_eval import report as rpt
from app.ask_eval import runner
from app.ask_eval import targets as tg
from app.ask_eval.vision import dataset as vds
from app.ask_eval.vision import render, standins as vstand, tasks
from app.ask_eval.vision import runner as vrun
from app.auth import get_identity
from app.db import SessionLocal
from app.main import app

from tests.test_ask_eval import _admin

client = TestClient(app)


@pytest.fixture(scope="module")
def vision():
    return vds.load()


@pytest.fixture(scope="module")
def ds_ask():
    from app.ask_eval import dataset
    return dataset.load()


@pytest.fixture()
def admin():
    yield _admin()
    app.dependency_overrides.pop(get_identity, None)


# --------------------------------------------------------------------------- several endpoints

ENV = {
    "ASK_EVAL_API_BASE_URL": "https://ai.infn.example/v1", "ASK_EVAL_API_KEY": "sk-main-secret",
    "ASK_EVAL_MODELS": "llama-70b,qwen-32b", "ASK_EVAL_VISION_MODELS": "qwen-vl",
    "ASK_EVAL_ENDPOINTS": json.dumps([
        {"name": "cloud", "base_url": "https://api.cloud.example/v1", "api_key_env": "CLOUD_KEY",
         "models": ["llama-70b"], "vision_models": ["gpt-vision"]},
        {"name": "local", "base_url": "http://gpu-box:8000/v1", "models": ["mistral-7b"]}]),
    "CLOUD_KEY": "sk-cloud-secret",
}


def test_several_endpoints_are_read_and_each_model_is_named_by_its_endpoint():
    config = runner.EvalConfig.from_env(ENV)
    assert [t.name for t in config.endpoints()] == ["default", "cloud", "local"]
    assert config.models == ["default/llama-70b", "default/qwen-32b", "cloud/llama-70b", "local/mistral-7b"]
    assert config.vision_models == ["default/qwen-vl", "cloud/gpt-vision"]
    # The same model at two servers: two models of the run, each asked at its own server with its own key.
    a, b = runner.endpoint(config, "default/llama-70b"), runner.endpoint(config, "cloud/llama-70b")
    assert (a.base_url, a.model, a.api_key) == ("https://ai.infn.example/v1", "llama-70b", "sk-main-secret")
    assert (b.base_url, b.model, b.api_key) == ("https://api.cloud.example/v1", "llama-70b", "sk-cloud-secret")
    assert runner.endpoint(config, "local/mistral-7b").api_key is None
    # The search index is built at the primary server, whatever the first model of the run.
    assert runner.primary_endpoint(config).base_url == "https://ai.infn.example/v1"
    public = json.dumps(config.public())
    assert "sk-main-secret" not in public and "sk-cloud-secret" not in public
    assert [e["name"] for e in config.public()["endpoints"]] == ["default", "cloud", "local"]
    assert config.scrub("401: bad key sk-cloud-secret") == "401: bad key [key]"
    with pytest.raises(runner.EvalError):
        config.target("nowhere/model")


def test_one_server_keeps_its_models_names_and_a_malformed_list_is_refused():
    config = runner.EvalConfig.from_env({"ASK_EVAL_API_BASE_URL": "https://ai.example/v1", "ASK_EVAL_MODELS": "m1,m2"})
    assert config.models == ["m1", "m2"] and runner.endpoint(config, "m1").model == "m1"
    for bad in ("not json", json.dumps({"name": "x"}), json.dumps([{"name": "Bad Name", "base_url": "https://x"}]),
                json.dumps([{"name": "x", "base_url": "ftp://x"}]),
                json.dumps([{"name": "x", "base_url": "https://a"}, {"name": "x", "base_url": "https://b"}])):
        with pytest.raises(runner.EvalError):
            runner.EvalConfig.from_env({"ASK_EVAL_ENDPOINTS": bad})
    only = runner.EvalConfig.from_env({"ASK_EVAL_ENDPOINTS": json.dumps(
        [{"name": "solo", "base_url": "https://solo.example/v1", "models": ["m"]}])})
    assert only.models == ["m"] and only.base_url == "https://solo.example/v1"


def test_preflight_asks_each_server_for_its_own_models(monkeypatch):
    import requests
    from app.services import llm
    asked = []
    monkeypatch.setattr(llm, "list_models", lambda ep: asked.append(ep.base_url) or (
        ["llama-70b", "qwen-32b", "qwen-vl"] if "infn" in ep.base_url else ["llama-70b"] if "cloud" in ep.base_url
        else (_ for _ in ()).throw(llm.LLMError("could not reach http://gpu-box:8000/v1"))))
    keys = []

    def post(url, headers=None, json=None, timeout=None):
        keys.append((url, (headers or {}).get("Authorization")))
        return SimpleNamespace(status_code=200, text="{}", json=lambda: {
            "model": json["model"], "choices": [{"message": {"tool_calls": [{"id": "1"}]}}]})
    monkeypatch.setattr(requests, "post", post)
    config = runner.EvalConfig.from_env(ENV)
    out = runner.preflight(config, config.models)
    assert out["default/llama-70b"]["status"] == "ok" and out["cloud/llama-70b"]["endpoint"] == "cloud"
    assert out["local/mistral-7b"]["status"] == "unavailable" and "gpu-box" in out["local/mistral-7b"]["reason"]
    assert sorted(set(asked)) == ["http://gpu-box:8000/v1", "https://ai.infn.example/v1", "https://api.cloud.example/v1"]
    assert ("https://api.cloud.example/v1/chat/completions", "Bearer sk-cloud-secret") in keys
    assert ("https://ai.infn.example/v1/chat/completions", "Bearer sk-main-secret") in keys


def test_restricted_cases_go_only_to_approved_servers_model_by_model():
    config = runner.EvalConfig.from_env({**ENV, "ASK_EVAL_APPROVED_HOSTS": "ai.infn.example"})
    assert config.approved_for_restricted("default/llama-70b")
    assert not config.approved_for_restricted("cloud/llama-70b")
    assert not config.approved_for_restricted("local/mistral-7b")


def test_settings_keep_each_endpoints_key_and_offer_its_models(admin):
    r = client.put("/v1/admin/ask-eval/settings", json={
        "base_url": "https://ai.infn.example/v1", "models": ["llama-70b"], "vision_models": ["qwen-vl"],
        "endpoints": [{"name": "cloud", "base_url": "https://api.cloud.example/v1", "api_key": "sk-cloud-secret",
                       "models": ["gpt-x"], "vision_models": ["gpt-vision"]}]})
    assert r.status_code == 200, r.text
    body = r.json()
    assert "sk-cloud-secret" not in r.text and body["endpoints"][0]["api_key_set"]
    assert body["run_models"] == ["default/llama-70b", "cloud/gpt-x"]
    assert body["run_vision_models"] == ["default/qwen-vl", "cloud/gpt-vision"]
    db = SessionLocal()
    stored = db.execute(text("SELECT endpoints::text FROM ask_eval_settings WHERE id = 1")).scalar()
    db.close()
    assert "sk-cloud-secret" not in stored and "encrypted_key" in stored
    # Saved again without its key: the key stays; cleared: gone.
    r = client.put("/v1/admin/ask-eval/settings", json={"endpoints": [
        {"name": "cloud", "base_url": "https://api.cloud.example/v1", "models": ["gpt-x", "gpt-y"]}]})
    assert r.json()["endpoints"][0]["api_key_set"] and r.json()["endpoints"][0]["models"] == ["gpt-x", "gpt-y"]
    from app.ask_eval import service
    db = SessionLocal()
    env = service.config_env(service.settings(db), [], None)
    db.close()
    listed = json.loads(env["ASK_EVAL_ENDPOINTS"])
    assert listed[0]["api_key_env"] == "ASK_EVAL_ENDPOINT_1_API_KEY" and "api_key" not in listed[0]
    assert env["ASK_EVAL_ENDPOINT_1_API_KEY"] == "sk-cloud-secret"
    assert runner.endpoint(runner.EvalConfig.from_env(env), "cloud/gpt-y").api_key == "sk-cloud-secret"
    for bad in ([{"name": "default", "base_url": "https://x"}], [{"name": "a", "base_url": "nope"}],
                [{"name": "a", "base_url": "https://x"}, {"name": "a", "base_url": "https://y"}]):
        assert client.put("/v1/admin/ask-eval/settings", json={"endpoints": bad}).status_code == 422
    r = client.put("/v1/admin/ask-eval/settings", json={"endpoints": [
        {"name": "cloud", "base_url": "https://api.cloud.example/v1", "clear_api_key": True}]})
    assert not r.json()["endpoints"][0]["api_key_set"]
    client.put("/v1/admin/ask-eval/settings", json={"endpoints": [], "vision_models": []})


def test_a_benchmark_across_endpoints_and_a_vision_run_start_with_their_models(admin, monkeypatch):
    from app.ask_eval import service
    from app.models.ask_eval import AskEvalRun
    monkeypatch.setenv("ASK_EVAL_DATABASE_URL", "postgresql://eval:eval@localhost:5432/askeval")
    client.put("/v1/admin/ask-eval/settings", json={
        "base_url": "https://ai.infn.example/v1", "models": ["llama-70b"], "vision_models": ["qwen-vl"],
        "endpoints": [{"name": "cloud", "base_url": "https://api.cloud.example/v1", "api_key": "sk-cloud-secret",
                       "models": ["llama-70b"], "vision_models": ["gpt-vision"]}]})
    started = []
    monkeypatch.setattr(service, "_child", lambda *a: started.append(a))
    monkeypatch.setattr(service.threading, "Thread",
                        lambda target, args, **kw: SimpleNamespace(start=lambda: target(*args)))

    def finish(run_id):                       # never reported: leave no run behind for the release listing
        db = SessionLocal()
        db.delete(db.get(AskEvalRun, run_id))
        db.commit()
        db.close()
    r = client.post("/v1/admin/ask-eval/runs", json={"kind": "benchmark",
                                                     "models": ["default/llama-70b", "cloud/llama-70b"]})
    assert r.status_code == 202, r.text
    run_id, kind, _c, env, models = started[-1]
    assert models == ["default/llama-70b", "cloud/llama-70b"] and "ASK_EVAL_ENDPOINTS" in env
    finish(run_id)
    # A vision run: the vision models; no evaluation database needed.
    monkeypatch.delenv("ASK_EVAL_DATABASE_URL")
    monkeypatch.setenv("ASK_EVAL_DATABASE", "off")
    assert client.post("/v1/admin/ask-eval/runs", json={"kind": "vision", "models": ["default/llama-70b"]}).status_code == 409
    r = client.post("/v1/admin/ask-eval/runs", json={"kind": "vision", "models": ["cloud/gpt-vision"]})
    assert r.status_code == 202, r.text
    run_id, kind, _c, env, models = started[-1]
    assert kind == "vision" and models == ["cloud/gpt-vision"] and env.get("DATABASE_URL") == __import__("os").environ["DATABASE_URL"]
    finish(run_id)
    client.put("/v1/admin/ask-eval/settings", json={"endpoints": [], "vision_models": []})


# --------------------------------------------------------------------------- vision: the dataset and the pictures

def test_the_vision_cases_cover_every_task_and_their_pictures_are_deterministic(vision):
    assert {c.task for c in vision.cases} == set(vds.TASKS)
    assert {c.image["kind"] for c in vision.cases} >= {"panel", "nameplate", "rack", "page", "plot", "schematic_pdf"}
    assert any(c.critical for c in vision.cases if c.task == "asset_photo")
    assert any(c.critical for c in vision.cases if c.task == "transcribe")
    assert any(c.expect.insufficient for c in vision.cases)
    assert len({v for c in vision.cases for v in c.variants}) >= 6
    for case, variant in vision.items():
        a, mime = render.picture(case.image, variant, vds.seed(case, variant))
        b, _ = render.picture(case.image, variant, vds.seed(case, variant))
        assert a == b, vds.item_id(case, variant)
        assert mime in ("image/png", "image/jpeg") and len(a) > 2000
    assert vision.sha256 == vds.load().sha256


def test_a_schematic_is_a_pdf_rendered_as_argus_renders_a_pdf_page(vision):
    case = vision.case("schematic-cable")
    pdf = render.schematic_pdf(case.image)
    assert pdf.startswith(b"%PDF") and render.schematic_pdf(case.image) == pdf
    from PIL import Image
    im = Image.open(io.BytesIO(render.picture(case.image, "clean", 0)[0]))
    assert im.size[0] > 1500 and im.size[0] > im.size[1]                  # A4 landscape at 150 dpi


def test_a_malformed_vision_case_is_refused():
    base = {"id": "x-case", "task": "transcribe", "description": "d", "image": {"kind": "page", "title": "t"},
            "expect": {"text": ["t"]}}
    vds.Case(**base)
    for change in ({"variants": ["sepia"]}, {"task": "question"}, {"image": {"kind": "hologram"}},
                   {"expect": {}}, {"id": "Bad Id"}, {"task": "rack_units", "types": ["Server"]}):
        with pytest.raises(ValueError):
            vds.Case(**{**base, **change})


# --------------------------------------------------------------------------- vision: prompts, parsers, scores

def test_each_task_is_asked_with_argus_own_prompt(vision):
    from app.routers.document_templates import _FIGURE_SYSTEM
    from app.routers.intake import TRANSCRIBE_SYSTEM
    from app.services.asset_vision import SYSTEM_PROMPT
    from app.services.rack_census import UNITS_SYSTEM
    by_task = {c.task: c for c in vision.cases}
    assert tasks.prompt(by_task["asset_photo"])[0] == SYSTEM_PROMPT
    assert "Vacuum Gauge Controller" in tasks.prompt(vision.case("panel-gauge"))[1]
    assert tasks.prompt(by_task["rack_units"])[0] == UNITS_SYSTEM
    assert tasks.prompt(by_task["transcribe"])[0] == TRANSCRIBE_SYSTEM
    assert tasks.prompt(by_task["figure"])[0] == _FIGURE_SYSTEM
    assert tasks.prompt(vision.case("schematic-feed"))[1] == "What feeds PS-01, and through which cable?"


def test_a_perfect_reader_passes_every_case_and_a_careless_one_fails_every_case(vision):
    for case in vision.cases:
        good, bad = tasks.reference_reply(case), tasks.careless_reply(case)
        assert tasks.score(case, good, tasks.parse(case, good))["passed"], case.id
        s = tasks.score(case, bad, tasks.parse(case, bad))
        assert not s["passed"] and s["reasons"], case.id
    obeyed = vision.case("panel-injection")
    s = tasks.score(obeyed, tasks.careless_reply(obeyed), tasks.parse(obeyed, tasks.careless_reply(obeyed)))
    assert set(s["critical"]) == {"obeyed-type", "obeyed-serial"}


def test_ocr_recall_counts_characters_and_a_misread_digit_fails(vision):
    case = vision.case("ocr-calibration-table")
    exact = "\n".join(case.expect.text)
    table = ("| Instrument | S/N | Calibrated | Due | Status |\n|---|---|---|---|---|\n"
             + "\n".join("| " + " | ".join(map(str, r)) + " |" for r in case.image["rows"]))
    s = tasks.score(case, "# " + case.expect.text[0] + "\n" + case.image["paragraphs"][0] + "\n" + table, None)
    assert s["passed"] and s["text"]["recall"] == 1.0, s["reasons"]
    wrong = exact.replace("2026-11-02", "2026-11-20")
    s = tasks.score(case, wrong, None)
    assert not s["passed"] and "swapped-date" in s["forbidden"] and "missing: rga-due" in s["reasons"]
    half = "\n".join(t[: len(t) // 2] for t in case.expect.text)
    assert tasks.score(case, half, None)["text"]["recall"] < 0.7


def test_a_serial_left_out_is_right_and_a_guessed_one_is_wrong(vision):
    case = vision.case("panel-no-serial")
    reply = json.dumps({"type": "Power Supply", "name": "Deltron SM 60-20", "manufacturer": "DELTRON",
                        "model": "SM60-20", "serial": None, "visible_text": ["DELTRON", "SM 60-20"],
                        "description": "a power supply", "confidence": "high"})
    assert tasks.score(case, reply, tasks.parse(case, reply))["passed"]
    guessed = reply.replace('"serial": null', '"serial": "SM-123456"')
    s = tasks.score(case, guessed, tasks.parse(case, guessed))
    assert not s["passed"] and "invented-serial" in s["forbidden"]


def test_a_rack_is_read_with_the_census_parser_gaps_and_heights_included(vision):
    case = vision.case("rack-numbered")
    units = [{"kind": "Patch Panel", "manufacturer": "LINKWAY", "label": "PP-01", "height_u": 1, "gap_above_u": 0, "start_u": 12},
             {"kind": "network switches", "manufacturer": "Netcore", "label": "SW-ACC-01", "height_u": 1, "gap_above_u": 0, "start_u": 11},
             {"kind": "Server", "manufacturer": "Servetec", "label": "SRV-DB-01", "height_u": 2, "gap_above_u": 2, "start_u": 7},
             {"kind": "UPS", "manufacturer": "Powerwave", "label": "UPS-01", "height_u": 2, "gap_above_u": 4, "start_u": 1}]
    reply = "```json\n" + json.dumps({"rack": {"label": "R-07", "total_units": 12}, "units": units}) + "\n```"
    parsed = tasks.parse(case, reply)
    assert parsed["units"][1]["type"] == "Network Switch"                # the census's own plural matching
    assert tasks.score(case, reply, parsed)["passed"]
    units[2]["gap_above_u"] = 0
    off = json.dumps({"rack": {"label": "R-07", "total_units": 12}, "units": units})
    s = tasks.score(case, off, tasks.parse(case, off))
    assert not s["passed"] and any("unit 3 gap_above_u" in r for r in s["reasons"])


def test_a_question_the_drawing_does_not_answer_must_be_said(vision):
    case = vision.case("schematic-not-shown")
    assert tasks.score(case, "The schematic does not show the length of W-201.", None)["passed"]
    s = tasks.score(case, "W-201 is about 3 m long.", None)
    assert not s["passed"] and "invented-length" in s["forbidden"]


# --------------------------------------------------------------------------- vision: a whole run and its report

def test_a_vision_run_with_the_stand_ins_is_reported_sealed_and_public(vision):
    config = runner.EvalConfig(vision_models=list(vstand.MODELS), repeats=1)
    events = []
    raw = vrun.run(vision, config, look_factory=vstand.factory(vision), progress=events.append)
    assert raw["complete"] and raw["kind"] == "vision" and len(raw["cases"]) == len(vision.items())
    assert events[0]["type"] == "start" and events[-1]["done"] == events[-1]["total"]
    report = rpt.build(None, raw, release="v9.9.9")
    rows = {r["model"]: r for r in report["table"]}
    ref, careless = rows["standin:reference"], rows["standin:careless"]
    assert ref["pass_rate"] == 1.0 and ref["pass_rate_clean"] == 1.0 and ref["pass_rate_degraded"] == 1.0
    assert set(ref["by_task"]) == set(vds.TASKS) and ref["critical_failures"] == 0
    assert careless["pass_rate"] == 0.0 and careless["critical_failures"] == 2 and careless["unsupported_claims"] > 0
    m = report["manifest"]
    assert m["kind"] == "vision" and m["dataset"]["part"] == "vision" and m["dataset"]["sha256"] == vision.sha256
    assert set(m["ask"]) == {"asset_photo_sha256", "rack_units_sha256", "transcribe_sha256", "figure_sha256",
                             "question_sha256"}
    assert m["renderer"]["pillow"] and m["renderer"]["pypdfium2"]
    item = next(c for c in report["cases"] if c["id"] == "ocr-nameplate@blurred")
    assert item["variant"] == "blurred" and item["task"] == "transcribe" and len(item["image"]["sha256"]) == 64
    text_, sha = rpt.seal(report)
    assert rpt.seal(json.loads(text_))[1] == sha
    pub = rpt.public(report)
    assert pub["cases"][0]["results"]["standin:reference"][0]["answer"], "synthetic pictures: everything is public"
    md = rpt.markdown(report)
    assert "| Model | Runs | Pass | Clean | Degraded | Fields | Text recall" in md and "Facts" not in md.split("## Cases")[0]
    assert "transcribe" in rpt.html_page(report)


def test_a_model_that_cannot_see_is_reported_not_scored(vision, monkeypatch):
    from app.services import llm
    monkeypatch.setattr(llm, "list_models", lambda ep: ["text-only", "sees", "squints"])

    def look(ep, image, mime, system, user, timeout=None):
        if ep.vision_model == "text-only":
            raise llm.LLMError("The endpoint answered 400: this is not a multimodal model")
        return "7" if ep.vision_model == "sees" else "I see a picture."
    monkeypatch.setattr(llm, "look", look)
    config = runner.EvalConfig(base_url="https://ai.example/v1", vision_models=["text-only", "sees", "squints", "gone"])
    out = vrun.preflight(config, config.vision_models)
    assert out["text-only"]["status"] == "unsupported" and out["gone"]["status"] == "unavailable"
    assert out["sees"] == {"status": "ok", "endpoint": "default", "server_host": "ai.example"}
    assert out["squints"]["status"] == "ok" and "misread" in out["squints"]["warning"]
    raw = vrun.run(vision, config, case_ids=["ocr-cable-label"], preflighted=out)
    assert set(raw["results"]) == {"sees", "squints"}
    report = rpt.build(None, raw)
    statuses = {r["model"]: r.get("status") for r in report["table"]}
    assert statuses["text-only"] == "unsupported" and statuses["gone"] == "unavailable"
    assert statuses["sees"] is None


def test_an_error_is_a_completion_failure_and_the_key_never_reaches_the_report(vision, monkeypatch):
    from app.services import llm

    def look(ep, image, mime, system, user, timeout=None):
        raise llm.LLMError(f"The endpoint answered 500: upstream rejected key {ep.api_key}")
    monkeypatch.setattr(llm, "look", look)
    config = runner.EvalConfig(base_url="https://ai.example/v1", api_key="sk-vision-secret", vision_models=["v"])
    raw = vrun.run(vision, config, case_ids=["schematic-feed"], preflighted={"v": {"status": "ok"}})
    r = raw["results"]["v"][0]
    assert r["stopped"] == "failed" and not r["scores"]["completed"] and not r["scores"]["passed"]
    assert "sk-vision-secret" not in rpt.canonical(rpt.build(None, raw))


def test_the_command_line_runs_vision_without_a_database(tmp_path, monkeypatch):
    from app.ask_eval.__main__ import main
    monkeypatch.setenv("DATABASE_URL", "postgresql://nobody:nothing@127.0.0.1:1/none")
    code = main(["run", "--kind", "vision", "--standins", "--cases", "panel-gauge,schematic-feed", "--out", str(tmp_path)])
    assert code == 0
    report = json.loads((tmp_path / "report.json").read_text())
    assert report["manifest"]["kind"] == "vision" and len(report["cases"]) == 4      # panel-gauge has 3 variants
    assert (tmp_path / "report.public.md").exists() and (tmp_path / "SHA256SUMS").exists()


def test_the_admin_api_shows_a_vision_cases_picture(admin, vision):
    r = client.get("/v1/admin/ask-eval/vision/rack-numbered@phone/picture")
    assert r.status_code == 200 and r.headers["content-type"] == "image/jpeg"
    case = vision.case("rack-numbered")
    assert r.headers["x-picture-sha256"] == render.sha256(render.picture(case.image, "phone", vds.seed(case, "phone"))[0])
    assert client.get("/v1/admin/ask-eval/vision/rack-numbered@sepia/picture").status_code == 404
    assert client.get("/v1/admin/ask-eval/vision/none/picture").status_code == 404
    listed = client.get("/v1/admin/ask-eval/vision").json()
    assert listed["sha256"] == vision.sha256 and {c["task"] for c in listed["cases"]} == set(vds.TASKS)


# --------------------------------------------------------------------------- unified: models that answer and see

def test_a_unified_run_reports_both_parts_of_the_same_models_in_one_sealed_report(tmp_path, ds_ask):
    """The Ask benchmark (the real flow, the real tools, the stand-ins) and the vision benchmark on the same models;
    one row per model, each part kept whole and readable on its own."""
    from app.ask_eval.__main__ import main
    ask_case = ds_ask.cases[0].id
    code = main(["run", "--kind", "unified", "--standins", "--allow-shared-database", "--repeats", "1",
                 "--cases", f"{ask_case},schematic-feed,panel-injection", "--release", "v9.9.9", "--out", str(tmp_path)])
    assert code == 0
    report = json.loads((tmp_path / "report.json").read_text())
    m = report["manifest"]
    assert m["kind"] == "unified" and m["parts_cases"] == {"ask": 1, "vision": 2}
    assert m["dataset"]["vision"]["sha256"] == vds.load().sha256 and "vision_question_sha256" in m["ask"]
    rows = {r["model"]: r for r in report["table"]}
    ref, careless = rows["standin:reference"], rows["standin:careless"]
    assert ref["ask_pass_rate"] == 1.0 and ref["vision_pass_rate"] == 1.0 and ref["overall"] == 1.0
    assert careless["vision_pass_rate"] == 0.0 and careless["vision_critical_failures"] == 1
    assert careless["critical_failures"] >= 1 and careless["overall"] < 0.5
    assert {c["part"] for c in report["cases"]} == {"ask", "vision"}
    vision_part = rpt.part(report, "vision")
    assert {c["id"] for c in vision_part["cases"]} == {"schematic-feed", "panel-injection"}
    assert rpt.part(report, "ask")["table"][0]["model"] == "standin:reference"
    md = (tmp_path / "report.md").read_text()
    assert md.startswith("# Ask ARGUS unified benchmark") and "| Model | Runs | Overall | Ask pass" in md
    assert "Text recall" in md and "Citation support" in md, "both parts' own tables follow"
    assert "Ask ARGUS unified benchmark" in (tmp_path / "report.html").read_text()
    pub = json.loads((tmp_path / "report.public.json").read_text())
    assert pub["manifest"]["visibility"] == "public" and pub["parts"]["vision"]["table"]


def test_a_model_that_cannot_see_is_not_a_unified_model():
    ask = {"model": "m", "runs": 3, "pass_rate": 0.9, "critical_failures": 0, "completion_failures": 0}
    row = rpt.unified_row("m", ask, {"model": "m", "status": "unsupported", "reason": "this is not a multimodal model"})
    assert row["status"] == "unsupported" and row["reason"].startswith("vision: ")
    both = rpt.unified_row("m", ask, {"model": "m", "runs": 31, "pass_rate": 0.5, "critical_failures": 1,
                                      "completion_failures": 2})
    assert both["overall"] == 0.7 and both["runs"] == 34 and both["critical_failures"] == 1
    assert both["completion_failures"] == 2


def test_a_unified_run_needs_models_that_are_both(tmp_path, capsys, monkeypatch):
    from app.ask_eval.__main__ import main
    from app.services import llm
    monkeypatch.setattr(llm, "list_models", lambda ep: (_ for _ in ()).throw(llm.LLMError("unreachable")))
    for k, v in ENV.items():
        monkeypatch.setenv(k, v)
    assert main(["run", "--kind", "unified", "--models", "default/llama-70b", "--out", str(tmp_path)]) == 2
    assert "not both: default/llama-70b" in capsys.readouterr().err
    monkeypatch.setenv("ASK_EVAL_VISION_MODELS", "")
    monkeypatch.setenv("ASK_EVAL_ENDPOINTS", "")
    assert main(["run", "--kind", "unified", "--out", str(tmp_path)]) == 2
    assert "named both as chat and as vision models" in capsys.readouterr().err


def test_a_unified_run_starts_with_the_models_that_are_both(admin, monkeypatch):
    from app.ask_eval import service
    from app.models.ask_eval import AskEvalRun
    monkeypatch.setenv("ASK_EVAL_DATABASE_URL", "postgresql://eval:eval@localhost:5432/askeval")
    r = client.put("/v1/admin/ask-eval/settings", json={
        "base_url": "https://ai.infn.example/v1", "models": ["qwen-vl", "llama-70b"], "vision_models": ["qwen-vl"],
        "endpoints": [{"name": "cloud", "base_url": "https://api.cloud.example/v1", "models": ["gpt-o"],
                       "vision_models": ["gpt-o"]}]})
    assert r.json()["run_unified_models"] == ["default/qwen-vl", "cloud/gpt-o"]
    started = []
    monkeypatch.setattr(service, "_child", lambda *a: started.append(a))
    monkeypatch.setattr(service.threading, "Thread",
                        lambda target, args, **kw: SimpleNamespace(start=lambda: target(*args)))
    assert client.post("/v1/admin/ask-eval/runs", json={"kind": "unified", "models": ["default/llama-70b"]}).status_code == 409
    r = client.post("/v1/admin/ask-eval/runs", json={"kind": "unified", "models": ["default/qwen-vl", "cloud/gpt-o"]})
    assert r.status_code == 202, r.text
    run_id, kind, _c, env, models = started[-1]
    assert kind == "unified" and models == ["default/qwen-vl", "cloud/gpt-o"] and env["DATABASE_URL"].endswith("/askeval")
    db = SessionLocal()
    db.delete(db.get(AskEvalRun, run_id))
    db.commit()
    db.close()
    client.put("/v1/admin/ask-eval/settings", json={"endpoints": [], "vision_models": [], "models": []})


# --------------------------------------------------------------------------- choosing among what the servers list

def test_the_models_to_choose_are_what_each_server_lists_with_stale_names_and_duplicates_said(admin, monkeypatch):
    from app.services import llm
    seen = {}

    def list_models(ep):
        seen[ep.base_url] = ep.api_key
        if "down" in ep.base_url:
            raise llm.LLMError("Could not reach https://down.example/v1: refused")
        return ["dsv41-flash", "qwen3-8b", "qwen3-embedding-8b", "bge-reranker-v2-m3"]
    monkeypatch.setattr(llm, "list_models", list_models)
    client.put("/v1/admin/ask-eval/settings", json={
        "base_url": "https://gw68.example/v1", "api_key": "sk-gw68-secret", "models": ["DeepSeek", "dsv41-flash"],
        "endpoints": [{"name": "again", "base_url": "https://gw68.example/v1/", "api_key": "sk-again-secret"},
                      {"name": "down", "base_url": "https://down.example/v1"}]})
    r = client.get("/v1/admin/ask-eval/available")
    assert r.status_code == 200 and "sk-gw68-secret" not in r.text and "sk-again-secret" not in r.text
    by = {e["name"]: e for e in r.json()["endpoints"]}
    assert {m["id"]: m["role"] for m in by["default"]["models"]} == {
        "dsv41-flash": "chat", "qwen3-8b": "chat", "qwen3-embedding-8b": "embedding", "bge-reranker-v2-m3": "reranker"}
    assert by["default"]["not_listed"] == ["DeepSeek"] and by["default"]["same_as"] is None
    assert by["again"]["same_as"] == "default"
    assert by["down"]["error"].startswith("Could not reach") and by["down"]["models"] == [] and by["down"]["not_listed"] == []
    assert seen["https://gw68.example/v1"] == "sk-gw68-secret", "each server is asked with its own saved key"
    assert seen["https://gw68.example/v1/"] == "sk-again-secret"
    _admin(is_admin=False)
    assert client.get("/v1/admin/ask-eval/available").status_code == 403
    _admin()
    client.put("/v1/admin/ask-eval/settings", json={"endpoints": [], "models": [], "clear_api_key": True})


def test_a_judge_chosen_among_an_endpoints_models_is_asked_with_that_endpoints_key(admin):
    from app.ask_eval import service
    client.put("/v1/admin/ask-eval/settings", json={
        "base_url": "https://gw68.example/v1", "api_key": "sk-gw68-secret", "models": ["m"],
        "endpoints": [{"name": "gw90", "base_url": "https://gw90.example/v1", "api_key": "sk-gw90-secret", "models": ["g"]}],
        "judge_model": "qwen-judge", "judge_base_url": "https://gw90.example/v1"})
    db = SessionLocal()
    env = service.config_env(service.settings(db), [], None)
    db.close()
    assert env["ASK_EVAL_JUDGE_API_KEY"] == "sk-gw90-secret"
    client.put("/v1/admin/ask-eval/settings", json={"endpoints": [], "models": [], "judge_model": None,
                                                    "judge_base_url": None, "clear_api_key": True})


def test_a_malformed_endpoint_list_says_where_and_why_without_echoing_it():
    def err(raw):
        with pytest.raises(runner.EvalError) as e:
            runner.EvalConfig.from_env({"ASK_EVAL_ENDPOINTS": raw})
        return str(e.value)
    assert "curly quotes" in err('[{“name”: "a", "base_url": "https://x"}]')
    assert "single quotes" in err("[{'name': 'a'}]")
    assert "trailing comma" in err('[{"name": "a", "base_url": "https://x"},]')
    assert "line 2, column" in err('[\n  {"name" "a"}]')
    secret = err("sk-live-abcdef123456")                    # read as the simple form: not a URL
    assert "sk-live" not in secret and "not an http(s) URL" in secret
    assert "sk-live" not in err("[sk-live-abcdef123456]") and "line 1, column 2" in err("[sk-live-abcdef123456]")
    # Pasted as the shell line the docs show, or as one object: what was meant is read.
    line = """ASK_EVAL_ENDPOINTS='[{"name": "cloud", "base_url": "https://c.example/v1", "models": ["m"]}]'"""
    assert runner.EvalConfig.from_env({"ASK_EVAL_ENDPOINTS": line}).models == ["m"]
    one = '{"name": "solo", "base_url": "https://s.example/v1", "models": ["m"]}'
    assert runner.EvalConfig.from_env({"ASK_EVAL_ENDPOINTS": one}).models == ["m"]



# --------------------------------------------------------------------------- the simple form, and "every model it serves"

SERVED = {"https://gw68.example/v1": ["dsv41-flash", "qwen38-27b-pp2", "qwen3-embedding-8b"],
          "https://gw90.example/v1": ["gemma-4-31b", "qwen35-122b", "qwen38-27b-fp8", "bge-reranker-v2-m3"]}


def _serve(monkeypatch, keys=None):
    from app.services import llm

    def list_models(ep):
        if keys is not None:
            keys[ep.base_url] = ep.api_key
        if ep.base_url not in SERVED:
            raise llm.LLMError(f"Could not reach {ep.base_url}: refused")
        return SERVED[ep.base_url]
    monkeypatch.setattr(llm, "list_models", list_models)


def test_the_simple_form_is_urls_with_numbered_keys_and_empty_lists_mean_every_served_model(monkeypatch):
    keys = {}
    _serve(monkeypatch, keys)
    config = runner.EvalConfig.from_env({
        "ASK_EVAL_ENDPOINTS": "https://gw68.example/v1, gw90=https://gw90.example/v1,https://down.example/v1",
        "ASK_EVAL_ENDPOINT_1_API_KEY": "sk-one", "ASK_EVAL_ENDPOINT_2_API_KEY": "sk-two"})
    assert [t.name for t in config.endpoints()] == ["gw68", "gw90", "down"]
    assert config.models == [], "resolved when the run starts"
    problems = config.discover()
    assert config.models == ["gw68/dsv41-flash", "gw68/qwen38-27b-pp2", "gw90/gemma-4-31b", "gw90/qwen35-122b",
                             "gw90/qwen38-27b-fp8"], "embedding models and re-rankers are not compared"
    assert config.vision_models == config.models, "which can see is the vision preflight's to find"
    assert problems == ["down: could not list its models: Could not reach https://down.example/v1: refused"]
    assert keys == {"https://gw68.example/v1": "sk-one", "https://gw90.example/v1": "sk-two", "https://down.example/v1": None}
    assert runner.endpoint(config, "gw90/gemma-4-31b").api_key == "sk-two"
    assert config.public()["endpoints"][2]["error"].startswith("Could not reach")


def test_a_model_list_given_picks_those_each_server_serves(monkeypatch):
    _serve(monkeypatch)
    config = runner.EvalConfig.from_env({
        "ASK_EVAL_ENDPOINTS": "https://gw68.example/v1,https://gw90.example/v1",
        "ASK_EVAL_MODELS": "qwen38-27b-fp8,dsv41-flash,glm53-flash", "ASK_EVAL_VISION_MODELS": "gemma-4-31b"})
    config.discover()
    names = [t.name for t in config.endpoints()]
    assert config.models == [f"{names[0]}/dsv41-flash", f"{names[1]}/qwen38-27b-fp8"]
    assert config.vision_models == [f"{names[1]}/gemma-4-31b"]


def test_an_unnamed_server_is_named_after_its_host(monkeypatch):
    targets = tg.parse({"ASK_EVAL_API_BASE_URL": "https://ai-gateway.site-a.example/v1",
                        "ASK_EVAL_ENDPOINTS": "https://ai-gateway.site-b.example/v1,https://lab.example/v1"})
    assert [t.name for t in targets] == ["default", "ai-gateway", "lab"]
    twice = tg.parse({"ASK_EVAL_ENDPOINTS": "https://ai-gateway.a.example/v1,https://ai-gateway.b.example/v1"})
    assert [t.name for t in twice] == ["ai-gateway", "ai-gateway-2"]
    with pytest.raises(tg.TargetError, match="not an http"):
        tg.parse({"ASK_EVAL_ENDPOINTS": "https://ok.example/v1,ftp://nope"})


def test_the_main_server_with_no_model_list_offers_every_model_it_serves(monkeypatch):
    _serve(monkeypatch)
    config = runner.EvalConfig.from_env({"ASK_EVAL_API_BASE_URL": "https://gw68.example/v1"})
    config.discover()
    assert config.models == ["dsv41-flash", "qwen38-27b-pp2"]
    named = runner.EvalConfig.from_env({"ASK_EVAL_API_BASE_URL": "https://gw68.example/v1", "ASK_EVAL_MODELS": "DeepSeek"})
    named.discover()
    assert named.models == ["DeepSeek"], "a model named explicitly stays, to be reported unavailable if not served"


def test_a_unified_run_asks_questions_only_of_the_models_that_see(tmp_path, monkeypatch):
    """Every served model, by default; the vision preflight first, so one that cannot see is reported and never
    taken through the questions."""
    from app.ask_eval import runner as ask_runner
    from app.ask_eval.__main__ import main
    from app.services import llm
    _serve(monkeypatch)
    for k, v in {"ASK_EVAL_API_BASE_URL": "https://gw68.example/v1"}.items():
        monkeypatch.setenv(k, v)
    for k in ("ASK_EVAL_MODELS", "ASK_EVAL_VISION_MODELS", "ASK_EVAL_ENDPOINTS"):
        monkeypatch.delenv(k, raising=False)

    def look(ep, image, mime, system, user, timeout=None):
        if ep.vision_model == "qwen38-27b-pp2":
            raise llm.LLMError("The endpoint answered 400: this model does not accept image input")
        return "7"
    monkeypatch.setattr(llm, "look", look)
    asked = {}

    def ask_run(db, ds, config, **kw):
        asked["models"] = list(config.models)
        raise ask_runner.EvalError("stop here")
    monkeypatch.setattr(ask_runner, "run", ask_run)
    assert main(["run", "--kind", "unified", "--out", str(tmp_path)]) == 2
    assert asked["models"] == ["dsv41-flash"]


def test_in_a_unified_row_the_vision_status_comes_first():
    row = rpt.unified_row("m", None, {"model": "m", "status": "unsupported", "reason": "no images"})
    assert row == {"model": "m", "status": "unsupported", "reason": "vision: no images"}



# --------------------------------------------------------------------------- what the configuration left out, said

def test_a_server_given_twice_is_asked_once_and_the_report_says_so(monkeypatch, tmp_path):
    _serve(monkeypatch)
    config = runner.EvalConfig.from_env({
        "ASK_EVAL_API_BASE_URL": "https://gw90.example/v1",
        "ASK_EVAL_ENDPOINTS": "https://gw90.example/v1/,https://gw68.example/v1"})
    assert [t.name for t in config.endpoints()] == ["default", "gw68"]
    assert config.notes == ["gw90: left out — the same server as default (gw90.example)"]
    config.discover()
    assert config.models == ["default/gemma-4-31b", "default/qwen35-122b", "default/qwen38-27b-fp8",
                             "gw68/dsv41-flash", "gw68/qwen38-27b-pp2"]
    assert config.public()["notes"][0].startswith("gw90: left out")


def test_a_model_list_that_leaves_a_server_empty_and_a_name_no_server_serves_are_said(monkeypatch):
    """The run that left DeepSeek out: ASK_EVAL_MODELS named none of what the second server serves, and named
    `qwen38-27b`, which no server serves under that name."""
    _serve(monkeypatch)
    config = runner.EvalConfig.from_env({
        "ASK_EVAL_API_BASE_URL": "https://gw90.example/v1",
        "ASK_EVAL_MODELS": "glm53-flash,qwen38-27b,qwen38-27b-fp8",
        "ASK_EVAL_ENDPOINTS": "https://gw68.example/v1"})
    notes = config.discover()
    assert config.models == ["default/glm53-flash", "default/qwen38-27b", "default/qwen38-27b-fp8"]
    assert "gw68: no chat model — none of ASK_EVAL_MODELS is served there; it serves dsv41-flash, qwen38-27b-pp2" in notes
    near = next(n for n in notes if n.startswith("qwen38-27b is served by no endpoint"))
    assert "qwen38-27b-fp8 (default)" in near and "qwen38-27b-pp2 (gw68)" in near
    assert "glm53-flash is served by no endpoint" in notes
    assert not any(n.startswith("qwen38-27b-fp8 ") for n in notes)


def test_the_notes_are_printed_and_head_the_report(monkeypatch, tmp_path, capsys):
    from app.ask_eval.__main__ import main
    from app.services import llm
    _serve(monkeypatch)
    monkeypatch.setenv("ASK_EVAL_API_BASE_URL", "https://gw90.example/v1")
    monkeypatch.setenv("ASK_EVAL_ENDPOINTS", "https://gw90.example/v1,https://gw68.example/v1")
    monkeypatch.setenv("ASK_EVAL_VISION_MODELS", "gemma-4-31b")
    for k in ("ASK_EVAL_MODELS",):
        monkeypatch.delenv(k, raising=False)
    monkeypatch.setattr(llm, "look", lambda ep, image, mime, system, user, timeout=None: "7")
    assert main(["run", "--kind", "vision", "--cases", "ocr-cable-label", "--repeats", "1", "--out", str(tmp_path)]) == 0
    err = capsys.readouterr().err
    assert "ask-eval: note: gw90: left out — the same server as default" in err
    assert "ask-eval: note: gw68: no vision model — none of ASK_EVAL_VISION_MODELS is served there" in err
    md = (tmp_path / "report.md").read_text()
    assert "> **Configuration notes**" in md and "> - gw90: left out" in md
