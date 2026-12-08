#!/bin/sh
set -eu

if [ "$#" -ne 2 ]; then
  echo 'Usage: cpu-reconstruct.sh ABSOLUTE_VIDEO_PATH ABSOLUTE_OUTPUT_DIRECTORY' >&2
  exit 2
fi

# Same as gpu-reconstruct.sh, for the CPU image (Dockerfile.cpu) on a host without an NVIDIA GPU.
image="${TOUR_RECONSTRUCTION_IMAGE:?Set TOUR_RECONSTRUCTION_IMAGE to the built CPU revision}"
docker run --rm --platform linux/amd64 --network none \
  --user "$(id -u):$(id -g)" --env HOME=/tmp \
  --env RENTCHECK_RECONSTRUCTION_BACKEND=cpu \
  --mount "type=bind,source=$1,target=/input/video,readonly" \
  --mount "type=bind,source=$2,target=/output" \
  "$image" "/input/video" /output/result
mv "$2/result/tour.glb" "$2/result/tour.json" "$2/"
rmdir "$2/result"
