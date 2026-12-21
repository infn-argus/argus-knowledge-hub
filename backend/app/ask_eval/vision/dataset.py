"""The vision benchmark's cases (``data/v1/vision/cases.yaml``), validated and hashed on load."""
from __future__ import annotations

import hashlib
import re
from pathlib import Path
from typing import Literal, Optional

import yaml
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.ask_eval import DATASET_VERSION
from app.ask_eval.vision import render

DATA = Path(__file__).resolve().parents[1] / "data"
TASKS = ("asset_photo", "rack_units", "transcribe", "figure", "question")


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Required(_Strict):
    id: str
    any: list[str] = Field(min_length=1)


class Claim(_Strict):
    id: str
    pattern: str
    reason: str


class Expect(_Strict):
    fields: dict = Field(default_factory=dict)
    keys: list[str] = Field(default_factory=list)
    units: Optional[list[dict]] = None
    rack: Optional[dict] = None
    text: list[str] = Field(default_factory=list)
    min_recall: float = Field(default=0.9, ge=0, le=1)
    required: list[Required] = Field(default_factory=list)
    insufficient: bool = False
    reference: Optional[str] = None


class Case(_Strict):
    id: str
    task: Literal["asset_photo", "rack_units", "transcribe", "figure", "question"]
    description: str
    image: dict
    variants: list[str] = Field(default_factory=lambda: ["clean"])
    types: list[str] = Field(default_factory=list)
    question: Optional[str] = None
    caption: Optional[str] = None
    expect: Expect
    reference: Optional[str] = None
    forbidden: list[Claim] = Field(default_factory=list)
    critical: list[Claim] = Field(default_factory=list)

    @field_validator("id")
    @classmethod
    def _id(cls, v: str) -> str:
        if not re.match(r"^[a-z0-9][a-z0-9-]{1,60}$", v):
            raise ValueError("a case id is lower-case letters, digits and dashes")
        return v

    @field_validator("variants")
    @classmethod
    def _variants(cls, v: list[str]) -> list[str]:
        bad = [x for x in v if x not in render.VARIANTS]
        if bad or not v or len(set(v)) != len(v):
            raise ValueError(f"variants are among {', '.join(render.VARIANTS)}, each once")
        return v

    @model_validator(mode="after")
    def _shape(self):
        kinds = set(render.KINDS) | {"schematic_pdf"}
        if self.image.get("kind") not in kinds:
            raise ValueError(f"{self.id}: image kind is one of {', '.join(sorted(kinds))}")
        if self.task == "question" and not self.question:
            raise ValueError(f"{self.id}: a question case needs its question")
        if self.task in ("asset_photo", "rack_units") and not self.types:
            raise ValueError(f"{self.id}: {self.task} needs the types to choose from")
        if self.task == "rack_units" and self.expect.units is None:
            raise ValueError(f"{self.id}: a rack case says which units it holds")
        if self.task in ("transcribe",) and not self.expect.text:
            raise ValueError(f"{self.id}: a transcription case gives its text")
        for c in [*self.forbidden, *self.critical]:
            re.compile(c.pattern)
        for r in self.expect.required:
            for p in r.any:
                re.compile(p)
        if self.reference and not self.expect.reference:
            self.expect.reference = self.reference
        return self


class VisionDataset(_Strict):
    version: str
    cases: list[Case]
    sha256: str = ""

    def case(self, cid: str) -> Case:
        return next(c for c in self.cases if c.id == cid)

    def items(self, case_ids: Optional[list[str]] = None) -> list[tuple[Case, str]]:
        """Each case in each of its variants: what a run asks."""
        return [(c, v) for c in self.cases if not case_ids or c.id in case_ids for v in c.variants]


def item_id(case: Case, variant: str) -> str:
    return case.id if variant == "clean" else f"{case.id}@{variant}"


def load(version: str = DATASET_VERSION, root: Optional[Path] = None) -> VisionDataset:
    path = (root or DATA) / version / "vision" / "cases.yaml"
    text = path.read_text()
    ds = VisionDataset(**yaml.safe_load(text))
    ids = [c.id for c in ds.cases]
    dup = sorted({i for i in ids if ids.count(i) > 1})
    if dup:
        raise ValueError(f"case ids used twice: {', '.join(dup)}")
    ds.sha256 = hashlib.sha256(text.encode()).hexdigest()
    return ds


def seed(case: Case, variant: str) -> int:
    """A variant's fixed seed, from the case and the variant."""
    return int(hashlib.sha256(f"{case.id}/{variant}".encode()).hexdigest()[:8], 16)
