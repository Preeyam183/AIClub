"""
privacy.py

Blurs faces in listing photos before they go public.

Uses YuNet, OpenCV's built-in face detector (a 230 KB model, no PyTorch needed).
Each face is pixelated and then blurred inside a soft oval that's a bit bigger
than the face, so it can't be recognized or sharpened back.

Works on a folder of images (for example the listing/ folder from pick.py)
or on a single image. Originals are never changed.

Output:
  <folder>_private/              blurred copies with the same file names
  <folder>_private/privacy.json  faces found per image, with boxes and scores

Usage:
  python services/ai/spatial/privacy.py out_listing3/listing
  python services/ai/spatial/privacy.py photo.jpg --out photo_private.jpg
  python services/ai/spatial/privacy.py out_listing3/listing --score 0.5   # catch more faces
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
    def __init__(self, model: Path, score: float = 0.6, max_side: int = 1600):
        self.det = cv2.FaceDetectorYN.create(str(model), "", (320, 320), score, 0.3, 5000)
        self.max_side = max_side

    def find(self, img: np.ndarray) -> list[dict]:
        """Return faces as {"box": [x, y, w, h], "score": s} in original pixels."""
        h, w = img.shape[:2]
        scale = min(1.0, self.max_side / max(h, w))
        small = cv2.resize(img, (int(w * scale), int(h * scale))) if scale < 1 else img
        faces = []
        # Also check a mirrored copy: catches some side-on faces the first pass misses.
        for flipped in (False, True):
            view = cv2.flip(small, 1) if flipped else small
            sh, sw = view.shape[:2]
            self.det.setInputSize((sw, sh))
            _, found = self.det.detect(view)
            for r in ([] if found is None else found):
                x, y, bw, bh = (float(v) for v in r[:4])
                if flipped:
                    x = sw - x - bw
                faces.append({"box": [x / scale, y / scale, bw / scale, bh / scale],
                              "score": float(r[14])})
        return merge(faces)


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
    return [{"box": [round(v) for v in f["box"]], "score": round(f["score"], 3)}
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
        cv2.rectangle(out, (x, y), (x + w, y + h), (0, 0, 255), 2)
        cv2.putText(out, f"{f['score']:.2f}", (x, max(12, y - 4)),
                    cv2.FONT_HERSHEY_SIMPLEX, 0.5, (0, 0, 255), 1, cv2.LINE_AA)
    return out


def run(src: str, out: str | None = None, score: float = 0.6, pad: float = 0.35,
        model: str | None = None, show_boxes: bool = False, finder=None) -> dict:
    src = Path(src)
    if src.is_dir():
        files = sorted(p for p in src.iterdir() if p.suffix.lower() in IMAGE_EXTS)
        out_dir = Path(out) if out else src.with_name(src.name + "_private")
        if out_dir.resolve() == src.resolve():
            raise SystemExit("Output folder must be different from the input folder.")
        if out_dir.exists():
            shutil.rmtree(out_dir)
        out_dir.mkdir(parents=True)
        targets = [(p, out_dir / p.name) for p in files]
        report_path = out_dir / "privacy.json"
    else:
        out_file = Path(out) if out else src.with_name(src.stem + "_private" + src.suffix)
        if out_file.resolve() == src.resolve():
            raise SystemExit("Output file must be different from the input file.")
        targets = [(src, out_file)]
        report_path = out_file.with_suffix(".privacy.json")

    finder = finder or FaceFinder(get_model(model), score)
    images = []
    for src_p, dst_p in targets:
        img = cv2.imread(str(src_p))
        if img is None:
            images.append({"file": src_p.name, "error": "could not read"})
            continue
        faces = finder.find(img)
        if not faces and dst_p.suffix.lower() == src_p.suffix.lower():
            shutil.copy2(src_p, dst_p)          # nothing to hide: keep the original bytes
        else:
            result = draw_boxes(img, faces) if show_boxes else blur_faces(img, faces, pad)
            if not cv2.imwrite(str(dst_p), result, [cv2.IMWRITE_JPEG_QUALITY, 92]):
                raise OSError(f"Could not write {dst_p}")
        images.append({"file": src_p.name, "faces": len(faces), "boxes": faces})

    report = {"source": str(src), "score_threshold": score, "pad": pad,
              "mode": "boxes" if show_boxes else "blur",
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
                   help="face detection threshold; lower catches more faces (and more false alarms)")
    p.add_argument("--pad", type=float, default=0.35, help="extra area around each face to blur")
    p.add_argument("--model", help="path to face_detection_yunet_2023mar.onnx")
    p.add_argument("--show-boxes", action="store_true",
                   help="draw detection boxes instead of blurring (for checking)")
    a = p.parse_args()

    r = run(a.src, a.out, a.score, a.pad, a.model, a.show_boxes)
    for i in r["details"]:
        if i.get("error"):
            print(f"  {i['file']:<22} {i['error']}")
        elif i["faces"]:
            print(f"  {i['file']:<22} {i['faces']} face(s), scores "
                  f"{[b['score'] for b in i['boxes']]}")
        else:
            print(f"  {i['file']:<22} no faces")
    print(f"{r['faces_total']} face(s) in {r['images_with_faces']}/{r['images']} images. "
          f"Report: {r['report_path']}")


if __name__ == "__main__":
    main()
