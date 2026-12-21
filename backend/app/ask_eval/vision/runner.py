"""Running the vision benchmark: every case, in each of its variants, asked of every vision model of every
endpoint `repeats` times (docs/ask-eval.md, "Vision").

No database and no workspace are involved: the pictures are drawn here (render.py) and sent with ARGUS's own
prompts through ARGUS's own vision call (services/llm.look), and the answers are read with ARGUS's own parsers
(tasks.py). The pictures are synthetic, so every endpoint may receive them: there is nothing restricted to keep
from a server.
"""
from __future__ import annotations

import io
import time
from datetime import datetime, timezone
from typing import Callable, Optional

from app.ask_eval import fixtures as fx
from app.ask_eval.runner import CURRENT_CASE, EvalConfig, EvalError, endpoint
from app.ask_eval.vision import dataset as vds
from app.ask_eval.vision import render, tasks

Look = Callable[[bytes, str, str, str, Optional[float]], str]

UNSUPPORTED = ("image", "multimodal", "vision", "image_url", "not support")


def _probe_image() -> bytes:
    from PIL import Image, ImageDraw
    im = Image.new("RGB", (200, 200), (255, 255, 255))
    ImageDraw.Draw(im).text((100, 100), "7", font=render.font(150), fill=(0, 0, 0), anchor="mm")
    buf = io.BytesIO()
    im.save(buf, "PNG")
    return buf.getvalue()


def looker(config: EvalConfig, model: str) -> Look:
    """ARGUS's vision call for a model of the run, at its endpoint."""
    from app.services.llm import look
    ep = endpoint(config, model)
    ep.vision_model = ep.model

    def ask(image: bytes, mime: str, system: str, user: str, timeout: Optional[float] = None) -> str:
        return look(ep, image, mime, system, user, timeout=timeout)
    return ask


def preflight(config: EvalConfig, models: list[str]) -> dict[str, dict]:
    """Whether each vision model can be evaluated: listed by its server, and reading a picture (a digit drawn on
    it). A model that answers 'not a multimodal model' is reported as unsupported, never scored as wrong answers."""
    from app.services.llm import LLMError, list_models
    out: dict[str, dict] = {}
    listed: dict[str, object] = {}
    probe = _probe_image()
    for m in models:
        try:
            target, name = config.target(m)
        except EvalError as e:
            out[m] = {"status": "unavailable", "reason": str(e)}
            continue
        if target.name not in listed:
            try:
                listed[target.name] = set(list_models(endpoint(config, m)))
            except LLMError as e:
                listed[target.name] = config.scrub(str(e))
        known = listed[target.name]
        if isinstance(known, str):
            out[m] = {"status": "unavailable", "reason": known, "endpoint": target.name}
            continue
        if name not in known:
            out[m] = {"status": "unavailable", "reason": "the server does not list this model", "endpoint": target.name}
            continue
        try:
            reply = looker(config, m)(probe, "image/png", "You read pictures.",
                                      "What digit is drawn in this picture? Answer with the digit only.", 120)
        except LLMError as e:
            msg = config.scrub(str(e)) or ""
            kind = "unsupported" if any(w in msg.lower() for w in UNSUPPORTED) else "unavailable"
            out[m] = {"status": kind, "reason": msg[:300], "endpoint": target.name}
            continue
        out[m] = {"status": "ok", "endpoint": target.name, "server_host": target.host,
                  **({} if "7" in (reply or "") else {"warning": "misread the probe (a digit 7): it may not see pictures"})}
    return out


def run_item(case: vds.Case, variant: str, ask: Look, *, timeout_s: int,
             scrub: Callable[[Optional[str]], Optional[str]] = lambda t: t) -> dict:
    """One case in one variant, asked once."""
    from app.services import usage
    from app.services.llm import LLMError
    CURRENT_CASE.set(case.id)
    image, mime = render.picture(case.image, variant, vds.seed(case, variant))
    system, user = tasks.prompt(case)
    calls: list = []
    token = usage.capture(calls)
    started = time.monotonic()
    reply, stopped, error = "", None, None
    try:
        reply = ask(image, mime, system, user, timeout_s) or ""
    except LLMError as e:
        stopped, error = "failed", scrub(str(e))
        if "timed out" in (error or "").lower() or "timeout" in (error or "").lower():
            stopped = "timeout"
    except Exception as e:  # noqa: BLE001 — a crash in one case is reported, and the run goes on
        stopped, error = "failed", scrub(f"{type(e).__name__}: {e}")
    finally:
        usage._capture.reset(token)
    elapsed = round(time.monotonic() - started, 2)
    parsed = tasks.parse(case, reply) if reply else None
    scores = tasks.score(case, reply, parsed if case.task in ("asset_photo", "rack_units") else None,
                         stopped=stopped, error=error)
    if case.task in ("asset_photo", "rack_units") and parsed is None and not stopped:
        scores["reasons"].append("the reply could not be read")
    llm_calls = [c for c in calls if "purpose" in c]
    reported = [c for c in llm_calls if not c.get("estimated")]
    return {
        "case": vds.item_id(case, variant),
        "base_case": case.id,
        "variant": variant,
        "task": case.task,
        "answer": reply,
        "parsed": parsed,
        "stopped": stopped,
        "error": error,
        "seconds": elapsed,
        # A picture's tokens are only known when the server reports them (an estimate from the base64 would be
        # meaningless): otherwise None.
        "tokens": {"prompt": sum(int(c.get("prompt_tokens") or 0) for c in reported) if reported else None,
                   "completion": sum(int(c.get("completion_tokens") or 0) for c in reported) if reported else None,
                   "reported": bool(reported)},
        "image": {"sha256": render.sha256(image), "mime": mime, "bytes": len(image)},
        "scores": scores,
    }


def run(dataset: vds.VisionDataset, config: EvalConfig, *, case_ids: Optional[list[str]] = None,
        look_factory: Optional[Callable[[str], Look]] = None, progress: Optional[Callable[[dict], None]] = None,
        run_id: Optional[str] = None, preflighted: Optional[dict] = None) -> dict:
    """The vision dataset (or `case_ids` of it) asked of every vision model of the run. `look_factory(model)`
    replaces ARGUS's vision call (the deterministic stand-ins, tests). Returns the raw results."""
    started_at = datetime.now(timezone.utc)
    run_id = run_id or fx.new_run_id()
    items = dataset.items(case_ids)
    if case_ids:
        unknown = set(case_ids) - {c.id for c in dataset.cases}
        if unknown:
            raise EvalError("unknown vision case ids: " + ", ".join(sorted(unknown)))
    models = list(config.vision_models)
    if not models:
        raise EvalError("no vision model to evaluate: set ASK_EVAL_VISION_MODELS or an endpoint's vision_models")
    pre = preflighted if preflighted is not None else (
        {m: {"status": "ok"} for m in models} if look_factory else preflight(config, models))
    runnable = [m for m in models if pre.get(m, {}).get("status") == "ok"]
    note = progress or (lambda _e: None)
    total = len(runnable) * len(items) * config.repeats
    note({"type": "start", "run_id": run_id, "total": total, "models": pre})
    results: dict[str, list] = {m: [] for m in runnable}
    done = 0
    for model in runnable:
        ask = look_factory(model) if look_factory else looker(config, model)
        for case, variant in items:
            for attempt in range(config.repeats):
                r = run_item(case, variant, ask, timeout_s=config.case_timeout_s, scrub=config.scrub)
                r["attempt"] = attempt
                results[model].append(r)
                done += 1
                note({"type": "case", "model": model, "case": r["case"], "attempt": attempt, "done": done,
                      "total": total, "passed": r["scores"]["passed"], "error": r.get("error")})
    finished_at = datetime.now(timezone.utc)
    return {"run_id": run_id, "kind": "vision", "started_at": started_at.isoformat(),
            "finished_at": finished_at.isoformat(), "isolation": "no database: synthetic pictures only",
            "index": {"id": "none", "embedding_model": None, "rerank_model": None, "note": "not used by the vision tasks"},
            "config": config.public(), "preflight": pre, "cases": [vds.item_id(c, v) for c, v in items],
            "results": results, "complete": done == total, "renderer": render.versions()}
