"""Uploaded models (scene/glb.py): measured from their own points; what is unsafe, broken or too heavy is refused."""
import copy
import io
import json
import struct

import pytest
from PIL import Image

from app.scene import glb


def make(doc: dict, binary: bytes) -> bytes:
    text = json.dumps(doc).encode()
    text += b" " * (-len(text) % 4)
    binary += b"\0" * (-len(binary) % 4)
    return b"glTF" + struct.pack("<II", 2, 28 + len(text) + len(binary)) + struct.pack("<II", len(text), 0x4E4F534A) + text + \
        struct.pack("<II", len(binary), 0x004E4942) + binary


POINTS = [(0, 0, 0), (1, 0, 0), (0, 2, 0), (0, 0, 3)]
BIN = b"".join(struct.pack("<3f", *p) for p in POINTS) + struct.pack("<12H", 0, 1, 2, 0, 1, 3, 0, 2, 3, 1, 2, 3)
DOC = {"asset": {"version": "2.0", "generator": "x", "extras": {"who": "someone"}}, "scene": 0, "scenes": [{"nodes": [0]}],
       "nodes": [{"mesh": 0, "name": "body", "extras": {"path": "/home/someone"}}],
       "meshes": [{"primitives": [{"attributes": {"POSITION": 0}, "indices": 1}]}],
       # It says it is a hundred metres wide: it is measured, not believed.
       "accessors": [{"bufferView": 0, "componentType": 5126, "count": 4, "type": "VEC3", "min": [0, 0, 0], "max": [100, 100, 100]},
                     {"bufferView": 1, "componentType": 5123, "count": 12, "type": "SCALAR"}],
       "bufferViews": [{"buffer": 0, "byteLength": 48}, {"buffer": 0, "byteOffset": 48, "byteLength": 24}],
       "buffers": [{"byteLength": 72}], "animations": [{"channels": [], "samplers": []}], "cameras": [{"type": "perspective"}]}


def changed(change, binary=BIN) -> bytes:
    d = copy.deepcopy(DOC)
    change(d)
    return make(d, binary)


def test_a_model_is_measured_from_its_points_and_kept_without_what_it_need_not_carry():
    out, report = glb.checked(make(DOC, BIN))
    assert report == {"triangles": 4, "nodes": 1, "images": 0, "bounds": {"min": [0, 0, 0], "max": [1, 2, 3]}}
    doc, binary = glb._read(out)
    assert binary == BIN and "animations" not in doc and "cameras" not in doc and b"someone" not in out
    assert glb.checked(out) == (out, report)                               # stored once, whoever uploads it again


def test_its_objects_are_measured_where_they_are_put():
    def put(d):
        d["nodes"] = [{"children": [1], "translation": [10, 0, 0], "rotation": [0, 0.7071067811865476, 0, 0.7071067811865476]},
                      {"mesh": 0, "scale": [2, 2, 2]}]
    b = glb.checked(changed(put))[1]["bounds"]                             # turned a quarter: its z is along x
    assert b["min"] == pytest.approx([10, 0, -2], abs=1e-6) and b["max"] == pytest.approx([16, 4, 0], abs=1e-6)


def _set(path, value):
    def change(d):
        for k in path[:-1]:
            d = d[k]
        d[path[-1]] = value
    return change


@pytest.mark.parametrize("change,why", [
    (_set(["buffers", 0, "uri"], "http://somewhere/x.bin"), "other files"),
    (_set(["images"], [{"uri": "../../etc/passwd"}]), "other files"),
    (_set(["extensionsRequired"], ["KHR_draco_mesh_compression"]), "KHR_draco"),
    (_set(["materials"], [{"extensions": {"EVIL_thing": {}}}]), "EVIL_thing"),
    (_set(["accessors", 0, "count"], 4000), "cut short"),
    (_set(["bufferViews", 1, "byteLength"], 10**9), "cut short"),
    (_set(["bufferViews", 1, "byteOffset"], -4), "well-formed"),
    (_set(["accessors", 0, "count"], 3), "points it does not have"),
    (_set(["nodes", 0, "children"], [0]), "loop"),
    (_set(["nodes", 0, "mesh"], 7), "well-formed"),
    (_set(["nodes"], [{}]), "nothing to see"),
    (_set(["nodes", 0, "matrix"], [1e400] * 16), "well-formed|nowhere"),
    (_set(["scenes"], "x"), "well-formed"),
    (_set(["images"], [{"bufferView": 0, "mimeType": "image/png"}]), "cannot be read"),
    (_set(["images"], [{"bufferView": 0, "mimeType": "image/svg+xml"}]), "PNG or JPEG"),
])
def test_what_is_unsafe_or_broken_is_refused_and_says_why(change, why):
    with pytest.raises(glb.ModelError, match=why):
        glb.checked(changed(change))


def test_files_that_are_not_models_are_refused(monkeypatch):
    whole = make(DOC, BIN)
    for bad in (b"", b"PK\3\4zip", whole[:-8], b"glTF" + b"\xff" * 40, whole[:20]):
        with pytest.raises(glb.ModelError):
            glb.checked(bad)
    nan = struct.pack("<3f", float("nan"), 0, 0) + BIN[12:]
    with pytest.raises(glb.ModelError, match="nowhere"):
        glb.checked(make(DOC, nan))
    monkeypatch.setattr(glb, "MAX_TRIANGLES", 3)
    with pytest.raises(glb.ModelError, match="simplify"):
        glb.checked(whole)


def test_a_picture_too_large_is_refused_without_unpacking_it():
    def with_picture(px):
        f = io.BytesIO()
        Image.new("1", (px, 8)).save(f, "PNG")
        png = f.getvalue()

        def add(d):
            d["bufferViews"].append({"buffer": 0, "byteOffset": 72, "byteLength": len(png)})
            d["images"], d["buffers"][0]["byteLength"] = [{"bufferView": 2, "mimeType": "image/png"}], 72 + len(png)
        return changed(add, BIN + png)
    assert glb.checked(with_picture(64))[1]["images"] == 1
    with pytest.raises(glb.ModelError, match="4096"):
        glb.checked(with_picture(5000))
