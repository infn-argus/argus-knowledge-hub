"""Evaluation runs as ARGUS keeps them: the settings an administrator saves, a run started from Administration,
a report uploaded from a CI job, and the history per release.

A run started here does not touch this installation's data: it runs as a separate process (``python -m
app.ask_eval run``) against the evaluation's own database. That is ``ASK_EVAL_DATABASE_URL`` when the operator
gives one; otherwise a database of its own on this installation's PostgreSQL server, named after this one with
``_ask_eval`` (``argus`` → ``argus_ask_eval``), made the first time it is needed. ``ASK_EVAL_DATABASE=off`` turns
that off. A run never uses this installation's own database. The process gets the model server's key in its environment only; the key is
read from the encrypted settings, never written anywhere else, and taken out of anything the process prints.
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import threading
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Optional

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.ask_eval import report as rpt
from app.ask_eval.runner import EvalConfig
from app.models.ask_eval import AskEvalRun, AskEvalSettings

KINDS = ("release", "benchmark", "configurations", "simulated", "vision", "unified")


class ServiceError(Exception):
    pass


def settings(db: Session) -> AskEvalSettings:
    row = db.get(AskEvalSettings, 1)
    if row is None:
        row = AskEvalSettings(id=1, models=[], approved_hosts=[])
        db.add(row)
        db.flush()
    return row


SUFFIX = "_ask_eval"


def _derived_url() -> Optional[str]:
    """This installation's server, a database of the evaluation's own: same host, user and password."""
    from sqlalchemy.engine import make_url
    own = os.environ.get("DATABASE_URL")
    if not own or os.environ.get("ASK_EVAL_DATABASE", "").lower() in ("off", "0", "false", "no"):
        return None
    url = make_url(own)
    if not url.drivername.startswith("postgresql") or not url.database:
        return None
    return url.set(database=f"{url.database}{SUFFIX}").render_as_string(hide_password=False)


def database_url() -> Optional[str]:
    return os.environ.get("ASK_EVAL_DATABASE_URL") or _derived_url()


def database_name() -> Optional[str]:
    """Only the name, for the page: never the address or the password."""
    from sqlalchemy.engine import make_url
    url = database_url()
    return make_url(url).database if url else None


def ensure_database(url: str) -> None:
    """The evaluation's database exists, made on this server when it does not. Refused with the reason when the
    installation's account may not make databases."""
    from sqlalchemy import create_engine, text
    from sqlalchemy.engine import make_url
    target = make_url(url)
    own = os.environ.get("DATABASE_URL")
    if os.environ.get("ASK_EVAL_DATABASE_URL") or not own:
        return                                   # the operator's database: theirs to make
    engine = create_engine(make_url(own), isolation_level="AUTOCOMMIT", pool_pre_ping=True)
    try:
        with engine.connect() as c:
            if c.scalar(text("select 1 from pg_database where datname = :n"), {"n": target.database}):
                return
            name = target.database.replace('"', '""')
            c.execute(text(f'create database "{name}"'))
    except Exception as exc:  # noqa: BLE001 — no CREATEDB right, a managed server
        raise ServiceError(f"the evaluation's database {target.database} could not be made on this server ({exc.__class__.__name__}): "
                           "make it, or set ASK_EVAL_DATABASE_URL (docs/ask-eval.md)")
    finally:
        engine.dispose()


def targets_of(row: AskEvalSettings) -> list:
    """The servers the saved settings name (without their keys): the main one, then the further endpoints."""
    from app.ask_eval.targets import Target
    out = []
    if row.base_url:
        out.append(Target(name="default", base_url=row.base_url, models=list(row.models or []),
                          vision_models=list(row.vision_models or [])))
    for e in row.endpoints or []:
        out.append(Target(name=e["name"], base_url=e["base_url"], models=list(e.get("models") or []),
                          vision_models=list(e.get("vision_models") or [])))
    return out


def model_names(row: AskEvalSettings, vision: bool = False) -> list[str]:
    """The models a run may ask, named as the run names them (``endpoint/model`` with several endpoints)."""
    from app.ask_eval import targets as tg
    return tg.labels(targets_of(row), vision=vision)


def _role(model_id: str) -> str:
    """What a listed model is for, from its name: an embedding model, a re-ranker, or (anything else) a model that
    answers. Servers do not say; the names do (``*embed*``, ``*rerank*``)."""
    n = model_id.lower()
    return "embedding" if "embed" in n else "reranker" if "rerank" in n else "chat"


def available(row: AskEvalSettings) -> list[dict]:
    """Each saved endpoint with the models its server lists (asked with the saved key, which never leaves this
    process), each model's role, and the saved names the server does not list. Endpoints are asked at once."""
    from concurrent.futures import ThreadPoolExecutor
    from app.services import llm
    from app.services.crypto import decrypt_secret
    keys = {"default": row.encrypted_key, **{e["name"]: e.get("encrypted_key") for e in row.endpoints or []}}
    targets = targets_of(row)

    def ask(t):
        key = keys.get(t.name)
        ep = llm.Endpoint(base_url=t.base_url, model="-", api_key=decrypt_secret(key) if key else None)
        try:
            return llm.list_models(ep), None
        except llm.LLMError as e:
            return None, str(e)
    with ThreadPoolExecutor(max_workers=max(1, len(targets))) as pool:
        listed = list(pool.map(ask, targets))
    out, seen = [], {}
    for t, (models, error) in zip(targets, listed):
        host = t.host
        chosen = set(t.models) | set(t.vision_models)
        out.append({"name": t.name, "base_url": t.base_url, "host": host, "error": error,
                    "same_as": seen.get(t.base_url.rstrip("/")),
                    "models": [{"id": m, "role": _role(m)} for m in models or []],
                    "not_listed": [] if models is None else sorted(m for m in chosen if m not in set(models))})
        seen.setdefault(t.base_url.rstrip("/"), t.name)
    return out


def unified_names(row: AskEvalSettings) -> list[str]:
    """The models a unified run may ask: named both as chat and as vision models (at the same endpoint)."""
    vision = set(model_names(row, vision=True))
    return [m for m in model_names(row) if m in vision]


def release_model(row: AskEvalSettings) -> Optional[str]:
    """The production candidate, named as the run names it (a name saved before there were several endpoints is
    the main server's)."""
    names = model_names(row)
    m = row.release_model or (names[0] if names else None)
    if m and m not in names and f"default/{m}" in names:
        return f"default/{m}"
    return m


def settings_out(row: AskEvalSettings) -> dict:
    return {"base_url": row.base_url, "api_key_set": bool(row.encrypted_key), "models": row.models or [],
            "vision_models": row.vision_models or [],
            "endpoints": [{"name": e["name"], "base_url": e["base_url"], "api_key_set": bool(e.get("encrypted_key")),
                           "models": e.get("models") or [], "vision_models": e.get("vision_models") or []}
                          for e in row.endpoints or []],
            "run_models": model_names(row), "run_vision_models": model_names(row, vision=True),
            "run_unified_models": unified_names(row),
            "release_model": row.release_model, "embedding_model": row.embedding_model,
            "rerank_model": row.rerank_model, "judge_model": row.judge_model, "judge_base_url": row.judge_base_url,
            "judge_api_key_set": bool(row.encrypted_judge_key), "approved_hosts": row.approved_hosts or [],
            "repeats": row.repeats, "case_timeout_s": row.case_timeout_s,
            "max_output_tokens": row.max_output_tokens, "updated_by": row.updated_by,
            "updated_at": row.updated_at, "database_configured": bool(database_url()),
            "database": database_name(),
            "database_source": "configured" if os.environ.get("ASK_EVAL_DATABASE_URL") else "same server" if database_url() else None}


def save_settings(db: Session, values: dict, actor: str) -> AskEvalSettings:
    from app.services.crypto import encrypt_secret
    row = settings(db)
    for k in ("base_url", "models", "vision_models", "release_model", "embedding_model", "rerank_model",
              "judge_model", "judge_base_url", "approved_hosts", "repeats", "case_timeout_s", "max_output_tokens"):
        if k in values:
            setattr(row, k, values[k])
    if "endpoints" in values:
        row.endpoints = _endpoints(row.endpoints or [], values["endpoints"] or [])
    if values.get("api_key"):
        row.encrypted_key = encrypt_secret(values["api_key"])
    if values.get("clear_api_key"):
        row.encrypted_key = None
    if values.get("judge_api_key"):
        row.encrypted_judge_key = encrypt_secret(values["judge_api_key"])
    if values.get("clear_judge_api_key"):
        row.encrypted_judge_key = None
    row.updated_by, row.updated_at = actor, datetime.now(timezone.utc)
    db.flush()
    return row


def _endpoints(saved: list[dict], given: list[dict]) -> list[dict]:
    """The further endpoints as given, each keeping its saved key (by name) unless a new one is given or it is
    cleared. Names are unique and not "default" (the main server's)."""
    from app.ask_eval.targets import NAME
    from app.services.crypto import encrypt_secret
    keys = {e["name"]: e.get("encrypted_key") for e in saved}
    out, seen = [], set()
    for e in given:
        name = (e.get("name") or "").strip().lower()
        if not NAME.match(name) or name == "default":
            raise ServiceError(f"an endpoint's name is lower-case letters, digits, '.', '_' or '-', and not 'default': {name!r}")
        if name in seen:
            raise ServiceError(f"two endpoints are named {name}")
        seen.add(name)
        url = (e.get("base_url") or "").strip()
        if not url.startswith(("https://", "http://")):
            raise ServiceError(f"endpoint {name}: the base URL is an http(s) URL")
        key = None if e.get("clear_api_key") else keys.get(name)
        if e.get("api_key"):
            key = encrypt_secret(e["api_key"])
        clean = lambda v: [m.strip() for m in v or [] if m and m.strip()]  # noqa: E731
        out.append({"name": name, "base_url": url, "encrypted_key": key, "models": clean(e.get("models")),
                    "vision_models": clean(e.get("vision_models"))})
    return out


def config_env(row: AskEvalSettings, models: list[str], repeats: Optional[int]) -> dict:
    """The child process's ASK_EVAL_* environment from the saved settings (keys decrypted here, in memory)."""
    from app.services.crypto import decrypt_secret
    env = {"ASK_EVAL_API_BASE_URL": row.base_url or "", "ASK_EVAL_MODELS": ",".join(row.models or []),
           "ASK_EVAL_VISION_MODELS": ",".join(row.vision_models or []),
           "ASK_EVAL_REPEATS": str(repeats or row.repeats or 1), "ASK_EVAL_CASE_TIMEOUT": str(row.case_timeout_s or 300),
           "ASK_EVAL_APPROVED_HOSTS": ",".join(row.approved_hosts or [])}
    for k, v in (("ASK_EVAL_EMBEDDING_MODEL", row.embedding_model), ("ASK_EVAL_RERANK_MODEL", row.rerank_model),
                 ("ASK_EVAL_JUDGE_MODEL", row.judge_model), ("ASK_EVAL_JUDGE_BASE_URL", row.judge_base_url),
                 ("ASK_EVAL_MAX_OUTPUT_TOKENS", str(row.max_output_tokens) if row.max_output_tokens else None)):
        if v:
            env[k] = v
    if row.encrypted_key:
        env["ASK_EVAL_API_KEY"] = decrypt_secret(row.encrypted_key)
    if row.encrypted_judge_key:
        env["ASK_EVAL_JUDGE_API_KEY"] = decrypt_secret(row.encrypted_judge_key)
    elif row.judge_model and row.judge_base_url:
        # A judge picked among an endpoint's models is asked with that endpoint's key.
        same = next((e.get("encrypted_key") for e in row.endpoints or []
                     if e["base_url"].rstrip("/") == row.judge_base_url.rstrip("/")), None)
        if same is None and (row.base_url or "").rstrip("/") == row.judge_base_url.rstrip("/"):
            same = row.encrypted_key
        if same:
            env["ASK_EVAL_JUDGE_API_KEY"] = decrypt_secret(same)
    if row.endpoints:
        listed = []
        for i, e in enumerate(row.endpoints):
            item = {"name": e["name"], "base_url": e["base_url"], "models": e.get("models") or [],
                    "vision_models": e.get("vision_models") or []}
            if e.get("encrypted_key"):
                var = f"ASK_EVAL_ENDPOINT_{i + 1}_API_KEY"         # *_API_KEY: taken out of what the run prints
                env[var] = decrypt_secret(e["encrypted_key"])
                item["api_key_env"] = var
            listed.append(item)
        env["ASK_EVAL_ENDPOINTS"] = json.dumps(listed)
    return env


# --------------------------------------------------------------------------- storing reports

def store(db: Session, report: dict, *, source: str, requested_by: Optional[str]) -> AskEvalRun:
    """A finished report, sealed: its SHA-256 over the canonical JSON, and the public version's. A run id is
    stored once; a second report under the same id is refused."""
    m = report.get("manifest") or {}
    if m.get("schema") != rpt.SCHEMA:
        raise ServiceError(f"not an Ask evaluation report ({rpt.SCHEMA})")
    run = db.get(AskEvalRun, m["run_id"])
    if run is not None and run.report_sha256:
        raise ServiceError(f"run {m['run_id']} has its report already: reports are never replaced")
    _, sha = rpt.seal(report)
    _, public_sha = rpt.seal(rpt.public(report))
    if run is None:
        run = AskEvalRun(id=m["run_id"], kind=m["kind"], release=m["release"], source=source,
                         requested_by=requested_by, created_at=datetime.now(timezone.utc))
        db.add(run)
    run.commit = (m.get("argus") or {}).get("commit")
    run.models = [row["model"] for row in report.get("table") or []]
    run.summary = report.get("table")
    run.status = "finished" if m.get("complete") else "incomplete"
    run.started_at = _time(m.get("started_at"))
    run.finished_at = _time(m.get("finished_at"))
    run.report, run.report_sha256, run.public_sha256 = report, sha, public_sha
    db.flush()
    return run


def _time(v: Optional[str]):
    try:
        return datetime.fromisoformat(v) if v else None
    except ValueError:
        return None


def run_out(run: AskEvalRun, full: bool = False) -> dict:
    out = {"id": run.id, "kind": run.kind, "release": run.release, "commit": run.commit, "status": run.status,
           "source": run.source, "requested_by": run.requested_by, "models": run.models, "progress": run.progress,
           "summary": run.summary, "report_sha256": run.report_sha256, "public_sha256": run.public_sha256,
           "error": run.error, "created_at": run.created_at, "started_at": run.started_at,
           "finished_at": run.finished_at}
    if full:
        out["report"] = run.report
    return out


def releases(db: Session, current: str) -> list[dict]:
    """Each release with its latest release-quality run and latest benchmark — or "not run". A release never shows
    another release's run."""
    runs = list(db.scalars(select(AskEvalRun).order_by(AskEvalRun.created_at.desc())))
    names = list(dict.fromkeys([current] + [r.release for r in runs]))
    out = []
    for name in names:
        mine = [r for r in runs if r.release == name]
        row = {"release": name, "current": name == current}
        for kind, key in (("release", "release_quality"), ("benchmark", "benchmark"), ("vision", "vision"),
                          ("unified", "unified")):
            latest = next((r for r in mine if r.kind == kind), None)
            row[key] = run_out(latest) if latest else {"status": "not run"}
        row["runs"] = len(mine)
        out.append(row)
    return out


# --------------------------------------------------------------------------- starting a run here

_lock = threading.Lock()


def start(db: Session, *, kind: str, models: list[str], repeats: Optional[int], cases: Optional[list[str]],
          actor: str, release: str) -> AskEvalRun:
    """A run, started in the background against the evaluation database. One at a time."""
    if kind not in KINDS:
        raise ServiceError(f"kind is one of {', '.join(KINDS)}")
    scratch = database_url()
    if kind != "vision":                     # a vision run uses no database: synthetic pictures only
        if not scratch:
            raise ServiceError("no evaluation database: set ASK_EVAL_DATABASE_URL, or let ARGUS make one on its own server "
                               "(unset ASK_EVAL_DATABASE=off; docs/ask-eval.md). A run never uses this installation's own database.")
        from sqlalchemy.engine import make_url
        own = os.environ.get("DATABASE_URL")
        if own and make_url(scratch).set(query={}) == make_url(own).set(query={}):
            raise ServiceError("the evaluation's database is this installation's own database: give the evaluation its own")
        ensure_database(scratch)
    row = settings(db)
    if kind != "simulated":
        if not targets_of(row):
            raise ServiceError("set a model server first")
        if kind == "release":
            models = [release_model(row)]
        allowed = set(unified_names(row) if kind == "unified" else model_names(row, vision=kind == "vision"))
        if kind == "release" and models[0]:
            allowed.add(models[0])
        unknown = [m for m in models if m not in allowed]
        if unknown or not models or None in models:
            raise ServiceError("models must be among the approved ones: " + (", ".join(sorted(allowed)) or "none set"))
        if kind == "benchmark" and len(models) < 2:
            raise ServiceError("a benchmark compares two models at least")
    busy = db.scalar(select(AskEvalRun).where(AskEvalRun.status.in_(("queued", "running")),
                                              AskEvalRun.source == "server"))
    if busy is not None:
        raise ServiceError(f"run {busy.id} is still going: one evaluation at a time")
    run = AskEvalRun(id=uuid.uuid4().hex[:10], kind=kind, release=release, source="server", requested_by=actor,
                     models=models if kind != "simulated" else ["standin:reference", "standin:careless"],
                     status="queued", progress={"done": 0, "total": None})
    db.add(run)
    db.commit()
    env = {**os.environ, **({"DATABASE_URL": scratch} if scratch and kind != "vision" else {}),
           **(config_env(row, models, repeats) if kind != "simulated" else {})}
    for k in ("ASK_EVAL_DATABASE_URL",):
        env.pop(k, None)
    chosen = models if kind not in ("simulated",) else None
    threading.Thread(target=_child, args=(run.id, kind, cases, env, chosen), daemon=True,
                     name=f"ask-eval-{run.id}").start()
    return run


def _child(run_id: str, kind: str, cases: Optional[list[str]], env: dict,
           models: Optional[list[str]] = None) -> None:
    """The run's process; its progress and report copied into this installation's database."""
    from app.db import SessionLocal
    out = Path(tempfile.mkdtemp(prefix=f"ask-eval-{run_id}-"))
    progress = out / "progress.jsonl"
    cmd = [sys.executable, "-m", "app.ask_eval", "run", "--kind", kind, "--run-id", run_id, "--out", str(out),
           "--progress-file", str(progress)] + ([] if kind == "vision" else ["--migrate"])
    if models:
        cmd += ["--models", ",".join(models)]
    if cases:
        cmd += ["--cases", ",".join(cases)]
    secrets = [v for k, v in env.items() if k.endswith("_API_KEY") and v]

    def scrub(text: str) -> str:
        for s in secrets:
            text = text.replace(s, "[key]")
        return text

    def update(**values):
        db = SessionLocal()
        try:
            run = db.get(AskEvalRun, run_id)
            for k, v in values.items():
                setattr(run, k, v)
            db.commit()
        finally:
            db.close()

    with _lock:
        update(status="running", started_at=datetime.now(timezone.utc))
        proc = subprocess.Popen(cmd, env=env, cwd=str(Path(__file__).resolve().parents[2]),
                                stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
        tail: list[str] = []
        for line in proc.stdout:  # type: ignore[union-attr]
            tail = (tail + [scrub(line.rstrip())])[-40:]
            if progress.exists():
                try:
                    last = progress.read_text().strip().splitlines()[-1]
                    update(progress=json.loads(last))
                except (IndexError, ValueError, OSError):
                    pass
        code = proc.wait()
        report_file = out / "report.json"
        if code == 0 and report_file.exists():
            db = SessionLocal()
            try:
                store(db, json.loads(report_file.read_text()), source="server", requested_by=None)
                db.commit()
            except Exception as e:  # noqa: BLE001
                db.rollback()
                update(status="failed", error=scrub(f"the report could not be stored: {e}"),
                       finished_at=datetime.now(timezone.utc))
            finally:
                db.close()
        else:
            update(status="failed", error="\n".join(tail)[-4000:], finished_at=datetime.now(timezone.utc))
