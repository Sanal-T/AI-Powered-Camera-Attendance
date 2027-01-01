import unittest
import json
from datetime import datetime
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest.mock import Mock, patch

import numpy as np
import recheck_morning as review
import morning_recorder as recorder


class MorningReviewTests(unittest.TestCase):
    def test_native_replay_only_recovers_one_matching_gate1_entry_crossing(self):
        track = dict(crossing=(100, Path("clip.mp4"), 3), samples=[], crossing_head=(50, 20))
        votes = [(100 + i / 10, np.array([.5, .1, i])) for i in range(3)]
        matrix = np.eye(3)[:2]
        def review_gate(gate):
            return review.review_crossing(None, track, gate, matrix, ["a", "b"])

        with patch.object(review.cv2, "VideoCapture") as capture, patch.object(review, "yield_to_live"), \
                patch.object(review, "observe") as observe:
            for gate in ("Gate 1 Exit", "Gate 2 Entry", "Gate 2 Exit"):
                self.assertNotIn("employeeId", review_gate(gate))
            track["samples"] = votes
            self.assertEqual(review_gate("Gate 1 Entry")["employeeId"], "a")
            capture.assert_not_called()
            track["samples"] = []
            cap = capture.return_value
            cap.get.return_value = 25
            cap.read.return_value = (True, np.zeros((100, 100, 3)))
            def replay(model, frame, stamp, tracks, *args):
                if not tracks:
                    tracks.extend(candidates)
            observe.side_effect = replay
            candidates = [dict(track, samples=votes)]
            self.assertEqual(review_gate("Gate 1 Entry")["employeeId"], "a")
            self.assertEqual(observe.call_count, 101)
            candidates.append(dict(track, samples=votes))
            self.assertNotIn("employeeId", review_gate("Gate 1 Entry"))
            candidates.pop()
            candidates[0]["crossing_head"] = (70, 20)
            self.assertNotIn("employeeId", review_gate("Gate 1 Entry"))

    def test_short_occlusion_requires_matching_face_for_archive_crossing(self):
        frame = np.zeros((720, 1280, 3), dtype=np.uint8)
        for returning_vector, expected in (([1., 0.], True), ([0., 1.], False)):
            tracks = []
            model = Mock()
            model.detect_face_in_pose_crop.return_value = (object(), frame, np.array([625, 150, 675, 200]))
            for stamp, feet, chest in ((100, 560, 277), (100.1, 578, 289),
                                       (100.2, 595, 302), (100.3, 598, 303), (101, 701, 337)):
                model.detect_poses.return_value = [dict(head_point=(650, 175), is_seated=False,
                    feet_point=(650, feet), chest_point=(650, chest))]
                model.extract_embedding_for_face.return_value = SimpleNamespace(
                    embedding=np.array(returning_vector if stamp == 101 else [1., 0.]))
                review.observe(model, frame, stamp, tracks, "Gate 2 Entry", Path("clip.mp4"), 0)
            self.assertEqual(any(track["crossing"] for track in tracks), expected)

    def test_finished_gate_checkpoint_reuses_completed_review(self):
        with TemporaryDirectory() as folder:
            source = Path(folder) / "segment.mp4"
            source.write_bytes(b"fixture")
            checkpoint = Path(folder) / "review.json"
            report = {"gate": "Gate 1 Entry", "segments": [], "errors": [], "events": []}
            checkpoint.write_text(json.dumps({
                "files": [[source.name, source.stat().st_size, source.stat().st_mtime_ns]],
                "complete": True, "report": report
            }))
            with patch.object(review.cv2, "VideoCapture") as capture:
                self.assertEqual(review.scan(None, [source], "Gate 1 Entry", 0, None, [], checkpoint=checkpoint), report)
                capture.assert_not_called()

    def test_both_lines_require_inward_motion(self):
        for gate in ("gate 1 entry", "gate 2 entry"):
            def crosses(steps):
                track = {"current_pose_body": True, "approach_poses": [
                    (i, (500, y), 0.5*y) for i, y in enumerate(steps)]}
                return review.crossed(track, review._CAMERA_PUNCH_BOXES[gate], 1000, 1000)

            self.assertTrue(crosses([680, 770, 910]))
            self.assertFalse(crosses([910, 910, 910]))
            self.assertFalse(crosses([910, 770, 680]))
            self.assertFalse(crosses([680, 680, 910]))

    def test_consensus_and_proximity(self):
        def decision(samples):
            track = {"crossing": (100, Path("clip.mp4"), 2), "samples": samples}
            return review.decide(track, "Gate 2 Entry", np.eye(2), ["a", "b"])

        good = [(at, np.array([score, .1])) for at, score in [(99,.40), (99.5,.46), (100,.5)]]
        self.assertEqual(decision(good)["employeeId"], "a")
        self.assertNotIn("employeeId", decision(good[:2]))
        self.assertNotIn("employeeId", decision(good + [(100.1,np.array([.1,.6]))]))
        self.assertNotIn("employeeId", decision([(at-1.4,v) for at,v in good]))
        self.assertNotIn("employeeId", decision([(at,np.array([.39,.1])) for at,_ in good]))

    def test_exit_lines_require_outward_motion_from_doorway(self):
        for gate in ("gate 1 exit", "gate 2 exit"):
            cfg = review.EXIT_RULES[gate]
            def crosses(steps):
                track = {"current_pose_body": True, "approach_poses": [
                    (i, (450, y), .5*y) for i, y in enumerate(steps)]}
                return review.crossed(track, cfg, 1000, 1000)

            self.assertTrue(crosses([680, 780, 970]))
            self.assertFalse(crosses([970, 970, 970]))
            self.assertFalse(crosses([970, 780, 680]))
            self.assertFalse(crosses([890, 920, 970]))

    def test_pauses_under_load(self):
        with patch.object(review.psutil, "cpu_percent", side_effect=[88, 20, 20]), \
             patch.object(review.psutil, "virtual_memory") as ram, \
             patch.object(review, "tracking_delayed", side_effect=[True, False]), \
             patch.object(review.time, "sleep") as sleep:
            ram.return_value.available = 8*1024**3
            review.yield_to_live()
            self.assertEqual(sleep.call_count, 2)

    def test_all_gates_from_0630_to_0910(self):
        with TemporaryDirectory() as folder, patch.object(recorder, "ARCHIVE", Path(folder)), \
             patch.object(recorder, "datetime") as clock, patch.object(recorder, "record") as record:
            for hour, minute in [(6,29),(9,10)]:
                clock.now.return_value = datetime(2027,1,2,hour,minute,tzinfo=recorder.IST)
                recorder.record_window()
                record.assert_not_called()
            clock.now.return_value = datetime(2027,1,2,6,30,tzinfo=recorder.IST)
            recorder.record_window()
            self.assertEqual(record.call_count,4)
            end = datetime(2027,1,2,9,10,tzinfo=recorder.IST).timestamp()
            self.assertTrue(all(call.args[2]==end for call in record.call_args_list))

    def test_evening_recorder_uses_only_exit_cameras(self):
        with TemporaryDirectory() as folder, patch.object(recorder, "ARCHIVE", Path(folder)), \
             patch.object(recorder, "EVENING_ARCHIVE", Path(folder)), \
             patch.object(recorder, "datetime") as clock, patch.object(recorder, "record") as record:
            clock.now.return_value = datetime(2026, 12, 18, 17, 0, tzinfo=recorder.IST)
            recorder.record_window(evening=True)
            self.assertEqual({call.args[1]["name"] for call in record.call_args_list},
                             {"Gate 1 Exit", "Gate 2 Exit"})
            deadline = datetime(2026, 12, 18, 18, 30, tzinfo=recorder.IST).timestamp()
            self.assertTrue(all(call.args[2] == deadline for call in record.call_args_list))


if __name__ == "__main__":
    unittest.main()
