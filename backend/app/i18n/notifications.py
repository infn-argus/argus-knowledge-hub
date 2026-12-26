"""What a notification says, in the reader's language. A notification is written once, in English, for people who may read
different languages; its words are put into the reader's when it is read. What a person wrote (a title, a name) stays."""
import re
from functools import lru_cache
from typing import Optional

from app.i18n import built_in, language, tr

# The titles ARGUS writes (services/notify.py, service_portal.py, ledger/queues.py), by the kind that has them.
TITLES = {
    "assigned": ("Assigned to you: {title}",),
    "mentioned": ("You were mentioned on {title}",),
    "commented": ("New comment on {title}", "The requester replied on {title}", "The requester added a file to {title}"),
    "transitioned": ("The requester reopened {title}", "{title}: {before} → {after}"),
    "updated": ("{title}: {changed} changed",),
    "escalated": ("Overdue: {title} has been {state} for more than {hours} h",),
    "queued": ("New request for {team}: {title}",),
    "request_resolved": ("Your request {key} is {state}: {title}",),
    "request_status": ("Your request {key} is {state}: {title}",),
    "request_reply": ("New reply on your request {key}: {title}", "A file was shared on your request {key}: {title}"),
    "new_ticket": ("New ticket: {title}",),
    "new_document": ("New document: {title}",),
    "new_asset": ("New equipment: {title}",),
    "document_published": ("Published: {title} (revision {n})",),
    "review_requested": ("Review requested: {title}, revision {n}",),
    "document_changed": ("{title}: {what}",),
}
# What happened to a document, after its code and title.
STEPS = ("revision {n} started", "revision {n} sent for review", "revision {n} withdrawn from review", "revision {n} approved",
         "revision {n} sent back to draft", "revision {n} published", "details changed ({fields})", "retired: {reason}", "retired")


# The parts of a ticket that changed (notify.EDIT_FIELDS).
FIELDS = ("title", "description", "priority", "due date", "equipment", "fields")
TEXTS = {*(t for ts in TITLES.values() for t in ts), *STEPS, *FIELDS}


@lru_cache(maxsize=None)
def _pattern(template: str) -> re.Pattern:
    parts = re.split(r"\{(\w+)\}", template)
    # The short values never hold ": "; a title may.
    said = "".join(re.escape(p) if i % 2 == 0 else f"(?P<{p}>{'.+' if p == 'title' else '.+?'})" for i, p in enumerate(parts))
    return re.compile(f"^{said}$", re.S)


def _state(value: str) -> str:
    plain = value.replace("_", " ")
    for name in (plain, plain.title(), plain.capitalize()):
        if built_in(name) != name:
            return built_in(name).lower()
    return tr(plain)


def said(title: str, kind: str, detail: Optional[dict] = None) -> str:
    if language() == "en":
        return title
    for template in TITLES.get(kind, ()):
        m = _pattern(template).match(title)
        if not m:
            continue
        v = m.groupdict()
        for k in ("state", "before", "after"):
            if k in v:
                v[k] = _state(v[k])
        if "changed" in v:
            v["changed"] = ", ".join(tr(x) for x in v["changed"].split(", "))
        if "what" in v:
            step = next(((s, w) for s in STEPS if (w := _pattern(s).match(v["what"]))), None)
            v["what"] = tr(step[0], **step[1].groupdict()) if step else v["what"]
        return tr(template, **v)
    return title
