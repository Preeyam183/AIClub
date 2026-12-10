"""Unit tests for the HQ pipeline helpers that run without a GPU or OpenMVS.

python -m unittest services.ai.spatial.hq.test_hq   (from the repository root)
"""
import json
import struct
import sys
import tempfile
import unittest
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import export_glb  # noqa: E402
import frames_hq  # noqa: E402
import render_path  # noqa: E402
from depth_tsdf import scale_from_sparse  # noqa: E402


class FrameSelection(unittest.TestCase):
    def test_keeps_sharpest_per_window_and_drops_blur(self):
        scores = [1, 9, 2, 3, 8, 1, 0.5, 0.6, 0.4]
        self.assertEqual(frames_hq.select(scores, 3), [1, 4])      # window 3 best (0.6) is blurry

    def test_hdr_gets_tone_mapped(self):
        self.assertIn("tonemap", frames_hq.sdr_filter("arib-std-b67"))
        self.assertEqual(frames_hq.sdr_filter("bt709"), "")


class UpRotation(unittest.TestCase):
    def test_maps_up_to_plus_y(self):
        for up in ([0, -1, 0], [0.3, -0.9, 0.2], [0, 1, 0], [1, 0, 0]):
            R = export_glb.up_rotation(up)
            u = np.asarray(up, float) / np.linalg.norm(up)
            np.testing.assert_allclose(R @ u, [0, 1, 0], atol=1e-9)
            np.testing.assert_allclose(R @ R.T, np.eye(3), atol=1e-9)


class GlbWriter(unittest.TestCase):
    def test_self_contained_textured_glb(self):
        V = np.array([[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0]], np.float32)
        F = np.array([[0, 1, 2], [1, 3, 2]])
        UV = np.random.default_rng(0).random((2, 3, 2)).astype(np.float32)
        atlas = np.full((64, 64, 3), 200, np.uint8)
        data = export_glb.to_glb(V, F, UV, atlas)
        stats = export_glb.check_glb(data)
        self.assertEqual(stats["triangles"], 2)
        jl = struct.unpack("<I", data[12:16])[0]
        doc = json.loads(data[20:20 + jl])
        self.assertEqual(doc["images"][0]["mimeType"], "image/jpeg")
        tex = doc["accessors"][1]
        self.assertEqual(tex["count"], 6)

    def test_packs_multiple_atlases_side_by_side(self):
        import cv2
        with tempfile.TemporaryDirectory() as d:
            paths = []
            for i, (h, w) in enumerate([(32, 32), (16, 32)]):
                p = Path(d) / f"t{i}.png"
                cv2.imwrite(str(p), np.full((h, w, 3), 50 * (i + 1), np.uint8))
                paths.append(p)
            UV = np.array([[[0.5, 0.5]] * 3, [[0.5, 0.5]] * 3], np.float32)
            atlas, uv, ok = export_glb.pack_atlases(UV, np.array([0, 1]), paths)
            self.assertEqual(atlas.shape[:2], (32, 64))
            np.testing.assert_allclose(uv[0, 0], [0.25, 0.5])
            np.testing.assert_allclose(uv[1, 0], [0.75, 0.25])   # shorter atlas, bottom aligned
            self.assertTrue(ok.all())


class SmoothPath(unittest.TestCase):
    def test_constant_speed_and_shake_removed(self):
        n = 120
        t = np.linspace(0, np.pi, n)
        rng = np.random.default_rng(1)
        c2w = np.tile(np.eye(4), (n, 1, 1))
        c2w[:, 0, 3] = np.cos(t) + rng.normal(0, 0.02, n)
        c2w[:, 2, 3] = np.sin(t) + rng.normal(0, 0.02, n)
        path = render_path.smooth_path(c2w, 300)
        steps = np.linalg.norm(np.diff(path[:, :3, 3], axis=0), axis=1)
        self.assertLess(steps.std() / steps.mean(), 0.05)
        for m in path[::50]:
            np.testing.assert_allclose(m[:3, :3] @ m[:3, :3].T, np.eye(3), atol=1e-6)


class DepthScale(unittest.TestCase):
    def test_recovers_scale_and_reports_error(self):
        rng = np.random.default_rng(2)
        depth = rng.uniform(1, 4, (100, 100))
        uv = rng.uniform(0, 99, (200, 2))
        z = 2.5 * depth[uv[:, 1].astype(int), uv[:, 0].astype(int)]
        s, rel = scale_from_sparse(depth, uv, z)
        self.assertAlmostEqual(s, 2.5, places=6)
        self.assertLess(rel, 1e-6)
        self.assertEqual(scale_from_sparse(depth, uv[:5], z[:5]), (None, None))


if __name__ == "__main__":
    unittest.main()


def test_select_good_drops_wall_and_smear_frames():
    import render_path
    d = np.ones(200); d[50:60] = 0.01        # camera jammed into a wall
    g = np.ones(200); g[150:155] = 0.0       # featureless smear
    segs = render_path.select_good(d, g)
    assert segs == [(0, 42), (68, 142), (163, 200)]
    assert render_path.select_good(np.ones(50), np.ones(50)) == [(0, 50)]


def test_clean_faces_drops_orange_and_spikes():
    V = np.array([[0, 0, 0], [1, 0, 0], [0, 1, 0], [200, 0, 0]], float)
    F = np.array([[0, 1, 2]] * 30 + [[0, 1, 3]])
    atlas = np.zeros((10, 20, 3), np.uint8)
    atlas[:, 10:] = export_glb.EMPTY_BGR
    uv = np.zeros((31, 3, 2), np.float32)
    uv[:, :, 0] = 0.2
    uv[5, :, 0] = 0.8                      # face 5 samples the orange half
    keep, n_empty, n_spike = export_glb.clean_faces(V, F, uv, atlas)
    assert n_empty == 1 and n_spike == 1 and keep.sum() == 29 and not keep[5] and not keep[30]


def test_near_cameras_drops_far_shell():
    V = np.array([[0, 0, 0], [1, 0, 0], [0, 1, 0], [50, 0, 0], [51, 0, 0], [50, 1, 0]], float)
    F = np.array([[0, 1, 2], [3, 4, 5], [0, 1, 3]])
    keep = export_glb.near_cameras(V, F, [[0, 0, 0.5]], 5.0)
    assert keep.tolist() == [True, False, False]


def test_up_from_path_ignores_phone_pitch():
    rng = np.random.default_rng(0)
    C = np.c_[rng.uniform(-10, 10, 200), 1.4 + rng.normal(0, 0.02, 200), rng.uniform(-6, 6, 200)]
    up = export_glb.up_from_path(C, [0.3, 0.9, 0.1])       # pitched hint
    assert up[1] > 0.999



def test_floor_height_ignores_noise_below_the_floor():
    rng = np.random.default_rng(1)
    tris = []
    for x in range(20):                        # floor at y = 0.3: big upward-facing tiles
        for z in range(20):
            tris.append([[x, 0.3, z], [x, 0.3, z + 1], [x + 1, 0.3, z]])
    for _ in range(300):                       # noise well below the floor
        c = rng.uniform([-5, -4, -5], [25, -1, 25])
        tris.append([c, c + [0.05, 0, 0.02], c + [0.01, 0.03, 0.05]])
    for x in range(5):                         # a table top at 1.05
        tris.append([[x, 1.05, 5], [x, 1.05, 6], [x + 1, 1.05, 5]])
    P = np.array(tris, float)
    V = P.reshape(-1, 3)
    F = np.arange(len(V)).reshape(-1, 3)
    assert abs(export_glb.floor_height(V, F, below=1.7) - 0.3) < 0.05
