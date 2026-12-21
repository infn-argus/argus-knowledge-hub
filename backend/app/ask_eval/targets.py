"""The model servers a run compares (docs/ask-eval.md, "Several endpoints").

A run may ask models served by different OpenAI-compatible servers — the INFN AI server, a cloud provider, a vLLM on
a workstation — each with its own address and key. Each server is a *target*: a short name, its base URL, its key,
the chat models it is asked with and the vision models. In a run with one target a model is named as the server
names it (``llama-3.3-70b``), as before; with several, ``<target>/<model>`` (``infn/llama-3.3-70b``), so two servers
serving a model of the same name are two rows.

The single server of ``ASK_EVAL_API_BASE_URL``/``ASK_EVAL_API_KEY`` is the target ``default``. Further servers are
``ASK_EVAL_ENDPOINTS``, in either of two forms:

* the simple one: base URLs separated by commas (``https://a/v1,https://b/v1``, or ``gw90=https://b/v1`` to name
  one), the key of the n-th in ``ASK_EVAL_ENDPOINT_<n>_API_KEY``. Their models are ``ASK_EVAL_MODELS`` and
  ``ASK_EVAL_VISION_MODELS`` — those of each list the server serves — or, with a list empty, every model it serves;
* a JSON list of ``{"name", "base_url", "api_key_env" (the variable holding its key; or "api_key"), "models",
  "vision_models"}``, each endpoint with its own lists (empty: every model it serves).

"Every model it serves" is resolved when a run starts (``discover``), from the server's model list, leaving out
embedding models and re-rankers (by name). Which of them can see is found by the vision preflight, which reports
the others as unsupported. The first target is the primary: the search index's embedding model and re-ranker, and a
judge without a server of its own, use it.
"""
from __future__ import annotations

import json
import re
from dataclasses import dataclass, field
from typing import Optional
from urllib.parse import urlparse

NAME = re.compile(r"^[a-z0-9][a-z0-9._-]{0,39}$")


class TargetError(ValueError):
    pass


@dataclass
class Target:
    name: str
    base_url: str
    api_key: Optional[str] = field(default=None, repr=False)
    models: list[str] = field(default_factory=list)
    vision_models: list[str] = field(default_factory=list)
    # Resolved when a run starts (discover): every model the server serves, or those of `only` it serves.
    all_models: bool = False
    all_vision: bool = False
    only: list[str] = field(default_factory=list)
    only_vision: list[str] = field(default_factory=list)
    error: Optional[str] = None                       # why the server could not list its models, when it could not
    served: Optional[list[str]] = None                # what the server lists (answering models), once asked

    @property
    def host(self) -> str:
        return (urlparse(self.base_url).hostname or "").lower()

    def public(self) -> dict:
        return {"name": self.name, "server_host": self.host or None, "models": list(self.models),
                "vision_models": list(self.vision_models), "api_key": "set" if self.api_key else "not set",
                **({"models_from": "the server's list"} if self.all_models or self.all_vision else {}),
                **({"error": self.error} if self.error else {})}


def role(model_id: str) -> str:
    """What a listed model is for, from its name: an embedding model, a re-ranker, or (anything else) a model that
    answers. Servers do not say; the names do (``*embed*``, ``*rerank*``)."""
    n = model_id.lower()
    return "embedding" if "embed" in n else "reranker" if "rerank" in n else "chat"


def discover(targets: list["Target"], list_models, scrub=lambda s: s) -> list[str]:
    """Ask every server for its models (`list_models(target)` → ids) and fill in the models of the targets that take
    them from it. A server that cannot be listed keeps no model and says why (`error`). Returns notes on what a
    model list left out: a server that contributes nothing because none of the list is served there (and what it
    does serve), and a listed name no server serves (with the served names closest to it)."""
    import difflib
    notes: list[str] = []
    for t in targets:
        try:
            t.served = [m for m in list_models(t) if role(m) == "chat"]
        except Exception as e:  # noqa: BLE001 — any failure to list is reported, not raised
            t.error = scrub(str(e))
            continue
        if t.all_models:
            t.models = [m for m in t.served if not t.only or m in t.only]
        if t.all_vision:
            t.vision_models = [m for m in t.served if not t.only_vision or m in t.only_vision]
        for kind, chosen, only, var in (("chat", t.models, t.only, "ASK_EVAL_MODELS"),
                                        ("vision", t.vision_models, t.only_vision, "ASK_EVAL_VISION_MODELS")):
            if only and not chosen and t.served:
                notes.append(f"{t.name}: no {kind} model — none of {var} is served there; it serves "
                             + ", ".join(t.served))
    listed = [t for t in targets if t.served is not None]
    everywhere = {m for t in listed for m in t.served}
    named = []
    for t in targets:
        for m in [*t.only, *t.only_vision, *([] if t.all_models else t.models),
                  *([] if t.all_vision else t.vision_models)]:
            if m not in named:
                named.append(m)
    if listed:
        for m in named:
            if m in everywhere:
                continue
            close = difflib.get_close_matches(m, sorted(everywhere), n=3, cutoff=0.6)
            where = [f"{c} ({', '.join(t.name for t in listed if c in t.served)})" for c in close]
            notes.append(f"{m} is served by no endpoint" + (f"; did you mean {' or '.join(where)}?" if where else ""))
    return notes


def dedupe(targets: list["Target"]) -> tuple[list["Target"], list[str]]:
    """The targets without the repeats of a server already listed (the same base URL): its models would be asked
    twice, as two rows. The first keeps it; the notes say which were left out."""
    seen: dict[str, str] = {}
    kept, notes = [], []
    for t in targets:
        key = t.base_url.strip().rstrip("/").lower()
        if key in seen:
            notes.append(f"{t.name}: left out — the same server as {seen[key]} ({t.host})")
            continue
        seen[key] = t.name
        kept.append(t)
    return kept, notes


def _list(v) -> list[str]:
    if isinstance(v, str):
        v = v.split(",")
    return [str(x).strip() for x in (v or []) if str(x).strip()]


def _unwrap(raw: str) -> str:
    """The JSON of a value pasted as a whole shell line (``ASK_EVAL_ENDPOINTS='[...]'``, as the docs show it), or
    in the quotes that line has: what was meant is the list inside."""
    if raw.startswith("ASK_EVAL_ENDPOINTS="):
        raw = raw[len("ASK_EVAL_ENDPOINTS="):].strip()
    if len(raw) >= 2 and raw[0] == raw[-1] and raw[0] in "'\"" and raw[1] in "[{":
        raw = raw[1:-1].strip()
    return raw


def _json_hint(raw: str, e: json.JSONDecodeError) -> str:
    """Where the JSON breaks and, when it is a usual slip, what it is — never the text itself (it may hold a key):
    only the offending character, and only when it is punctuation."""
    at = f"{e.msg} at line {e.lineno}, column {e.colno}"
    ch = raw[e.pos] if 0 <= e.pos < len(raw) else ""
    if ch in "\u201c\u201d\u2018\u2019":
        return f"{at}: curly quotes ({ch}) — an editor replaced the straight double quotes JSON needs"
    if ch == "'":
        return f"{at}: single quotes — JSON needs double quotes around names and strings"
    if ch in "}]" and e.msg.startswith("Expecting"):
        return f"{at}: a comma before '{ch}' (JSON allows no trailing comma)"
    if ch == "$":
        return f"{at}: '$' — the value looks like an unexpanded shell variable"
    if ch and not ch.isalnum() and not ch.isspace():
        return f"{at}: unexpected '{ch}'"
    return at


def _url_list(raw: str, env, chat: list[str], vision: list[str], taken: set[str]) -> list[Target]:
    """The simple form: ``url,url`` or ``name=url,…``; the key of the n-th in ASK_EVAL_ENDPOINT_<n>_API_KEY. A
    server without a name is named after its host's first label (``ai-gateway``, then ``ai-gateway-2``)."""
    out = []
    for i, item in enumerate(x for x in re.split(r"[,\s]+", raw) if x):
        name, sep, url = item.partition("=")
        if not sep or name.startswith(("http:", "https:")):
            name, url = "", item
        url = url.strip()
        if not url.startswith(("https://", "http://")):
            raise TargetError(f"endpoint {i + 1} of ASK_EVAL_ENDPOINTS is not an http(s) URL "
                              "(the list is base URLs separated by commas)")
        name = name.strip().lower()
        if name and not NAME.match(name):
            raise TargetError(f"endpoint {i + 1}: a name of lower-case letters, digits, '.', '_' or '-' is needed")
        if not name:
            stem = re.sub(r"[^a-z0-9._-]", "-", (urlparse(url).hostname or "endpoint").lower().split(".")[0])[:36] or "endpoint"
            name, n = stem, 2
            while name in taken:
                name, n = f"{stem}-{n}", n + 1
        taken.add(name)
        out.append(Target(name=name, base_url=url, api_key=env.get(f"ASK_EVAL_ENDPOINT_{i + 1}_API_KEY") or None,
                          all_models=True, all_vision=True, only=list(chat), only_vision=list(vision)))
    return out


def parse(env) -> list[Target]:
    """The targets of the environment, the single server first. Refused with the reason when one is malformed."""
    out: list[Target] = []
    base = (env.get("ASK_EVAL_API_BASE_URL") or "").strip()
    chat, vision = _list(env.get("ASK_EVAL_MODELS")), _list(env.get("ASK_EVAL_VISION_MODELS"))
    if base:
        out.append(Target(name="default", base_url=base, api_key=env.get("ASK_EVAL_API_KEY") or None,
                          models=chat, vision_models=vision, all_models=not chat, all_vision=not vision))
    raw = _unwrap((env.get("ASK_EVAL_ENDPOINTS") or "").strip())
    if raw and raw[0] not in "[{":
        out += _url_list(raw, env, chat, vision, taken={t.name for t in out})
    elif raw:
        try:
            items = json.loads(raw)
        except json.JSONDecodeError as e:
            raise TargetError(f"ASK_EVAL_ENDPOINTS is not JSON: {_json_hint(raw, e)}") from None
        if isinstance(items, dict):                     # one endpoint given on its own
            items = [items]
        if not isinstance(items, list):
            raise TargetError("ASK_EVAL_ENDPOINTS is a JSON list of endpoints")
        for i, item in enumerate(items):
            if not isinstance(item, dict):
                raise TargetError(f"endpoint {i + 1} of ASK_EVAL_ENDPOINTS is not an object")
            name = str(item.get("name") or "").strip().lower()
            url = str(item.get("base_url") or "").strip()
            if not NAME.match(name):
                raise TargetError(f"endpoint {i + 1}: a name of lower-case letters, digits, '.', '_' or '-' is needed")
            if not url.startswith(("https://", "http://")):
                raise TargetError(f"endpoint {name}: base_url is an http(s) URL")
            key = item.get("api_key") or (env.get(item["api_key_env"]) if item.get("api_key_env") else None)
            models, vmodels = _list(item.get("models")), _list(item.get("vision_models"))
            out.append(Target(name=name, base_url=url, api_key=key or None, models=models, vision_models=vmodels,
                              all_models=not models, all_vision=not vmodels))
    names = [t.name for t in out]
    dup = sorted({n for n in names if names.count(n) > 1})
    if dup:
        raise TargetError(f"two endpoints are named {', '.join(dup)}")
    return out


def label(targets: list[Target], target: Target, model: str) -> str:
    """How a model is named in a run: as its server names it with one target; ``target/model`` with several."""
    return model if len(targets) == 1 else f"{target.name}/{model}"


def labels(targets: list[Target], vision: bool = False) -> list[str]:
    return [label(targets, t, m) for t in targets for m in (t.vision_models if vision else t.models)]


def resolve(targets: list[Target], name: str) -> tuple[Target, str]:
    """The target and the server's model name a run's model name stands for."""
    if len(targets) == 1:
        return targets[0], name
    tname, sep, model = name.partition("/")
    if sep:
        for t in targets:
            if t.name == tname:
                return t, model
    raise TargetError(f"{name} is not one of the endpoints' models (name them <endpoint>/<model>)")
