"""The text of a PALS file (https://pals-project.readthedocs.io): YAML read so that a quoted value is a string and
an unquoted one an expression, as PALS has it; the YAML written back; names, and name matching (`Q.*#2`,
`line>>Quadrupole::Q1`, ranges, unions, intersections).
"""
from __future__ import annotations

import math
import re
import time
from typing import Any, Callable, Iterable, Optional

import yaml

from app.beam_converters import ConversionError
from app.beam_model_core import formulas

# The PALS text this reads and writes. PALS has no version number yet (its files say `version: null`).
PALS_COMMIT, PALS_DATE = "e4c0f6aab9fd", "2026-12-20"
MAX_BYTES, MAX_DEPTH = 20_000_000, 60


class Quoted(str):
    """A string the file quotes: text, never an expression."""


_NUMBER = re.compile(r"[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?")


class _Loader(getattr(yaml, "CSafeLoader", yaml.SafeLoader)):
    pass


def _scalar(loader, node):
    v = node.value
    if node.style in ("'", '"', "|", ">"):
        return Quoted(v)
    if v in ("", "~", "null", "Null", "NULL"):
        return None
    if v in ("true", "True", "TRUE"):
        return True
    if v in ("false", "False", "FALSE"):
        return False
    if _NUMBER.fullmatch(v):
        return int(v) if re.fullmatch(r"[-+]?\d{1,15}", v) else float(v)
    return v


def _mapping(loader, node):
    out: dict = {}
    for k, v in node.value:
        key = str(k.value) if isinstance(k, yaml.ScalarNode) else None
        if key is None:
            raise ConversionError(f"line {k.start_mark.line + 1}: a name must be plain text")
        if key in out:
            raise ConversionError(f"line {k.start_mark.line + 1}: {key} is given twice")
        out[key] = loader.construct_object(v, deep=True)
    return out


for _tag in ("null", "bool", "int", "float", "str", "timestamp", "merge", "value", "binary"):
    _Loader.add_constructor(f"tag:yaml.org,2002:{_tag}", _scalar)
_Loader.add_constructor("tag:yaml.org,2002:map", _mapping)
_Loader.add_constructor("tag:yaml.org,2002:seq", lambda loader, node: [loader.construct_object(x, deep=True)
                                                                       for x in node.value])


def _refuse(loader, node):
    raise ConversionError(f"line {node.start_mark.line + 1}: the YAML tag {node.tag} is not PALS")


_Loader.add_constructor(None, _refuse)


def read_yaml(text: str) -> Any:
    if len(text) > MAX_BYTES:
        raise ConversionError("the file is too large to read as PALS")
    try:
        depth = 0
        for e in yaml.parse(text, Loader=_Loader):
            if isinstance(e, yaml.AliasEvent):
                raise ConversionError(f"line {e.start_mark.line + 1}: YAML aliases (*name) are not read; write it out")
            if isinstance(e, (yaml.MappingStartEvent, yaml.SequenceStartEvent)):
                depth += 1
                if depth > MAX_DEPTH:
                    raise ConversionError("the file is nested too deeply")
            elif isinstance(e, (yaml.MappingEndEvent, yaml.SequenceEndEvent)):
                depth -= 1
        return yaml.load(text, Loader=_Loader)  # noqa: S506 — a safe loader: scalars, lists and mappings only
    except yaml.YAMLError as e:
        mark = getattr(e, "problem_mark", None)
        raise ConversionError(f"not YAML{f' (line {mark.line + 1})' if mark else ''}: "
                              f"{getattr(e, 'problem', None) or 'cannot be read'}") from e


# --------------------------------------------------------------------------- writing

def number(v: float) -> str:
    """A number every YAML reader takes for one: 1.0e-05, not 1e-05."""
    s = formulas.number(v)
    return re.sub(r"^(-?\d+)e", r"\1.0e", s)


def scalar(v: Any) -> str:
    if v is None:
        return "null"
    if isinstance(v, bool):
        return "true" if v else "false"
    if isinstance(v, (int, float)):
        return number(v) if math.isfinite(v) else ("Inf" if v > 0 else "-Inf")
    if isinstance(v, Plain):
        return str(v)
    return quoted(str(v))


class Plain(str):
    """Text written without quotes: an expression, a name, one of PALS's own words."""


def quoted(s: str) -> str:
    out = []
    for ch in s:
        if ch in '"\\':
            out.append("\\" + ch)
        elif ch == "\n":
            out.append("\\n")
        elif ch == "\t":
            out.append("\\t")
        elif ord(ch) < 32 or 0x7F <= ord(ch) < 0xA0 or ch in "\u2028\u2029\ufeff":
            out.append(f"\\u{ord(ch):04x}")
        else:
            out.append(ch)
    return '"' + "".join(out) + '"'


def flow(v: Any) -> str:
    """Any JSON value on one line, its strings quoted."""
    if isinstance(v, dict):
        return "{" + ", ".join(f"{quoted(str(k))}: {flow(x)}" for k, x in v.items()) + "}"
    if isinstance(v, (list, tuple)):
        return "[" + ", ".join(flow(x) for x in v) + "]"
    return scalar(v)


class Flow:
    """A value written on one line."""
    def __init__(self, value: Any):
        self.value = value


def write_yaml(v: Any, indent: int = 0) -> str:
    pad = "  " * indent
    if isinstance(v, dict):
        out = []
        for k, x in v.items():
            if isinstance(x, (dict, list)) and x:
                out.append(f"{pad}{k}:\n{write_yaml(x, indent + 1)}")
            else:
                out.append(f"{pad}{k}: {_leaf(x)}\n")
        return "".join(out)
    out = []
    for x in v:
        if isinstance(x, dict) and x:
            body = write_yaml(x, indent + 1)
            out.append(f"{pad}- {body[len(pad) + 2:]}")
        else:
            out.append(f"{pad}- {_leaf(x)}\n")
    return "".join(out)


def _leaf(x: Any) -> str:
    return flow(x.value) if isinstance(x, Flow) else "{}" if x == {} else "[]" if x == [] else scalar(x)


# --------------------------------------------------------------------------- names

RESERVED = {"SELF", "PARAMETER", "GLOBAL_ORIGIN", "PREVIOUS_ELEMENT", "Inf", "expr", "branch_end"}


class Names:
    """Names PALS allows (letters, digits, `_`), each used once; the model's own ids are kept beside them."""

    def __init__(self):
        self.taken = set(RESERVED) | set(CONSTANTS) | set(formulas.FUNCTIONS)

    def of(self, ident: str) -> str:
        base = re.sub(r"[^A-Za-z0-9_]", "_", ident) or "_"
        if base[0].isdigit():
            base = "_" + base
        name, n = base, 2
        while name in self.taken:
            name, n = f"{base}_{n}", n + 1
        self.taken.add(name)
        return name


# Particle: (charge in e, rest mass in eV, anomalous magnetic moment).
PARTICLES = {
    "electron": (-1, 0.51099895069e6, 1.15965218128e-3), "positron": (1, 0.51099895069e6, 1.15965218128e-3),
    "proton": (1, 938.27208943e6, 1.792847344), "anti-proton": (-1, 938.27208943e6, 1.792847344),
    "muon": (-1, 105.6583755e6, 1.16592059e-3), "anti-muon": (1, 105.6583755e6, 1.16592059e-3),
    "neutron": (0, 939.56542194e6, None), "deuteron": (1, 1875.612945e6, None), "helion": (2, 2808.39161112e6, None),
    "triton": (1, 2808.92113668e6, None), "photon": (0, 0.0, None), "pion+": (1, 139.57039e6, None),
    "pion-": (-1, 139.57039e6, None), "pion0": (0, 134.9768e6, None),
}
# What other files call them.
SPECIES = {"antiproton": "anti-proton", "posmuon": "anti-muon", "negmuon": "muon", "antimuon": "anti-muon",
           "electrons": "electron", "positrons": "positron", "protons": "proton"}
CONSTANTS = {
    **formulas.CONSTANTS, "h_planck": 4.135667696923859e-15, "hbar": 6.582119569509066e-16,
    "k_boltzmann": 8.617333262e-5, "r_electron": 2.8179403205e-15, "r_proton": 1.5346982640795807e-18,
    "e_charge": 1.602176634e-19, "mu_0": 2.0133545e-25, "epsilon_0": 5.52634936e7,
    "classical_radius_factor": 1.4399645468825422e-9, "fine_structure": 7.2973525643e-3, "n_avogadro": 6.02214076e23,
    "amu": 931.49410372e6,
}


# Atomic masses in amu of the ions accelerators run with, by mass number and by symbol (its commonest isotope).
_ATOMS = {"3He": 3.0160293220, "4He": 4.0026032541, "7Li": 7.0160034366, "12C": 12.0, "13C": 13.0033548378,
          "14N": 14.0030740048, "16O": 15.9949146196, "18O": 17.9991596129, "20Ne": 19.9924401762,
          "40Ar": 39.9623831225, "63Cu": 62.9295975, "84Kr": 83.911497728, "129Xe": 128.9047808611,
          "197Au": 196.9665687, "208Pb": 207.9766521, "238U": 238.0507882}
_ION = re.compile(r"(?:#(\d+))?([A-Z][a-z]?)(?:([+-])(\d+)|([+-]+))?")


def _ion(name: str) -> Optional[tuple]:
    """An atom or its ion, as PALS writes it: `#3He+2`, `C+4`, `Au`."""
    m = _ION.fullmatch(name)
    if not m:
        return None
    isotope = f"{m.group(1)}{m.group(2)}" if m.group(1) else next(
        (k for k in ("4He", *_ATOMS) if k.lstrip("0123456789") == m.group(2)), None)
    if isotope not in _ATOMS:
        return None
    charge = int(f"{m.group(3)}{m.group(4)}") if m.group(3) else \
        len(m.group(5) or "") * (-1 if (m.group(5) or "").startswith("-") else 1)
    return charge, _ATOMS[isotope] * CONSTANTS["amu"] - charge * PARTICLES["electron"][1], None


def particle(name: str) -> tuple:
    key = SPECIES.get(name.lower(), name) if name.lower() in SPECIES else name
    hit = PARTICLES.get(key) or PARTICLES.get(key.lower()) or _ion(name)
    if hit is None:
        raise formulas.FormulaError(f"the particle {name} is not one ARGUS knows the mass of")
    return hit


def fold(tree: tuple) -> tuple:
    """The formula with what does not vary worked out, where it uses what only PALS has: particle data, and its
    physical constants."""
    kind = tree[0]
    if kind == "name" and tree[1] in CONSTANTS and tree[1] not in formulas.CONSTANTS:
        return ("num", CONSTANTS[tree[1]])
    if kind == "call":
        name = tree[1]
        if name in ("mass_of", "charge_of", "anomalous_moment_of"):
            return tree
        return ("call", name, [fold(x) for x in tree[2]])
    return tuple(fold(x) if isinstance(x, tuple) else x for x in tree)


def particle_call(name: str, what: Any) -> float:
    ion = re.search(r"[A-Za-z0-9)\]]([+-]+)(\d*)$", str(what))
    if name == "charge_of" and ion and str(what) not in PARTICLES:
        size = int(ion.group(2) or 1) * len(ion.group(1))
        return float(size if ion.group(1)[0] == "+" else -size)
    value = particle(str(what))[("charge_of", "mass_of", "anomalous_moment_of").index(name)]
    if value is None:
        raise formulas.FormulaError(f"the magnetic moment of {what} is not known")
    return float(value)


# --------------------------------------------------------------------------- matching names

def top(text: str, sep: str) -> list[str]:
    """Split at `sep` outside brackets: a comma inside `Q\\d{2,3}` belongs to the pattern."""
    out, depth, start, i = [], 0, 0, 0
    while i < len(text):
        ch = text[i]
        if ch == "\\":
            i += 2
            continue
        depth += ch in "([{"
        depth -= ch in ")]}"
        if depth == 0 and text.startswith(sep, i) and not (
                sep in (">", ":") and (text[i - 1:i] == sep or text[i + 1:i + 2] == sep)):
            out.append(text[start:i].strip())
            i += len(sep)
            start = i
            continue
        i += 1
    return [*out, text[start:].strip()]


def split_parameter(text: str) -> tuple[str, Optional[str]]:
    """`Q.*>MagneticMultipoleP.Kn1` → the elements and the parameter (None when it names none)."""
    parts = top(text.strip(), ">")
    return (parts[0], parts[-1]) if len(parts) == 2 else (text.strip(), None)


class Matcher:
    """PALS name matching. `rows` are the places to look, each an ordered list of elements; an element says its
    `name`, `kind`, `labels` (MetaP strings) and the `lines` it comes from."""

    def __init__(self, deadline: float = 20.0):
        self.end = time.monotonic() + deadline
        self._patterns: dict[str, re.Pattern] = {}

    def pattern(self, text: str) -> re.Pattern:
        if text not in self._patterns:
            plain = re.sub(r"\\.", "", text)
            # A quantified group with a quantifier or a choice inside can take for ever on a short name.
            if len(text) > 200 or len(re.findall(r"[*+]|\{\d*,\d*\}", plain)) > 4 or re.search(
                    r"\([^()]*[*+{|][^()]*\)\s*[*+{]", plain) or re.search(r"\)\)\s*[*+{]", plain):
                raise ConversionError(f"the name pattern {text[:60]!r} is too complicated to read safely")
            try:
                self._patterns[text] = re.compile(text)
            except re.error as e:
                raise ConversionError(f"the name pattern {text[:60]!r} cannot be read: {e}") from e
        return self._patterns[text]

    def name(self, pattern: str, name: str) -> bool:
        if pattern == name:
            return True
        if re.fullmatch(r"\w+", pattern):
            return False
        if time.monotonic() > self.end:
            raise ConversionError("matching names takes too long: the file has too many name patterns")
        return self.pattern(pattern).fullmatch(name[:120]) is not None

    def find(self, text: str, rows: Iterable[tuple[str, list]]) -> list:
        rows = list(rows)
        out: list = []
        seen: set[int] = set()
        for union in top(text, ","):
            hits: Optional[list] = None
            for part in top(union, "&"):
                found = self._range(part, rows)
                keep = {id(x) for x in found}
                hits = found if hits is None else [x for x in hits if id(x) in keep]
            for x in hits or []:
                if id(x) not in seen:
                    seen.add(id(x))
                    out.append(x)
        return out

    def _range(self, text: str, rows: list) -> list:
        ends = top(text, ":")
        if len(ends) != 2:
            return [x for _row, x in self._atom(text, rows)]
        out = []
        for row in rows:
            a = [x for _r, x in self._atom(ends[0], [row])]
            b = [x for _r, x in self._atom(ends[1], [("", row[1])])]
            if not a or not b:
                continue
            if len(a) > 1 or len(b) > 1:
                raise ConversionError(f"the range {text} does not name one element at each end")
            at = {id(x): i for i, x in enumerate(row[1])}
            i, j = at[id(a[0])], at[id(b[0])]
            out += row[1][i:j + 1] if i <= j else row[1][i:] + row[1][:j + 1]
        return out

    def _atom(self, text: str, rows: list) -> list[tuple]:
        text = text.split(">>>")[-1].strip()                        # one lattice is read, so its name says nothing
        line, _, name = text.rpartition(">>")
        kind, _, name = name.rpartition("::")
        m = re.fullmatch(r"(.*?)#(\d+)", name)
        name, nth = (m.group(1), int(m.group(2))) if m else (name, None)
        out = []
        for label, row in rows:
            inside = [x for x in row if not line or self.name(line, label) or any(self.name(line, n) for n in x.lines)]
            if name.isdigit():
                hits = inside[int(name) - 1:int(name)]
            else:
                hits = [x for x in inside if self._named(x, kind, name)]
            if nth is not None:
                hits = hits[nth - 1:nth]
            out += [(label, x) for x in hits]
        return out

    def _named(self, x: Any, kind: str, name: str) -> bool:
        if kind in ("alias", "ID", "label"):
            return self.name(name, x.labels.get(kind, ""))
        return (not kind or x.kind == kind) and self.name(name, x.name)


def expression_text(raw: str) -> tuple[str, bool]:
    """The expression a value holds, and whether it is deferred (`expr(...)`)."""
    m = re.fullmatch(r"expr\((.*)\)", raw.strip(), re.S)
    if not m:
        return raw.strip(), False
    depth = 0
    for ch in m.group(1):
        depth += (ch == "(") - (ch == ")")
        if depth < 0:
            raise formulas.FormulaError(f"expr(...) must hold the whole expression: {raw}")
    return m.group(1).strip(), True


def scaled(tree: tuple, factor: float) -> tuple:
    if factor == 1:
        return tree
    if factor == -1:
        if tree[0] == "neg":
            return tree[1]
        if tree[0] == "bin" and tree[1] in "*/" and tree[2][0] in ("neg", "num"):       # -(-a * b) is a * b
            return ("bin", tree[1], tree[2][1] if tree[2][0] == "neg" else ("neg", tree[2]), tree[3])
        return ("neg", tree)
    if factor < 0:
        return ("neg", scaled(tree, -factor))
    if factor < 1 and float(1 / factor).is_integer():
        return ("bin", "/", tree, ("num", 1 / factor))
    return ("bin", "*", tree, ("num", float(factor)))


Resolver = Callable[[str, str], Any]
