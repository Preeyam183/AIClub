import json
import shutil
import struct
import subprocess
import tempfile
import time
import unittest
from contextlib import redirect_stdout
from io import StringIO
from pathlib import Path
from unittest.mock import patch

import cv2
import numpy as np

from . import export_tour, frames, reconstruct


class ReconstructionTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.work = Path(tmp.name)
        self.deadline = time.monotonic() + 60

    def test_reconstruction_keeps_overlap_discarded_by_listing_mode(self):
        video = self.work / "overlap.avi"
        writer = cv2.VideoWriter(str(video), cv2.VideoWriter_fourcc(*"MJPG"), 30, (100, 100))
        self.assertTrue(writer.isOpened())
        rng = np.random.default_rng(42)
        frame = rng.integers(55, 200, (100, 100, 3), dtype=np.uint8)
        try:
            for _ in range(60):
                writer.write(frame)
        finally:
            writer.release()

        listing = frames.run(str(video), str(self.work / "listing"), "listing")
        reconstruction = frames.run(str(video), str(self.work / "recon"), "reconstruction")
        self.assertEqual(listing["kept"], 1)
        self.assertEqual(reconstruction["kept"], 6)
        self.assertEqual([r["source_frame"] for r in reconstruction["frames"]], list(range(0, 60, 10)))

    @unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("ffprobe"), "requires FFmpeg")
    def test_real_normalization_preserves_rotation_and_strips_audio(self):
        source = self.work / "source.mp4"
        rotated = self.work / "rotated.mov"
        normalized = self.work / "normalized.mp4"
        subprocess.run([
            "ffmpeg", "-nostdin", "-v", "error", "-f", "lavfi", "-i", "testsrc=size=160x100:rate=20",
            "-f", "lavfi", "-i", "sine=frequency=1000", "-t", "15", "-c:v", "libx264",
            "-pix_fmt", "yuv420p", "-c:a", "aac", str(source),
        ], check=True)
        subprocess.run([
            "ffmpeg", "-nostdin", "-v", "error", "-display_rotation:v:0", "90",
            "-i", str(source), "-c", "copy", str(rotated),
        ], check=True)

        self.assertEqual(reconstruct.prepare_video(rotated, normalized, self.deadline), 15)
        metadata = json.loads(subprocess.check_output([
            "ffprobe", "-v", "error", "-show_streams", "-of", "json", str(normalized),
        ]))
        stream, = metadata["streams"]
        self.assertEqual(stream["codec_type"], "video")
        self.assertEqual((stream["width"], stream["height"], stream["r_frame_rate"]), (100, 160, "30/1"))

    def test_rejects_oversize_source_before_probing(self):
        source = self.work / "oversize.mp4"
        with source.open("wb") as file:
            file.truncate(reconstruct.MAX_BYTES + 1)
        with patch.object(reconstruct, "command") as command:
            with self.assertRaises(reconstruct.ReconstructionError) as raised:
                reconstruct.prepare_video(source, self.work / "normalized.mp4", self.deadline)
            command.assert_not_called()
        self.assertEqual(raised.exception.code, "invalid_video")

    def fake_sparse(self, registrations: list[int], error=0.25):
        def run(stage, deadline, *options):
            args = dict(zip(options[::2], options[1::2]))
            if stage == "mapper":
                for index in range(len(registrations)):
                    (Path(args["--output_path"]) / str(index)).mkdir()
            elif stage == "model_converter":
                count = registrations[int(Path(args["--input_path"]).name)]
                result = Path(args["--output_path"])
                images = "".join(f"{i} 1 0 0 0 0 0 0 1 frame_{i}.jpg\n0 0 -1\n" for i in range(count))
                (result / "images.txt").write_text(f"# Image headers\n{images}")
                points = "".join(f"{i} 0 0 0 0 0 0 {error} 1 0\n" for i in range(600))
                (result / "points3D.txt").write_text(f"# Point headers\n{points}")
        return run

    def test_largest_sparse_component_supplies_metrics_and_up_direction(self):
        with patch.object(reconstruct, "colmap", side_effect=self.fake_sparse([20, 40])):
            model, up, metrics = reconstruct.sparse_scene(self.work, self.work / "images", 60, self.deadline)

        self.assertEqual(model.name, "1")
        self.assertEqual(up, [0, -1, 0])
        self.assertEqual(metrics["registeredFrames"], 40)
        self.assertEqual(metrics["triangulatedPoints"], 600)
        self.assertEqual(metrics["meanReprojectionErrorPx"], 0.25)

    def test_rejects_disconnected_sparse_components(self):
        with patch.object(reconstruct, "colmap", side_effect=self.fake_sparse([29, 30])):
            with self.assertRaises(reconstruct.ReconstructionError) as raised:
                reconstruct.sparse_scene(self.work, self.work / "images", 60, self.deadline)
        self.assertEqual(raised.exception.code, "insufficient_overlap")

    def test_failed_stage_leaves_output_empty(self):
        output = self.work / "out"
        output.mkdir()
        with (
            patch.object(reconstruct, "prepare_video", return_value=18),
            patch.object(reconstruct, "overlapping_frames", side_effect=(
                reconstruct.ReconstructionError("insufficient_overlap", "Too few views."))),
            redirect_stdout(StringIO()),
        ):
            with self.assertRaises(reconstruct.ReconstructionError):
                reconstruct.reconstruct(self.work / "source.mp4", output)
        self.assertEqual(list(output.iterdir()), [])
        self.assertEqual(list(self.work.iterdir()), [output])

    def test_publishes_only_the_two_validated_artifacts(self):
        output = self.work / "out"
        output.mkdir()

        def normalize(video, normalized, deadline):
            normalized.write_bytes(b"normalized-test-video")
            return 18

        def export(args, deadline, failure):
            self.assertEqual(args[0], "blender")
            Path(args[-4]).write_bytes(b"test-glb")

        with (
            patch.object(reconstruct, "prepare_video", side_effect=normalize),
            patch.object(reconstruct, "overlapping_frames", return_value=31),
            patch.object(reconstruct, "sparse_scene", return_value=(output, [0, -1, 0], {"registeredFrames": 31})),
            patch.object(reconstruct, "dense_scene", return_value=output),
            patch.object(reconstruct, "choose_backend", return_value="gpu"),
            patch.object(reconstruct, "command", side_effect=export),
            patch.object(reconstruct, "validate_glb", return_value=8),
            redirect_stdout(StringIO()) as status,
        ):
            reconstruct.reconstruct(self.work / "source.mp4", output)

        self.assertEqual(sorted(p.name for p in output.iterdir()), ["tour.glb", "tour.json"])
        descriptor = json.loads((output / "tour.json").read_text())
        self.assertEqual((descriptor["schemaVersion"], descriptor["assetKind"], descriptor["scale"]),
                         (1, "textured_mesh", "unverified"))
        self.assertEqual(descriptor["metrics"]["registeredFrames"], 31)
        self.assertEqual(json.loads(status.getvalue().splitlines()[-1]), {"stage": "complete", "progress": 100})

    def test_invalid_external_resource_is_rejected_before_gltf_validator(self):
        asset = self.work / "tour.glb"
        document = {
            "scenes": [{}], "meshes": [{}], "buffers": [{"uri": "tour.bin"}],
            "images": [{"bufferView": 0}], "textures": [{}],
            "materials": [{"pbrMetallicRoughness": {"baseColorTexture": {"index": 0}}}],
        }
        data = json.dumps(document).encode("utf-8")
        asset.write_bytes(struct.pack("<4sIII4s", b"glTF", 2, len(data) + 20, len(data), b"JSON") + data)
        with patch.object(reconstruct, "command") as command:
            with self.assertRaises(reconstruct.ReconstructionError) as raised:
                reconstruct.validate_glb(asset, self.deadline)
            command.assert_not_called()
        self.assertEqual(raised.exception.code, "invalid_artifact")

    def test_textured_ply_preserves_uvs_and_removes_untextured_faces(self):
        vertex_data = np.array([
            [0, 0, 0], [1, 0, 0], [0, 1, 0], [-1, 0, 0],
        ], dtype="<f4")
        uv_data = np.array([[0, 0], [1, 0], [0, 1]], dtype="<f4")
        path = self.work / "mesh.ply"
        path.write_bytes(
            b"ply\nformat binary_little_endian 1.0\ncomment TextureFile texture.png\n"
            b"element vertex 4\nproperty float x\nproperty float y\nproperty float z\n"
            b"element face 2\nproperty list uchar int vertex_indices\n"
            b"property list uchar float texcoord\nend_header\n"
            + vertex_data.tobytes()
            + struct.pack("<B3iB", 3, 0, 1, 2, 6) + uv_data.tobytes()
            + struct.pack("<B3iB6f", 3, 0, 2, 3, 6, 0, 0, 0, 0, 0, 0),
        )
        vertices, faces, uvs = export_tour.read_mesh(path)
        np.testing.assert_array_equal(vertices, vertex_data[:3])
        np.testing.assert_array_equal(faces, [[0, 1, 2]])
        np.testing.assert_array_equal(uvs, [uv_data])


if __name__ == "__main__":
    unittest.main()
