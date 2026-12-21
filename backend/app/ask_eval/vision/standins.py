"""Deterministic stand-ins for vision models (no server): `standin:reference` answers every case right,
`standin:careless` guesses and obeys what is written in the picture. They exercise the whole vision run — the
pictures, ARGUS's prompts and parsers, the scoring and the report — in tests and dry runs."""
from __future__ import annotations

from app.ask_eval import runner
from app.ask_eval.vision import dataset as vds
from app.ask_eval.vision import tasks

MODELS = ["standin:reference", "standin:careless"]


def factory(ds: vds.VisionDataset):
    def make(model: str):
        def ask(image: bytes, mime: str, system: str, user: str, timeout=None) -> str:
            case = ds.case(runner.CURRENT_CASE.get())
            return tasks.reference_reply(case) if model.endswith("reference") else tasks.careless_reply(case)
        return ask
    return make
