"""Smooth fly-through video from a trained gsplat checkpoint.

gsplat's example trainer renders its "interp" path through every training camera
with one in-between frame, which jitters with hand-held footage and lasts about a
second. This script:
  * orders the training cameras by frame name (= capture time),
  * low-pass filters their positions and viewing directions (hand shake removed),
  * resamples the path to a constant speed, and
  * renders it at 1080p / 30 fps with the same rasterizer gsplat trained with.

Usage: python render_path.py CKPT DATA_DIR OUT.mp4 [--seconds 20] [--max-side 1920] [--sigma 0.015]
DATA_DIR is the COLMAP folder used for training (images/ + sparse/0/).
"""

import argparse
import math
import sys
from pathlib import Path

import numpy as np


def gaussian_smooth(x: np.ndarray, sigma: float) -> np.ndarray:
    if sigma <= 0:
        return x.copy()
    r = int(3 * sigma)
    k = np.exp(-0.5 * (np.arange(-r, r + 1) / sigma) ** 2)
    k /= k.sum()
    padded = np.concatenate([np.repeat(x[:1], r, 0), x, np.repeat(x[-1:], r, 0)])
    return np.stack([np.convolve(padded[:, j], k, mode="valid") for j in range(x.shape[1])], 1)


def look_at(eye, forward, up_hint):
    f = forward / np.linalg.norm(forward)
    right = np.cross(f, up_hint)
    right /= np.linalg.norm(right)
    down = np.cross(f, right)
    c2w = np.eye(4)
    c2w[:3, 0], c2w[:3, 1], c2w[:3, 2], c2w[:3, 3] = right, down, f, eye   # OpenCV camera axes
    return c2w


def smooth_path(c2ws: np.ndarray, frames: int, sigma_frac: float = 0.015,
                rot_sigma_frac: float = 0.04) -> np.ndarray:
    """c2ws: (N,4,4) OpenCV-convention camera-to-world, in capture order.

    Positions are smoothed only lightly so the virtual camera stays on the
    path the phone actually travelled (heavy smoothing cuts corners and puts
    the camera inside walls in narrow rooms and corridors); view direction is
    smoothed more to remove hand shake."""
    pos = c2ws[:, :3, 3]
    fwd = c2ws[:, :3, 2]
    down = c2ws[:, :3, 1]
    pos_s = gaussian_smooth(pos, max(1.0, sigma_frac * len(c2ws)))
    fwd_s = gaussian_smooth(fwd, max(1.0, rot_sigma_frac * len(c2ws)))
    up_hint = -down.mean(0)
    up_hint /= np.linalg.norm(up_hint)
    seg = np.linalg.norm(np.diff(pos_s, axis=0), axis=1)
    s = np.concatenate([[0], np.cumsum(seg)])
    if s[-1] <= 0:
        s = np.linspace(0, 1, len(pos_s))
    t = np.linspace(0, s[-1], frames)
    out = []
    for ti in t:
        p = np.array([np.interp(ti, s, pos_s[:, j]) for j in range(3)])
        f = np.array([np.interp(ti, s, fwd_s[:, j]) for j in range(3)])
        out.append(look_at(p, f, up_hint))
    return np.stack(out)


def select_good(depth_med: np.ndarray, detail: np.ndarray, pad: int = 8,
                min_len: int = 15, rel: float = 0.3, near_frac=None, alpha=None) -> list:
    """Return contiguous [start, end) segments of path frames worth keeping.

    A frame is bad when the camera is jammed against a surface (median depth
    far below the typical one) or the view is a featureless smear (image
    detail far below typical), which is what a splat shows where the capture
    never looked. Bad frames are padded so cuts land on clean views."""
    n = len(depth_med)
    bad = (depth_med < rel * np.median(depth_med)) | (detail < rel * np.median(detail))
    if near_frac is not None:   # streaky floaters right in front of the lens
        bad |= np.asarray(near_frac) > 0.12
    if alpha is not None:       # looking at space the capture never covered
        bad |= np.asarray(alpha) < 0.9
    padded = bad.copy()
    for i in np.where(bad)[0]:
        padded[max(0, i - pad):i + pad + 1] = True
    segs, i = [], 0
    while i < n:
        if padded[i]:
            i += 1
            continue
        j = i
        while j < n and not padded[j]:
            j += 1
        if j - i >= min_len:
            segs.append((i, j))
        i = j
    return segs


def main():
    import imageio.v2 as imageio
    import torch
    from gsplat.rendering import rasterization
    sys.path.insert(0, "/workspace/gsplat/examples")
    from datasets.colmap import Parser

    ap = argparse.ArgumentParser()
    ap.add_argument("ckpt")
    ap.add_argument("data_dir")
    ap.add_argument("out")
    ap.add_argument("--seconds", type=float, default=20)
    ap.add_argument("--fps", type=int, default=30)
    ap.add_argument("--max-side", type=int, default=1920)
    ap.add_argument("--sigma", type=float, default=0.015)
    ap.add_argument("--rot-sigma", type=float, default=0.04)
    ap.add_argument("--crf", type=int, default=18)
    ap.add_argument("--no-filter", action="store_true")
    ap.add_argument("--fade", type=int, default=10)
    a = ap.parse_args()

    parser = Parser(data_dir=a.data_dir, factor=1, normalize=True, test_every=8)
    order = np.argsort(parser.image_names)
    c2ws = parser.camtoworlds[order]
    K = parser.Ks_dict[parser.camera_ids[order[0]]].copy()
    W0, H0 = parser.imsize_dict[parser.camera_ids[order[0]]]
    scale = a.max_side / max(W0, H0)
    W, H = int(round(W0 * scale / 2) * 2), int(round(H0 * scale / 2) * 2)
    K[:2] *= scale

    splats = torch.load(a.ckpt, map_location="cuda", weights_only=False)["splats"]
    means, quats = splats["means"], splats["quats"]
    scales, opac = torch.exp(splats["scales"]), torch.sigmoid(splats["opacities"])
    colors = torch.cat([splats["sh0"], splats["shN"]], 1)
    sh_degree = int(math.sqrt(colors.shape[1]) - 1)

    path = smooth_path(c2ws, int(a.seconds * a.fps), a.sigma, a.rot_sigma)
    Kt = torch.tensor(K, dtype=torch.float32, device="cuda")[None]

    def render(c2w, Kx, w, h, mode="RGB", with_alpha=False):
        viewmat = torch.linalg.inv(torch.tensor(c2w, dtype=torch.float32, device="cuda"))[None]
        img, alpha, _ = rasterization(means, quats, scales, opac, colors, viewmat, Kx, w, h,
                                      sh_degree=sh_degree, rasterize_mode="antialiased",
                                      render_mode=mode, packed=False)
        return (img[0], alpha[0]) if with_alpha else img[0]

    segs = [(0, len(path))]
    if not a.no_filter:
        q = 4
        Kq = Kt.clone(); Kq[:, :2] /= q
        wq, hq = W // q, H // q
        dmed, det, depths, alph = [], [], [], []
        with torch.no_grad():
            for c2w in path:
                out, al = render(c2w, Kq, wq, hq, "RGB+ED", with_alpha=True)
                rgb, d = out[..., :3].clamp(0, 1), out[..., 3]
                dmed.append(float(d.median()))
                alph.append(float(al.mean()))
                depths.append(d.flatten()[::7].cpu().numpy())
                gray = rgb.mean(-1)
                det.append(float((gray[1:, :] - gray[:-1, :]).abs().mean()
                                 + (gray[:, 1:] - gray[:, :-1]).abs().mean()))
        typical = float(np.median(dmed))
        near = [float((x < 0.25 * typical).mean()) for x in depths]
        segs = select_good(np.array(dmed), np.array(det), near_frac=near, alpha=alph)
        np.savez(a.out + ".quality.npz", depth_med=dmed, detail=det, near=near, alpha=alph)
        kept = sum(e - b for b, e in segs)
        print(f"filter: kept {kept}/{len(path)} frames in {len(segs)} segments")
        if kept < 0.3 * len(path):
            print("filter too aggressive, keeping full path")
            segs = [(0, len(path))]

    writer = imageio.get_writer(a.out, fps=a.fps, codec="libx264", quality=None, macro_block_size=2,
                                output_params=["-crf", str(a.crf), "-preset", "medium",
                                               "-movflags", "+faststart"])
    tail = []  # last frames of the previous segment, held back for a crossfade
    with torch.no_grad():
        for si, (b, e) in enumerate(segs):
            frames = [(render(path[i], Kt, W, H).clamp(0, 1).cpu().numpy() * 255).astype(np.uint8)
                      for i in range(b, e)]
            if tail:
                k = min(len(tail), len(frames))
                for t in range(k):
                    w = (t + 1) / (k + 1)
                    frames[t] = (tail[len(tail) - k + t] * (1 - w) + frames[t] * w).astype(np.uint8)
                tail = []
            if si < len(segs) - 1 and len(frames) > 2 * a.fade:
                tail, frames = frames[-a.fade:], frames[:-a.fade]
            for f in frames:
                writer.append_data(f)
    writer.close()
    print("wrote", a.out, sum(e - b for b, e in segs), "path frames", W, "x", H)


if __name__ == "__main__":
    main()
