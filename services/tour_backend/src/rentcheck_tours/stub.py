"""Copy a known GLB into the worker output for development integration only."""

import argparse
import json
import os
import shutil
import sys
from pathlib import Path


def main() -> None:
    parser = argparse.ArgumentParser(description="RentCheck test-only reconstruction stub.")
    parser.add_argument("video", type=Path)
    parser.add_argument("out", type=Path)
    args = parser.parse_args()
    fixture = os.environ.get("TOUR_STUB_GLB_PATH")
    if not fixture or not Path(fixture).is_file():
        print(json.dumps({"code": "worker_unavailable", "message": "The staging GLB fixture is missing."}),
              file=sys.stderr)
        raise SystemExit(1)
    if not args.video.is_file():
        print(json.dumps({"code": "invalid_video", "message": "The input video is missing."}),
              file=sys.stderr)
        raise SystemExit(1)
    args.out.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(fixture, args.out / "tour.glb")
    (args.out / "tour.json").write_text(json.dumps({
        "schemaVersion": 1, "assetKind": "textured_mesh", "scale": "unverified", "metrics": {"stub": True},
    }), encoding="utf-8")
