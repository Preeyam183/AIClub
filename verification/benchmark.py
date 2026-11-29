"""Run the technical portion of the held-out reconstruction benchmark."""

import argparse
import json
from pathlib import Path
import re
import subprocess
import time

MAX_BYTES = 40 * 1024 * 1024
TIME_LIMIT = 30 * 60


def parse_cases(path):
    cases = json.loads(path.read_text())
    identifiers = [case["id"] for case in cases]
    if "repeat" in identifiers or len(set(identifiers)) != len(identifiers) or any(
        not re.fullmatch(r"[a-z0-9][a-z0-9_-]{0,63}", name) for name in identifiers
    ):
        raise ValueError("Case IDs must be unique and consist of URL-safe lowercase characters.")
    candidates = [case for case in cases if not case.get("expectedError")]
    if len(candidates) != 5 or len({case["propertyId"] for case in candidates}) != 5:
        raise ValueError("Provide five held-out walkthroughs from distinct properties.")
    failures = {case["expectedError"] for case in cases if case.get("expectedError")}
    if not {"invalid_video", "insufficient_overlap"}.issubset(failures):
        raise ValueError("Add corrupt-video and insufficient-overlap negative cases.")
    return cases


def failure_code(stderr):
    for line in reversed(stderr.splitlines()):
        try:
            detail = json.loads(line)
        except json.JSONDecodeError:
            continue
        if isinstance(detail, dict) and isinstance(detail.get("code"), str):
            return detail["code"]
    return "unknown_failure"


def run_case(case, media_dir, out_dir, reconstruct, validator):
    source = (media_dir / case["video"]).resolve()
    if not source.is_relative_to(media_dir) or not source.is_file():
        raise ValueError(f"Fixture missing or outside corpus: {case['id']}")
    out_dir.mkdir()
    started = time.monotonic()
    result = {"id": case["id"], "expectedError": case.get("expectedError")}
    try:
        process = subprocess.run(
            [reconstruct, str(source), str(out_dir)],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.PIPE,
            text=True,
            errors="replace",
            timeout=TIME_LIMIT,
            check=False,
        )
    except subprocess.TimeoutExpired:
        return {**result, "seconds": TIME_LIMIT, "passed": False, "outcome": "processing_timeout"}
    result["seconds"] = round(time.monotonic() - started, 3)
    glb = out_dir / "tour.glb"
    manifest = out_dir / "tour.json"
    if process.returncode:
        code = failure_code(process.stderr)
        passed = code == result["expectedError"] and not glb.exists() and not manifest.exists()
        return {**result, "passed": passed, "outcome": code}
    if result["expectedError"]:
        return {**result, "passed": False, "outcome": "unexpected_success"}
    if not glb.is_file() or not manifest.is_file():
        return {**result, "passed": False, "outcome": "missing_output"}
    try:
        metadata = json.loads(manifest.read_text())
    except json.JSONDecodeError:
        return {**result, "passed": False, "outcome": "invalid_manifest"}
    if not isinstance(metadata, dict) or (
        metadata.get("schemaVersion"), metadata.get("assetKind"), metadata.get("scale")
    ) != (1, "textured_mesh", "unverified") or not isinstance(metadata.get("metrics"), dict):
        return {**result, "passed": False, "outcome": "invalid_manifest"}
    result["metrics"] = metadata["metrics"]
    result["bytes"] = glb.stat().st_size
    if not 0 < result["bytes"] <= MAX_BYTES:
        return {**result, "passed": False, "outcome": "invalid_asset_size"}
    try:
        gltf = subprocess.run(
            [validator, "--stdout", str(glb)], capture_output=True, text=True,
            timeout=60, check=False,
        )
        report = json.loads(gltf.stdout)
    except (subprocess.TimeoutExpired, json.JSONDecodeError):
        return {**result, "passed": False, "outcome": "validator_failed"}
    issues = report.get("issues", {})
    resources = report.get("info", {}).get("resources", [])
    passed = gltf.returncode == 0 and issues.get("numErrors") == 0 and all(
        not resource.get("uri") or resource["uri"].startswith("data:") for resource in resources
    )
    return {**result, "passed": passed, "outcome": "valid_glb" if passed else "invalid_glb"}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("fixtures", type=Path, help="Private JSON corpus manifest")
    parser.add_argument("output", type=Path, help="New private directory for models and results")
    parser.add_argument("--reconstruct", default="rentcheck-reconstruct")
    parser.add_argument("--validator", default="gltf_validator")
    args = parser.parse_args()
    cases = parse_cases(args.fixtures)
    args.output.mkdir(mode=0o700, parents=True, exist_ok=False)
    output = args.output.resolve()
    media_dir = args.fixtures.resolve().parent
    results = [
        run_case(case, media_dir, output / case["id"], args.reconstruct, args.validator)
        for case in cases
    ]
    positive = [case for case in results if not case["expectedError"]]
    successful = [case for case in positive if case["passed"]]
    repeat = None
    if successful:
        seed = next(case for case in cases if case["id"] == successful[0]["id"])
        repeat = run_case(seed, media_dir, output / "repeat", args.reconstruct, args.validator)
    passed = (
        len(successful) >= 4 and all(case["passed"] for case in results if case["expectedError"])
        and repeat is not None and repeat["passed"]
    )
    report = {"technicalGatePassed": passed, "cases": results, "repeat": repeat}
    (output / "technical-report.json").write_text(json.dumps(report, indent=2) + "\n")
    print(f"{len(successful)}/{len(positive)} held-out clips passed technical checks")
    return 0 if passed else 1


if __name__ == "__main__":
    raise SystemExit(main())
