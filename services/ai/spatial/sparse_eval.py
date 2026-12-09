"""
sparse_eval.py

Measures how well a set of frames reconstructs, without a GPU or Docker.
Runs COLMAP's sparse step (features, sequential matching, mapping) on the CPU
through pycolmap, the same stages reconstruct.py runs before the GPU-only
dense step, and reports the numbers reconstruct.py gates on:

  * registration ratio  registered frames / frames   (reconstruct.py needs >= 0.6)
  * triangulated points                              (needs >= 500)
  * mean reprojection error in pixels                (needs <= 2.0)

If frames fail here, they will fail on the GPU worker too, so this is a cheap
way to compare frame selection settings before spending GPU time.

The numbers come from pycolmap's defaults and can differ a little from the
COLMAP 4.0.1 CLI inside the worker image. Use them to compare settings on the
same clip, not as an exact preview of the worker's result.

Usage:
  pip install pycolmap

  # score an existing frames folder (made by frames.py)
  python services/ai/spatial/sparse_eval.py frames out_recon

  # compare timer vs motion selection on one video
  python services/ai/spatial/sparse_eval.py compare walk.mp4 out_sparse
"""

import argparse
import json
import sys
import time
from pathlib import Path

if __package__:
    from . import frames
else:
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    import frames  # noqa: E402

# Same gates as reconstruct.py
MIN_KEYFRAMES = 30
MIN_REGISTERED_RATIO = 0.6
MIN_POINTS = 500
MAX_REPROJECTION_ERROR = 2.0


def sparse_metrics(image_dir: str, work_dir: str, max_image_size: int = 1600) -> dict:
    """Run COLMAP sparse reconstruction on image_dir and return metrics."""
    image_dir, work = Path(image_dir), Path(work_dir)
    if work.exists() or work.is_symlink():
        raise SystemExit(f"Output already exists: {work}. Choose a new --work directory.")
    names = sorted(p.name for p in image_dir.glob("*.jpg"))
    if not names:
        raise SystemExit(f"No .jpg frames in {image_dir}")

    import pycolmap
    work.mkdir(parents=True)

    db = work / "database.db"
    started = time.monotonic()

    extraction = pycolmap.FeatureExtractionOptions()
    extraction.max_image_size = max_image_size
    pycolmap.extract_features(db, image_dir, image_names=names,
                              camera_mode=pycolmap.CameraMode.SINGLE,
                              extraction_options=extraction, device=pycolmap.Device.cpu)
    pycolmap.match_sequential(db, device=pycolmap.Device.cpu)
    models = pycolmap.incremental_mapping(db, image_dir, work / "sparse")

    best = max(models.values(), key=lambda r: r.num_reg_images(), default=None)
    reg = best.num_reg_images() if best else 0
    points = best.num_points3D() if best else 0
    error = best.compute_mean_reprojection_error() if best and points else float("inf")
    ratio = reg / len(names)

    checks = {
        "enough_frames": len(names) >= MIN_KEYFRAMES,
        "registration_ratio": ratio >= MIN_REGISTERED_RATIO,
        "points": points >= MIN_POINTS,
        "reprojection_error": error <= MAX_REPROJECTION_ERROR,
    }
    return {
        "frames": len(names),
        "models": len(models),
        "registeredFrames": reg,
        "registrationRatio": round(ratio, 4),
        "triangulatedPoints": points,
        "meanReprojectionErrorPx": round(error, 4) if error != float("inf") else None,
        "seconds": round(time.monotonic() - started, 1),
        "checks": checks,
        "passes": all(checks.values()),
    }


def gap_stats(manifest: dict) -> dict:
    t = [f["time_sec"] for f in manifest["frames"]]
    gaps = [b - a for a, b in zip(t, t[1:])]
    return {"largestGapSec": round(max(gaps), 2) if gaps else None,
            "gapsOver2s": sum(g > 2 for g in gaps),
            "framesPerSec": round(len(t) / max(manifest["video_frames"] / manifest["video_fps"], 1e-9), 2)}


def compare(video: str, out: str, max_side: int = 1600, fps: float = 3.0,
            motion_target: float = 0.08, min_overlap: float = 0.3,
            min_gap: float = 0.25, max_gap: float = 1.5) -> dict:
    """Extract frames from one video with timer and motion selection, score both."""
    out = Path(out)
    if out.exists() or out.is_symlink():
        raise SystemExit(f"Output already exists: {out}. Choose a new output directory.")
    out.mkdir(parents=True)
    results = {"video": str(video), "runs": {}}
    for select in ["time", "motion"]:
        fdir = out / select / "frames"
        print(f"\n[{select}] extracting frames")
        m = frames.run(str(video), str(fdir), "reconstruction", fps=fps, max_side=max_side,
                       select=select, motion_target=motion_target, min_overlap=min_overlap,
                       min_gap_sec=min_gap, max_gap_sec=max_gap)
        print(f"[{select}] {m['kept']} frames, running COLMAP sparse on CPU")
        metrics = sparse_metrics(str(fdir), str(out / select / "colmap"), max_side)
        results["runs"][select] = {"kept": m["kept"], "dropped": m["dropped_reasons"],
                                   **gap_stats(m), "triggers": m.get("triggers"),
                                   "bridges": m.get("bridges"), **metrics}
    (out / "compare.json").write_text(json.dumps(results, indent=2))
    return results


def print_table(results: dict):
    runs = results["runs"]
    rows = [("frames", "frames"), ("frames per second", "framesPerSec"),
            ("largest gap s", "largestGapSec"), ("gaps over 2 s", "gapsOver2s"),
            ("registered", "registeredFrames"),
            ("registration ratio", "registrationRatio"),
            ("points", "triangulatedPoints"),
            ("reprojection error px", "meanReprojectionErrorPx"),
            ("models (1 is best)", "models"), ("CPU seconds", "seconds"),
            ("passes worker gates", "passes")]
    names = list(runs)
    print("\n" + "".ljust(24) + "".join(n.rjust(12) for n in names))
    for label, key in rows:
        print(label.ljust(24) + "".join(str(runs[n][key]).rjust(12) for n in names))
    m = runs.get("motion", {})
    if m.get("triggers"):
        print(f"\nmotion picks by trigger: {m['triggers']}, blurry bridges kept: {m['bridges']}")


def main():
    p = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    sub = p.add_subparsers(dest="cmd", required=True)

    f = sub.add_parser("frames", help="score an existing frames folder")
    f.add_argument("frames_dir")
    f.add_argument("--work", default=None, help="scratch folder (default: <frames_dir>_colmap)")

    c = sub.add_parser("compare", help="timer vs motion selection on one video")
    c.add_argument("video")
    c.add_argument("out")
    c.add_argument("--max-side", type=int, default=1600)
    c.add_argument("--fps", type=float, default=3.0, help="timer mode rate")
    c.add_argument("--motion-target", type=float, default=0.08)
    c.add_argument("--min-overlap", type=float, default=0.3)
    c.add_argument("--min-gap", type=float, default=0.25)
    c.add_argument("--max-gap", type=float, default=1.5)
    a = p.parse_args()

    if a.cmd == "frames":
        work = a.work or f"{a.frames_dir.rstrip('/')}_colmap"
        r = sparse_metrics(a.frames_dir, work)
        print(json.dumps(r, indent=2))
    else:
        r = compare(a.video, a.out, a.max_side, a.fps, a.motion_target, a.min_overlap,
                    a.min_gap, a.max_gap)
        print_table(r)
        print(f"\nSaved {a.out}/compare.json")


if __name__ == "__main__":
    main()
