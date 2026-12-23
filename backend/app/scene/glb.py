"""Uploaded 3D models (docs/3d-architecture.md §4.2, §9.4): a GLB is read here before anything else touches it. What is
not known to be harmless is refused, what a model needs not carry is left out, and it is measured from its own points,
not from what it says of itself.

`checked` is pure and made to run in a process of its own, with limits on its time and memory.
"""
from __future__ import annotations

import io
import json
import math
import struct
import sys
from array import array
from typing import Any

MAX_BYTES = 25 * 1024 * 1024
MAX_JSON = 4 * 1024 * 1024
MAX_TRIANGLES = 300_000
MAX_NODES, MAX_DEPTH = 5_000, 64
MAX_IMAGES, MAX_TEXTURE_PX = 32, 4096
MAX_DRAWN = 2_000                    # meshes as placed by nodes: each is drawn on its own
EXTENSIONS = {"KHR_texture_transform", "KHR_materials_unlit", "KHR_materials_emissive_strength", "KHR_materials_specular",
              "KHR_materials_ior", "KHR_materials_clearcoat", "KHR_materials_sheen", "KHR_materials_transmission"}
# What is kept. Cameras, animations and skins are not: a model of equipment stands still.
KEPT = ("asset", "scene", "scenes", "nodes", "meshes", "accessors", "bufferViews", "buffers", "materials", "textures",
        "images", "samplers", "extensionsUsed", "extensionsRequired")
SIZE = {5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4}
WIDE = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT4": 16}
IDENTITY = [1.0, 0, 0, 0, 0, 1.0, 0, 0, 0, 0, 1.0, 0, 0, 0, 0, 1.0]


class ModelError(ValueError):
    """Why a model is refused, in words for the person who uploaded it."""


def checked(content: bytes) -> tuple[bytes, dict]:
    """The model as it will be stored, and its report: {"triangles", "nodes", "images", "bounds": {"min", "max"}} in
    metres, as the file has it. ModelError when it is refused."""
    try:
        doc, binary = _read(content)
        _structure(doc, len(binary))
        report = _measure(doc, binary)
        report["images"] = _images(doc, binary)
        return _write(doc, binary), report
    except ModelError:
        raise
    except (KeyError, IndexError, TypeError, ValueError, AttributeError, OverflowError, RecursionError, struct.error):
        raise ModelError("The file is not a well-formed GLB.") from None


def _read(content: bytes) -> tuple[dict, bytes]:
    if len(content) > MAX_BYTES:
        raise ModelError(f"The file is over {MAX_BYTES // 1024 // 1024} MB.")
    if content[:4] != b"glTF":
        raise ModelError("Not a GLB file (binary glTF, .glb).")
    version, total = struct.unpack_from("<II", content, 4)
    if version != 2 or total != len(content):
        raise ModelError("Not a complete GLB of version 2.")
    chunks, at = {}, 12
    while at < total:
        size, kind = struct.unpack_from("<II", content, at)
        if at + 8 + size > total:
            raise ModelError("The file is cut short.")
        chunks.setdefault(kind, content[at + 8:at + 8 + size])
        at += 8 + size
    text = chunks.get(0x4E4F534A)
    if text is None or len(text) > MAX_JSON:
        raise ModelError("The file has no description of its model, or one that is too long.")
    doc = json.loads(text.decode("utf-8"))
    if not isinstance(doc, dict):
        raise ModelError("The file is not a well-formed GLB.")
    return doc, chunks.get(0x004E4942, b"")


def _stripped(v: Any) -> Any:
    if isinstance(v, dict):
        return {k: _stripped(x) for k, x in v.items() if k != "extras"}
    return [_stripped(x) for x in v] if isinstance(v, list) else v


def _extensions(v: Any, found: set) -> None:
    if isinstance(v, dict):
        found |= set(v.get("extensions") or {})
        v = list(v.values())
    if isinstance(v, list):
        for x in v:
            _extensions(x, found)


def _structure(doc: dict, size: int) -> None:
    found = set(doc.get("extensionsUsed") or []) | set(doc.get("extensionsRequired") or [])
    _extensions(doc, found)
    if refused := sorted(map(str, found - EXTENSIONS)):
        raise ModelError(f"It uses {', '.join(refused[:3])}, which is not supported: export it without compression or extensions.")
    if any("uri" in x for k in ("buffers", "images") for x in doc.get(k, [])):
        raise ModelError("It refers to other files: export it as one GLB with everything in it.")
    buffers = doc.get("buffers", [])
    if len(buffers) != 1 or not 0 < _whole(buffers[0]["byteLength"]) <= size:
        raise ModelError("Its data is missing or cut short.")
    if len(doc.get("nodes", [])) > MAX_NODES:
        raise ModelError(f"It has over {MAX_NODES} objects.")
    for v in doc.get("bufferViews", []):
        if _whole(v["buffer"]) != 0 or _whole(v.get("byteOffset", 0)) + _whole(v["byteLength"]) > buffers[0]["byteLength"]:
            raise ModelError("Its data is missing or cut short.")
    for a in doc.get("accessors", []):
        if "sparse" in a:
            raise ModelError("It uses sparse data, which is not supported.")
        if "bufferView" in a:
            _span(doc, a)


def _whole(v: Any) -> int:
    if isinstance(v, bool) or not isinstance(v, int) or v < 0:
        raise ModelError("The file is not a well-formed GLB.")
    return v


def _span(doc: dict, a: dict) -> tuple[int, int, int]:
    """(where it starts, how far apart its elements are, how many), inside its view."""
    view = doc["bufferViews"][_whole(a["bufferView"])]
    one, count = SIZE[a["componentType"]] * WIDE[a["type"]], _whole(a["count"])
    start, step = _whole(a.get("byteOffset", 0)), _whole(view.get("byteStride", 0)) or one
    if step < one or count and start + step * (count - 1) + one > view["byteLength"]:
        raise ModelError("Its data is missing or cut short.")
    return _whole(view.get("byteOffset", 0)) + start, step, count


def _positions(doc: dict, binary: bytes, a: dict) -> array:
    if a["componentType"] != 5126 or a["type"] != "VEC3" or "bufferView" not in a:
        raise ModelError("Its points are not plain numbers: export it without compression.")
    start, step, count = _span(doc, a)
    if count == 0:
        raise ModelError("It has a shape without points.")
    raw = binary[start:start + step * (count - 1) + 12]
    if step != 12:
        raw = b"".join(raw[i * step:i * step + 12] for i in range(count))
    out = array("f")
    out.frombytes(raw)
    if sys.byteorder == "big":
        out.byteswap()
    if not all(map(math.isfinite, out)):
        raise ModelError("It has points that are nowhere.")
    return out


def _indices_in_range(doc: dict, binary: bytes, a: dict, points: int) -> int:
    kind = {5121: "B", 5123: "H", 5125: "I"}[a["componentType"]]
    start, step, count = _span(doc, a)
    if a["type"] != "SCALAR" or step != SIZE[a["componentType"]]:
        raise ModelError("The file is not a well-formed GLB.")
    if count > 3 * MAX_TRIANGLES:
        raise ModelError(f"It has over {MAX_TRIANGLES:,} triangles: simplify it first.")
    got = array(kind)
    got.frombytes(binary[start:start + step * count])
    if sys.byteorder == "big":
        got.byteswap()
    if got and max(got) >= points:
        raise ModelError("Its triangles refer to points it does not have.")
    return count


def _matrix(n: dict) -> list[float]:
    if "matrix" in n:
        m = [float(x) for x in n["matrix"]]
        if len(m) != 16:
            raise ModelError("The file is not a well-formed GLB.")
    else:
        x, y, z, w = map(float, n.get("rotation", (0, 0, 0, 1)))
        a, b, c = map(float, n.get("scale", (1, 1, 1)))
        t = [float(v) for v in n.get("translation", (0, 0, 0))]
        m = [(1 - 2 * (y * y + z * z)) * a, 2 * (x * y + z * w) * a, 2 * (x * z - y * w) * a, 0,
             2 * (x * y - z * w) * b, (1 - 2 * (x * x + z * z)) * b, 2 * (y * z + x * w) * b, 0,
             2 * (x * z + y * w) * c, 2 * (y * z - x * w) * c, (1 - 2 * (x * x + y * y)) * c, 0, *t, 1]
    if not all(map(math.isfinite, m)):
        raise ModelError("It has points that are nowhere.")
    return m


def _times(p: list[float], q: list[float]) -> list[float]:
    return [sum(p[k * 4 + r] * q[c * 4 + k] for k in range(4)) for c in range(4) for r in range(4)]


def _measure(doc: dict, binary: bytes) -> dict:
    nodes, meshes = doc.get("nodes", []), doc.get("meshes", [])
    boxes: dict[int, tuple[list, list, int]] = {}

    def mesh_box(i: int) -> tuple[list, list, int]:
        if i not in boxes:
            lo, hi, triangles = [math.inf] * 3, [-math.inf] * 3, 0
            for p in meshes[i]["primitives"]:
                at = _positions(doc, binary, doc["accessors"][_whole(p["attributes"]["POSITION"])])
                count = _indices_in_range(doc, binary, doc["accessors"][_whole(p["indices"])], len(at) // 3) \
                    if "indices" in p else len(at) // 3
                mode = p.get("mode", 4)
                triangles += count // 3 if mode == 4 else max(0, count - 2) if mode in (5, 6) else 0
                for k in range(3):
                    lo[k], hi[k] = min(lo[k], min(at[k::3])), max(hi[k], max(at[k::3]))
            boxes[i] = (lo, hi, triangles)
        return boxes[i]
    scenes = doc.get("scenes") or [{"nodes": list(range(len(nodes)))}]
    lo, hi, triangles, drawn, seen = [math.inf] * 3, [-math.inf] * 3, 0, 0, set()
    todo = [(_whole(n), IDENTITY, 1) for n in scenes[_whole(doc.get("scene", 0))].get("nodes", [])]
    while todo:
        i, above, depth = todo.pop()
        if i in seen or depth > MAX_DEPTH:
            raise ModelError("Its objects hold each other in a loop, or too deep.")
        seen.add(i)
        m = _times(above, _matrix(nodes[i]))
        todo += [(_whole(c), m, depth + 1) for c in nodes[i].get("children", [])]
        if "mesh" not in nodes[i]:
            continue
        a, b, t = mesh_box(_whole(nodes[i]["mesh"]))
        triangles, drawn = triangles + t, drawn + 1
        if triangles > MAX_TRIANGLES:
            raise ModelError(f"It has over {MAX_TRIANGLES:,} triangles: simplify it first.")
        if drawn > MAX_DRAWN:
            raise ModelError(f"It has over {MAX_DRAWN:,} separate shapes: join them first.")
        for c in range(8):                       # the corners of its box, where the node puts them
            p = [(b if c >> k & 1 else a)[k] for k in range(3)]
            for r in range(3):
                v = m[r] * p[0] + m[4 + r] * p[1] + m[8 + r] * p[2] + m[12 + r]
                lo[r], hi[r] = min(lo[r], v), max(hi[r], v)
    if not triangles:
        raise ModelError("There is nothing to see in it.")
    if not all(map(math.isfinite, lo + hi)) or max(h - l for l, h in zip(lo, hi)) <= 0:
        raise ModelError("It has no size.")
    return {"triangles": triangles, "nodes": len(seen), "bounds": {"min": lo, "max": hi}}


def _images(doc: dict, binary: bytes) -> int:
    from PIL import Image
    images = doc.get("images", [])
    if len(images) > MAX_IMAGES:
        raise ModelError(f"It has over {MAX_IMAGES} pictures.")
    for i in images:
        v = doc["bufferViews"][_whole(i["bufferView"])]
        at = _whole(v.get("byteOffset", 0))
        kind = {"image/png": "PNG", "image/jpeg": "JPEG"}.get(i.get("mimeType"))
        if kind is None:
            raise ModelError("Its pictures must be PNG or JPEG.")
        try:                                     # only what it says of itself is read here: nothing is unpacked
            with Image.open(io.BytesIO(binary[at:at + v["byteLength"]]), formats=[kind]) as im:
                size = im.size
        except Exception:
            raise ModelError("One of its pictures cannot be read.") from None
        if max(size) > MAX_TEXTURE_PX:
            raise ModelError(f"One of its pictures is over {MAX_TEXTURE_PX} pixels wide or high.")
    return len(images)


def _write(doc: dict, binary: bytes) -> bytes:
    kept = _stripped({k: doc[k] for k in KEPT if k in doc})
    for n in kept.get("nodes", []):
        n.pop("camera", None)
        n.pop("skin", None)
    kept["asset"] = {"version": "2.0"}
    text = json.dumps(kept, separators=(",", ":"), allow_nan=False).encode()
    text += b" " * (-len(text) % 4)
    data = binary + b"\0" * (-len(binary) % 4)
    return b"glTF" + struct.pack("<II", 2, 28 + len(text) + len(data)) + struct.pack("<II", len(text), 0x4E4F534A) + text + \
        struct.pack("<II", len(data), 0x004E4942) + data


def unpacked(answer: bytes) -> tuple[bytes, dict]:
    """What the process below wrote: a line that says how it went, then the model."""
    head, _, model = answer.partition(b"\n")
    said = json.loads(head)
    if "refused" in said:
        raise ModelError(said["refused"])
    return model, said


def main(src: str, out: str, seconds: str, memory: str) -> None:
    import resource
    for what, most in ((resource.RLIMIT_CPU, int(seconds)), (resource.RLIMIT_AS, int(memory))):
        try:
            resource.setrlimit(what, (most, most))
        except (ValueError, OSError):             # a system that has no such limit
            pass
    with open(src, "rb") as f:
        content = f.read()
    try:
        model, report = checked(content)
    except ModelError as e:
        model, report = b"", {"refused": str(e)}
    with open(out, "wb") as f:
        f.write(json.dumps(report).encode() + b"\n" + model)


if __name__ == "__main__":
    main(*sys.argv[1:5])
