"""Higher-quality 360 room panorama from a phone "spin" video, using OpenCV's panorama stitcher.

The browser Tour studio makes a quick strip panorama with no setup. This script uses feature matching
and seam blending instead, which handles hand-held wobble better. Good for the CV worker.

    pip install opencv-python
    python tools/video_to_pano.py living-room.mp4 public/tours/360/<listing-id>/01-living-room.jpg

Then build tour.json with: node scripts/make-360-tour.mjs <listing-id> "Title"
"""
import sys
import cv2
import numpy as np


def sample_frames(path, every_s=0.4, max_side=1280):
    video = cv2.VideoCapture(path)
    fps = video.get(cv2.CAP_PROP_FPS) or 30
    step = max(1, int(round(fps * every_s)))
    frames, index = [], 0
    while True:
        ok, frame = video.read()
        if not ok:
            break
        if index % step == 0:
            scale = max_side / max(frame.shape[:2])
            if scale < 1:
                frame = cv2.resize(frame, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA)
            # Skip blurry frames (low variance of the Laplacian).
            if cv2.Laplacian(cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY), cv2.CV_64F).var() > 40:
                frames.append(frame)
        index += 1
    return frames


def to_equirect(pano, vertical_fov_deg=None):
    """Pad a cylindrical panorama into a 2:1 image the viewer can show (blurred edges above and below)."""
    h, w = pano.shape[:2]
    out_w = w
    out_h = w // 2
    fov = vertical_fov_deg or min(140.0, 2 * np.degrees(np.arctan((h / 2) / (w / (2 * np.pi)))))
    band = min(out_h, int(out_h * fov / 180))
    band_img = cv2.resize(pano, (out_w, band))
    canvas = cv2.resize(cv2.GaussianBlur(cv2.resize(pano, (64, 32)), (0, 0), 3), (out_w, out_h))
    top = (out_h - band) // 2
    canvas[top:top + band] = band_img
    return canvas


def main(video_path, out_path):
    frames = sample_frames(video_path)
    if len(frames) < 4:
        sys.exit("Too few sharp frames. Turn slowly in a full circle with the lights on.")
    stitcher = cv2.Stitcher_create(cv2.Stitcher_PANORAMA)
    status, pano = stitcher.stitch(frames)
    if status != cv2.Stitcher_OK:
        sys.exit(f"Stitching failed (status {status}). Try a slower, steadier spin.")
    cv2.imwrite(out_path, to_equirect(pano), [cv2.IMWRITE_JPEG_QUALITY, 88])
    print(f"Wrote {out_path} from {len(frames)} frames")


if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    main(sys.argv[1], sys.argv[2])
