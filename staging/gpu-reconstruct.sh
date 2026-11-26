#!/bin/sh
set -eu

if [ "$#" -ne 2 ]; then
  echo 'Usage: gpu-reconstruct.sh ABSOLUTE_VIDEO_PATH ABSOLUTE_OUTPUT_DIRECTORY' >&2
  exit 2
fi

image="${TOUR_RECONSTRUCTION_IMAGE:?Set TOUR_RECONSTRUCTION_IMAGE to the built revision}"
video_extension="${1##*.}"
docker run --rm --platform linux/amd64 --gpus all --network none \
  --user "$(id -u):$(id -g)" --env HOME=/tmp \
  --mount "type=bind,source=$1,target=/input/video.$video_extension,readonly" \
  --mount "type=bind,source=$2,target=/output" \
  "$image" "/input/video.$video_extension" /output/result
mv "$2/result/tour.glb" "$2/result/tour.json" "$2/"
rmdir "$2/result"
