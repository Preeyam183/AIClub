"""
pick.py

Picks the best listing photos for each room from a frames folder.
Needs frames.py output (manifest.json) and rooms.py output (rooms.json).

Each frame gets a score from:
  * wide view  (CLIP)  -> shows the room's layout, not a close-up of a blanket
  * level      (OpenCV) -> walls and door frames are vertical, photo isn't tilted
  * room confidence (rooms.json) -> clearly this room
  * sharpness (manifest.json, ranked within the video)
  * exposure   -> best near middle brightness
minus a person penalty (CLIP "is there a person / arm / hand in this photo").

Dining area frames count as kitchen (--no-merge to keep them apart), since a
dining table often gets labeled both ways and would otherwise show up twice.
Picks are made best-first across all rooms, up to N per room. A frame is
skipped if it shows the same view as any photo already picked, in any room
(image hash or CLIP similarity), or is within --min-gap of a pick in its own
room. Anything below --min-score is dropped.
A room with no good frame gets no photo rather than a bad one.

Output (in the frames folder):
  listing/                   picked photos, e.g. bedroom_1.jpg
  listing/listing.json       every pick with its score breakdown
  listing/contact_sheet.jpg  all picks in one image for a quick check

Usage:
  python services/ai/spatial/pick.py out_listing3
  python services/ai/spatial/pick.py out_listing3 --per-room 3 --min-score 0.5
  python services/ai/spatial/pick.py out_listing3 --no-clip   # skip CLIP checks (faster, worse)
"""

import argparse
import json
import math
import shutil
from pathlib import Path

import cv2
import numpy as np

ROOM_ORDER = ["living room", "bedroom", "kitchen", "dining area", "bathroom",
              "closet", "balcony", "hallway", "entrance", "other"]
SKIP_ROOMS = {"unsure", "none"}
# Rooms shown together in a listing. Dining tables are often labeled "kitchen"
# in some frames and "dining area" in others, which gave two photos of the same
# table. Merging them means the kitchen slot gets the best kitchen and dining
# views without repeating one.
MERGE_ROOMS = {"dining area": "kitchen"}

WEIGHTS = {"wide": 0.30, "level": 0.20, "confidence": 0.25,
           "sharpness": 0.15, "exposure": 0.10}
PERSON_PENALTY = 0.60   # subtracted at full person probability

# CLIP prompt pairs: score = P(positive) vs P(negative)
PERSON_POS = ["a person standing in a room", "a man talking to the camera",
              "a person's arm or hand in the photo", "someone walking through an apartment"]
PERSON_NEG = ["an empty room with no people", "an empty apartment interior",
              "furniture in a room with nobody in it"]
WIDE_POS = ["a wide-angle real estate photo showing the whole room",
            "a wide view of an apartment room with furniture and walls",
            "a professional listing photo of a room"]
WIDE_NEG = ["a close-up photo of a blanket or bedspread", "a close-up of a blank wall",
            "a close-up of a single object", "a blurry close-up photo"]


# ---------- simple image scores ----------

def rank01(values):
    if len(values) < 2:
        return [1.0] * len(values)
    order = np.argsort(np.argsort(values))
    return list(order / (len(values) - 1))


def exposure_score(brightness: float) -> float:
    return float(max(0.0, 1.0 - abs(brightness - 130) / 110))


def tilt_degrees(img: np.ndarray) -> float | None:
    """Median lean of near-vertical lines (walls, door frames), in degrees.
    None if there aren't enough lines to tell."""
    g = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    h, w = g.shape
    scale = 640 / max(h, w)
    if scale < 1:
        g = cv2.resize(g, (int(w * scale), int(h * scale)))
    edges = cv2.Canny(g, 60, 160)
    lines = cv2.HoughLinesP(edges, 1, np.pi / 180, threshold=60,
                            minLineLength=g.shape[0] // 6, maxLineGap=8)
    if lines is None:
        return None
    leans, lengths = [], []
    for x1, y1, x2, y2 in np.asarray(lines).reshape(-1, 4):   # OpenCV 4 and 5 shapes differ
        dx, dy = x2 - x1, y2 - y1
        ang = math.degrees(math.atan2(abs(dx), abs(dy)))   # 0 = perfectly vertical
        if ang < 25:
            leans.append(math.degrees(math.atan2(dx, dy)) if dy else 90.0)
            lengths.append(math.hypot(dx, dy))
    if len(leans) < 3:
        return None
    leans = np.array(leans)
    # Signed so lines leaning the same way agree; fold to the -90..90 range.
    leans = (leans + 90) % 180 - 90
    return float(abs(np.average(leans, weights=lengths)))


def level_score(tilt: float | None) -> float:
    if tilt is None:
        return 0.5          # can't tell: neutral
    return float(max(0.0, 1.0 - tilt / 10))   # 0 deg = 1.0, 10+ deg = 0


def dhash(img: np.ndarray, size: int = 8) -> int:
    g = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    s = cv2.resize(g, (size + 1, size), interpolation=cv2.INTER_AREA)
    bits = (s[:, 1:] > s[:, :-1]).flatten()
    return int("".join("1" if b else "0" for b in bits), 2)


def hamming(a: int, b: int) -> int:
    return bin(a ^ b).count("1")


# ---------- CLIP checks ----------

class ClipQuality:
    """Scores person presence and wide-view-ness with CLIP (same model as rooms.py)."""

    def __init__(self, model_name: str = "openai/clip-vit-base-patch32"):
        import torch
        from transformers import CLIPModel, CLIPProcessor
        self.torch = torch
        self.device = "cuda" if torch.cuda.is_available() else "cpu"
        self.model = CLIPModel.from_pretrained(model_name).to(self.device).eval()
        self.proc = CLIPProcessor.from_pretrained(model_name)
        self.pairs = {}
        for name, pos, neg in [("person", PERSON_POS, PERSON_NEG),
                               ("wide", WIDE_POS, WIDE_NEG)]:
            self.pairs[name] = (self._text(pos), self._text(neg))
        self.scale = self.model.logit_scale.exp()

    def _text(self, prompts):
        with self.torch.no_grad():
            t = self.proc(text=prompts, return_tensors="pt", padding=True).to(self.device)
            e = self.model.get_text_features(**t)
            e = e / e.norm(dim=-1, keepdim=True)
            m = e.mean(0)
            return m / m.norm()

    def score(self, images) -> list[dict]:
        """images: list of PIL images -> [{"person": p, "wide": p, "emb": vector}, ...]"""
        torch = self.torch
        with torch.no_grad():
            inp = self.proc(images=images, return_tensors="pt").to(self.device)
            e = self.model.get_image_features(**inp)
            e = e / e.norm(dim=-1, keepdim=True)
            out = [{} for _ in images]
            for name, (pos, neg) in self.pairs.items():
                logits = self.scale * torch.stack([e @ pos, e @ neg], dim=1)
                p = logits.softmax(dim=1)[:, 0].cpu().numpy()
                for i, v in enumerate(p):
                    out[i][name] = float(v)
            for i, v in enumerate(e.cpu().numpy()):
                out[i]["emb"] = v           # unit-length CLIP embedding, for duplicate checks
        return out


# ---------- contact sheet ----------

def contact_sheet(picks, folder: Path, out: Path, thumb_w: int = 360):
    if not picks:
        return
    tiles = []
    for p in picks:
        img = cv2.imread(str(folder / p["output"]))
        h, w = img.shape[:2]
        img = cv2.resize(img, (thumb_w, int(h * thumb_w / w)))
        label = f"{p['output']}  {p['score']:.2f}"
        cv2.rectangle(img, (0, 0), (thumb_w, 26), (0, 0, 0), -1)
        cv2.putText(img, label, (6, 18), cv2.FONT_HERSHEY_SIMPLEX, 0.5,
                    (255, 255, 255), 1, cv2.LINE_AA)
        tiles.append(img)
    th = max(t.shape[0] for t in tiles)
    tiles = [cv2.copyMakeBorder(t, 0, th - t.shape[0], 0, 0, cv2.BORDER_CONSTANT)
             for t in tiles]
    cols = 3
    while len(tiles) % cols:
        tiles.append(np.zeros_like(tiles[0]))
    cv2.imwrite(str(out), np.vstack([np.hstack(tiles[i:i + cols])
                                     for i in range(0, len(tiles), cols)]))


# ---------- main ----------

def run(frames_dir: str, per_room: int = 2, min_score: float = 0.45,
        min_gap_sec: float = 3.0, max_similar: int = 16, use_clip: bool = True,
        rooms_file: str = "rooms.json", batch: int = 16, quality=None,
        max_clip_sim: float = 0.92, merge_rooms: bool = True, out: str | None = None) -> dict:
    from PIL import Image

    folder = Path(frames_dir)
    out_dir = Path(out) if out else folder / "listing"
    if out_dir.exists() or out_dir.is_symlink():
        raise SystemExit(f"Output already exists: {out_dir}. Choose a new --out directory.")
    manifest = json.loads((folder / "manifest.json").read_text())
    rpath = folder / rooms_file
    if not rpath.exists():
        raise SystemExit(f"No {rooms_file} in {folder}. Run rooms.py first.")
    rooms = json.loads(rpath.read_text())

    info = {f["file"]: f for f in manifest["frames"]}
    frames = [dict(f) for f in rooms["frames"]
              if f["file"] in info and f["room"] not in SKIP_ROOMS]
    if merge_rooms:
        for f in frames:
            if f["room"] in MERGE_ROOMS:
                f["original_room"] = f["room"]
                f["room"] = MERGE_ROOMS[f["room"]]
    if not frames:
        raise SystemExit("No labeled room frames to pick from.")
    sharp_rank = dict(zip([f["file"] for f in frames],
                          rank01([info[f["file"]]["sharpness"] for f in frames])))

    # CLIP person / wide scores
    clip_scores = {}
    if use_clip:
        q = quality or ClipQuality()
        for i in range(0, len(frames), batch):
            chunk = frames[i:i + batch]
            imgs = [Image.open(folder / f["file"]).convert("RGB") for f in chunk]
            for f, s in zip(chunk, q.score(imgs)):
                clip_scores[f["file"]] = s
            print(f"  quality checked {min(i + batch, len(frames))}/{len(frames)}")

    scored = []
    for f in frames:
        img = cv2.imread(str(folder / f["file"]))
        tilt = tilt_degrees(img)
        cs = clip_scores.get(f["file"], {"person": 0.0, "wide": 0.5})
        parts = {
            "wide": cs["wide"],
            "level": level_score(tilt),
            "confidence": float(f.get("confidence", 0)),
            "sharpness": float(sharp_rank[f["file"]]),
            "exposure": exposure_score(info[f["file"]]["brightness"]),
        }
        score = sum(WEIGHTS[k] * v for k, v in parts.items())
        score -= PERSON_PENALTY * cs["person"]
        scored.append({"file": f["file"], "room": f["room"], "time_sec": f["time_sec"],
                       "score": round(score, 3),
                       "parts": {k: round(v, 3) for k, v in parts.items()},
                       "person": round(cs["person"], 3),
                       "tilt_deg": None if tilt is None else round(tilt, 1),
                       "hash": dhash(img), "emb": cs.get("emb"),
                       "original_room": f.get("original_room", f["room"])})

    out_dir.mkdir(parents=True)

    def too_close(c, k):
        """Same view as an existing pick? Checked across rooms, so the dining
        table can't appear once as 'kitchen' and again as 'dining area'."""
        if c["room"] == k["room"] and abs(c["time_sec"] - k["time_sec"]) < min_gap_sec:
            return "time"
        if hamming(c["hash"], k["hash"]) <= max_similar:
            return "hash"
        if c["emb"] is not None and k["emb"] is not None and \
                float(np.dot(c["emb"], k["emb"])) >= max_clip_sim:
            return "clip"
        return None

    # Best photos first across all rooms, so a strong photo isn't blocked by a
    # weaker near-duplicate that happened to be in a room processed earlier.
    chosen, per_room_count, dup_skips = [], {}, []
    for c in sorted(scored, key=lambda s: -s["score"]):
        if c["score"] < min_score or per_room_count.get(c["room"], 0) >= per_room:
            continue
        clash = next(((k, why) for k in chosen if (why := too_close(c, k))), None)
        if clash:
            k, why = clash
            if k["room"] != c["room"]:
                dup_skips.append({"file": c["file"], "room": c["room"],
                                  "same_view_as": k["file"], "picked_as": k["room"],
                                  "check": why})
            continue
        chosen.append(c)
        per_room_count[c["room"]] = per_room_count.get(c["room"], 0) + 1

    picks, skipped_rooms = [], []
    rooms_seen = sorted({s["room"] for s in scored},
                        key=lambda r: ROOM_ORDER.index(r) if r in ROOM_ORDER else 99)
    for room in rooms_seen:
        cands = [s for s in scored if s["room"] == room]
        mine = sorted((c for c in chosen if c["room"] == room), key=lambda c: -c["score"])
        if not mine:
            skipped_rooms.append({"room": room, "candidates": len(cands),
                                  "best_score": max(s["score"] for s in cands) if cands else None})
        for n, c in enumerate(mine, 1):
            name = f"{room.replace(' ', '_')}_{n}.jpg"
            shutil.copy2(folder / c["file"], out_dir / name)
            picks.append({"output": name, "source": c["file"], "room": room,
                          "labeled_as": c["original_room"],
                          "time_sec": c["time_sec"], "score": c["score"],
                          "parts": c["parts"], "person": c["person"],
                          "tilt_deg": c["tilt_deg"], "candidates_in_room": len(cands)})

    result = {"frames_dir": str(folder), "per_room": per_room, "min_score": min_score,
              "weights": WEIGHTS, "person_penalty": PERSON_PENALTY, "clip": use_clip,
              "max_clip_sim": max_clip_sim,
              "merged_rooms": MERGE_ROOMS if merge_rooms else {}, "picks": picks,
              "rooms_without_a_good_photo": skipped_rooms,
              "cross_room_duplicates_skipped": dup_skips}
    (out_dir / "listing.json").write_text(json.dumps(result, indent=2))
    contact_sheet(picks, out_dir, out_dir / "contact_sheet.jpg")
    return result


def main():
    p = argparse.ArgumentParser(description="Pick the best listing photos per room.")
    p.add_argument("--out", help="new output directory (default: listing inside frames_dir)")
    p.add_argument("frames_dir")
    p.add_argument("--per-room", type=int, default=2)
    p.add_argument("--min-score", type=float, default=0.45,
                   help="frames below this are never picked")
    p.add_argument("--min-gap", type=float, default=3.0,
                   help="picks in the same room must be at least this many seconds apart")
    p.add_argument("--max-similar", type=int, default=16,
                   help="hash distance at or below this counts as too similar")
    p.add_argument("--max-clip-sim", type=float, default=0.92,
                   help="CLIP similarity at or above this counts as the same view, "
                        "checked across all rooms (lower = stricter)")
    p.add_argument("--no-merge", action="store_true",
                   help="keep dining area separate from kitchen")
    p.add_argument("--no-clip", action="store_true",
                   help="skip CLIP person and wide-view checks")
    p.add_argument("--rooms-file", default="rooms.json")
    a = p.parse_args()

    r = run(a.frames_dir, a.per_room, a.min_score, a.min_gap, a.max_similar,
            not a.no_clip, a.rooms_file, max_clip_sim=a.max_clip_sim,
            merge_rooms=not a.no_merge, out=a.out)
    print(f"\nPicked {len(r['picks'])} photos:")
    for pk in r["picks"]:
        pt = pk["parts"]
        was = f" (labeled {pk['labeled_as']})" if pk["labeled_as"] != pk["room"] else ""
        print(f"  {pk['output']:<18} {pk['source']} {pk['time_sec']:6.1f}s{was}  "
              f"score {pk['score']:.2f}  wide {pt['wide']:.2f}  level {pt['level']:.2f}  "
              f"person {pk['person']:.2f}")
    for d in r["cross_room_duplicates_skipped"]:
        print(f"  skipped {d['file']} as {d['room']}: same view as {d['same_view_as']} "
              f"(already picked as {d['picked_as']}, {d['check']} check)")
    for s in r["rooms_without_a_good_photo"]:
        print(f"  no photo for {s['room']} (best score {s['best_score']}, "
              f"{s['candidates']} candidates)")
    print(f"Saved to {a.frames_dir}/listing/ (check contact_sheet.jpg)")


if __name__ == "__main__":
    main()
