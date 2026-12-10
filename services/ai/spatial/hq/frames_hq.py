"""Full-resolution keyframes for the high-quality (HQ) reconstruction path.

Differences from the production path (reconstruct.py + frames.py), which caps
everything at 1600 px and re-encodes the upload first:
  * decodes the original file once, at native resolution (4K stays 4K);
  * tone-maps iPhone HDR (HLG / Dolby Vision) to SDR so colours are not washed out;
  * keeps the sharpest frame in each short window, then drops blurry outliers;
  * writes high-quality JPEGs (q=95) instead of re-compressed video frames.

Usage: python frames_hq.py VIDEO OUT_DIR [--fps 6]
"""

import argparse
import json
import subprocess
import sys
from pathlib import Path

import cv2
import numpy as np

HDR_TRANSFERS = {"arib-std-b67", "smpte2084"}


def probe(video: Path) -> dict:
    out = subprocess.run(
        ["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
         "stream=width,height,color_transfer,r_frame_rate:stream_side_data=rotation:format=duration",
         "-of", "json", str(video)], capture_output=True, check=True, text=True).stdout
    info = json.loads(out)
    stream = info["streams"][0]
    num, den = stream.get("r_frame_rate", "30/1").split("/")
    return {
        "width": int(stream["width"]), "height": int(stream["height"]),
        "transfer": stream.get("color_transfer", "unknown"),
        "fps": float(num) / float(den or 1),
        "duration": float(info["format"]["duration"]),
    }


def sdr_filter(transfer: str) -> str:
    """ffmpeg filter that converts HDR to BT.709 SDR; empty for SDR input."""
    if transfer not in HDR_TRANSFERS:
        return ""
    return ("zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,"
            "tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,format=yuv420p,")


def sharpness(gray: np.ndarray) -> float:
    return float(cv2.Laplacian(gray, cv2.CV_64F).var())


def select(scores: list[float], per_window: int, blur_ratio: float = 0.5) -> list[int]:
    """Sharpest index per window of `per_window` frames, then drop frames far blurrier
    than the median (motion blur ruins matching and texturing)."""
    picks = []
    for start in range(0, len(scores), per_window):
        window = scores[start:start + per_window]
        if window:
            picks.append(start + int(np.argmax(window)))
    if not picks:
        return []
    median = float(np.median([scores[i] for i in picks]))
    return [i for i in picks if scores[i] >= blur_ratio * median]


def extract(video: Path, out: Path, fps: float = 6.0, decode_fps: float = 30.0) -> dict:
    info = probe(video)
    out.mkdir(parents=True, exist_ok=True)
    raw = out.parent / (out.name + "_raw")
    raw.mkdir(parents=True, exist_ok=True)
    decode_fps = min(decode_fps, info["fps"])
    vf = f"{sdr_filter(info['transfer'])}fps={decode_fps}"
    cmd = ["ffmpeg", "-nostdin", "-v", "error", "-i", str(video), "-vf", vf,
           "-q:v", "1", "-qmin", "1", str(raw / "f_%05d.jpg")]
    result = subprocess.run(cmd, capture_output=True, text=True)
    if result.returncode and info["transfer"] in HDR_TRANSFERS:
        # Fallback when ffmpeg lacks zimg: colorspace filter (less exact tone mapping).
        vf = f"colorspace=all=bt709:iall=bt2020:fast=1,fps={decode_fps}"
        result = subprocess.run(cmd[:6] + [vf] + cmd[7:], capture_output=True, text=True)
    if result.returncode:
        raise SystemExit(f"ffmpeg failed: {result.stderr[-2000:]}")
    files = sorted(raw.glob("f_*.jpg"))
    scores = []
    for f in files:
        img = cv2.imread(str(f), cv2.IMREAD_GRAYSCALE)
        small = cv2.resize(img, None, fx=0.5, fy=0.5, interpolation=cv2.INTER_AREA)
        scores.append(sharpness(small))
    per_window = max(1, round(decode_fps / fps))
    keep = select(scores, per_window)
    for n, i in enumerate(keep):
        img = cv2.imread(str(files[i]))
        cv2.imwrite(str(out / f"frame_{n:04d}.jpg"), img, [cv2.IMWRITE_JPEG_QUALITY, 95])
    for f in files:
        f.unlink()
    raw.rmdir()
    manifest = {**info, "decoded": len(files), "kept": len(keep), "target_fps": fps,
                "hdr_tonemapped": info["transfer"] in HDR_TRANSFERS}
    (out.parent / "frames.json").write_text(json.dumps(manifest, indent=2))
    return manifest


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("video", type=Path)
    p.add_argument("out", type=Path)
    p.add_argument("--fps", type=float, default=6.0)
    a = p.parse_args()
    m = extract(a.video, a.out, a.fps)
    print(json.dumps(m))
    sys.exit(0 if m["kept"] >= 30 else 2)
