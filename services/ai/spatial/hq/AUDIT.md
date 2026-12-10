# 3D reconstruction audit and HQ pipeline (Dec 10, 2026)

Audited branch: `rentcheck/dec9-integration` (includes `cv/cpu-reconstruction`).
The production worker (`reconstruct.py`, `cpu_dense.py`, Dockerfiles) is unchanged.
The HQ path lives in `services/ai/spatial/hq/` and runs on a GPU pod.

## Findings in the production pipeline

| Area | Current setting | Effect on quality | HQ path |
| --- | --- | --- | --- |
| Input size | `MAX_BYTES` 40 MiB | A 30 to 45 s 4K iPhone clip (200 to 300 MB) is rejected | No cap; original file |
| Resolution | `CAMERA_SIZE` 1600 for video, frames, undistortion, PatchMatch | 4K detail thrown away before any processing | Full resolution (3840) |
| Re-encode | ffmpeg x264 CRF 18 before frame extraction | Extra compression generation on every frame | Decode original once, JPEG q95 |
| HDR | Not handled | iPhone HLG/Dolby Vision frames look grey or washed out | Tone-mapped to BT.709 |
| Frame rate | 3 fps time windows | About 90 frames for 30 s; thin overlap on turns | 6 fps sharpest-per-window, blur filter |
| SIFT | Default (8192 features, peak 0.0067, 1600 px) | Few keypoints on plain walls | 16384 features, peak 0.004, GPU, 3840 px |
| Camera model | SIMPLE_RADIAL | One distortion term only | OPENCV (k1, k2, p1, p2), BA-refined |
| Matching | Sequential, overlap 10, no loop detection | No loop closure; drift when the walk returns | Exhaustive GPU + guided matching (<= 400 frames) |
| Mapper | Incremental only, largest model kept | Splits into sub-models on weak links | Incremental, falls back to global (GLOMAP) under 90% |
| Dense (GPU) | COLMAP PatchMatch at 1600, Poisson mesh | Blobby surfaces, holes on walls | OpenMVS CUDA depth maps at 3840, 8 views |
| Mesh cap | 100,000 faces | Furniture edges rounded | 600,000 faces (configurable) |
| Texture | COLMAP mesh_texturer at scale 0.5 / OpenMVS 4096 at level 1 | Half-resolution textures | OpenMVS TextureMesh level 0, 8192 atlas |
| OpenMVS version | 2.3.0 + fortify patch (correct) | 2.4.0 textures are scrambled (verified: colour error 125 vs 14) | Pinned 2.3.0 commit + same patch, CUDA on |
| Multi-atlas | Handled in cpu_dense (good) | Single-atlas readers paint black/orange faces | Reuses `read_openmvs_ply`, packs all atlases |
| Plain walls | Not addressed | Missing walls (MVS cannot match blank surfaces) | Depth Anything V2 metric + TSDF variant |
| Splat | None in production | | gsplat 30k steps, antialiased, absgrad, sparse depth loss |
| Fly-through | gsplat `interp` path, 1 frame per camera | About 1 s, jittery | Smoothed, constant-speed 20 s at 1080p30 |

## What runs on the GPU (checked, not assumed)

| Stage | GPU? |
| --- | --- |
| COLMAP SIFT extraction and matching (pycolmap-cuda12 4.2.1, `has_cuda=True`) | Yes |
| COLMAP mapper and bundle adjustment | CPU (Ceres); `ba_use_gpu` requested where the build supports it |
| COLMAP PatchMatch | GPU only (not used in HQ; OpenMVS replaces it) |
| OpenMVS DensifyPointCloud (built with `OpenMVS_USE_CUDA=ON`, sm_89) | Yes (depth maps) |
| OpenMVS ReconstructMesh, RefineMesh, TextureMesh | CPU, multi-threaded (32 cores on the pod) |
| Depth Anything V2 | Yes (fp16) |
| TSDF fusion (Open3D pip build) | CPU |
| gsplat training and rendering | Yes |

## Remaining risks

* Exhaustive matching is O(n^2): about 250 frames is fine on an L40S; over 400 switches to sequential.
* The depth/TSDF mesh is smoother than MVS geometry. Both GLBs are produced; pick per room.
* `scale` is unverified (COLMAP units). Real-world scale needs a known measurement.
* HQ GLBs are larger than the production 40 MiB / 100k-face contract. Uploading them to the
  live tour backend would need that contract raised or a decimated export.

## Run of Dec 10 (IMG_1126.MOV, SC&I hallway and lounge, 91 s iPhone HLG video)

What was produced and how it checked out:

* Frames: 338 tone mapped frames at 4 fps, 1080x1920.
* SfM: GLOMAP (global mapper) registered 338/338 frames, 121k points, mean reprojection error 0.63 px.
  The incremental mapper split the walk into two models and was dropped for this capture.
* Splat (gsplat, 30k steps, absgrad, antialiased, depth loss): held out PSNR 33.1, SSIM 0.947, LPIPS 0.125, 2.79M Gaussians.
* Fly-through: render_path.py with light path smoothing (sigma 0.006, rot 0.01) and the automatic bad frame filter
  (near-lens floaters, low alpha, low detail); trimmed to the clean 22 s with fades.
* GLB: OpenMVS dense, mesh, refine; crop_mesh.py to 2 units around the camera path (82% of the refined mesh was an
  outer junk shell); TextureMesh on scene_dense.mvs with --decimate 0.999; export_glb.py with
  --up-from-cams --scale 1.513 --cams dense/sparse --cutaway 1.7 → 352,977 triangles, one 8K texture, 10.2 x 3.2 x 9.5 m.
  Scale: Depth Anything metric scale (median of 327 frames) put the phone at 4.5 m eye height, so the final scale was
  calibrated to a 1.45 m eye height instead. Treat absolute metres as approximate (about ±15%).

Bugs found and fixed during the run:

* cgroup allowed 27 CPUs while nproc reported 256 → 320 thread oversubscription. run_hq.sh now reads cpu.max.
* venv-depth torchvision mismatch (torchvision::nms missing) → installed torchvision 0.29.2+cu132.
* Open3D 0.20 ScalableTSDFVolume extracts an empty mesh; the tensor VoxelBlockGrid crashed on CUDA and segfaulted on CPU
  at 2 cm voxels. The Depth Anything TSDF branch (stage 3c) therefore produced no mesh. Remaining work.
* TextureMesh orange empty colour faces and spikes are now removed in export_glb.py (clean_faces).
* Up vector from mean camera down vectors was tilted by phone pitch; up_from_path() fits the plane of the walk instead.

## Automated re-run (Dec 10, 09:16 UTC)

run_hq.sh now performs every step that was done by hand above. Verified on the same capture with
`HQ_FROM_MODEL=<GLOMAP model> HQ_RESUME=1` (reusing the finished splat and refined mesh): exit 0, crop radius
1.7x median view depth = 2.07 units (435k of 2.43M faces kept), GLB 342,088 triangles, floor found from upward
facing surfaces, eye height 1.45 m gives 1.75 m per unit, ceiling cut 64,705 faces, floor plans and fly-through
written. A fresh pod is prepared with setup_pod.sh (re-run it after every pod restart).
