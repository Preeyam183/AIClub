#!/bin/bash
# RentCheck HQ reconstruction (GPU). Separate from the production worker
# (reconstruct.py), which is unchanged and remains the fallback.
#
#   bash run_hq.sh VIDEO OUT_DIR
#
# Stages (wall-clock logged to OUT_DIR/timings.txt):
#   1 frames    full-res keyframes, HDR tone-mapped           (CPU)
#   2 sfm       COLMAP GPU SIFT + matching, GLOMAP global mapping (incremental fallback)
#   3a splat    gsplat 30k steps + filtered smooth fly-through (GPU, background)
#   3b mvs      OpenMVS CUDA depth maps -> mesh -> refine -> crop to the walked space
#               -> texture -> GLB (levelled, eye-height scale, ceiling cutaway) -> floor plans
#   3c depth    Depth Anything V2 + TSDF mesh (off unless HQ_DEPTH=1: crashes in Open3D 0.20)
#
# Knobs: HQ_FPS (6), HQ_FACES (600000), HQ_EYE_HEIGHT (1.45 m), HQ_CROP (1.7x median view depth),
#        HQ_CUTAWAY (1.7 x eye height), HQ_TITLE (floor plan title), HQ_SKIP_FRAMES, HQ_FROM_MODEL,
#        HQ_RESUME=1 (reuse a finished splat and refined mesh; reruns the later steps only).
# Environments: system python (gsplat, cv2), /workspace/venv-colmap (pycolmap-cuda12),
# /workspace/venv-depth (transformers, open3d, pycolmap). OpenMVS 2.3.0 in /workspace/omvs/build/bin.
set -euo pipefail
VIDEO=$(readlink -f "$1"); OUT=$(readlink -m "$2")
HQ=$(cd "$(dirname "$0")" && pwd)
OMVS=/workspace/omvs/build/bin
W=$OUT/work; mkdir -p "$W" "$OUT"
T=$OUT/timings.txt; touch "$T"
stage() { echo "$(date +%T) $*" | tee -a "$T"; }
# CPUs this container may actually use. On RunPod, nproc shows every host core (256 here)
# while the cgroup allows ~27; tools that start one thread per visible core get throttled hard
# (COLMAP mapping took ~1 h instead of minutes). Cap every thread pool to the real limit.
cpu_limit() {
  local q p n v; v=$(nproc)
  if [ -r /sys/fs/cgroup/cpu.max ]; then read -r q p < /sys/fs/cgroup/cpu.max
  elif [ -r /sys/fs/cgroup/cpu/cpu.cfs_quota_us ]; then q=$(cat /sys/fs/cgroup/cpu/cpu.cfs_quota_us); p=$(cat /sys/fs/cgroup/cpu/cpu.cfs_period_us); fi
  if [ -z "${q:-}" ] || [ "$q" = max ] || [ "$q" -le 0 ]; then echo "$v"; return; fi
  n=$(( q / p )); [ "$n" -lt 1 ] && n=1; [ "$n" -gt "$v" ] && n=$v; echo "$n"
}
THREADS=$(cpu_limit)
export OMP_NUM_THREADS=$THREADS MKL_NUM_THREADS=$THREADS OPENBLAS_NUM_THREADS=$THREADS NUMEXPR_NUM_THREADS=$THREADS HQ_THREADS=$THREADS
export HF_HUB_ENABLE_HF_TRANSFER=0

stage "1 frames start"
if [ "${HQ_SKIP_FRAMES:-0}" = 1 ] && [ -s "$OUT/frames.json" ]; then echo "reusing frames"; else
python "$HQ/frames_hq.py" "$VIDEO" "$W/images" --fps "${HQ_FPS:-6}" | tee "$OUT/frames.json"
fi
stage "1 frames done ($(ls "$W/images" | wc -l) frames)"

stage "2 sfm start"
if [ -n "${HQ_FROM_MODEL:-}" ]; then
/workspace/venv-colmap/bin/python "$HQ/sfm_hq.py" "$W/images" "$W" --from-model "$HQ_FROM_MODEL" given | tee "$OUT/sfm.json"
else
/workspace/venv-colmap/bin/python "$HQ/sfm_hq.py" "$W/images" "$W" | tee "$OUT/sfm.json"
fi
UP=$(python -c "import json;print(*json.load(open('$W/sfm.json'))['up'])")
WIDTH=$(python -c "import json;print(json.load(open('$OUT/frames.json'))['width'])")
stage "2 sfm done (up=$UP)"

# ---- 3a Gaussian splat in the background --------------------------------------
FACTOR=1; [ "$WIDTH" -gt 2200 ] && FACTOR=2      # 4K -> train at 1920 px (sharper per step, fits 30k steps)
(
  stage "3a splat start (data factor $FACTOR)"
  cd /workspace/gsplat/examples
  [ "${HQ_RESUME:-0}" = 1 ] && [ -s "$W/splat/ckpts/ckpt_29999_rank0.pt" ] && echo "reusing splat" > "$OUT/splat_train.log" || \
  python simple_trainer.py default --data-dir "$W/splat_data" --data-factor $FACTOR \
    --result-dir "$W/splat" --max-steps 30000 --save-steps 30000 --ply-steps 30000 \
    --eval-steps 30000 --save-ply --disable-viewer --antialiased --depth-loss \
    --strategy.absgrad --strategy.grow-grad2d 0.0008 > "$OUT/splat_train.log" 2>&1
  python "$HQ/render_path.py" "$W/splat/ckpts/ckpt_29999_rank0.pt" "$W/splat_data" \
    "$OUT/flythrough.mp4" --seconds 45 --max-side 1920 --sigma 0.006 --rot-sigma 0.01 >> "$OUT/splat_train.log" 2>&1
  cp "$W/splat/ply/point_cloud_29999.ply" "$OUT/room_splat.ply"
  cp "$W/splat/stats/val_step29999.json" "$OUT/splat_metrics.json" 2>/dev/null || true
  stage "3a splat done"
) &
SPLAT=$!

# ---- 3b OpenMVS geometry (failure here does not stop 3c or the splat) -----------
run_mvs() {
M=$W/mvs; mkdir -p "$M"; cd "$M"
stage "3b mvs start"
if [ "${HQ_RESUME:-0}" = 1 ] && [ -s scene_refined.ply ] && [ -s scene_dense.mvs ]; then
  echo "reusing scene_dense.mvs and scene_refined.ply"
else
$OMVS/InterfaceCOLMAP -i "$W/dense" -o scene.mvs --image-folder "$W/dense/images" -w "$M" -v 1 > mvs.log 2>&1 || return 1
$OMVS/DensifyPointCloud scene.mvs -w "$M" --resolution-level 0 --max-resolution 3840 --min-resolution 1024 \
  --number-views 8 --max-threads $THREADS -v 1 >> mvs.log 2>&1 || return 1
stage "3b densify done"
$OMVS/ReconstructMesh scene_dense.mvs -w "$M" --remove-spurious 30 --close-holes 50 --smooth 2 \
  --max-threads $THREADS -v 1 >> mvs.log 2>&1 || return 1
$OMVS/RefineMesh scene_dense.mvs -m scene_dense_mesh.ply -o scene_refined.mvs -w "$M" \
  --resolution-level 1 --scales 2 --max-face-area 16 --max-threads $THREADS -v 1 >> mvs.log 2>&1 \
  || cp scene_dense_mesh.ply scene_refined.ply
fi
stage "3b mesh+refine done"
# OpenMVS meshes a walk-through as an unbounded scene: most of the refined mesh is a shell of
# noise outside the walls. Keep what lies near the walked path before spending the face budget.
/workspace/venv-depth/bin/python "$HQ/crop_mesh.py" scene_refined.ply "$W/dense/sparse" refined_crop.ply \
  "${HQ_CROP:-1.7x}" | tee "$OUT/crop.txt" || return 1
FACES=$(python -c "
import sys; sys.path.insert(0,'$HQ/..'); from cpu_dense import ply_face_count; from pathlib import Path
print(ply_face_count(Path('$M/refined_crop.ply')))")
# Never exactly 1.0: decimation also cleans the cut edges; TextureMesh aborts on the raw crop.
DEC=$(python -c "print(min(0.999, ${HQ_FACES:-600000}/max(1,$FACES)))")
$OMVS/TextureMesh scene_dense.mvs -m refined_crop.ply -o room_mvs.mvs -w "$M" --export-type ply \
  --resolution-level 0 --max-texture-size 8192 --decimate "$DEC" --max-threads $THREADS -v 1 >> mvs.log 2>&1 || return 1
/workspace/venv-colmap/bin/python "$HQ/export_glb.py" room_mvs.ply "$OUT/room.glb" --up $UP \
  --cams "$W/dense/sparse" --up-from-cams --eye-height "${HQ_EYE_HEIGHT:-1.45}" \
  --cutaway "${HQ_CUTAWAY:-1.7}" | tee "$OUT/glb.json" || return 1
stage "3b mvs glb done"
/workspace/venv-colmap/bin/python "$HQ/floorplan.py" "$OUT/room.glb" "$OUT/floorplan_photo.jpg" \
  "$OUT/floorplan_walls.png" --title "${HQ_TITLE:-RentCheck scan}" || stage "3b floor plan FAILED"
}
run_mvs || stage "3b mvs FAILED (see work/mvs/mvs.log)"

# ---- 3c Depth Anything + TSDF geometry ------------------------------------------
run_depth() {
M=$W/mvs
D=$W/depth; mkdir -p "$D"
stage "3c depth start"
/workspace/venv-depth/bin/python "$HQ/depth_tsdf.py" "$W/dense" "$D/tsdf_mesh.ply" --voxels "${HQ_VOXELS:-768}" | tee "$OUT/depth_tsdf.json" || return 1
cd "$M"
$OMVS/TextureMesh scene.mvs -m "$D/tsdf_mesh.ply" -o room_depth.mvs -w "$M" --export-type ply \
  --resolution-level 0 --max-texture-size 8192 --decimate "$(python -c "
import sys; sys.path.insert(0,'$HQ/..'); from cpu_dense import ply_face_count; from pathlib import Path
print(min(1.0, ${HQ_FACES:-600000}/max(1,ply_face_count(Path('$D/tsdf_mesh.ply')))))")" \
  --max-threads $THREADS -v 1 >> mvs.log 2>&1 || return 1
python "$HQ/export_glb.py" room_depth.ply "$OUT/room_depth.glb" --up $UP | tee "$OUT/glb_depth.json" || return 1
stage "3c depth glb done"
}
if [ "${HQ_DEPTH:-0}" = 1 ]; then
  run_depth || stage "3c depth FAILED (see depth_tsdf.json / work/mvs/mvs.log)"
fi

wait $SPLAT || stage "3a splat FAILED (see splat_train.log)"
stage "all done"
ls -la "$OUT"
