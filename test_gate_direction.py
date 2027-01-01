import unittest
from types import SimpleNamespace
from unittest.mock import Mock, patch
import cctv_processor as processor

from cctv_processor import CCTVStreamProcessor, _evaluate_punch_box


class GateDirectionTest(unittest.TestCase):
    def test_marked_box(self):
        cam = CCTVStreamProcessor.__new__(CCTVStreamProcessor)
        cam.punch_zone = [[.2,.2],[.8,.2],[.8,.8],[.2,.8]]
        cam.dwell_seconds, cam.threshold, cam.require_face_facing = 1., .42, True
        cam._canonical_emp_id = lambda v: v
        track = dict(best_emp_id="a", best_confidence=.6)
        def sample(t, match="a", x=50, nose=20, pose=True):
            face = SimpleNamespace(kps=[[10,10],[30,10],[nose,20],[14,30],[26,30]])
            det = dict(pose_body=pose, face_obj=face, best_match=match, best_score=.6)
            return cam._evaluate_custom_punch_zone(100,100,track,(x,50),t,det)[0]

        cam.check_fallback_trajectory(1, None, is_expiring=True)
        for t in (0,.5,1):
            self.assertFalse(sample(t, nose=30))
        self.assertFalse(sample(1.2, match=None))
        self.assertFalse(sample(1.4))
        self.assertFalse(sample(1.6, match="b"))
        self.assertFalse(sample(2))
        self.assertFalse(sample(2.5, pose=False))
        self.assertFalse(sample(3))
        self.assertFalse(sample(3.5))
        self.assertTrue(sample(4))
        self.assertFalse(sample(4.5))
        self.assertFalse(sample(5))
        self.assertFalse(sample(5.6,x=90))
        self.assertFalse(sample(6))
        self.assertFalse(sample(6.5))
        self.assertTrue(sample(7))
        track.clear()
        with patch.object(processor.threading, "Thread") as thread:
            for t in (8,8.5,9,9.5,10,10.5):
                self.assertFalse(sample(t, match=None))
            thread.return_value.start.assert_called_once()

    def test_main_stream_with_configured_fallback(self):
        source = "rtsps://camera/video/live?channel=1&subtype=1&unicast=true"
        for name in ("Gate 1 Entry", "Gate 1 Exit", "Gate 2 Entry", "Gate 2 Exit"):
            camera = SimpleNamespace(name=name, source=source)
            with patch.object(processor.cv2, "VideoCapture") as capture:
                main, fallback = Mock(), Mock()
                main.isOpened.return_value = False
                capture.side_effect = [main, fallback]
                self.assertIs(CCTVStreamProcessor._open_source(camera), fallback)
                self.assertEqual([call.args[0] for call in capture.call_args_list],
                                 [source.replace("subtype=1", "subtype=0"), source])
                main.release.assert_called_once()

    def test_recognition_uses_original_pixels_and_landmarks(self):
        from face_recognition_service import FaceRecognitionModel
        model = Mock(onnx_lock=processor.threading.Lock())
        detect = model.fast_app.det_model.detect
        np = processor.np
        detect.return_value = (np.array([[20, 40, 80, 120, .9]]), np.array([[[30, 50], [60, 50]]]))
        frame = np.zeros((1080, 1920, 3), dtype=np.uint8)
        faces, pixels = FaceRecognitionModel.detect_faces(model, frame)
        self.assertEqual(detect.call_args.args[0].shape[:2], (720, 1280))
        self.assertIs(pixels, frame)
        np.testing.assert_allclose(faces[0].bbox, [30, 60, 120, 180])
        np.testing.assert_allclose(faces[0].kps, [[45, 75], [90, 75]])

    def test_gate2_unknown_face_continuity_through_occlusion(self):
        for vector, expected in (([1., 0.], True), ([0., 1.], False)):
            camera = Mock()
            camera.name = "Gate 2 Entry"
            camera.threshold = .42
            camera.invert_direction = False
            camera.tracks = {}
            camera.next_track_id = 1
            camera._recognize_detection.return_value = (None, 0.)
            camera._resolve_track_identity.side_effect = lambda track: CCTVStreamProcessor._resolve_track_identity(camera, track)
            frame = processor.np.zeros((720, 1280, 3), dtype="uint8")
            det = dict(centroid=(650, 175), bbox=(635, 160, 665, 190), face_obj=object(),
                       liveness=True, sharpness=900, pose_body=True, feet_point=(647, 560),
                       chest_point=(647, 277), tracking_embedding=processor.np.array([1., 0.]))
            CCTVStreamProcessor.register_track(camera, det, 100, frame)
            for offset, feet, chest in ((.1, 578, 289), (.2, 595, 302), (.3, 598, 303)):
                CCTVStreamProcessor.update_track(camera, 1, dict(det, feet_point=(650, feet),
                    chest_point=(650, chest)), 100+offset, frame)
            CCTVStreamProcessor.update_track(camera, 1, dict(det, feet_point=(645, 701),
                chest_point=(657, 337), tracking_embedding=processor.np.array(vector)), 100.9, frame)
            self.assertEqual(camera.tracks[1]["crossed"], expected)

    def test_verified_unknown_crossing_keeps_video_without_usable_crop(self):
        camera = Mock()
        camera.name = "Gate 2 Entry"
        camera.threshold = .42
        camera.tracks = {1: dict(bboxes=[(10, 10, 25, 25)], crossing_direction="entry",
                                crossing_time=100, observed_crossing=True, crossing_pose_verified=True,
                                has_real_face=True, frames_active=8, track_min_y=100, track_max_y=190)}
        with patch.object(processor.threading, "Thread") as worker:
            CCTVStreamProcessor.confirm_attendance_event(camera, 1, None)
            worker.assert_called_once()
            args = worker.call_args.kwargs["args"]
            self.assertEqual((args[4], args[7], args[8]), ("unknown", "entry", ""))

    def test_gate2_reacquired_person_crosses_during_short_occlusion(self):
        for match, score, expected in (("employee", .518, True),
                                        ("different", .518, False),
                                        ("employee", .39, False)):
            with self.subTest(match=match, score=score):
                camera = Mock()
                camera.name = "Gate 2 Entry"
                camera.threshold = .42
                camera.invert_direction = False
                camera.tracks = {}
                camera.next_track_id = 1
                camera._canonical_emp_id.side_effect = lambda name: name
                camera._resolve_track_identity.side_effect = lambda track: CCTVStreamProcessor._resolve_track_identity(camera, track)
                camera._recognize_detection.side_effect = lambda det: (det["best_match"], det["best_score"])
                frame = processor.np.zeros((720, 1280, 3), dtype="uint8")
                detection = dict(centroid=(650, 175), bbox=(625, 150, 675, 200),
                                 face_obj=object(), liveness=True, sharpness=900,
                                 pose_body=True, feet_point=(647, 560), chest_point=(647, 277),
                                 best_match="employee", best_score=.50)
                CCTVStreamProcessor.register_track(camera, detection, 100, frame)
                for offset, feet, chest in ((.1, 578, 289), (.2, 595, 302), (.3, 598, 303)):
                    CCTVStreamProcessor.update_track(camera, 1, dict(detection,
                        feet_point=(650, feet), chest_point=(650, chest)), 100+offset, frame)
                CCTVStreamProcessor.update_track(camera, 1, dict(detection,
                    feet_point=(645, 701), chest_point=(657, 337), best_match=match,
                    best_score=score), 100.9, frame)
                self.assertEqual(camera.confirm_attendance_event.called, expected)
                if expected:
                    self.assertEqual(camera.tracks[1]["crossing_time"], 100.9)

    def test_gate2_recognition_dip_at_line(self):
        camera = Mock()
        camera.name = "Gate 2 Entry"
        camera.threshold = .42
        camera.invert_direction = False
        camera.tracks = {}
        camera.next_track_id = 1
        camera._canonical_emp_id.side_effect = lambda name: name
        camera._resolve_track_identity.side_effect = lambda track: CCTVStreamProcessor._resolve_track_identity(camera, track)
        camera._recognize_detection.side_effect = lambda det: (det["best_match"], det["best_score"])
        frame = processor.np.zeros((720, 1280, 3), dtype="uint8")
        detection = dict(centroid=(640, 200), bbox=(621, 179, 659, 221), face_obj=object(),
                         liveness=True, sharpness=900, pose_body=True, feet_point=(640, 500),
                         chest_point=(640, 300), best_match="employee", best_score=.455)
        CCTVStreamProcessor.register_track(camera, detection, 100, frame)
        scores = [.400, .474, .488, .419, .431, .445, .454, .412, .377, .424,
                  .365, .391, .380, .386, .361, .408]
        for i, score in enumerate(scores, 1):
            det = dict(detection, best_score=score, feet_point=(640, 452 + 12 * i),
                       chest_point=(640, 300 + 4 * i), bbox=(610, 168, 670, 232), sharpness=200)
            CCTVStreamProcessor.update_track(camera, 1, det, 100 + i * .07, frame)
        camera.confirm_attendance_event.assert_called_once()
        track = camera.tracks[1]
        self.assertEqual(track["crossing_time"], 100 + len(scores) * .07)
        self.assertEqual(track["best_emp_id"], "employee")
        self.assertEqual(track["face_matches"]["employee"], 7)
        self.assertEqual(track["review_face"][1], (610, 168, 670, 232))

    def test_gate2_waiting_people_and_foreground_overlap(self):
        for feet, chest, pose, expected in (
            ([680, 680, 680, 987], [310, 310, 310, 470], True, False),
            ([680, 680, 925, 930], [310, 310, 470, 471], True, False),
            ([680, 800, 930], [310, 311, 312], True, False),
            ([680, 800, 930], [310, 360, 410], False, False),
            ([680, 680, 800, 930], [310, 310, 360, 410], True, True),
        ):
            poses = [(i / 10, (500, y), chest[i]) for i, y in enumerate(feet)]
            track = dict(current_pose_body=pose, approach_poses=poses, has_real_face=True)
            for fallback in (False, True):
                accepted, _ = _evaluate_punch_box("gate 2 entry", 1000, 1000,
                    poses[-1][1], track=track, is_fallback=fallback)
                self.assertEqual(accepted, expected)

    def test_only_gate1_entry_bypasses_throttle_near_crossing(self):
        for name in ("Gate 1 Entry", "Gate 1 Exit", "Gate 2 Entry", "Gate 2 Exit"):
            camera = Mock(threshold=.42, tracks={}, next_track_id=1)
            camera.name = name
            camera._evaluate_gate2_exit.return_value = (False, None)
            camera._resolve_track_identity.return_value = (None, 0.0, None)
            camera._recognize_detection.return_value = (None, 0.0)
            detection = dict(centroid=(620, 200), bbox=(595, 175, 645, 225),
                             feet_point=(620, 610), face_obj=object(), liveness=True)
            CCTVStreamProcessor.register_track(camera, detection, 100, None)
            track = camera.tracks[1]
            track.update(rec_attempts=20, total_rec_attempts=20, best_attempted_area=2500)
            camera._recognize_detection.reset_mock()
            for i, feet in enumerate((400, 610, 710, 710)):
                if i == 2:
                    track["crossing_time"] = 100.2
                if i == 3:
                    track["total_rec_attempts"] = 45
                CCTVStreamProcessor.update_track(camera, 1, dict(detection, feet_point=(620, feet)),
                                                 100.1 + i / 10, None)
                expected = name == "Gate 1 Entry" and i in (1, 2)
                self.assertEqual(camera._recognize_detection.called, expected, (name, i))
                camera._recognize_detection.reset_mock()

    def test_gate2_retries_sharper_face_after_regular_attempts(self):
        camera = Mock()
        camera.name = "Gate 2 Entry"
        camera.threshold = .42
        camera.tracks = {}
        camera.next_track_id = 1
        camera._resolve_track_identity.return_value = (None, 0.0, None)
        camera._recognize_detection.return_value = (None, 0.0)
        detection = dict(centroid=(500, 200), bbox=(475, 175, 525, 225),
                         body_bbox=(460, 150, 540, 400), face_obj=object(),
                         liveness=True, sharpness=200)
        CCTVStreamProcessor.register_track(camera, detection, 100, None)
        track = camera.tracks[1]
        track["total_rec_attempts"] = 45
        camera._recognize_detection.reset_mock()
        CCTVStreamProcessor.update_track(camera, 1, dict(detection, sharpness=215), 100.1, None)
        camera._recognize_detection.assert_not_called()
        CCTVStreamProcessor.update_track(camera, 1, dict(detection, sharpness=300), 100.2, None)
        camera._recognize_detection.assert_called_once()
        self.assertEqual(track["clear_face_retries"], 1)
        CCTVStreamProcessor.update_track(camera, 1, dict(detection, sharpness=300), 100.3, None)
        camera._recognize_detection.assert_called_once()

    def test_single_face_after_crossing_gap(self):
        for name, score, reuse in (("first", .70, True), ("second", .70, False),
                                   ("first", .338, False), (None, 0, False)):
            with self.subTest(name=name, score=score):
                camera = Mock(name="camera")
                camera.name = "Gate 2 Entry"
                camera.threshold = .42
                camera._canonical_emp_id.side_effect = lambda emp: emp
                camera.tracks = {132: dict(centroids=[(100, 100)], last_seen_time=100,
                                           confirmed=name is not None, best_emp_id="first")}
                det = dict(centroid=(100, 100), bbox=(70, 70, 130, 130),
                           face_obj=object() if name else None)
                camera._recognize_detection.side_effect = lambda d: d.update(best_match=name, best_score=score)
                CCTVStreamProcessor.update_tracker(camera, [det], None, 100.45)
                self.assertEqual(camera.update_track.called, reuse)
                self.assertEqual(camera.register_track.called, not reuse)

    def test_paired_camera_fast_return(self):
        for prior_gate, observed, previous_time, accept in (
            ("gate 2", True, 100, True), ("gate 1", True, 100, False),
            ("gate 2", False, 100, False), ("gate 2", True, 106, False),
        ):
            with self.subTest(prior_gate=prior_gate, observed=observed, previous_time=previous_time):
                camera = Mock()
                camera.name = "Gate 2 Exit"
                camera.threshold = .42
                camera.cooldowns = {}
                camera.cooldown_seconds = 45
                camera._canonical_emp_id.return_value = "first"
                camera.tracks = {225: dict(best_emp_id="first", best_confidence=.7,
                                           bboxes=[(10, 10, 50, 50)], crossing_time=105,
                                           observed_crossing=observed, crossing_direction="exit")}
                with patch.dict(processor._GLOBAL_LAST_EVENTS, {"first": ("entry", previous_time, prior_gate)}, clear=True), \
                     patch.dict(processor._GLOBAL_EVENT_COOLDOWNS, clear=True), \
                     patch.object(processor.time, "time", return_value=110), \
                     patch.object(processor, "get_employee_attendance_state", return_value="in"), \
                     patch.object(processor.threading, "Thread") as worker:
                    CCTVStreamProcessor.confirm_attendance_event(camera, 225, None)
                    self.assertEqual(worker.called, accept)
                    if accept:
                        args = worker.call_args.kwargs["args"]
                        self.assertEqual((args[3], args[4], args[7]), (105, "first", "exit"))

    def test_gate_1_person_can_approach_from_outside_corridor(self):
        paths = {
            "gate 1 entry": [(200, 600), (480, 700), (510, 900)],
            "gate 1 exit": [(90, 650), (300, 780), (470, 980)],
        }
        for name, path in paths.items():
            for points, expected in ((path, True), (path[::-1], False)):
                with self.subTest(name=name, points=points):
                    x, y = points[0]
                    track = dict(leg_x_start=x, leg_y_start=y, leg_centroids=points,
                                 track_max_leg_y=max(p[1] for p in points), has_real_face=True)
                    accepted, _ = _evaluate_punch_box(name, 1000, 1000, points[-1], track=track)
                    self.assertEqual(accepted, expected)

    def test_retreat_cannot_reuse_peak_as_a_crossing(self):
        for name in ("gate 1 exit", "gate 2 entry"):
            track = dict(leg_x_start=400, leg_y_start=680, has_real_face=True,
                         track_max_leg_y=980)
            accepted, _ = _evaluate_punch_box(name, 1000, 1000, (500, 810),
                                               track=track, is_fallback=True)
            self.assertFalse(accepted)

    def test_calibrated_gates(self):
        paths = {
            "gate 1 entry": ((480, 640), (510, 900)),
            "gate 1 exit": ((300, 700), (470, 980)),
            "gate 2 entry": ((500, 730), (500, 930)),
            "gate 2 exit": ((450, 700), (450, 940)),
            "gate 3 entry": ((420, 650), (360, 790)),
            "gate 3 exit": ((460, 750), (460, 890)),
        }
        for name, (start, end) in paths.items():
            for dx in (-12, -4, 4, 12):
                for source, target, expected in (
                    (start, end, True), (end, start, False),
                    (end, end, False), (start, start, False),
                ):
                    with self.subTest(name=name, source=source, offset=dx):
                        x, y = source
                        foot = (target[0] + dx, target[1])
                        track = dict(leg_x_start=x + dx, leg_y_start=y, has_real_face=True,
                                     frames_active=5, best_emp_id="test", best_confidence=0.9)
                        if name == "gate 2 entry":
                            track.update(current_pose_body=True, approach_poses=[
                                (0, source, 320), (.1, (500, (y + foot[1]) / 2), 360),
                                (.2, foot, 400)])
                        for _ in range(3):
                            if name == "gate 2 exit":
                                accepted, _ = CCTVStreamProcessor._evaluate_gate2_exit(
                                    SimpleNamespace(name=name), 1000, 1000, track, foot)
                            else:
                                accepted, cfg = _evaluate_punch_box(name, 1000, 1000, foot, track=track)
                                self.assertEqual(cfg["event"], name.split()[-1])
                        self.assertEqual(accepted, expected)

    def test_gate_3_exit_rejects_old_zone_and_body_overlap(self):
        for foot in ((650, 940), (570, 890)):
            track = dict(leg_x_start=foot[0], leg_y_start=750, has_real_face=True,
                         frames_active=5, best_emp_id="test", best_confidence=0.9)
            for _ in range(3):
                accepted, _ = _evaluate_punch_box("gate 3 exit", 1000, 1000, foot,
                                                   body_bbox=(400, 650, 520, 890), track=track)
                self.assertFalse(accepted)


if __name__ == "__main__":
    unittest.main()
