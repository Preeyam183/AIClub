import base64
import json
import struct
from pathlib import Path

import pytest

from rentcheck_tours.config import TourError
from rentcheck_tours.worker import validate_artifacts


def fixture_glb(path: Path, *, external: bool = False) -> Path:
    # One UV-mapped triangle and an embedded 1×1 PNG.
    texture = base64.b64decode(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AA"
        "wMCAO+aDfoAAAAASUVORK5CYII="
    )
    binary = struct.pack("<15f3H2x", 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 0, 1, 2) + texture
    buffer = {"byteLength": len(binary)}
    if external:
        buffer["uri"] = "https://example.invalid/mesh.bin"
    contents = json.dumps({
        "asset": {"version": "2.0"},
        "buffers": [buffer],
        "bufferViews": [
            {"buffer": 0, "byteOffset": 0, "byteLength": 36, "target": 34962},
            {"buffer": 0, "byteOffset": 36, "byteLength": 24, "target": 34962},
            {"buffer": 0, "byteOffset": 60, "byteLength": 6, "target": 34963},
            {"buffer": 0, "byteOffset": 68, "byteLength": len(texture)},
        ],
        "accessors": [
            {"bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3",
             "min": [0, 0, 0], "max": [1, 1, 0]},
            {"bufferView": 1, "componentType": 5126, "count": 3, "type": "VEC2"},
            {"bufferView": 2, "componentType": 5123, "count": 3, "type": "SCALAR"},
        ],
        "images": [{"bufferView": 3, "mimeType": "image/png"}],
        "materials": [{"pbrMetallicRoughness": {"baseColorTexture": {"index": 0}}}],
        "textures": [{"source": 0}],
        "meshes": [{"primitives": [{"attributes": {"POSITION": 0, "TEXCOORD_0": 1}, "indices": 2, "material": 0}]}],
        "nodes": [{"mesh": 0}],
        "scenes": [{"nodes": [0]}],
        "scene": 0,
    }).encode()
    contents += b" " * (-len(contents) % 4)
    binary += b"\x00" * (-len(binary) % 4)
    path.write_bytes(
        struct.pack("<4sIII4s", b"glTF", 2, len(contents) + len(binary) + 28, len(contents), b"JSON")
        + contents + struct.pack("<I4s", len(binary), b"BIN\x00") + binary
    )
    return path


def fixture_manifest(folder: Path, *, kind: str = "textured_mesh") -> None:
    (folder / "tour.json").write_text(json.dumps({
        "schemaVersion": 1, "assetKind": kind, "scale": "unverified", "metrics": {},
    }))


def test_worker_refuses_external_resources_or_wrong_manifest(tmp_path: Path):
    glb_path = tmp_path / "tour.glb"
    fixture_glb(glb_path)
    fixture_manifest(tmp_path)
    assert validate_artifacts(tmp_path) == (glb_path, tmp_path / "tour.json")

    fixture_glb(glb_path, external=True)
    with pytest.raises(TourError, match="invalid_artifact"):
        validate_artifacts(tmp_path)

    fixture_glb(glb_path)
    fixture_manifest(tmp_path, kind="point_cloud")
    with pytest.raises(TourError, match="invalid_artifact"):
        validate_artifacts(tmp_path)
