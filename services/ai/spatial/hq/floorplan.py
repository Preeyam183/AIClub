"""Floor plans from a RentCheck GLB (as written by export_glb.py).

Two images, both seen from straight above and rotated so the main walls are
square to the page:
  * photo plan: every surface below 1.3 m painted with its own texture colour
    (floor, rugs, furniture), drawn low to high;
  * wall plan: upright surfaces taller than furniture (walls, doors, glass)
    as dark lines.
Both carry a 5 m scale bar; metres come from the GLB, so they are only as
accurate as its scale.

Usage:
  python floorplan.py ROOM.glb PHOTO.jpg WALLS.png [--title "Listing name"]
"""
import argparse
import json
import struct

import cv2
import numpy as np

PX_PER_M = 110.0
MARGIN = 70


def read_glb(path):
    d = open(path, "rb").read()
    jl = struct.unpack("<I", d[12:16])[0]
    j = json.loads(d[20:20 + jl])
    bo = 20 + jl + 8

    def view(i):
        v = j["bufferViews"][i]
        return d[bo + v["byteOffset"]: bo + v["byteOffset"] + v["byteLength"]]

    P = np.frombuffer(view(j["accessors"][0]["bufferView"]), "<f4").reshape(-1, 3, 3).astype(np.float64)
    T = np.frombuffer(view(j["accessors"][1]["bufferView"]), "<f4").reshape(-1, 3, 2)
    atlas = cv2.imdecode(np.frombuffer(view(j["images"][0]["bufferView"]), np.uint8), cv2.IMREAD_COLOR)
    return P, T, atlas


def face_colours(T, atlas):
    H, W = atlas.shape[:2]
    t = T.mean(1)          # glTF v is from the top, like image rows
    return atlas[np.clip((t[:, 1] * (H - 1)).astype(int), 0, H - 1),
                 np.clip((t[:, 0] * (W - 1)).astype(int), 0, W - 1)]


def wall_angle(n, area, wall):
    """Dominant wall direction (radians, mod 90 degrees), area weighted."""
    ang = np.arctan2(n[wall, 2], n[wall, 0]) % (np.pi / 2)
    hist, edges = np.histogram(ang, bins=90, range=(0, np.pi / 2), weights=area[wall])
    hist = np.convolve(np.r_[hist[-3:], hist, hist[:3]], np.ones(5) / 5, "same")[3:-3]
    return edges[np.argmax(hist)] + edges[1] / 2


def render(P, T, atlas, title):
    col = face_colours(T, atlas)
    n = np.cross(P[:, 1] - P[:, 0], P[:, 2] - P[:, 0])
    area = np.linalg.norm(n, axis=1) / 2
    n /= np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-12)
    y = P[:, :, 1]
    wall = (np.abs(n[:, 1]) < 0.3) & (y.max(1) > 1.25) & (y.min(1) < 2.1)

    theta = wall_angle(n, area, wall) if wall.any() else 0.0
    c, s = np.cos(-theta), np.sin(-theta)
    x = P[:, :, 0] * c - P[:, :, 2] * s
    z = P[:, :, 0] * s + P[:, :, 2] * c
    keep = y.max(1) < 2.2
    x0, x1 = np.percentile(x[keep], [0.3, 99.7])
    z0, z1 = np.percentile(z[keep], [0.3, 99.7])
    S, M = PX_PER_M, MARGIN
    Wd, Hd = int((x1 - x0) * S) + 2 * M, int((z1 - z0) * S) + 2 * M

    def px(i):
        return np.round(np.stack([(x[i] - x0) * S + M, (z[i] - z0) * S + M], -1) * 4).astype(np.int32)

    photo = np.full((Hd, Wd, 3), 255, np.uint8)
    sel = np.where(y.max(1) < 1.3)[0]
    sel = sel[np.argsort(y[sel].max(1))]
    for k, p in zip(sel, px(sel)):
        cv2.fillConvexPoly(photo, p, tuple(int(v) for v in col[k]), shift=2)

    dens = np.zeros((Hd, Wd), np.float32)
    wl = np.where(wall)[0]
    for k, p in zip(wl, px(wl)):
        cv2.fillConvexPoly(dens, p, float(area[k]), shift=2)
    plan = np.full((Hd, Wd, 3), 255, np.uint8)
    if wl.size:
        dens = cv2.GaussianBlur(dens, (0, 0), 1.2)
        walls = (dens > np.percentile(dens[dens > 0], 45)).astype(np.uint8)
        walls = cv2.morphologyEx(walls, cv2.MORPH_OPEN, np.ones((2, 2), np.uint8))
        plan[walls > 0] = (40, 40, 40)

    size = f"about {x1 - x0:.1f} m x {z1 - z0:.1f} m overall"
    return decorate(photo, f"{title}  |  photo floor plan", size, Hd), \
        decorate(plan, f"{title}  |  wall plan", size, Hd)


def decorate(img, title, size, Hd):
    S, M = PX_PER_M, MARGIN
    img = img.copy()
    bx, by = M, Hd - 30
    for m in range(5):
        fill = (30, 30, 30) if m % 2 == 0 else (255, 255, 255)
        cv2.rectangle(img, (int(bx + m * S), by), (int(bx + (m + 1) * S), by + 8), fill, -1)
    cv2.rectangle(img, (bx, by), (int(bx + 5 * S), by + 8), (30, 30, 30), 1)
    for m in range(6):
        label = f"{m} m" if m in (0, 5) else str(m)
        cv2.putText(img, label, (int(bx + m * S) - 6, by - 6), cv2.FONT_HERSHEY_SIMPLEX, 0.45,
                    (30, 30, 30), 1, cv2.LINE_AA)
    cv2.putText(img, title, (M, 34), cv2.FONT_HERSHEY_SIMPLEX, 0.8, (20, 20, 20), 2, cv2.LINE_AA)
    cv2.putText(img, size, (M, 58), cv2.FONT_HERSHEY_SIMPLEX, 0.5, (90, 90, 90), 1, cv2.LINE_AA)
    return img


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("glb")
    ap.add_argument("photo")
    ap.add_argument("walls")
    ap.add_argument("--title", default="RentCheck scan")
    a = ap.parse_args()
    photo, plan = render(*read_glb(a.glb), a.title)
    cv2.imwrite(a.photo, photo, [cv2.IMWRITE_JPEG_QUALITY, 92])
    cv2.imwrite(a.walls, plan)
    print(json.dumps({"photo": a.photo, "walls": a.walls}))


if __name__ == "__main__":
    main()
