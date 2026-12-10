#!/bin/bash
# Set up a RunPod GPU pod for run_hq.sh. Safe to run again after every pod restart:
# a stopped pod keeps /workspace but loses apt and system pip packages, so those are
# reinstalled each time while the slow parts (OpenMVS build, venvs) are reused.
#
# Tested on: runpod/pytorch:1.0.2-cu1281-torch280-ubuntu2404, NVIDIA L40S (sm_89).
# Set CUDA_ARCH for other GPUs (86 = RTX 3090/A6000, 89 = L4/L40S/4090, 90 = H100).
#
#   bash setup_pod.sh            # about 15 min the first time, about 5 min after a restart
set -euxo pipefail
export DEBIAN_FRONTEND=noninteractive HF_HUB_ENABLE_HF_TRANSFER=0
CUDA_ARCH=${CUDA_ARCH:-89}
JOBS=$(( $(cat /sys/fs/cgroup/cpu.max 2>/dev/null | awk '$1!="max"{print int($1/$2)}') + 0 ))
[ "$JOBS" -gt 0 ] || JOBS=$(nproc)

apt-get update -qq
apt-get install -y -qq ffmpeg build-essential cmake git patch pkg-config libeigen3-dev \
  libboost-iostreams-dev libboost-program-options-dev libboost-system-dev libboost-serialization-dev \
  libboost-thread-dev libopencv-dev libcgal-dev libgmp-dev libmpfr-dev libpng-dev libjpeg-dev \
  libtiff-dev zlib1g-dev libglu1-mesa-dev libglew-dev libglfw3-dev libnanoflann-dev

# OpenMVS 2.3.0 pinned. 2.4.0's TextureMesh scrambles the UV atlas (colour error equal to random
# on our test scene), and 2.3.0 needs the fortify fix below or it aborts in Util.h.
if [ ! -x /workspace/omvs/build/bin/TextureMesh ]; then
  rm -rf /workspace/omvs && mkdir -p /workspace/omvs && cd /workspace/omvs
  git clone -q https://github.com/cdcseacave/VCG.git vcglib
  git init -q openMVS && cd openMVS
  git fetch -q --depth 1 https://github.com/cdcseacave/openMVS.git ce03889e2055a3d6cbcae9dd5a93b5eeea94b909
  git checkout -q FETCH_HEAD
  sed -i 's/_sntprintf(buf+len, 128,/_sntprintf(buf+len, 128-len,/' libs/Common/Util.h
  grep -q '128-len' libs/Common/Util.h
  cmake -S . -B ../build -DCMAKE_BUILD_TYPE=Release -DVCG_ROOT=/workspace/omvs/vcglib \
    -DOpenMVS_USE_CUDA=ON -DCMAKE_CUDA_ARCHITECTURES=$CUDA_ARCH -DOpenMVS_USE_PYTHON=OFF
  cmake --build ../build -j"$JOBS" --target InterfaceCOLMAP DensifyPointCloud ReconstructMesh RefineMesh TextureMesh
fi
! ldd /workspace/omvs/build/bin/TextureMesh | grep -q 'not found'

# COLMAP with CUDA (SIFT, matching, GLOMAP) in its own venv.
if [ ! -x /workspace/venv-colmap/bin/python ]; then
  python -m venv /workspace/venv-colmap
  /workspace/venv-colmap/bin/pip install -q pycolmap-cuda12==4.2.1 numpy opencv-python-headless pillow
fi
/workspace/venv-colmap/bin/python -c "import pycolmap; assert pycolmap.has_cuda; print('pycolmap', pycolmap.__version__)"

# gsplat 1.5.3 in the system python (lost on every restart).
cd /workspace && [ -d gsplat ] || git clone -q --depth 1 --branch v1.5.3 https://github.com/nerfstudio-project/gsplat.git
pip install -q gsplat==1.5.3
grep -vE 'fused-ssim|fused-bilagrid' gsplat/examples/requirements.txt > /tmp/req.txt
pip install -q -r /tmp/req.txt
pip install -q --no-build-isolation $(grep -E 'fused-ssim|fused-bilagrid' gsplat/examples/requirements.txt)
python -c "import gsplat, fused_ssim, imageio; print('gsplat', gsplat.__version__)"

# Depth Anything + Open3D venv (also hosts crop_mesh.py). The system pip cannot uninstall the image's
# packages, hence --ignore-installed; torchvision must match the torch that pip pulls in.
if [ ! -x /workspace/venv-depth/bin/python ]; then
  python -m venv --system-site-packages /workspace/venv-depth
  /workspace/venv-depth/bin/pip install -q --ignore-installed transformers==4.57.1 open3d accelerate \
    safetensors huggingface_hub tokenizers pycolmap opencv-python-headless
  TV=$(/workspace/venv-depth/bin/python -c 'import torch;print(torch.__version__.split("+")[0])')
  CU=$(/workspace/venv-depth/bin/python -c 'import torch;print("cu"+torch.version.cuda.replace(".",""))')
  /workspace/venv-depth/bin/pip install -q --index-url https://download.pytorch.org/whl/$CU "torch==$TV" torchvision
fi
/workspace/venv-depth/bin/python -c "import open3d, pycolmap, torchvision; print('venv-depth ok', open3d.__version__)"
echo SETUP_DONE
