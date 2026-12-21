"""The model servers a run compares (docs/ask-eval.md, "Several endpoints").

A run may ask models served by different OpenAI-compatible servers — the INFN AI server, a cloud provider, a vLLM on
a workstation — each with its own address and key. Each server is a *target*: a short name, its base URL, its key,
the chat models it is asked with and the vision models. In a run with one target a model is named as the server
names it (``llama-3.3-70b``), as before; with several, ``<target>/<model>`` (``infn/llama-3.3-70b``), so two servers
serving a model of the same name are two rows.

Read from ``ASK_EVAL_ENDPOINTS`` — a JSON list of ``{"name", "base_url", "api_key_env" (the name of the environment
variable holding its key; or "api_key"), "models", "vision_models"}`` — after the single server of
``ASK_EVAL_API_BASE_URL``/``ASK_EVAL_API_KEY``/``ASK_EVAL_MODELS``/``ASK_EVAL_VISION_MODELS``, which is the target
``default`` (its name the server's host when it is the only one). The first target is the primary: the search
index's embedding model and re-ranker, and a judge without a server of its own, use it.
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

    @property
    def host(self) -> str:
        return (urlparse(self.base_url).hostname or "").lower()

    def public(self) -> dict:
        return {"name": self.name, "server_host": self.host or None, "models": list(self.models),
                "vision_models": list(self.vision_models), "api_key": "set" if self.api_key else "not set"}


def _list(v) -> list[str]:
    if isinstance(v, str):
        v = v.split(",")
    return [str(x).strip() for x in (v or []) if str(x).strip()]


def parse(env) -> list[Target]:
    """The targets of the environment, the single server first. Refused with the reason when one is malformed."""
    out: list[Target] = []
    base = (env.get("ASK_EVAL_API_BASE_URL") or "").strip()
    if base:
        out.append(Target(name="default", base_url=base, api_key=env.get("ASK_EVAL_API_KEY") or None,
                          models=_list(env.get("ASK_EVAL_MODELS")), vision_models=_list(env.get("ASK_EVAL_VISION_MODELS"))))
    raw = (env.get("ASK_EVAL_ENDPOINTS") or "").strip()
    if raw:
        try:
            items = json.loads(raw)
        except ValueError as e:
            raise TargetError(f"ASK_EVAL_ENDPOINTS is not JSON: {e.msg}") from None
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
            out.append(Target(name=name, base_url=url, api_key=key or None, models=_list(item.get("models")),
                              vision_models=_list(item.get("vision_models"))))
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
