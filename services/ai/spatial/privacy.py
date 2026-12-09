"""
privacy.py

Blurs faces in listing photos before they go public.

Uses YuNet, OpenCV's built-in face detector (a 230 KB model, no PyTorch needed).
Each face is pixelated and then blurred inside a soft oval that's a bit bigger
than the face, so it can't be recognized or sharpened back.

To cut false alarms and misses:
  * small images (under 800 px) are checked at 1x, 1.5x and 2x and the results
    combined, since each size finds faces the others miss
  * boxes covering most of the image are dropped unless very confident
  * boxes under 0.85 confidence must have eyes above the mouth (loose on purpose,
    so profiles pass: a missed face is worse than a stray blur)
  * for video frames (a folder with frames.py's manifest.json), a frame with no
    face borrows a confident face (0.85+) from the frame just before or after,
    moved by the camera motion between them. This covers brief head turns
  * contact_sheet.jpg is skipped

Works on a folder of images (for example the listing/ folder from pick.py)
or on a single image. Originals are never changed.

Output:
  <folder>_private/              blurred copies with the same file names
  <folder>_private/privacy.json  faces found per image, with boxes and scores

Usage:
  python services/ai/spatial/privacy.py out_listing3/listing
  python services/ai/spatial/privacy.py photo.jpg --out photo_private.jpg
  python services/ai/spatial/privacy.py out_listing3/listing --score 0.4   # catch more faces
  python services/ai/spatial/privacy.py out_listing3/listing --show-boxes  # debug: draw boxes, no blur

First run downloads the model (about 230 KB) into ~/.cache/rentcheck.
If that fails, download face_detection_yunet_2023mar.onnx from
https://github.com/opencv/opencv_zoo (models/face_detection_yunet) and pass --model.
"""

import argparse
import json
import shutil
import urllib.request
from pathlib import Path

import cv2
import numpy as np

MODEL_NAME = "face_detection_yunet_2023mar.onnx"
MODEL_URL = ("https://media.githubusercontent.com/media/opencv/opencv_zoo/main/"
             "models/face_detection_yunet/" + MODEL_NAME)
CACHE = Path.home() / ".cache" / "rentcheck"
IMAGE_EXTS = {".jpg", ".jpeg", ".png"}
SKIP_FILES = {"contact_sheet.jpg"}
STRONG = 0.85          # detections at or above this skip the face-shape check
MAX_FACE_FRAC = 0.45   # boxes wider or taller than this share of the image are dropped...
GIANT_OK = 0.92        # ...unless the detector is at least this sure

try:  # hide OpenCV's harmless "targets are not supported" warning
    cv2.utils.logging.setLogLevel(cv2.utils.logging.LOG_LEVEL_ERROR)
except Exception:
    pass


def get_model(path: str | None) -> Path:
    if path:
        return Path(path)
    dest = CACHE / MODEL_NAME
    if dest.exists() and dest.stat().st_size > 100_000:
        return dest
    dest.parent.mkdir(parents=True, exist_ok=True)
    print(f"Downloading face model to {dest}")
    tmp = dest.with_suffix(".part")
    urllib.request.urlretrieve(MODEL_URL, tmp)
    head = tmp.read_bytes()[:40]
    if tmp.stat().st_size < 100_000 or head.startswith(b"version https://git-lfs"):
        tmp.unlink()
        raise SystemExit("Model download failed (got a placeholder, not the model). "
                         "Download it by hand and pass --model, see the top of this file.")
    tmp.replace(dest)
    return dest


class FaceFinder:
    def __init__(self, model: Path, score: float = 0.6, max_side: int = 1600,
                 upscale_below: int = 800, small_scales=(1.0, 1.5, 2.0)):
        self.det = cv2.FaceDetectorYN.create(str(model), "", (320, 320), score, 0.3, 5000)
        self.max_side = max_side
        self.upscale_below = upscale_below
        self.small_scales = list(small_scales)

    def raw(self, img: np.ndarray) -> list[dict]:
        """All detections with landmarks, in original pixel coordinates.

        Small images are checked at several sizes and the results combined:
        some faces are only found at the original size, others only when the
        image is enlarged, so one size alone always misses some."""
        h, w = img.shape[:2]
        if max(h, w) < self.upscale_below:
            scales = self.small_scales
        else:
            scales = [min(1.0, self.max_side / max(h, w))]
        faces = []
        for scale in scales:
            view0 = img if scale == 1 else cv2.resize(
                img, (int(w * scale), int(h * scale)),
                interpolation=cv2.INTER_CUBIC if scale > 1 else cv2.INTER_AREA)
            faces += self._detect(view0, scale)
        return faces

    def _detect(self, view0: np.ndarray, scale: float) -> list[dict]:
        faces = []
        # Also check a mirrored copy: catches some side-on faces the first pass misses.
        for flipped in (False, True):
            view = cv2.flip(view0, 1) if flipped else view0
            sh, sw = view.shape[:2]
            self.det.setInputSize((sw, sh))
            _, found = self.det.detect(view)
            for r in ([] if found is None else found):
                r = r.astype(float)
                # YuNet row: x, y, w, h, then 5 landmarks (right eye, left eye,
                # nose, right mouth corner, left mouth corner) as x,y pairs, then score
                xs = np.concatenate([[r[0]], r[4:14:2]])          # box x + landmark xs
                ys = np.concatenate([[r[1]], r[5:14:2]])          # box y + landmark ys
                if flipped:
                    xs = sw - xs
                    xs[0] -= r[2]                                 # box x is the left edge
                    # mirroring swaps left/right eye and mouth corners
                    xs[[1, 2]], ys[[1, 2]] = xs[[2, 1]], ys[[2, 1]]
                    xs[[4, 5]], ys[[4, 5]] = xs[[5, 4]], ys[[5, 4]]
                faces.append({
                    "box": [xs[0] / scale, ys[0] / scale, r[2] / scale, r[3] / scale],
                    "landmarks": [[xs[i] / scale, ys[i] / scale] for i in range(1, 6)],
                    "score": float(r[14])})
        return faces

    def find(self, img: np.ndarray) -> list[dict]:
        h, w = img.shape[:2]
        kept = [f for f in self.raw(img) if plausible(f, w, h)]
        return merge(kept)


def plausible(f: dict, img_w: int, img_h: int) -> bool:
    """Throw out boxes that can't be a face: huge boxes, or low-confidence boxes
    whose eyes, nose and mouth aren't arranged like a face."""
    x, y, w, h = f["box"]
    if (w > MAX_FACE_FRAC * img_w or h > MAX_FACE_FRAC * img_h) and f["score"] < GIANT_OK:
        f["rejected"] = "too big"
        return False
    if f["score"] >= STRONG:
        return True
    (rex, rey), (lex, ley), _nose, (rmx, rmy), (lmx, lmy) = f["landmarks"]
    # Kept loose on purpose: profiles and tilted heads must pass, because a missed
    # face is worse than a stray blur. Only rules out layouts no face can have.
    checks = [
        max(rey, ley) < min(rmy, lmy),                     # both eyes above the mouth
        all(x - 0.2 * w <= px <= x + 1.2 * w and y - 0.2 * h <= py <= y + 1.2 * h
            for px, py in f["landmarks"]),                 # landmarks sit on the box
    ]
    if not all(checks):
        f["rejected"] = "not face-shaped"
        return False
    return True


def iou(a, b) -> float:
    ax, ay, aw, ah = a
    bx, by, bw, bh = b
    ix = max(0.0, min(ax + aw, bx + bw) - max(ax, bx))
    iy = max(0.0, min(ay + ah, by + bh) - max(ay, by))
    inter = ix * iy
    return inter / (aw * ah + bw * bh - inter + 1e-9)


def merge(faces: list[dict], thresh: float = 0.3) -> list[dict]:
    """Drop duplicates from the normal and mirrored passes, keep the higher score."""
    kept = []
    for f in sorted(faces, key=lambda f: -f["score"]):
        if all(iou(f["box"], k["box"]) < thresh for k in kept):
            kept.append(f)
    return [{"box": [round(v) for v in f["box"]], "score": round(f["score"], 3),
             **({"from_neighbor": f["from_neighbor"]} if f.get("from_neighbor") else {})}
            for f in kept]


def blur_faces(img: np.ndarray, faces: list[dict], pad: float = 0.35) -> np.ndarray:
    """Pixelate, then blur, each face inside a feathered oval (originals untouched)."""
    out = img.copy()
    H, W = img.shape[:2]
    for f in faces:
        x, y, w, h = f["box"]
        cx, cy = x + w / 2, y + h / 2
        rw, rh = w * (1 + pad) / 2, h * (1 + pad) / 2 * 1.15   # a bit taller for hair/chin
        x0, x1 = int(max(0, cx - rw)), int(min(W, cx + rw))
        y0, y1 = int(max(0, cy - rh)), int(min(H, cy + rh))
        if x1 - x0 < 2 or y1 - y0 < 2:
            continue
        roi = out[y0:y1, x0:x1]
        block = max(4, int(min(w, h) / 6))
        small = cv2.resize(roi, (max(1, roi.shape[1] // block), max(1, roi.shape[0] // block)),
                           interpolation=cv2.INTER_LINEAR)
        pix = cv2.resize(small, (roi.shape[1], roi.shape[0]), interpolation=cv2.INTER_NEAREST)
        k = max(3, (block * 2) | 1)
        pix = cv2.GaussianBlur(pix, (k, k), 0)

        mask = np.zeros(roi.shape[:2], np.float32)
        cv2.ellipse(mask, (int(cx - x0), int(cy - y0)), (int(rw), int(rh)), 0, 0, 360, 1.0, -1)
        feather = max(3, (int(min(w, h) * 0.15)) | 1)
        mask = cv2.GaussianBlur(mask, (feather, feather), 0)[..., None]
        out[y0:y1, x0:x1] = (pix * mask + roi * (1 - mask)).astype(np.uint8)
    return out


def draw_boxes(img, faces):
    out = img.copy()
    for f in faces:
        x, y, w, h = f["box"]
        color = (0, 200, 255) if f.get("from_neighbor") else (0, 0, 255)
        cv2.rectangle(out, (x, y), (x + w, y + h), color, 2)
        cv2.putText(out, f"{f['score']:.2f}", (x, max(12, y - 4)),
                    cv2.FONT_HERSHEY_SIMPLEX, 0.5, color, 1, cv2.LINE_AA)
    return out


def camera_shift(a: np.ndarray, b: np.ndarray) -> tuple[float, float, float]:
    """How far the view moved from image a to image b (dx, dy in pixels, and a
    0..1 confidence), using phase correlation on grayscale copies."""
    ga = cv2.cvtColor(a, cv2.COLOR_BGR2GRAY).astype(np.float32)
    gb = cv2.cvtColor(b, cv2.COLOR_BGR2GRAY).astype(np.float32)
    if ga.shape != gb.shape:
        gb = cv2.resize(gb, (ga.shape[1], ga.shape[0]))
    win = cv2.createHanningWindow((ga.shape[1], ga.shape[0]), cv2.CV_32F)
    (dx, dy), response = cv2.phaseCorrelate(ga, gb, win)
    return float(dx), float(dy), float(response)


def add_neighbor_faces(found: dict, times: dict, images: dict | None = None,
                       max_dt: float = 0.6, min_score: float = STRONG,
                       min_response: float = 0.1) -> dict:
    """For video frames: if a frame found no face but the frame just before or
    after found a confident one (>= min_score, within max_dt seconds), cover that
    spot here too. This catches brief head turns. The borrowed box is moved by
    the camera motion between the two frames and made a bit bigger; if the motion
    can't be measured reliably, nothing is borrowed."""
    names = sorted(found, key=lambda n: times[n])
    out = {n: list(found[n]) for n in names}
    for i, n in enumerate(names):
        if found[n]:
            continue                      # has its own face: borrowing only adds misplaced blur
        for j in (i - 1, i + 1):
            if not 0 <= j < len(names):
                continue
            m = names[j]
            strong = [f for f in found[m] if f["score"] >= min_score and not f.get("from_neighbor")]
            if not strong or abs(times[m] - times[n]) > max_dt:
                continue
            dx = dy = 0.0
            if images is not None:
                dx, dy, resp = camera_shift(images[m], images[n])
                if resp < min_response:
                    continue              # can't tell where the face went
            for f in strong:
                x, y, w, h = f["box"]
                grown = {"box": [x + dx - 0.25 * w, y + dy - 0.25 * h, w * 1.5, h * 1.5],
                         "score": f["score"], "from_neighbor": m}
                if all(iou(grown["box"], k["box"]) < 0.2 for k in out[n]):
                    out[n].append(grown)
    return {n: merge(v) for n, v in out.items()}


def run(src: str, out: str | None = None, score: float = 0.6, pad: float = 0.35,
        model: str | None = None, show_boxes: bool = False, finder=None,
        neighbors: bool = True) -> dict:
    src = Path(src)
    if src.is_dir():
        files = sorted(p for p in src.iterdir()
                       if p.suffix.lower() in IMAGE_EXTS and p.name not in SKIP_FILES)
        out_dir = Path(out) if out else src.with_name(src.name + "_private")
        if out_dir.resolve() == src.resolve():
            raise SystemExit("Output folder must be different from the input folder.")
        if out_dir.exists() or out_dir.is_symlink():
            raise SystemExit(f"Output already exists: {out_dir}. Choose a new --out directory.")
        out_dir.mkdir(parents=True)
        targets = [(p, out_dir / p.name) for p in files]
        report_path = out_dir / "privacy.json"
    else:
        out_file = Path(out) if out else src.with_name(src.stem + "_private" + src.suffix)
        if out_file.resolve() == src.resolve():
            raise SystemExit("Output file must be different from the input file.")
        targets = [(src, out_file)]
        report_path = out_file.with_suffix(".privacy.json")
        for path in (out_file, report_path):
            if path.exists() or path.is_symlink():
                raise SystemExit(f"Output already exists: {path}. Choose a new --out file.")

    finder = finder or FaceFinder(get_model(model), score)

    # Pass 1: detect in every image.
    loaded, found, errors = {}, {}, []
    for src_p, dst_p in targets:
        img = cv2.imread(str(src_p))
        if img is None:
            errors.append({"file": src_p.name, "error": "could not read"})
            continue
        loaded[src_p.name] = (src_p, dst_p, img)
        found[src_p.name] = finder.find(img)

    # Pass 2 (video frames only): borrow faces from the frames just before/after.
    times = {}
    manifest = src / "manifest.json" if src.is_dir() else None
    if neighbors and manifest and manifest.exists():
        for fr in json.loads(manifest.read_text()).get("frames", []):
            if fr["file"] in found:
                times[fr["file"]] = fr["time_sec"]
        if len(times) == len(found):
            found = add_neighbor_faces(found, times,
                                       {n: v[2] for n, v in loaded.items()})

    # Pass 3: write blurred copies.
    images = list(errors)
    for name, (src_p, dst_p, img) in loaded.items():
        faces = found[name]
        if not faces and dst_p.suffix.lower() == src_p.suffix.lower():
            shutil.copy2(src_p, dst_p)          # nothing to hide: keep the original bytes
        else:
            result = draw_boxes(img, faces) if show_boxes else blur_faces(img, faces, pad)
            if not cv2.imwrite(str(dst_p), result, [cv2.IMWRITE_JPEG_QUALITY, 92]):
                raise OSError(f"Could not write {dst_p}")
        images.append({"file": name, "faces": len(faces), "boxes": faces})

    report = {"source": str(src), "score_threshold": score, "pad": pad,
              "mode": "boxes" if show_boxes else "blur",
              "neighbors_used": bool(times) and len(times) == len(found),
              "images": len(images),
              "images_with_faces": sum(1 for i in images if i.get("faces")),
              "faces_total": sum(i.get("faces", 0) for i in images),
              "details": images}
    report_path.write_text(json.dumps(report, indent=2))
    report["report_path"] = str(report_path)
    return report


def main():
    p = argparse.ArgumentParser(description="Blur faces in listing photos.")
    p.add_argument("src", help="image file or folder of images")
    p.add_argument("--out", help="output file or folder (default: adds _private)")
    p.add_argument("--score", type=float, default=0.6,
                   help="face detection threshold; lower catches more faces. Boxes below "
                        f"{STRONG} must also pass a face-shape check")
    p.add_argument("--no-neighbors", action="store_true",
                   help="for video frames: don't borrow faces from the frames just before/after")
    p.add_argument("--pad", type=float, default=0.35, help="extra area around each face to blur")
    p.add_argument("--model", help="path to face_detection_yunet_2023mar.onnx")
    p.add_argument("--show-boxes", action="store_true",
                   help="draw detection boxes instead of blurring (for checking)")
    a = p.parse_args()

    r = run(a.src, a.out, a.score, a.pad, a.model, a.show_boxes,
            neighbors=not a.no_neighbors)
    for i in r["details"]:
        if i.get("error"):
            print(f"  {i['file']:<22} {i['error']}")
        elif i["faces"]:
            nb = sum(1 for b in i["boxes"] if b.get("from_neighbor"))
            print(f"  {i['file']:<22} {i['faces']} face(s), scores "
                  f"{[b['score'] for b in i['boxes']]}" + (f" ({nb} from neighbor frame)" if nb else ""))
        else:
            print(f"  {i['file']:<22} no faces")
    print(f"{r['faces_total']} face(s) in {r['images_with_faces']}/{r['images']} images. "
          f"Report: {r['report_path']}")


if __name__ == "__main__":
    main()
