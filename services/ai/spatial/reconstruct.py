"""Run the RentCheck video-to-GLB worker contract."""

import argparse
import json
import math
import os
import re
import shutil
import struct
import subprocess
import sys
import tempfile
import time
from pathlib import Path

import numpy as np

from . import frames

MAX_BYTES = 40 * 1024 * 1024
MAX_SECONDS = 45
MIN_SECONDS = 15
MIN_KEYFRAMES = 30
MIN_REGISTERED_RATIO = 0.6
MIN_POINTS = 500
MAX_REPROJECTION_ERROR = 2.0
MAX_MESH_FACES = 100_000
TIMEOUT_SECONDS = 29 * 60
CAMERA_SIZE = 1600
SCRIPT_DIR = Path(__file__).resolve().parent
# gpu: COLMAP dense (needs CUDA). cpu: OpenMVS dense on the CPU (see cpu_dense.py).
# auto: gpu when an NVIDIA GPU is visible, otherwise cpu if OpenMVS is installed.
BACKEND = os.environ.get("RENTCHECK_RECONSTRUCTION_BACKEND", "auto").strip().lower()


class ReconstructionError(Exception):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


def command(args: list[str], deadline: float, failure: ReconstructionError,
            capture: bool = False) -> str:
    timeout = deadline - time.monotonic()
    if timeout <= 0:
        raise ReconstructionError("processing_timeout", "Reconstruction exceeded its time limit.")
    try:
        with tempfile.TemporaryFile() as log:
            result = subprocess.run(
                args, stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT,
                timeout=timeout, check=False,
            )
            if result.returncode:
                log.seek(max(0, log.tell() - 8192))
                output = log.read().decode(errors="replace").lower()
                unavailable = re.search(
                    r"no cuda(-capable)? (device|gpu)|cuda driver version|"
                    r"requires cuda|failed to (initialize|create) (cuda|opengl)",
                    output,
                )
                if args[0] == "colmap" and unavailable:
                    raise ReconstructionError("worker_unavailable", "The worker cannot access the required GPU.")
                raise failure
            if capture:
                log.seek(0)
                return log.read().decode()
    except FileNotFoundError as exc:
        raise ReconstructionError("worker_unavailable", "A required reconstruction tool is missing.") from exc
    except subprocess.TimeoutExpired as exc:
        raise ReconstructionError("processing_timeout", "Reconstruction exceeded its time limit.") from exc
    return ""


def prepare_video(video: Path, normalized: Path, deadline: float) -> float:
    invalid = ReconstructionError("invalid_video", "Use a decodable MP4 or MOV recording between 15 and 45 seconds.")
    if not video.is_file() or not 0 < video.stat().st_size <= MAX_BYTES:
        raise ReconstructionError("invalid_video", "The video must be a file of at most 40 MiB.")
    probe = command([
        "ffprobe", "-v", "error", "-protocol_whitelist", "file", "-select_streams", "V:0",
        "-show_entries", "format=format_name,duration:format_tags=major_brand:stream=width,height,duration",
        "-of", "json", str(video),
    ], min(deadline, time.monotonic() + 30), invalid, capture=True)
    try:
        details = json.loads(probe)
        container = details["format"]
        stream, = details["streams"]
        stream_duration = stream.get("duration")
        duration = float(container["duration"] if stream_duration in (None, "N/A") else stream_duration)
        width, height = int(stream["width"]), int(stream["height"])
        major_brand = container.get("tags", {}).get("major_brand", "").lower()
        if "mp4" not in container["format_name"].split(",") or major_brand.startswith(("3g", "mj2")):
            raise invalid
        if not MIN_SECONDS <= duration <= MAX_SECONDS or not (2 <= width <= 4096 and 2 <= height <= 4096):
            raise invalid
    except (KeyError, TypeError, ValueError) as exc:
        raise invalid from exc

    command([
        "ffmpeg", "-nostdin", "-v", "error", "-xerror", "-err_detect", "explode",
        "-protocol_whitelist", "file", "-threads", "4", "-i", str(video),
        "-map", "0:V:0", "-map_metadata", "-1", "-map_chapters", "-1", "-an", "-sn", "-dn",
        "-filter_threads", "2", "-vf",
        f"setpts=PTS-STARTPTS,fps=30,scale='min({CAMERA_SIZE},iw)':'min({CAMERA_SIZE},ih)':"
        "force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1",
        "-t", str(MAX_SECONDS), "-c:v", "libx264", "-threads", "4", "-preset", "veryfast",
        "-crf", "18", "-pix_fmt", "yuv420p", str(normalized),
    ], min(deadline, time.monotonic() + 180), invalid)
    return duration


def overlapping_frames(video: Path, image_dir: Path) -> int:
    try:
        manifest = frames.run(str(video), str(image_dir), mode="reconstruction", max_side=CAMERA_SIZE)
    except SystemExit as exc:
        raise ReconstructionError("invalid_video", "The worker could not decode the normalized video.") from exc
    if manifest["kept"] < MIN_KEYFRAMES:
        raise ReconstructionError("insufficient_overlap", "Too few sharp, well-exposed views were captured.")
    frame_manifest = image_dir / "manifest.json"
    frame_manifest.unlink()
    return int(manifest["kept"])


def colmap(stage: str, deadline: float, *options: str) -> None:
    command(["colmap", stage, *options], deadline,
            ReconstructionError("reconstruction_failed", f"The {stage} stage failed."))


def camera_ups(images: Path) -> list[tuple[float, float, float]]:
    """COLMAP camera coordinates have positive Y pointing down."""
    ups = []
    with images.open() as image_lines:
        for line in image_lines:
            if line.startswith("#") or not line.strip():
                continue
            fields = line.split(maxsplit=9)
            w, x, y, z = map(float, fields[1:5])
            ups.append((-2 * (x * y + w * z), 2 * (x * x + z * z) - 1, -2 * (y * z - w * x)))
            next(image_lines, None)  # the next row is the observation list and may be empty
    return ups


def sparse_scene(work: Path, image_dir: Path, keyframes: int, deadline: float, cpu: bool = False):
    database = str(work / "database.db")
    models = work / "models"
    models.mkdir()
    cpu_options = cpu_sift_options() if cpu else []
    extract_cpu, match_cpu = cpu_options[:2], cpu_options[2:]
    colmap("feature_extractor", deadline, "--database_path", database, "--image_path", str(image_dir),
           "--ImageReader.single_camera", "1", *extract_cpu)
    colmap("sequential_matcher", deadline, "--database_path", database, *match_cpu)
    colmap("mapper", deadline, "--database_path", database,
           "--image_path", str(image_dir), "--output_path", str(models))
    best_model, best_ups = None, []
    for model in sorted(models.iterdir()):
        if not model.is_dir():
            continue
        converted = work / f"model-{model.name}"
        converted.mkdir()
        colmap("model_converter", deadline, "--input_path", str(model),
               "--output_path", str(converted), "--output_type", "TXT")
        ups = camera_ups(converted / "images.txt")
        if len(ups) > len(best_ups):
            best_model, best_ups = model, ups
    if best_model is None or len(best_ups) / keyframes < MIN_REGISTERED_RATIO:
        raise ReconstructionError("insufficient_overlap", "The room could not be connected across enough views.")

    with (work / f"model-{best_model.name}" / "points3D.txt").open() as points:
        errors = [float(line.split(maxsplit=8)[7]) for line in points
                  if line.strip() and not line.startswith("#")]
    error = sum(errors) / len(errors) if errors else math.inf
    if len(errors) < MIN_POINTS or not math.isfinite(error) or error > MAX_REPROJECTION_ERROR:
        raise ReconstructionError("insufficient_overlap", "The matched views did not agree on enough points.")

    up = np.mean(best_ups, axis=0)
    length = np.linalg.norm(up)
    up = (up / length).tolist() if np.isfinite(length) and length > 0.1 else list(best_ups[0])
    metrics = {
        "keyframes": keyframes, "registeredFrames": len(best_ups),
        "registrationRatio": round(len(best_ups) / keyframes, 4),
        "triangulatedPoints": len(errors), "meanReprojectionErrorPx": round(error, 4),
    }
    return best_model, up, metrics


def cpu_sift_options() -> list[str]:
    """Force CPU SIFT. Without a GPU, COLMAP's default GPU SIFT can crash instead of
    falling back. COLMAP 4 renamed the options, so match the installed version."""
    try:
        text = subprocess.run(["colmap", "-h"], stdin=subprocess.DEVNULL, capture_output=True,
                              timeout=60, check=False).stdout.decode(errors="replace")
    except (OSError, subprocess.TimeoutExpired):
        text = ""
    version = re.search(r"COLMAP (\d+)\.", text)
    prefix = ("Feature", "Feature") if version and int(version.group(1)) >= 4 else ("Sift", "Sift")
    return [f"--{prefix[0]}Extraction.use_gpu", "0", f"--{prefix[1]}Matching.use_gpu", "0"]


def gpu_available() -> bool:
    if not shutil.which("nvidia-smi"):
        return False
    try:
        result = subprocess.run(["nvidia-smi", "-L"], stdin=subprocess.DEVNULL,
                                capture_output=True, timeout=20, check=False)
    except (OSError, subprocess.TimeoutExpired):
        return False
    return result.returncode == 0 and b"GPU" in result.stdout


def choose_backend() -> str:
    if BACKEND in ("gpu", "cpu"):
        return BACKEND
    if BACKEND != "auto":
        raise ReconstructionError("worker_unavailable", "Unknown reconstruction backend.")
    if gpu_available():
        return "gpu"
    from .cpu_dense import tools_available
    # Without OpenMVS, keep the GPU path so a CUDA-less host still reports worker_unavailable.
    return "cpu" if tools_available() else "gpu"


def ply_face_count(path: Path) -> int:
    with path.open("rb") as ply:
        while line := ply.readline(1024):
            if line.startswith(b"element face "):
                return int(line.split()[2])
            if line.rstrip() == b"end_header":
                break
    return 0


def dense_scene(work: Path, image_dir: Path, model: Path, deadline: float) -> Path:
    dense = work / "dense"
    colmap("image_undistorter", deadline, "--image_path", str(image_dir), "--input_path", str(model),
           "--output_path", str(dense), "--max_image_size", str(CAMERA_SIZE))
    colmap("patch_match_stereo", deadline, "--workspace_path", str(dense),
           "--PatchMatchStereo.max_image_size", str(CAMERA_SIZE), "--PatchMatchStereo.geom_consistency", "true")
    cloud = dense / "fused.ply"
    colmap("stereo_fusion", deadline, "--workspace_path", str(dense), "--input_type", "geometric",
           "--output_path", str(cloud))
    mesh = dense / "mesh.ply"
    colmap("poisson_mesher", deadline, "--input_path", str(cloud), "--output_path", str(mesh))
    faces = ply_face_count(mesh)
    if faces == 0:
        raise ReconstructionError("invalid_artifact", "The reconstruction did not produce a room mesh.")
    if faces > MAX_MESH_FACES:
        simplified = dense / "simplified.ply"
        colmap("mesh_simplifier", deadline, "--input_path", str(mesh), "--output_path", str(simplified),
               "--MeshSimplification.target_face_ratio", str(MAX_MESH_FACES / faces))
        mesh = simplified

    textured = dense / "textured"
    colmap("mesh_texturer", deadline, "--workspace_path", str(dense),
           "--input_path", str(mesh), "--output_path", str(textured), "--output_type", "BIN",
           "--MeshTextureMapping.texture_scale_factor", "0.5")
    return textured


def dense_scene_cpu(work: Path, image_dir: Path, model: Path, deadline: float) -> Path:
    from .cpu_dense import dense_scene_cpu as build
    dense = work / "dense"
    colmap("image_undistorter", deadline, "--image_path", str(image_dir), "--input_path", str(model),
           "--output_path", str(dense), "--max_image_size", str(CAMERA_SIZE))
    # OpenMVS 2.3 reads COLMAP's text model; COLMAP 4 writes binary with extra rig files.
    colmap("model_converter", deadline, "--input_path", str(dense / "sparse"),
           "--output_path", str(dense / "sparse"), "--output_type", "TXT")
    failure = ReconstructionError("reconstruction_failed", "The room could not be reconstructed on the CPU.")
    try:
        return build(dense, lambda args: command(args, deadline, failure), MAX_MESH_FACES, CAMERA_SIZE)
    except ValueError as exc:
        raise ReconstructionError("invalid_artifact", str(exc)) from exc


def validate_glb(asset: Path, deadline: float) -> int:
    invalid = ReconstructionError("invalid_artifact", "The generated tour is not a valid textured GLB.")
    if not asset.is_file() or not 20 < asset.stat().st_size <= MAX_BYTES:
        raise ReconstructionError("invalid_artifact", "The generated tour is missing or exceeds 40 MiB.")
    size = asset.stat().st_size
    try:
        with asset.open("rb") as file:
            magic, version, length, json_length, json_kind = struct.unpack("<4sIII4s", file.read(20))
            if magic != b"glTF" or version != 2 or length != size or json_kind != b"JSON" or json_length > size - 20:
                raise invalid
            document = json.loads(file.read(json_length))
        if (not document.get("scenes") or not document.get("meshes") or not document.get("textures")
                or not document.get("images") or not document.get("buffers")
                or any("uri" in entry for entry in document["images"] + document["buffers"])
                or not any(
                    "baseColorTexture" in material.get("pbrMetallicRoughness", {})
                    or "emissiveTexture" in material for material in document.get("materials", [])
                )):
            raise invalid
    except (ValueError, struct.error, TypeError, AttributeError) as exc:
        raise invalid from exc
    command(["gltf_validator", "--validate-resources", "--stdout", str(asset)], deadline, invalid)
    return size


def progress(stage: str, percent: int) -> None:
    print(json.dumps({"stage": stage, "progress": percent}), flush=True)


def reconstruct(video: Path, output: Path) -> None:
    started = time.monotonic()
    deadline = started + TIMEOUT_SECONDS
    video = video.resolve()
    output = output.absolute()
    if output.exists() and (not output.is_dir() or any(output.iterdir())):
        raise ReconstructionError("reconstruction_failed", "Use an absent or empty output directory.")
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix=".rentcheck-reconstruction-", dir=output.parent) as tmp:
        work = Path(tmp)
        staged = work / "artifacts"
        staged.mkdir()
        normalized, images = work / "normalized.mp4", work / "images"

        progress("normalizing", 5)
        duration = prepare_video(video, normalized, deadline)
        progress("extracting_frames", 15)
        keyframes = overlapping_frames(normalized, images)
        normalized.unlink()

        progress("estimating_cameras", 25)
        backend = choose_backend()
        if backend == "cpu":
            model, up, metrics = sparse_scene(work, images, keyframes, deadline, cpu=True)
        else:
            model, up, metrics = sparse_scene(work, images, keyframes, deadline)
        progress("building_mesh", 50)
        textured = (dense_scene_cpu if backend == "cpu" else dense_scene)(work, images, model, deadline)

        progress("exporting_glb", 90)
        asset = staged / "tour.glb"
        command([
            "blender", "--background", "--factory-startup", "--disable-autoexec", "--python-exit-code", "1",
            "--python", str(SCRIPT_DIR / "export_tour.py"), "--", str(textured), str(asset), *map(str, up),
        ], deadline, ReconstructionError("invalid_artifact", "The textured room could not be exported."))
        asset_size = validate_glb(asset, deadline)
        manifest = {
            "schemaVersion": 1, "assetKind": "textured_mesh", "scale": "unverified",
            "pipelineVersion": "rentcheck-colmap-1" if backend == "gpu" else "rentcheck-openmvs-cpu-1",
            "backend": backend,
            "tools": {"colmap": "4.0.1", "blender": "4.5.3", "gltfValidator": "2.0.0-dev.3.10",
                      **({"openmvs": "2.3.0"} if backend == "cpu" else {})},
            "metrics": {
                **metrics, "inputDurationSec": round(duration, 3), "assetBytes": asset_size,
                "processingSeconds": round(time.monotonic() - started, 2),
            },
        }
        (staged / "tour.json").write_text(json.dumps(manifest, indent=2, allow_nan=False) + "\n")
        staged.rename(output)
    progress("complete", 100)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("video", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    try:
        reconstruct(args.video, args.output)
    except ReconstructionError as exc:
        print(json.dumps({"code": exc.code, "message": str(exc)}), file=sys.stderr)
        return 1
    except Exception:
        print(json.dumps({
            "code": "reconstruction_failed", "message": "The reconstruction worker could not complete the tour.",
        }), file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
