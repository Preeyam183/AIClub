"""OpenMVS textured PLY -> one self-contained, web-ready GLB.

* Reads every texture atlas OpenMVS wrote (faces carry a `texnumber`), packs them
  into one atlas with cpu_dense.write_colmap_ply's convention (UV v from the bottom).
  Reading only the first atlas is what produced black / orange faces earlier.
* Rotates the room so the estimated "up" is +Y (glTF), puts the floor at y=0 and
  centres it, so web viewers open it upright.
* Embeds the atlas as JPEG (q=92) so an 8K atlas stays a few MB, and checks the
  GLB the same way reconstruct.validate_glb does (no external URIs, textured).

Usage: python export_glb.py TEXTURED.ply OUT.glb --up ux uy uz [--max-side 8192]
"""

import argparse
import io
import json
import struct
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from cpu_dense import read_openmvs_ply  # noqa: E402


def pack_atlases(UV, tex_id, textures):
    import cv2
    images = [cv2.imread(str(t), cv2.IMREAD_COLOR) for t in textures]
    if not images or any(i is None for i in images):
        raise ValueError("Missing texture atlas images.")
    height = max(i.shape[0] for i in images)
    width = sum(i.shape[1] for i in images)
    atlas = np.zeros((height, width, 3), np.uint8)
    uv = np.zeros_like(UV, dtype=np.float32)
    offset = 0
    for n, img in enumerate(images):
        h, w = img.shape[:2]
        atlas[height - h:, offset:offset + w] = img
        sel = tex_id == n
        uv[sel, :, 0] = (UV[sel, :, 0] * w + offset) / width
        uv[sel, :, 1] = UV[sel, :, 1] * h / height
        offset += w
    textured = (tex_id >= 0) & (tex_id < len(images))
    return atlas, uv, textured


EMPTY_BGR = np.array([39, 127, 255])   # OpenMVS TextureMesh default --empty-color 0xFF7F27


def clean_faces(V, F, uv, atlas, spike=40.0, tol=24):
    """Mask of faces worth keeping.

    Drops faces TextureMesh could not see from any view (painted with its
    orange empty colour) and long spike triangles that ReconstructMesh leaves
    across glass and textureless gaps. Both show up as orange shards in a
    viewer; removing them leaves an honest hole instead."""
    H, W = atlas.shape[:2]
    c = uv.mean(1)
    px = np.clip((c[:, 0] * (W - 1)).astype(int), 0, W - 1)
    py = np.clip(((1 - c[:, 1]) * (H - 1)).astype(int), 0, H - 1)
    empty = (np.abs(atlas[py, px].astype(int) - EMPTY_BGR).max(1) <= tol)
    e = np.linalg.norm(V[F] - V[np.roll(F, 1, axis=1)], axis=2).max(1)
    spikes = e > spike * np.median(e)
    return ~(empty | spikes), int(empty.sum()), int(spikes.sum())


def near_cameras(V, F, centres, radius):
    """Mask of faces whose three corners all lie within `radius` of some
    camera position. OpenMVS treats a walk-through capture as an unbounded
    scene and meshes noise far beyond the walls; in a web viewer that junk
    forms a shell around the room and the camera frames the shell instead
    of the room."""
    centres = np.asarray(centres, float)
    near = np.zeros(len(V), bool)
    for i in range(0, len(V), 20000):
        chunk = V[i:i + 20000]
        d2 = ((chunk[:, None, :] - centres[None, :, :]) ** 2).sum(-1).min(1)
        near[i:i + 20000] = d2 <= radius * radius
    return near[F].all(1)


def camera_centres(model_dir: Path) -> np.ndarray:
    import pycolmap
    rec = pycolmap.Reconstruction(str(model_dir))
    out = []
    for im in rec.images.values():
        cfw = im.cam_from_world() if callable(im.cam_from_world) else im.cam_from_world
        out.append(cfw.inverse().translation)
    return np.array(out)


def floor_height(V, F, below=None) -> float:
    """Height of the floor: the area-weighted peak of upward-facing surfaces.

    The 1st percentile of all vertices is thrown off by noise under the floor,
    and every scale and cutaway decision downstream hangs on this number."""
    P = V[F]
    n = np.cross(P[:, 1] - P[:, 0], P[:, 2] - P[:, 0])
    area = np.linalg.norm(n, axis=1) / 2
    up = np.abs(n[:, 1]) / np.maximum(2 * area, 1e-12) > 0.9   # orientation-agnostic; ceilings are above `below`
    y = P[:, :, 1].mean(1)
    lo = np.percentile(V[np.unique(F)][:, 1], 0.5)
    hi = below if below is not None else np.percentile(y, 50)
    sel = up & (y >= lo) & (y <= hi)
    if sel.sum() < 50 or hi <= lo:
        return float(np.percentile(V[np.unique(F)][:, 1], 1))
    hist, edges = np.histogram(y[sel], bins=200, range=(lo, hi), weights=area[sel])
    k = int(np.argmax(np.convolve(hist, np.ones(3) / 3, "same")))
    return float((edges[k] + edges[k + 1]) / 2)


def up_from_path(centres, hint) -> np.ndarray:
    """Up as the normal of the plane the camera path lies in.

    A walk-through is filmed at a roughly constant height, so the path is
    flat. Averaging the cameras' own down vectors instead tilts the result
    by however far the phone was pitched toward the floor, which over a
    long hallway spreads the floor across metres of height."""
    C = np.asarray(centres, float)
    w, v = np.linalg.eigh(np.cov((C - C.mean(0)).T))
    n = v[:, 0]
    return n if n @ np.asarray(hint, float) >= 0 else -n


def up_rotation(up) -> np.ndarray:
    """Rotation taking `up` to +Y."""
    a = np.asarray(up, float)
    a /= np.linalg.norm(a)
    b = np.array([0.0, 1.0, 0.0])
    v, c = np.cross(a, b), float(a @ b)
    if np.linalg.norm(v) < 1e-9:
        return np.eye(3) if c > 0 else np.diag([1.0, -1.0, -1.0])
    vx = np.array([[0, -v[2], v[1]], [v[2], 0, -v[0]], [-v[1], v[0], 0]])
    return np.eye(3) + vx + vx @ vx * (1 / (1 + c))


def to_glb(V, F, UV, atlas_bgr, max_side=8192, quality=92) -> bytes:
    import cv2
    h, w = atlas_bgr.shape[:2]
    if max(h, w) > max_side:
        s = max_side / max(h, w)
        atlas_bgr = cv2.resize(atlas_bgr, (int(w * s), int(h * s)), interpolation=cv2.INTER_AREA)
    ok, jpg = cv2.imencode(".jpg", atlas_bgr, [cv2.IMWRITE_JPEG_QUALITY, quality])
    if not ok:
        raise ValueError("JPEG encode failed")
    # One vertex per face corner so per-face UVs survive.
    pos = V[F].reshape(-1, 3).astype("<f4")
    tex = UV.reshape(-1, 2).astype("<f4").copy()
    tex[:, 1] = 1.0 - tex[:, 1]          # glTF UV v is measured from the top
    idx = np.arange(len(pos), dtype="<u4")
    blobs, views = [], []

    def add(data: bytes, target=None):
        off = sum(len(b) for b in blobs)
        pad = (-len(data)) % 4
        blobs.append(data + b"\0" * pad)
        view = {"buffer": 0, "byteOffset": off, "byteLength": len(data)}
        if target:
            view["target"] = target
        views.append(view)
        return len(views) - 1

    v_pos, v_tex, v_idx = add(pos.tobytes(), 34962), add(tex.tobytes(), 34962), add(idx.tobytes(), 34963)
    v_img = add(jpg.tobytes())
    doc = {
        "asset": {"version": "2.0", "generator": "rentcheck-hq"},
        "scene": 0, "scenes": [{"nodes": [0]}], "nodes": [{"mesh": 0, "name": "room"}],
        "meshes": [{"primitives": [{"attributes": {"POSITION": 0, "TEXCOORD_0": 1}, "indices": 2, "material": 0}]}],
        "materials": [{"name": "room", "doubleSided": True,
                       "pbrMetallicRoughness": {"baseColorTexture": {"index": 0}, "metallicFactor": 0.0, "roughnessFactor": 1.0},
                       "extensions": {"KHR_materials_unlit": {}}}],
        "extensionsUsed": ["KHR_materials_unlit"],
        "textures": [{"sampler": 0, "source": 0}],
        "samplers": [{"magFilter": 9729, "minFilter": 9987, "wrapS": 33071, "wrapT": 33071}],
        "images": [{"bufferView": v_img, "mimeType": "image/jpeg"}],
        "accessors": [
            {"bufferView": v_pos, "componentType": 5126, "count": len(pos), "type": "VEC3",
             "min": pos.min(0).tolist(), "max": pos.max(0).tolist()},
            {"bufferView": v_tex, "componentType": 5126, "count": len(tex), "type": "VEC2"},
            {"bufferView": v_idx, "componentType": 5125, "count": len(idx), "type": "SCALAR"},
        ],
        "bufferViews": views,
    }
    binary = b"".join(blobs)
    doc["buffers"] = [{"byteLength": len(binary)}]
    js = json.dumps(doc, separators=(",", ":")).encode()
    js += b" " * ((-len(js)) % 4)
    return (b"glTF" + struct.pack("<II", 2, 12 + 8 + len(js) + 8 + len(binary))
            + struct.pack("<I", len(js)) + b"JSON" + js + struct.pack("<I", len(binary)) + b"BIN\0" + binary)


def check_glb(data: bytes) -> dict:
    magic, version, length = struct.unpack("<4sII", data[:12])
    jl, kind = struct.unpack("<I4s", data[12:20])
    doc = json.loads(data[20:20 + jl])
    assert magic == b"glTF" and version == 2 and length == len(data) and kind == b"JSON"
    assert not any("uri" in e for e in doc["images"] + doc["buffers"]), "external resources"
    assert doc["materials"][0]["pbrMetallicRoughness"]["baseColorTexture"]
    n = doc["accessors"][2]["count"] // 3
    return {"triangles": n, "bytes": len(data)}


def convert(ply: Path, out: Path, up, max_side=8192, scale=1.0, cams=None, radius_m=0.0,
            cutaway=0.0, up_from_cams=False, eye_height=0.0) -> dict:
    V, F, UV, tex_id, textures = read_openmvs_ply(ply)
    atlas, uv, textured = pack_atlases(UV, tex_id, textures)
    F, uv = F[textured], uv[textured]        # untextured faces would render black
    keep, n_empty, n_spike = clean_faces(V, F, uv, atlas)
    F, uv = F[keep], uv[keep]
    n_far = 0
    if cams is not None and radius_m > 0:
        near = near_cameras(V, F, camera_centres(cams), radius_m / scale)
        n_far = int((~near).sum())
        F, uv = F[near], uv[near]
    if up_from_cams and cams is not None:
        up = up_from_path(camera_centres(cams), up)
    R = up_rotation(up)
    mean = V.mean(0)
    V = (V - mean) @ R.T * scale       # scale: model units -> metres
    used = V[np.unique(F)]
    cam_y = None
    if cams is not None:
        cam_y = float(np.median(((camera_centres(cams) - mean) @ R.T * scale)[:, 1]))
    floor = floor_height(V, F, cam_y)
    V[:, 1] -= floor
    cam_height, n_cut = None, 0
    if cams is not None:
        C = (camera_centres(cams) - mean) @ R.T * scale
        cam_height = float(np.median(C[:, 1]) - floor)
        if eye_height > 0 and cam_height > 0:
            # Metric scale from how high the phone was held: the camera path sits at
            # eye height above the floor. More reliable than monocular depth here
            # (Depth Anything put the phone at 4.5 m on the Dec 10 capture).
            k = eye_height / cam_height
            V *= k
            scale *= k
            cam_height = eye_height
            used = V[np.unique(F)]
        if cutaway > 0:
            # Dollhouse cutaway: drop the ceiling so an orbiting viewer can
            # look into the rooms, cutting at `cutaway` times eye height.
            top = (V[F][:, :, 1] > cutaway * cam_height).all(1)
            n_cut = int(top.sum())
            F, uv = F[~top], uv[~top]
            used = V[np.unique(F)]
    centre = np.median(used, 0)
    V[:, 0] -= centre[0]
    V[:, 2] -= centre[2]
    data = to_glb(V.astype(np.float32), F, uv, atlas, max_side)
    stats = check_glb(data)
    out.write_bytes(data)
    stats.update(atlases=len(textures), dropped_untextured=int((~textured).sum()),
                 dropped_empty_colour=n_empty, dropped_spikes=n_spike, dropped_far=n_far,
                 camera_height_m=cam_height, dropped_ceiling=n_cut, up=[round(float(x), 4) for x in up],
                 metres_per_unit=round(float(scale), 5))
    return stats


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("ply", type=Path)
    p.add_argument("out", type=Path)
    p.add_argument("--up", type=float, nargs=3, required=True)
    p.add_argument("--max-side", type=int, default=8192)
    p.add_argument("--scale", type=float, default=1.0,
                   help="multiply coordinates, e.g. metres per model unit from depth_tsdf.json")
    p.add_argument("--cams", type=Path, help="COLMAP model whose camera path bounds the room")
    p.add_argument("--radius", type=float, default=0.0, help="keep geometry within this many metres of the path")
    p.add_argument("--cutaway", type=float, default=0.0,
                   help="drop faces above this multiple of eye height (needs --cams), e.g. 1.6")
    p.add_argument("--up-from-cams", action="store_true", help="level the floor using the camera path")
    p.add_argument("--eye-height", type=float, default=0.0,
                   help="metres the phone was held above the floor; sets the scale (needs --cams)")
    a = p.parse_args()
    print(json.dumps(convert(a.ply, a.out, a.up, a.max_side, a.scale, a.cams, a.radius, a.cutaway,
                             a.up_from_cams, a.eye_height)))
