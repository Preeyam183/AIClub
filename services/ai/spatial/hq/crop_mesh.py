"""Crop an OpenMVS mesh to the space around the camera path, before texturing.

OpenMVS treats a walk-through video as an unbounded scene and meshes noise
far outside the walls. On the Dec 10 hallway capture about 82% of the refined
mesh was that shell, so TextureMesh's face budget went mostly to junk. This
keeps only faces whose corners all lie within RADIUS (model units) of some
camera centre and writes a float32 PLY that TextureMesh accepts (Open3D's
own writer uses doubles, which TextureMesh rejects).

Usage:
  python crop_mesh.py scene_refined.ply DENSE/sparse refined_crop_f.ply RADIUS
RADIUS is in model units, or a multiple of the median camera-to-point
distance when written like "3.5x" (scale free, so it works before the model
has metric scale).
Then texture with the dense scene, and a near-1 decimate so OpenMVS cleans
the cut edges first (without it TextureMesh aborts with std::out_of_range):
  TextureMesh scene_dense.mvs -m refined_crop_f.ply --decimate 0.999 ...
"""
import sys

import numpy as np


def write_ply_f32(path, V, F):
    V = np.asarray(V, "<f4")
    F = np.asarray(F, "<i4")
    header = ("ply\nformat binary_little_endian 1.0\n"
              f"element vertex {len(V)}\nproperty float x\nproperty float y\nproperty float z\n"
              f"element face {len(F)}\nproperty list uchar int vertex_indices\nend_header\n").encode()
    faces = np.zeros(len(F), dtype=[("n", "u1"), ("i", "<i4", 3)])
    faces["n"] = 3
    faces["i"] = F
    with open(path, "wb") as f:
        f.write(header + V.tobytes() + faces.tobytes())


def median_view_depth(rec, sample=40):
    """Median distance from a camera to the 3D points it observes."""
    ims = list(rec.images.values())
    d = []
    for im in ims[:: max(1, len(ims) // sample)]:
        cfw = im.cam_from_world() if callable(im.cam_from_world) else im.cam_from_world
        c = cfw.inverse().translation
        pts = [rec.points3D[p.point3D_id].xyz for p in im.points2D if p.has_point3D()]
        if pts:
            d.append(np.median(np.linalg.norm(np.array(pts) - c, axis=1)))
    return float(np.median(d))


def main():
    import open3d as o3d
    import pycolmap
    src, model, dst, rarg = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4]
    rec = pycolmap.Reconstruction(model)
    if rarg.endswith("x"):
        depth = median_view_depth(rec)
        radius = float(rarg[:-1]) * depth
        print("median view depth", round(depth, 4), "units -> radius", round(radius, 4))
    else:
        radius = float(rarg)
    C = np.array([(i.cam_from_world() if callable(i.cam_from_world) else i.cam_from_world).inverse().translation
                  for i in rec.images.values()])
    m = o3d.io.read_triangle_mesh(src)
    V, F = np.asarray(m.vertices), np.asarray(m.triangles)
    kd = o3d.geometry.KDTreeFlann(o3d.geometry.PointCloud(o3d.utility.Vector3dVector(C)))
    d = np.array([np.sqrt(kd.search_knn_vector_3d(v, 1)[2][0]) for v in V])
    for r in (0.5, 1, 2, 3, 5):
        print("within", r, "units", round(float((d < r).mean()), 3))
    keep = (d[F] < radius).all(1)
    used = np.unique(F[keep])
    remap = -np.ones(len(V), int)
    remap[used] = np.arange(len(used))
    write_ply_f32(dst, V[used], remap[F[keep]])
    print("kept faces", int(keep.sum()), "of", len(F))


if __name__ == "__main__":
    main()
