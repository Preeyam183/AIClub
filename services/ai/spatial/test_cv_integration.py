import tempfile
import unittest
from pathlib import Path

from . import frames, pick, privacy, sparse_eval


class ExperimentalCvIntegrationTests(unittest.TestCase):
    def test_repairs_long_gap_when_enough_eligible_frames_exist(self):
        kept = [{"time": 0}, {"time": 6}]
        dropped = [
            {"time": time, "dropped": "blurry", "sharpness": 10}
            for time in (1.5, 3, 4.5)
        ]
        restored, remaining = frames.keep_bridges(kept, dropped, 1.5)
        self.assertEqual([frame["time"] for frame in restored], [0, 1.5, 3, 4.5, 6])
        self.assertEqual(remaining, [])

    def test_photo_picker_and_privacy_tool_preserve_existing_output(self):
        with tempfile.TemporaryDirectory() as folder:
            source = Path(folder) / "capture"
            source.mkdir()
            existing = source / "listing"
            existing.mkdir()
            marker = existing / "keep.txt"
            marker.write_text("keep")
            with self.assertRaisesRegex(SystemExit, "Output already exists"):
                pick.run(str(source))
            with self.assertRaisesRegex(SystemExit, "Output already exists"):
                privacy.run(str(source), str(source.parent))
            with self.assertRaisesRegex(SystemExit, "Output already exists"):
                sparse_eval.sparse_metrics(str(source), str(existing))
            with self.assertRaisesRegex(SystemExit, "Output already exists"):
                sparse_eval.compare("video.mp4", str(existing))
            self.assertEqual(marker.read_text(), "keep")
