"""Wall-complete room geometry: Depth Anything V2 (metric indoor) + TSDF fusion.

Multi-view stereo (COLMAP PatchMatch or OpenMVS) cannot measure depth on plain
walls, so those surfaces come out missing. A monocular depth network predicts depth
everywhere, including blank walls. For each undistorted frame this script:
  1. predicts depth with depth-anything/Depth-Anything-V2-Metric-Indoor-Large-hf,
  2. rescales it into COLMAP units with the median ratio against the sparse
     3D points that frame actually observes (robust to outliers),
  3. rejects frames whose depth disagrees with those points (relative error),
  4. integrates depth + colour into a TSDF volume (Open3D) and extracts a mesh.
The mesh is then textured from the real photos by OpenMVS TextureMesh.

Usage (run with /workspace/venv-depth/bin/python):
  python depth_tsdf.py DENSE_DIR OUT_MESH.ply [--voxels 768]
DENSE_DIR is pycolmap's undistorted workspace (images/ + sparse/).
"""

import argparse
import json
import sys
from pathlib import Path

import numpy as np


def scale_from_sparse(da_depth: np.ndarray, uv: np.ndarray, z: np.ndarray):
    """Median ratio sparse-depth / predicted-depth and the agreement after scaling."""
    h, w = da_depth.shape
    x = np.clip(uv[:, 0].astype(int), 0, w - 1)
    y = np.clip(uv[:, 1].astype(int), 0, h - 1)
    pred = da_depth[y, x]
    ok = (pred > 1e-3) & (z > 0)
    if ok.sum() < 30:
        return None, None
    ratio = z[ok] / pred[ok]
    s = float(np.median(ratio))
    rel = np.abs(s * pred[ok] - z[ok]) / z[ok]
    return s, float(np.median(rel))


def main():
    import open3d as o3d
    import pycolmap  # CPU pycolmap is fine for reading
    import torch
    from PIL import Image
    from transformers import AutoImageProcessor, AutoModelForDepthEstimation

    ap = argparse.ArgumentParser()
    ap.add_argument("dense", type=Path)
    ap.add_argument("out", type=Path)
    ap.add_argument("--voxels", type=int, default=1024, help="voxels along the room's longest side")
    ap.add_argument("--blocks", type=int, default=400000, help="hash-map capacity of the voxel grid")
    ap.add_argument("--min-weight", type=float, default=2.0, help="views a surface needs to be kept")
    ap.add_argument("--device", default="CPU:0")
    ap.add_argument("--stride", type=int, default=2, help="integrate depth at 1/stride resolution")
    ap.add_argument("--max-rel-error", type=float, default=0.25)
    a = ap.parse_args()

    rec = pycolmap.Reconstruction(a.dense / "sparse")
    name = "depth-anything/Depth-Anything-V2-Metric-Indoor-Large-hf"
    proc = AutoImageProcessor.from_pretrained(name)
    model = AutoModelForDepthEstimation.from_pretrained(name).to("cuda").eval().half()

    pts = np.array([p.xyz for p in rec.points3D.values()])
    lo, hi = np.percentile(pts, 2, 0), np.percentile(pts, 98, 0)
    extent = float(np.max(hi - lo))
    voxel = extent / a.voxels
    # Tensor VoxelBlockGrid on the GPU. The legacy ScalableTSDFVolume in
    # Open3D 0.20 (pip wheel, numpy 2) silently extracts an empty mesh.
    import open3d.core as o3c
    # CPU by default: the CUDA hash map dies with "unspecified launch failure"
    # once torch has also initialised CUDA in this process.
    dev = o3c.Device(a.device)
    vbg = o3d.t.geometry.VoxelBlockGrid(
        attr_names=("tsdf", "weight", "color"),
        attr_dtypes=(o3c.float32, o3c.float32, o3c.float32),
        attr_channels=((1), (1), (3)), voxel_size=voxel, block_resolution=8,
        block_count=a.blocks, device=dev)

    used, report = 0, []
    for iid in sorted(rec.images):
        im = rec.images[iid]
        cam = rec.cameras[im.camera_id]
        img = Image.open(a.dense / "images" / im.name).convert("RGB")
        W, H = img.size
        with torch.no_grad():
            inputs = proc(images=img, return_tensors="pt").to("cuda")
            pred = model(pixel_values=inputs["pixel_values"].half()).predicted_depth
            depth = torch.nn.functional.interpolate(pred[None].float(), size=(H, W), mode="bicubic",
                                                    align_corners=False)[0, 0].cpu().numpy()
        cfw = im.cam_from_world() if callable(im.cam_from_world) else im.cam_from_world
        M = np.eye(4)
        M[:3, :4] = cfw.matrix()
        obs = [(p2.xy, rec.points3D[p2.point3D_id].xyz) for p2 in im.points2D if p2.has_point3D()]
        if len(obs) < 30:
            continue
        uv = np.array([o[0] for o in obs])
        Xc = np.c_[np.array([o[1] for o in obs]), np.ones(len(obs))] @ M.T
        s, rel = scale_from_sparse(depth, uv, Xc[:, 2])
        report.append({"image": im.name, "scale": s, "rel_error": rel})
        if s is None or rel > a.max_rel_error:
            continue
        d = (depth * s).astype(np.float32)
        far = float(np.percentile(Xc[:, 2], 98)) * 1.5
        fx, fy, cx, cy = cam.params[:4]
        col = np.asarray(img, np.float32) / 255.0
        if a.stride > 1:
            import cv2
            w2, h2 = W // a.stride, H // a.stride
            d = cv2.resize(d, (w2, h2), interpolation=cv2.INTER_NEAREST)
            col = cv2.resize(col, (w2, h2), interpolation=cv2.INTER_AREA)
            sx, sy = w2 / W, h2 / H
            fx, cx, fy, cy = fx * sx, (cx + 0.5) * sx - 0.5, fy * sy, (cy + 0.5) * sy - 0.5
        K = o3c.Tensor([[fx, 0, cx], [0, fy, cy], [0, 0, 1]], o3c.float64)
        E = o3c.Tensor(M)
        dimg = o3d.t.geometry.Image(o3c.Tensor(np.ascontiguousarray(d))).to(dev)
        cimg = o3d.t.geometry.Image(o3c.Tensor(np.ascontiguousarray(col))).to(dev)
        blocks = vbg.compute_unique_block_coordinates(dimg, K, E, 1.0, far, 4.0)
        vbg.integrate(blocks, dimg, cimg, K, E, 1.0, far, 4.0)
        used += 1

    mesh = vbg.extract_triangle_mesh(weight_threshold=a.min_weight).to_legacy()
    tri_clusters, counts, _ = mesh.cluster_connected_triangles()
    counts = np.asarray(counts)
    keep_min = max(500, int(0.01 * counts.max())) if len(counts) else 0
    mesh.remove_triangles_by_mask(np.asarray(counts)[np.asarray(tri_clusters)] < keep_min)
    mesh.remove_unreferenced_vertices()
    mesh = mesh.filter_smooth_taubin(number_of_iterations=5)
    mesh.compute_vertex_normals()
    o3d.io.write_triangle_mesh(str(a.out), mesh, write_ascii=False, write_vertex_colors=False)
    summary = {"frames_used": used, "frames_total": len(rec.images), "voxel": voxel,
               "vertices": len(mesh.vertices), "triangles": len(mesh.triangles),
               "median_rel_error": float(np.median([r["rel_error"] for r in report if r["rel_error"] is not None]))}
    (a.out.parent / "depth_tsdf.json").write_text(json.dumps({"summary": summary, "frames": report}, indent=1))
    print(json.dumps(summary))
    sys.exit(0 if used >= 10 else 2)


if __name__ == "__main__":
    main()
