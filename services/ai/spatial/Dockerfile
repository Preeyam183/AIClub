# syntax=docker/dockerfile:1
# Official Linux amd64 CUDA image built from the COLMAP 4.0.1 release commit.
FROM colmap/colmap:20260315.6420@sha256:b122017aa1e932de87c2c69214180ca78d55ee816dbf19bb4e23b19f8b47890e

ENV DEBIAN_FRONTEND=noninteractive QT_QPA_PLATFORM=offscreen PYTHONUNBUFFERED=1
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl ffmpeg \
        libx11-6 libxi6 libxrender1 libxfixes3 libxxf86vm1 libxkbcommon0 \
        python3-numpy python3-opencv xz-utils \
    && rm -rf /var/lib/apt/lists/*

RUN curl -fSL -o /tmp/blender.tar.xz \
        https://download.blender.org/release/Blender4.5/blender-4.5.3-linux-x64.tar.xz \
    && printf '%s  %s\n' 975c58fcb244273838534bba771e64ad87739216b0f9b39a888531a49a72d845 /tmp/blender.tar.xz | sha256sum -c - \
    && mkdir /opt/blender \
    && tar -xJf /tmp/blender.tar.xz -C /opt/blender --strip-components=1 \
    && ln -s /opt/blender/blender /usr/local/bin/blender \
    && rm /tmp/blender.tar.xz

RUN curl -fSL -o /tmp/validator.tar.xz \
        https://github.com/KhronosGroup/glTF-Validator/releases/download/2.0.0-dev.3.10/gltf_validator-2.0.0-dev.3.10-linux64.tar.xz \
    && printf '%s  %s\n' 168eba887964125abe17ae97899b38d0b3cfd73c266c78424c194929ddcbc522 /tmp/validator.tar.xz | sha256sum -c - \
    && tar -xJf /tmp/validator.tar.xz -C /usr/local/bin gltf_validator \
    && rm /tmp/validator.tar.xz

RUN colmap -h | grep -F 'COLMAP 4.0.1' \
    && blender --version | grep -F 'Blender 4.5.3' \
    && ffprobe -version \
    && /usr/bin/python3 -c 'import cv2, numpy'

WORKDIR /opt/rentcheck-reconstruction
COPY services/ai/spatial/frames.py services/ai/spatial/reconstruct.py services/ai/spatial/export_tour.py services/ai/spatial/
COPY --chmod=755 services/ai/spatial/rentcheck-reconstruct /usr/local/bin/
ENTRYPOINT ["/opt/nvidia/nvidia_entrypoint.sh", "rentcheck-reconstruct"]
