"""CPU dense reconstruction with OpenMVS, for workers without an NVIDIA GPU.

COLMAP's dense stage (patch_match_stereo) only runs on CUDA. This module takes
the same undistorted COLMAP workspace and builds the textured room with OpenMVS
on the CPU instead:

    InterfaceCOLMAP -> DensifyPointCloud -> ReconstructMesh -> TextureMesh (PLY)

OpenMVS's textured PLY is then rewritten into the exact binary PLY + texture.png layout that
COLMAP 4.0.1's mesh_texturer produces, so export_tour.py, the GLB validation and
the tour backend stay unchanged.

OpenMVS is AGPL-3.0. It runs here as separate, unmodified command-line tools.
"""

import os
import re
import shutil
from pathlib import Path
from typing import Callable

import numpy as np

TOOLS = ("InterfaceCOLMAP", "DensifyPointCloud", "ReconstructMesh", "TextureMesh")
FACE_LAYOUT = np.dtype([
    ("vertex_count", "u1"), ("vertices", "<i4", (3,)),
    ("uv_count", "u1"), ("uv", "<f4", (3, 2)),
])


def tools_available() -> bool:
    return all(shutil.which(t) for t in TOOLS)


def threads() -> str:
    return str(max(1, os.cpu_count() or 1))


def dense_scene_cpu(dense: Path, run: Callable[[list[str]], None], max_faces: int,
                    max_image_size: int) -> Path:
    """Build the textured room from an undistorted COLMAP workspace at `dense`.

    `run` executes one command (the caller supplies deadline and error handling).
    Returns a folder holding mesh.ply and texture.png in COLMAP's layout.
    """
    dense = dense.resolve()          # OpenMVS resolves relative paths against -w
    mvs = dense / "openmvs"
    mvs.mkdir(exist_ok=True)
    scene = mvs / "scene.mvs"
    run(["InterfaceCOLMAP", "-i", str(dense), "-o", str(scene),
         "--image-folder", str(dense / "images"), "-w", str(mvs)])
    run(["DensifyPointCloud", str(scene), "-w", str(mvs), "--max-threads", threads(),
         "--resolution-level", "1", "--max-resolution", str(max_image_size),
         "--number-views", "5", "--archive-type", "-1"])
    dense_scene = only(mvs, "scene_dense.mvs")
    run(["ReconstructMesh", str(dense_scene), "-w", str(mvs), "--max-threads", threads(),
         "--archive-type", "-1"])
    mesh = only(mvs, "scene_dense_mesh.ply")
    faces = ply_face_count(mesh)
    if faces == 0:
        raise ValueError("The reconstruction did not produce a room mesh.")
    decimate = min(1.0, max_faces / faces)
    # PLY export: OpenMVS 2.3's OBJ writer crashes on saving.
    run(["TextureMesh", str(dense_scene), "--mesh-file", str(mesh), "-w", str(mvs),
         "--max-threads", threads(), "--export-type", "ply",
         "--decimate", f"{decimate:.4f}", "--resolution-level", "1",
         "--max-texture-size", "4096", "--archive-type", "-1",
         "-o", str(mvs / "room_texture.mvs")])
    textured = dense / "textured"
    write_colmap_ply(*read_openmvs_ply(only(mvs, "room_texture.ply")), textured)
    return textured


def only(folder: Path, pattern: str) -> Path:
    found = sorted(folder.glob(pattern))
    if not found:
        raise ValueError(f"OpenMVS did not write {pattern}.")
    return found[0]


def ply_face_count(path: Path) -> int:
    with path.open("rb") as file:
        for _ in range(64):
            line = file.readline()
            if line.startswith(b"element face"):
                return int(line.split()[2])
            if line.startswith(b"end_header") or not line:
                break
    return 0


PLY_TYPES = {"char": "i1", "int8": "i1", "uchar": "u1", "uint8": "u1", "short": "<i2",
             "int16": "<i2", "ushort": "<u2", "uint16": "<u2", "int": "<i4", "int32": "<i4",
             "uint": "<u4", "uint32": "<u4", "float": "<f4", "float32": "<f4",
             "double": "<f8", "float64": "<f8"}


def read_openmvs_ply(path: Path):
    """Read OpenMVS TextureMesh's binary PLY. Returns vertices (N,3), faces (M,3),
    face UVs (M,3,2), the texture index of each face (M,), and texture paths."""
    with path.open("rb") as f:
        if f.readline().strip() != b"ply" or b"binary_little_endian" not in f.readline():
            raise ValueError("Expected a binary little-endian PLY from OpenMVS.")
        textures, elements = [], []
        while True:
            line = f.readline()
            if not line:
                raise ValueError("Truncated PLY header.")
            words = line.decode("ascii", "replace").split()
            if not words:
                continue
            if words[0] == "end_header":
                break
            if words[:2] == ["comment", "TextureFile"]:
                textures.append(path.parent / " ".join(words[2:]))
            elif words[0] == "element":
                elements.append({"name": words[1], "count": int(words[2]), "props": []})
            elif words[0] == "property":
                elements[-1]["props"].append(words[1:])
        data = {}
        for el in elements:
            data[el["name"]] = read_ply_element(f, el)
    if "vertex" not in data or "face" not in data:
        raise ValueError("The textured PLY has no mesh.")
    vx = data["vertex"]
    V = np.stack([vx["x"], vx["y"], vx["z"]], 1).astype(np.float32)
    fc = data["face"]
    F = np.asarray(fc["vertex_indices"], np.int64)
    if F.ndim != 2 or F.shape[1] != 3:
        raise ValueError("Expected triangle faces.")
    tc = fc.get("texcoord")
    if tc is None:
        raise ValueError("The mesh has no texture coordinates.")
    UV = np.asarray(tc, np.float32).reshape(len(F), 3, 2)
    tex_id = np.asarray(fc.get("texnumber", np.zeros(len(F))), np.int64)
    return V, F, UV, tex_id, textures


def read_ply_element(f, el) -> dict:
    """Read one binary PLY element. Fixed-size lists (as OpenMVS writes) are read
    in one go; a variable-size list falls back to a per-row read."""
    props, count = el["props"], el["count"]
    if count == 0:
        return {}
    if all(p[0] != "list" for p in props):
        dt = np.dtype([(p[-1], PLY_TYPES[p[0]]) for p in props])
        arr = np.fromfile(f, dtype=dt, count=count)
        return {name: arr[name] for name in dt.names}
    # Peek the first row to learn list lengths, then read all rows assuming they match.
    start = f.tell()
    fields = []
    for p in props:
        if p[0] == "list":
            n = int(np.fromfile(f, dtype=PLY_TYPES[p[1]], count=1)[0])
            item = np.dtype(PLY_TYPES[p[2]])
            f.seek(item.itemsize * n, 1)
            fields += [(p[-1] + "__n", PLY_TYPES[p[1]]), (p[-1], PLY_TYPES[p[2]], (n,))]
        else:
            item = np.dtype(PLY_TYPES[p[0]])
            f.seek(item.itemsize, 1)
            fields.append((p[-1], PLY_TYPES[p[0]]))
    f.seek(start)
    dt = np.dtype(fields)
    arr = np.fromfile(f, dtype=dt, count=count)
    out = {}
    for p in props:
        name = p[-1]
        if p[0] == "list":
            n = arr[name].shape[1] if arr[name].ndim > 1 else 1
            if len(arr) != count or not np.all(arr[name + "__n"] == n):
                raise ValueError(f"Variable-length '{name}' lists are not supported.")
        out[name] = arr[name]
    return out


def read_obj(obj: Path):
    """Return vertices (N,3), faces (M,3) vertex ids, face UVs (M,3,2), face material
    names (M,), and {material: texture path}."""
    verts, uvs, faces, face_uv, face_mat = [], [], [], [], []
    material, mtllibs = None, []
    with obj.open() as f:
        for line in f:
            if line.startswith("v "):
                verts.append([float(x) for x in line.split()[1:4]])
            elif line.startswith("vt "):
                uvs.append([float(x) for x in line.split()[1:3]])
            elif line.startswith("f "):
                corners = [c.split("/") for c in line.split()[1:]]
                vi = [int(c[0]) for c in corners]
                ti = [int(c[1]) if len(c) > 1 and c[1] else 0 for c in corners]
                for k in range(1, len(vi) - 1):           # fan-triangulate polygons
                    faces.append([vi[0], vi[k], vi[k + 1]])
                    face_uv.append([ti[0], ti[k], ti[k + 1]])
                    face_mat.append(material)
            elif line.startswith("usemtl "):
                material = line.split(maxsplit=1)[1].strip()
            elif line.startswith("mtllib "):
                mtllibs.append(line.split(maxsplit=1)[1].strip())
    if not verts or not faces:
        raise ValueError("The textured OBJ is empty.")
    textures = {}
    for lib in mtllibs:
        current = None
        for line in (obj.parent / lib).read_text().splitlines():
            line = line.strip()
            if line.startswith("newmtl "):
                current = line.split(maxsplit=1)[1]
            elif line.startswith("map_Kd ") and current:
                textures[current] = obj.parent / line.split(maxsplit=1)[1]

    V = np.asarray(verts, np.float32)
    T = np.asarray(uvs, np.float32) if uvs else np.zeros((1, 2), np.float32)
    F = np.asarray(faces, np.int64)
    FT = np.asarray(face_uv, np.int64)
    # OBJ indices are 1-based; negative ones count from the end.
    F = np.where(F > 0, F - 1, F + len(V))
    has_uv = FT != 0
    FT = np.where(FT > 0, FT - 1, FT + len(T))
    face_uvs = np.where(has_uv[..., None], T[np.clip(FT, 0, len(T) - 1)], 0.0)
    return V, F, face_uvs.astype(np.float32), np.asarray(face_mat, object), textures


def obj_to_colmap_ply(obj: Path, out_dir: Path) -> None:
    """OBJ input (other OpenMVS versions or tools) -> COLMAP layout."""
    V, F, UV, mats, textures = read_obj(obj)
    used = [m for m in dict.fromkeys(mats.tolist()) if m in textures]
    index = {m: i for i, m in enumerate(used)}
    tex_id = np.array([index.get(m, -1) for m in mats.tolist()], np.int64)
    write_colmap_ply(V, F, UV, tex_id, [textures[m] for m in used], out_dir)


def write_colmap_ply(V, F, UV, tex_id, textures, out_dir: Path) -> None:
    """Write out_dir/mesh.ply + out_dir/texture.png in COLMAP mesh_texturer's layout.
    Several texture atlases are packed side by side into one image; faces with no
    texture get three zero UVs, which export_tour drops (COLMAP's convention)."""
    import cv2

    if not textures:
        raise ValueError("The textured mesh has no texture image.")
    images = [cv2.imread(str(t), cv2.IMREAD_COLOR) for t in textures]
    if any(img is None for img in images):
        raise ValueError("A texture image could not be read.")
    widths = [img.shape[1] for img in images]
    height = max(img.shape[0] for img in images)
    atlas = np.zeros((height, sum(widths), 3), np.uint8)
    uv_out = np.zeros_like(UV, dtype=np.float32)
    offset = 0
    for i, img in enumerate(images):
        h, w = img.shape[:2]
        atlas[height - h:, offset:offset + w] = img      # bottom-aligned: UV v is measured from the bottom
        sel = tex_id == i
        uv_out[sel, :, 0] = (UV[sel, :, 0] * w + offset) / atlas.shape[1]
        uv_out[sel, :, 1] = UV[sel, :, 1] * h / height
        offset += w

    out_dir.mkdir(parents=True, exist_ok=True)
    if not cv2.imwrite(str(out_dir / "texture.png"), atlas):
        raise ValueError("Could not write the texture atlas.")
    tri = np.zeros(len(F), FACE_LAYOUT)
    tri["vertex_count"], tri["vertices"] = 3, F.astype("<i4")
    tri["uv_count"], tri["uv"] = 6, uv_out.astype("<f4")
    header = (b"ply\nformat binary_little_endian 1.0\ncomment TextureFile texture.png\n"
              + f"element vertex {len(V)}\n".encode()
              + b"property float x\nproperty float y\nproperty float z\n"
              + f"element face {len(F)}\n".encode()
              + b"property list uchar int vertex_indices\nproperty list uchar float texcoord\n"
              + b"end_header\n")
    with (out_dir / "mesh.ply").open("wb") as f:
        f.write(header)
        V.astype("<f4").tofile(f)
        tri.tofile(f)
