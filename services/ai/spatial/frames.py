"""
frames.py

Shared base for RentCheck NB CV features.
Pulls clean frames out of a phone video for:
  * listing mode: walkthrough video -> distinct, sharp frames for listing photos
  * pano mode:    spin-in-place video -> evenly spaced, sharp frames for stitching
  * reconstruction mode: walkthrough -> sharp, overlapping views for COLMAP

How it works:
  1. Split the video into short time windows (1 / fps seconds each).
  2. In each window, keep only the sharpest frame (Laplacian variance).
  3. Drop frames that are too blurry or too dark/bright compared to the rest.
  4. Listing mode only: drop near duplicates (perceptual hash), since a
     walkthrough has lots of frames of the same wall.
     Pano mode keeps neighbors, because stitching needs overlap.
  5. Save frames as JPGs plus a manifest.json with scores for each frame.

Usage:
  python frames.py video.mp4 out_dir --mode listing
  python frames.py spin.mp4 out_dir --mode pano --fps 3
"""

import argparse
import json
from pathlib import Path

import cv2
import numpy as np


# ---------- scoring ----------

def sharpness(gray: np.ndarray) -> float:
    """Higher = sharper. Variance of the Laplacian (edge strength)."""
    return float(cv2.Laplacian(gray, cv2.CV_64F).var())


def brightness(gray: np.ndarray) -> float:
    """Mean pixel value, 0 (black) to 255 (white)."""
    return float(gray.mean())


def dhash(gray: np.ndarray, size: int = 8) -> int:
    """Difference hash. Similar images give similar hashes."""
    small = cv2.resize(gray, (size + 1, size), interpolation=cv2.INTER_AREA)
    diff = small[:, 1:] > small[:, :-1]
    return int("".join("1" if b else "0" for b in diff.flatten()), 2)


def hamming(a: int, b: int) -> int:
    return bin(a ^ b).count("1")


# ---------- main steps ----------

def sample_sharpest(video_path: str, fps: float, max_side: int):
    """Return the sharpest frame from each 1/fps second window."""
    cap = cv2.VideoCapture(video_path)
    if not cap.isOpened():
        raise SystemExit(f"Could not open video: {video_path}")

    video_fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
    window = max(1, int(round(video_fps / fps)))  # frames per window

    picks, best, idx = [], None, 0
    while True:
        ok, frame = cap.read()
        if not ok:
            break

        h, w = frame.shape[:2]
        scale = max_side / max(h, w)
        if scale < 1:
            frame = cv2.resize(frame, (int(w * scale), int(h * scale)),
                               interpolation=cv2.INTER_AREA)

        gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
        s = sharpness(gray)
        if best is None or s > best["sharpness"]:
            best = {"frame": frame, "gray": gray, "index": idx,
                    "time": idx / video_fps, "sharpness": s}

        idx += 1
        if idx % window == 0:
            picks.append(best)
            best = None

    if best is not None:
        picks.append(best)
    cap.release()
    return picks, video_fps, idx


def sample_by_motion(video_path: str, max_side: int, target: float = 0.08,
                     min_overlap: float = 0.3, min_gap_sec: float = 0.25,
                     max_gap_sec: float = 1.5, flow_width: int = 480):
    """Pick a new frame once the camera has actually moved, not on a timer.

    Corners found in the last picked frame are tracked with optical flow
    (with a forward-backward check, so badly tracked points are dropped).
    A new frame is picked when, at least `min_gap_sec` after the last pick:
      * the tracked points' median shift reaches `target` (fraction of width), or
      * fewer than `min_overlap` of them are still tracked (view changed a lot), or
      * `max_gap_sec` has passed anyway. This covers a person walking in front
        of the camera (points sit on them and show no movement) and blank walls
        with nothing to track, so the video never gets long holes.
    The sharpest frame seen near the trigger point is kept. Standing still
    adds at most one frame per `max_gap_sec`.
    """
    cap = cv2.VideoCapture(video_path)
    if not cap.isOpened():
        raise SystemExit(f"Could not open video: {video_path}")
    video_fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
    min_gap, max_gap = int(min_gap_sec * video_fps), int(max_gap_sec * video_fps)
    lk = dict(winSize=(21, 21), maxLevel=3,
              criteria=(cv2.TERM_CRITERIA_EPS | cv2.TERM_CRITERIA_COUNT, 30, 0.01))

    def start_tracking(small):
        pts = cv2.goodFeaturesToTrack(small, maxCorners=400, qualityLevel=0.01,
                                      minDistance=8)
        if pts is None or len(pts) < 20:
            return None
        return {"ref": pts, "cur": pts.copy(), "n0": len(pts)}

    picks = []
    track, prev_small = None, None
    best_near = best_any = None      # sharpest frame near the trigger / since last pick
    last_pick, idx = 0, 0

    while True:
        ok, frame = cap.read()
        if not ok:
            break
        h, w = frame.shape[:2]
        scale = max_side / max(h, w)
        if scale < 1:
            frame = cv2.resize(frame, (int(w * scale), int(h * scale)),
                               interpolation=cv2.INTER_AREA)
        gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
        fs = flow_width / gray.shape[1]
        small = (cv2.resize(gray, (flow_width, int(gray.shape[0] * fs)),
                            interpolation=cv2.INTER_AREA) if fs < 1 else gray)
        cand = {"frame": frame, "gray": gray, "index": idx,
                "time": idx / video_fps, "sharpness": sharpness(gray)}

        if idx == 0:
            picks.append({**cand, "flow_frac": 0.0, "overlap": 1.0, "trigger": "start"})
            track = start_tracking(small)
            prev_small, idx = small, idx + 1
            continue

        shift, overlap = None, None
        if track is not None:
            nxt, st, _ = cv2.calcOpticalFlowPyrLK(prev_small, small, track["cur"], None, **lk)
            back, st2, _ = cv2.calcOpticalFlowPyrLK(small, prev_small, nxt, None, **lk)
            fb_err = np.linalg.norm((back - track["cur"]).reshape(-1, 2), axis=1)
            good = (st.ravel() == 1) & (st2.ravel() == 1) & (fb_err < 1.0)
            track["ref"], track["cur"] = track["ref"][good], nxt[good]
            overlap = len(track["cur"]) / track["n0"]
            if len(track["cur"]) >= 8:
                shift = float(np.median(np.linalg.norm(
                    (track["cur"] - track["ref"]).reshape(-1, 2), axis=1))) / small.shape[1]

        since = idx - last_pick
        info = {"flow_frac": None if shift is None else round(shift, 4),
                "overlap": None if overlap is None else round(overlap, 3)}
        if since >= min_gap:
            c = {**cand, **info}
            if best_any is None or c["sharpness"] > best_any["sharpness"]:
                best_any = c
            near = shift is not None and shift >= 0.6 * target
            if near and (best_near is None or c["sharpness"] > best_near["sharpness"]):
                best_near = c

        reason = None
        if since >= min_gap:
            if shift is not None and shift >= target:
                reason = "motion"
            elif overlap is not None and overlap < min_overlap:
                reason = "overlap"
            elif since >= max_gap:
                reason = "max_gap"

        if reason:
            chosen = best_near if (reason != "max_gap" and best_near) else best_any
            picks.append({**(chosen or {**cand, **info}), "trigger": reason})
            best_near = best_any = None
            last_pick = idx
            track = start_tracking(small)
        elif track is None or len(track["cur"]) < 8:
            track = start_tracking(small)   # texture came back into view
        prev_small, idx = small, idx + 1

    cap.release()
    return picks, video_fps, idx


def keep_bridges(kept, dropped, max_gap_sec: float):
    """Restore enough eligible blurry frames to span a gap where possible."""
    kept = sorted(kept, key=lambda f: f["time"])
    blurry = [f for f in dropped if f.get("dropped") == "blurry"]
    times = [0.0, *(f["time"] for f in kept)]
    restored = []
    gaps = zip(times, [*times[1:], max((f["time"] for f in dropped), default=times[-1])])
    for start, end in gaps:
        candidates = [f for f in blurry if start < f["time"] <= end]
        while end - start > max_gap_sec:
            eligible = [f for f in candidates if start < f["time"] <= start + max_gap_sec + 1e-9]
            if not eligible:
                break
            bridge = max(eligible, key=lambda f: (f["time"], f["sharpness"]))
            bridge["bridge"] = True
            restored.append(bridge)
            start = bridge["time"]

    for frame in restored:
        frame.pop("dropped", None)
    restored_ids = {id(f) for f in restored}
    return sorted(kept + restored, key=lambda f: f["time"]), [f for f in dropped if id(f) not in restored_ids]


def filter_quality(frames, blur_ratio: float, dark: float, bright: float):
    """Drop frames much blurrier than the video's median, or badly exposed."""
    if not frames:
        return [], []
    median_sharp = float(np.median([f["sharpness"] for f in frames]))
    keep, dropped = [], []
    for f in frames:
        f["brightness"] = brightness(f["gray"])
        if f["brightness"] < dark:
            f["dropped"] = "too dark"
        elif f["brightness"] > bright:
            f["dropped"] = "too bright"
        elif f["sharpness"] < blur_ratio * median_sharp:
            f["dropped"] = "blurry"
        else:
            keep.append(f)
            continue
        dropped.append(f)
    return keep, dropped


def remove_duplicates(frames, max_dist: int):
    """Keep a frame only if it looks different from every frame already kept."""
    keep, dropped, hashes = [], [], []
    for f in frames:
        h = dhash(f["gray"])
        if any(hamming(h, k) <= max_dist for k in hashes):
            f["dropped"] = "duplicate"
            dropped.append(f)
        else:
            hashes.append(h)
            keep.append(f)
    return keep, dropped


def save(frames, dropped, out_dir: Path, meta: dict):
    out_dir.mkdir(parents=True, exist_ok=True)
    records = []
    for n, f in enumerate(frames):
        name = f"frame_{n:04d}.jpg"
        if not cv2.imwrite(str(out_dir / name), f["frame"],
                           [cv2.IMWRITE_JPEG_QUALITY, 92]):
            raise OSError(f"Could not write {name}")
        records.append({
            "file": name,
            "source_frame": f["index"],
            "time_sec": round(f["time"], 2),
            "sharpness": round(f["sharpness"], 1),
            "brightness": round(f["brightness"], 1),
            **({"flow_frac": f["flow_frac"], "overlap": f["overlap"],
                "trigger": f.get("trigger")} if "flow_frac" in f else {}),
            **({"bridge": True} if f.get("bridge") else {}),
        })

    manifest = {
        **meta,
        "kept": len(records),
        "dropped": len(dropped),
        "dropped_reasons": {
            r: sum(1 for d in dropped if d["dropped"] == r)
            for r in sorted({d["dropped"] for d in dropped})
        },
        "frames": records,
        "dropped_frames": [
            {"source_frame": d["index"], "time_sec": round(d["time"], 2),
             "reason": d["dropped"], "sharpness": round(d["sharpness"], 1)}
            for d in sorted(dropped, key=lambda d: d["index"])
        ],
    }
    (out_dir / "manifest.json").write_text(json.dumps(manifest, indent=2))
    return manifest


def run(video: str, out: str, mode: str, fps: float | None = None,
        max_side: int = 1600, blur_ratio: float = 0.4,
        dark: float = 35, bright: float = 225, dup_dist: int = 10,
        select: str = "time", motion_target: float = 0.08,
        min_overlap: float = 0.3, min_gap_sec: float = 0.25,
        max_gap_sec: float = 1.5) -> dict:
    """Run the whole pipeline. Importable from other modules.

    select="time" keeps the sharpest frame in each 1/fps window (default).
    select="motion" picks frames by camera movement (see sample_by_motion);
    meant for reconstruction mode, where overlap matters more than timing.
    """
    if fps is None:
        fps = 2.0 if mode == "listing" else 3.0

    if select == "motion":
        sampled, video_fps, total = sample_by_motion(video, max_side, motion_target,
                                                     min_overlap, min_gap_sec, max_gap_sec)
    else:
        sampled, video_fps, total = sample_sharpest(video, fps, max_side)
    kept, dropped = filter_quality(sampled, blur_ratio, dark, bright)
    if select == "motion":
        kept, dropped = keep_bridges(kept, dropped, max_gap_sec)
    if mode == "listing":
        kept, dups = remove_duplicates(kept, dup_dist)
        dropped += dups

    coverage_times = [0.0, *(f["time"] for f in kept), max(0, total - 1) / video_fps]
    longest_gap = max(b - a for a, b in zip(coverage_times, coverage_times[1:]))
    meta = {"video": str(video), "mode": mode, "select": select,
            "sample_fps": fps if select == "time" else None,
            **({"motion_target": motion_target, "min_overlap": min_overlap,
                "min_gap_sec": min_gap_sec, "max_gap_sec": max_gap_sec,
                "triggers": {t: sum(f.get("trigger") == t for f in sampled)
                             for t in ["start", "motion", "overlap", "max_gap"]},
                "bridges": sum(bool(f.get("bridge")) for f in kept),
                "longest_gap_sec": round(longest_gap, 3)}
               if select == "motion" else {}),
            "video_fps": round(video_fps, 2), "video_frames": total,
            "sampled": len(sampled)}
    return save(kept, dropped, Path(out), meta)


def main():
    p = argparse.ArgumentParser(description="Extract clean frames from a video.")
    p.add_argument("video", help="input video file")
    p.add_argument("out", help="output folder")
    p.add_argument("--mode", choices=["listing", "pano", "reconstruction"], default="listing")
    p.add_argument("--fps", type=float, default=None,
                   help="frames to keep per second (default: listing 2, pano/reconstruction 3)")
    p.add_argument("--max-side", type=int, default=1600,
                   help="resize so the longest side is at most this many pixels")
    p.add_argument("--blur-ratio", type=float, default=0.4,
                   help="drop frames below this fraction of median sharpness")
    p.add_argument("--dark", type=float, default=35, help="min mean brightness")
    p.add_argument("--bright", type=float, default=225, help="max mean brightness")
    p.add_argument("--dup-dist", type=int, default=10,
                   help="listing mode: hash distance at or below this = duplicate")
    p.add_argument("--select", choices=["time", "motion"], default="time",
                   help="time: sharpest frame per 1/fps window. motion: new frame "
                        "when the camera has moved enough (for reconstruction)")
    p.add_argument("--motion-target", type=float, default=0.08,
                   help="motion: pick when tracked points shift this fraction of width")
    p.add_argument("--min-overlap", type=float, default=0.3,
                   help="motion: also pick when fewer than this share of points survive")
    p.add_argument("--min-gap", type=float, default=0.25,
                   help="motion: never pick frames closer than this many seconds")
    p.add_argument("--max-gap", type=float, default=1.5,
                   help="motion: always pick at least one frame per this many seconds")
    a = p.parse_args()

    m = run(a.video, a.out, a.mode, a.fps, a.max_side,
            a.blur_ratio, a.dark, a.bright, a.dup_dist,
            a.select, a.motion_target, a.min_overlap, a.min_gap, a.max_gap)
    print(f"{m['video_frames']} video frames -> {m['sampled']} sampled -> "
          f"{m['kept']} kept. Dropped: {m['dropped_reasons'] or 'none'}")
    print(f"Saved to {a.out}/ (see manifest.json)")


if __name__ == "__main__":
    main()
