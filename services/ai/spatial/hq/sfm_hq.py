"""GPU COLMAP (pycolmap-cuda12 4.2.1) camera estimation for the HQ path.

Changes from reconstruct.sparse_scene (production):
  * full-resolution SIFT on the GPU (3840 px instead of 1600) with up to 16k features
    and a lower peak threshold, so faint wall texture still yields keypoints;
  * OPENCV camera model (k1,k2,p1,p2) instead of SIMPLE_RADIAL, refined in bundle
    adjustment; principal point stays fixed (unstable on short captures);
  * matching: exhaustive on the GPU up to 150 frames; beyond that, sequential with
    overlap 30 plus quadratic overlap (frame i is also matched to i+2, i+4, i+8, ...),
    which reaches across the whole walk and closes the loop at ~5x fewer pairs than
    exhaustive (production uses overlap 10 and no loop closure at all). Guided
    matching is opt-in (HQ_GUIDED=1): on 338 frames it made exhaustive matching ~40 min;
  * global mapping (GLOMAP) runs first; if it registers < 90% of frames, incremental
    mapping is tried too and the model with more registered frames wins
    (HQ_MAPPER=incremental reverses the order);
  * writes the undistorted workspace (full resolution, JPEG q=95) in COLMAP layout
    with a text model for OpenMVS 2.3 and a sparse/0 binary model for gsplat.

Usage (run with /workspace/venv-colmap/bin/python):
  python sfm_hq.py IMAGES_DIR WORK_DIR
"""

import json
import os
import shutil
import sys
import time
from pathlib import Path

import numpy as np
import pycolmap

MAX_SIDE = 3840


def camera_up(rec) -> list:
    ups = []
    for im in rec.images.values():
        cfw = im.cam_from_world() if callable(im.cam_from_world) else im.cam_from_world
        R = cfw.rotation.matrix()
        ups.append(-R[1])            # camera +Y points down in COLMAP
    up = np.mean(ups, 0)
    return (up / np.linalg.norm(up)).tolist()


def stats(rec, n_images: int) -> dict:
    errors = [p.error for p in rec.points3D.values()]
    tracks = [p.track.length() for p in rec.points3D.values()]
    return {"frames": n_images, "registered": rec.num_reg_images(),
            "registration_ratio": round(rec.num_reg_images() / n_images, 4),
            "points": len(errors), "mean_reprojection_px": round(float(np.mean(errors)), 4) if errors else None,
            "mean_track_length": round(float(np.mean(tracks)), 2) if tracks else None,
            "camera": rec.cameras[next(iter(rec.cameras))].summary() if rec.cameras else None}


def run(images: Path, work: Path) -> dict:
    t0 = time.time()
    work.mkdir(parents=True, exist_ok=True)
    db = work / "database.db"
    db.unlink(missing_ok=True)
    names = sorted(p.name for p in images.glob("*.jpg"))
    n = len(names)

    reader = pycolmap.ImageReaderOptions()
    reader.camera_model = "OPENCV"
    ext = pycolmap.FeatureExtractionOptions()
    ext.max_image_size = MAX_SIDE
    ext.use_gpu = True
    ext.num_threads = int(os.environ.get("HQ_THREADS", "-1"))
    ext.sift.max_num_features = 16384
    ext.sift.peak_threshold = 0.004          # default 0.0067: more keypoints on low texture
    pycolmap.extract_features(db, images, camera_mode=pycolmap.CameraMode.SINGLE,
                              reader_options=reader, extraction_options=ext, device=pycolmap.Device.cuda)
    t_ext = time.time()

    match = pycolmap.FeatureMatchingOptions()
    match.use_gpu = True
    match.num_threads = int(os.environ.get("HQ_THREADS", "-1"))
    match.guided_matching = os.environ.get("HQ_GUIDED", "0") == "1"   # guided = CPU-heavy per pair
    match.max_num_matches = 65536
    if n <= int(os.environ.get("HQ_EXHAUSTIVE_MAX", "150")):
        pycolmap.match_exhaustive(db, matching_options=match, device=pycolmap.Device.cuda)
        strategy = "exhaustive"
    else:
        pairing = pycolmap.SequentialPairingOptions()
        pairing.overlap = 30
        pairing.quadratic_overlap = True
        pycolmap.match_sequential(db, matching_options=match, pairing_options=pairing, device=pycolmap.Device.cuda)
        strategy = "sequential-30-quadratic"
    t_match = time.time()

    models_dir = work / "sparse_models"
    shutil.rmtree(models_dir, ignore_errors=True)
    models_dir.mkdir()
    def incremental():
        opts = pycolmap.IncrementalPipelineOptions()
        opts.ba_refine_focal_length = True
        opts.ba_refine_extra_params = True
        opts.ba_refine_principal_point = False
        opts.multiple_models = True
        opts.num_threads = int(os.environ.get("HQ_THREADS", "-1"))   # see run_hq.sh cpu_limit
        try:
            opts.ba_use_gpu = True
        except Exception:
            pass
        recs = pycolmap.incremental_mapping(db, images, models_dir, options=opts)
        return max(recs.values(), key=lambda r: r.num_reg_images()) if recs else None

    def global_():
        gdir = work / "sparse_global"
        shutil.rmtree(gdir, ignore_errors=True)
        gdir.mkdir()
        grecs = pycolmap.global_mapping(db, images, gdir)
        return max(grecs.values(), key=lambda r: r.num_reg_images()) if grecs else None

    # Global (GLOMAP) first: on the Dec 10 walk-through it registered 338/338 frames at
    # 0.63 px, while incremental mapping ran for an hour and split the walk into two models.
    order = [("global", global_), ("incremental", incremental)]
    if os.environ.get("HQ_MAPPER", "global") == "incremental":
        order.reverse()
    best, mapper = None, None
    for name, fn in order:
        try:
            rec = fn()
        except Exception as exc:
            print(f"{name} mapping failed:", exc, flush=True)
            continue
        if rec is not None and (best is None or rec.num_reg_images() > best.num_reg_images()):
            best, mapper = rec, name
        if best is not None and best.num_reg_images() >= 0.9 * n:
            break
    if best is None:
        raise SystemExit("No reconstruction")
    t_map = time.time()

    return finalize(best, images, work, n, mapper, strategy, t0, t_ext, t_match, t_map)


def finalize(best, images: Path, work: Path, n: int, mapper: str, strategy: str,
             t0=None, t_ext=None, t_match=None, t_map=None) -> dict:
    """Undistort and write the OpenMVS / gsplat workspaces for a chosen model."""
    t0 = t0 or time.time()
    t_map = t_map or time.time()
    model = work / "model"
    shutil.rmtree(model, ignore_errors=True)
    model.mkdir()
    best.write(model)
    dense = work / "dense"
    shutil.rmtree(dense, ignore_errors=True)
    pycolmap.undistort_images(dense, model, images, output_type="COLMAP", jpeg_quality=95)
    und = pycolmap.Reconstruction(dense / "sparse")
    und.write_text(dense / "sparse")                    # OpenMVS 2.3 reads the text model
    splat = work / "splat_data"
    shutil.rmtree(splat, ignore_errors=True)
    (splat / "sparse" / "0").mkdir(parents=True)
    und.write(splat / "sparse" / "0")                   # gsplat reads sparse/0 (binary)
    (splat / "images").symlink_to(dense / "images")

    report = {**stats(best, n), "mapper": mapper, "matching": strategy,
              "up": camera_up(best),
              "seconds": {"extract": round((t_ext or t0) - t0, 1), "match": round((t_match or t0) - (t_ext or t0), 1),
                          "map": round(t_map - (t_match or t_map), 1), "undistort": round(time.time() - t_map, 1)}}
    (work / "sfm.json").write_text(json.dumps(report, indent=2))
    return report


if __name__ == "__main__":
    if len(sys.argv) > 3 and sys.argv[3] == "--from-model":   # resume with an existing model
        rec = pycolmap.Reconstruction(sys.argv[4])
        n = len(list(Path(sys.argv[1]).glob("*.jpg")))
        r = finalize(rec, Path(sys.argv[1]), Path(sys.argv[2]), n, sys.argv[5] if len(sys.argv) > 5 else "given", "existing")
    else:
        r = run(Path(sys.argv[1]), Path(sys.argv[2]))
    print(json.dumps(r, indent=2))
    sys.exit(0 if r["registration_ratio"] >= 0.6 else 2)
