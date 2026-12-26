"""The language of what the server says to a person (docs/languages.md): the checklist beside a form, why a reading was
not used, the guide. The web app names its language in the header X-ARGUS-Language; without it, or for a text not
translated yet, English.

    tr("The key {key} is already taken.", key=key)

The English text is the key of its translation, in <language>.json here. Names of types and fields from ARGUS's own
packages go through built_in() (names.<language>.json, the same file as the web app's)."""
import json
import re
from contextvars import ContextVar
from functools import lru_cache
from pathlib import Path

HERE = Path(__file__).parent
HEADER = b"x-argus-language"
_language: ContextVar[str] = ContextVar("language", default="en")


@lru_cache(maxsize=None)
def _file(name: str) -> dict:
    path = HERE / f"{name}.json"
    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else {}


LANGUAGES = {"en": "English", "it": "Italian", "fr": "French", "de": "German", "es": "Spanish", "zh": "Simplified Chinese"}


def language() -> str:
    return _language.get()


def tr(text: str, /, **values) -> str:
    said = _file(language()).get(text, text) if language() != "en" else text
    return re.sub(r"\{(\w+)\}", lambda m: str(values[m[1]]) if m[1] in values else m[0], said)


def built_in(name: str) -> str:
    """The name of a type or a field, in the language, when it is one of ARGUS's own."""
    names = _file(f"names.{language()}") if language() != "en" else {}
    line = " ".join(name.split())  # a description may be written over several lines
    if line in names:
        return names[line]
    m = re.match(r"^(.+?)( \(.+\))$", name)
    return names[m[1]] + m[2] if m and m[1] in names else name


class LanguageMiddleware:
    """Keeps the request's language for as long as it is answered."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        asked = dict(scope["headers"]).get(HEADER, b"").decode("latin-1").lower()
        token = _language.set(asked if asked in LANGUAGES else "en")
        try:
            await self.app(scope, receive, send)
        finally:
            _language.reset(token)
