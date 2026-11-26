# One-room pilot acceptance

## Reconstruction benchmark

Use two consented development clips for tuning and record the final pipeline revision and settings before opening the held-out set. Prepare five eligible clips from separate properties, covering portrait or variable frame rate, a low-texture room, and a room with mirrors. Record four visible regions for each clip before looking at its generated asset. Use anonymized fixture IDs. Keep raw videos, generated assets, and project identifiers in private storage outside this repository.

Create a private JSON fixture list with seven or more entries. Each positive case uses `{"id":"room-a","propertyId":"property-a","video":"clips/room-a.mp4"}`. Include at least one case with `"expectedError":"invalid_video"` and one with `"expectedError":"insufficient_overlap"`. The video paths are relative to the JSON file. Add neither the two development clips nor their properties to the held-out set.

On the Linux/NVIDIA host, install the [Khronos glTF Validator CLI](https://github.com/KhronosGroup/glTF-Validator#command-line-tool-usage). Build the tagged image as described in the [staging runbook](../staging/README.md). From the reliability worktree, run the following with private absolute file and directory paths.

```sh
TOUR_RECONSTRUCTION_IMAGE=rentcheck-reconstruction:YOUR_BUILD_REVISION \
  python3 verification/benchmark.py /private/corpus/fixtures.json /private/results/run-01 \
  --reconstruct staging/gpu-reconstruct.sh
```

The technical report captures fixture IDs, elapsed time, GLB bytes, and emitted metrics. It checks the 30-minute and 40 MiB limits, the versioned manifest, Khronos validation, expected negative outcomes, and the repeat of one successful clip. Review the reported registration ratio, reprojection error, and point count alongside the actual model. Save the GPU model, image digest, and exact software revisions with the report.

For each candidate, open the GLB using RentCheck's Three.js viewer. Record viewer load, orbit/pan/zoom/reset, the number of visible regions out of four, and any major hole or disconnected geometry. A candidate passes visual review with at least three visible regions and no major defects. Count only cases passing both technical and visual review toward the four-of-five pilot gate. If tuning changes after the freeze, retain the previous results and use fresh held-out captures for sign-off.

## Staging workflow checks

| Check | Expected evidence |
| --- | --- |
| Real owner upload | Interrupted upload resumes, completion can be repeated, and one job goes from queued to ready on the GPU worker. |
| Owner preview and explicit publication | The owner can preview a ready candidate. A second account and a signed-out browser cannot read its job or preview. |
| Signed-out playback | A published revision loads in Three.js. Check keyboard and touch controls and confirm the photo gallery is available. |
| Replacement and visibility | Existing revision remains public during replacement until a new revision is published. Rented, unpublished, and deleted listings stop issuing public URLs. |
| Backend interruption | Stop a worker during a leased job and restart it. An expired attempt cannot commit results, and exhausted retries show a useful failure. |
| Negative cases | Corrupt and low-overlap clips yield actionable failures. A failed job never becomes public, and the gallery still loads. |

Record each staged check as passed, failed, or blocked with the exact revision and a reproducible observation. Release review requires both the benchmark and the staged checks.

## Repeat the local Auth and Storage smoke

Use a separate local Supabase project named `rentcheck-reliability-<suffix>` with unused ports and both migrations copied from the backend worktree. Start it with the Supabase CLI. From this worktree, after installing dependencies in the backend worktree with `uv sync --frozen`, run:

```sh
../backend/services/tour_backend/.venv/bin/python \
  verification/local_supabase_smoke.py /path/to/disposable-project
```

The smoke reads the disposable project's local connection details from the CLI without printing or storing them. It starts and stops its own API and stub worker. It sends only synthetic upload bytes and verifies the bundled GLB through real Auth, Storage, and TUS. Use `--supabase` to select a CLI binary or `--api-port` if port 18080 is in use. Stop the disposable project after testing. See [the recorded results](RESULTS.md).
