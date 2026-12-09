import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import cv2
import numpy as np

from . import cpu_dense, export_tour, reconstruct


def write_openmvs_ply(path: Path, texture: str, vertices, faces, uvs, texnumber=None):
    """Write a PLY the way OpenMVS 2.3's TextureMesh does."""
    header = ["ply", "format binary_little_endian 1.0", f"comment TextureFile {texture}",
              f"element vertex {len(vertices)}", "property float32 x", "property float32 y",
              "property float32 z", f"element face {len(faces)}",
              "property list uint8 uint32 vertex_indices", "property list uint8 float32 texcoord"]
    fields = [("n", "u1"), ("v", "<u4", (3,)), ("m", "u1"), ("uv", "<f4", (6,))]
    if texnumber is not None:
        header.append("property int32 texnumber")
        fields.append(("t", "<i4"))
    header.append("end_header")
    rows = np.zeros(len(faces), np.dtype(fields))
    rows["n"], rows["v"], rows["m"], rows["uv"] = 3, faces, 6, np.asarray(uvs).reshape(-1, 6)
    if texnumber is not None:
        rows["t"] = texnumber
    with path.open("wb") as f:
        f.write(("\n".join(header) + "\n").encode())
        np.asarray(vertices, "<f4").tofile(f)
        rows.tofile(f)


class CpuDenseTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)

    def tearDown(self):
        self.tmp.cleanup()

    def test_openmvs_ply_becomes_colmap_layout_export_tour_reads(self):
        cv2.imwrite(str(self.dir / "room0.png"), np.full((8, 16, 3), (0, 0, 255), np.uint8))
        vertices = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]]
        faces = [[0, 1, 2], [0, 2, 3]]
        uvs = [[[0.1, 0.1], [0.9, 0.1], [0.9, 0.9]], [[0.1, 0.1], [0.9, 0.9], [0.1, 0.9]]]
        write_openmvs_ply(self.dir / "room.ply", "room0.png", vertices, faces, uvs)

        cpu_dense.write_colmap_ply(*cpu_dense.read_openmvs_ply(self.dir / "room.ply"), self.dir / "out")
        v, f, uv = export_tour.read_mesh(self.dir / "out" / "mesh.ply")
        self.assertEqual((len(v), len(f)), (4, 2))
        np.testing.assert_allclose(uv, np.asarray(uvs, np.float32), atol=1e-6)

    def test_several_atlases_are_packed_into_one_texture(self):
        cv2.imwrite(str(self.dir / "a.png"), np.full((20, 10, 3), (0, 0, 255), np.uint8))   # red
        cv2.imwrite(str(self.dir / "b.png"), np.full((10, 30, 3), (255, 0, 0), np.uint8))   # blue
        vertices = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 1]]
        faces = [[0, 1, 2], [1, 3, 2]]
        uvs = [[[0.2, 0.2], [0.8, 0.2], [0.5, 0.8]]] * 2
        write_openmvs_ply(self.dir / "room.ply", "a.png", vertices, faces, uvs, texnumber=[0, 1])
        text = (self.dir / "room.ply").read_bytes().replace(
            b"comment TextureFile a.png\n", b"comment TextureFile a.png\ncomment TextureFile b.png\n")
        (self.dir / "room.ply").write_bytes(text)

        cpu_dense.write_colmap_ply(*cpu_dense.read_openmvs_ply(self.dir / "room.ply"), self.dir / "out")
        atlas = cv2.imread(str(self.dir / "out" / "texture.png"))
        _, _, uv = export_tour.read_mesh(self.dir / "out" / "mesh.ply")
        self.assertEqual(atlas.shape[:2], (20, 40))
        h, w = atlas.shape[:2]
        colors = [atlas[int((1 - c[1]) * h), int(c[0] * w)] for c in uv.mean(axis=1)]
        self.assertEqual([tuple(c) for c in colors], [(0, 0, 255), (255, 0, 0)])

    def test_faces_without_texture_are_dropped_like_colmap(self):
        cv2.imwrite(str(self.dir / "t.png"), np.full((4, 4, 3), 200, np.uint8))
        vertices = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 1]]
        faces = [[0, 1, 2], [1, 3, 2]]
        uvs = [[[0.2, 0.2], [0.8, 0.2], [0.5, 0.8]], [[0, 0], [0, 0], [0, 0]]]
        write_openmvs_ply(self.dir / "room.ply", "t.png", vertices, faces, uvs)

        cpu_dense.write_colmap_ply(*cpu_dense.read_openmvs_ply(self.dir / "room.ply"), self.dir / "out")
        _, f, _ = export_tour.read_mesh(self.dir / "out" / "mesh.ply")
        self.assertEqual(len(f), 1)


class BackendChoiceTests(unittest.TestCase):
    def test_explicit_backend_wins(self):
        for value in ("gpu", "cpu"):
            with patch.object(reconstruct, "BACKEND", value):
                self.assertEqual(reconstruct.choose_backend(), value)

    def test_auto_prefers_gpu_then_openmvs_then_falls_back_to_gpu(self):
        with patch.object(reconstruct, "BACKEND", "auto"):
            with patch.object(reconstruct, "gpu_available", return_value=True):
                self.assertEqual(reconstruct.choose_backend(), "gpu")
            with patch.object(reconstruct, "gpu_available", return_value=False), \
                    patch.object(cpu_dense, "tools_available", return_value=True):
                self.assertEqual(reconstruct.choose_backend(), "cpu")
            # No GPU and no OpenMVS: keep the GPU path so the host reports worker_unavailable.
            with patch.object(reconstruct, "gpu_available", return_value=False), \
                    patch.object(cpu_dense, "tools_available", return_value=False):
                self.assertEqual(reconstruct.choose_backend(), "gpu")

    def test_unknown_backend_is_rejected(self):
        with patch.object(reconstruct, "BACKEND", "tpu"):
            with self.assertRaises(reconstruct.ReconstructionError) as caught:
                reconstruct.choose_backend()
        self.assertEqual(caught.exception.code, "worker_unavailable")

    def test_cpu_sift_options_match_colmap_version(self):
        class Done:
            def __init__(self, text):
                self.stdout = text.encode()
        with patch.object(reconstruct.subprocess, "run", return_value=Done("COLMAP 4.0.1 -- Structure")):
            self.assertEqual(reconstruct.cpu_sift_options(),
                             ["--FeatureExtraction.use_gpu", "0", "--FeatureMatching.use_gpu", "0"])
        with patch.object(reconstruct.subprocess, "run", return_value=Done("COLMAP 3.9.1 -- Structure")):
            self.assertEqual(reconstruct.cpu_sift_options(),
                             ["--SiftExtraction.use_gpu", "0", "--SiftMatching.use_gpu", "0"])


if __name__ == "__main__":
    unittest.main()
