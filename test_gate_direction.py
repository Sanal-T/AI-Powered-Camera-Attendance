import unittest
from types import SimpleNamespace

from cctv_processor import CCTVStreamProcessor, _evaluate_punch_box


class GateDirectionTest(unittest.TestCase):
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
