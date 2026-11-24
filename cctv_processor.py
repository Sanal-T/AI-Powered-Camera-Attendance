import os
import cv2
import time
import queue
import threading
import requests
import numpy as np
import base64
import logging
import traceback
from collections import OrderedDict, deque
try:
    from scipy.optimize import linear_sum_assignment
    _HAS_SCIPY = True
except ImportError:
    _HAS_SCIPY = False
    logger_bootstrap = logging.getLogger(__name__)
    logger_bootstrap.warning("scipy not available - falling back to greedy centroid matching")

# Configure logging
logging.basicConfig(
    level=logging.INFO,
    format='[%(asctime)s] [%(levelname)s] [CCTV] %(message)s'
)
logger = logging.getLogger(__name__)

# Registry of active CCTV processors
active_cameras = {}
active_cameras_lock = threading.Lock()

# Shared dictionary to store pending entry/exit events for correlation
# Key: employee_id, Value: { "type": "entry"|"exit", "timestamp": float, "camera_id": str, "employee_name": str, "confidence": float }
pending_correlations = {}
pending_correlations_lock = threading.Lock()

# Asynchronous Background Video Encoding Worker Queue
video_encode_queue = queue.Queue(maxsize=100)

def _video_encode_worker():
    while True:
        try:
            task = video_encode_queue.get()
            if task is None:
                break
            frames_buffer, out_dir, emp_id, camera_name, callback = task
            if len(frames_buffer) > 0:
                try:
                    os.makedirs(out_dir, exist_ok=True)
                    h_f, w_f = frames_buffer[0].shape[:2]
                    
                    video_filename = f"video_{int(time.time() * 1000)}_{emp_id}.mp4"
                    video_path = os.path.join(out_dir, video_filename)
                    fourcc = cv2.VideoWriter_fourcc(*'avc1')
                    out = cv2.VideoWriter(video_path, fourcc, 10.0, (w_f, h_f))
                    
                    if not out.isOpened():
                        fourcc = cv2.VideoWriter_fourcc(*'H264')
                        out = cv2.VideoWriter(video_path, fourcc, 10.0, (w_f, h_f))
                        
                    if not out.isOpened():
                        video_filename = f"video_{int(time.time() * 1000)}_{emp_id}.webm"
                        video_path = os.path.join(out_dir, video_filename)
                        fourcc = cv2.VideoWriter_fourcc(*'VP80')
                        out = cv2.VideoWriter(video_path, fourcc, 10.0, (w_f, h_f))
                        
                    if not out.isOpened():
                        video_filename = f"video_{int(time.time() * 1000)}_{emp_id}.mp4"
                        video_path = os.path.join(out_dir, video_filename)
                        fourcc = cv2.VideoWriter_fourcc(*'mp4v')
                        out = cv2.VideoWriter(video_path, fourcc, 10.0, (w_f, h_f))
                    
                    if out.isOpened():
                        for f in frames_buffer:
                            out.write(f)
                        out.release()
                        video_url = f"/uploads/camera_videos/{video_filename}"
                        logger.info(f"[{camera_name}] [Async VideoEncoder] Saved track video to {video_url}")
                        callback(video_url)
                    else:
                        logger.error(f"[{camera_name}] [Async VideoEncoder] Failed to initialize VideoWriter.")
                        callback("")
                except Exception as vid_err:
                    logger.error(f"[{camera_name}] [Async VideoEncoder] Error saving video: {vid_err}")
                    callback("")
            else:
                callback("")
            video_encode_queue.task_done()
        except Exception as e:
            logger.error(f"[Async VideoEncoder] Worker error: {e}")

video_encoder_thread = threading.Thread(target=_video_encode_worker, daemon=True, name="video-encoder")
video_encoder_thread.start()

# ==========================================================================
# GEOMETRY HELPERS FOR LINE CROSSING DETECTION
# ==========================================================================

def on_segment(p, q, r):
    """Check if point q lies on line segment 'pr'"""
    if (q[0] <= max(p[0], r[0]) and q[0] >= min(p[0], r[0]) and
        q[1] <= max(p[1], r[1]) and q[1] >= min(p[1], r[1])):
        return True
    return False

def orientation(p, q, r):
    """
    Find orientation of ordered triplet (p, q, r).
    Returns:
        0 -> Collinear
        1 -> Clockwise
        2 -> Counterclockwise
    """
    val = (q[1] - p[1]) * (r[0] - q[0]) - (q[0] - p[0]) * (r[1] - q[1])
    if val == 0:
        return 0
    return 1 if val > 0 else 2

def segments_intersect(p1, p2, q1, q2):
    """Check if line segment p1p2 and q1q2 intersect"""
    o1 = orientation(p1, p2, q1)
    o2 = orientation(p1, p2, q2)
    o3 = orientation(q1, q2, p1)
    o4 = orientation(q1, q2, p2)

    # General Case
    if o1 != o2 and o3 != o4:
        return True

    # Special Cases (Collinear segments)
    if o1 == 0 and on_segment(p1, q1, p2): return True
    if o2 == 0 and on_segment(p1, q2, p2): return True
    if o3 == 0 and on_segment(q1, p1, q2): return True
    if o4 == 0 and on_segment(q1, p2, q2): return True

    return False

def crossing_direction(l1, l2, t_prev, t_curr):
    """
    Determine crossing direction relative to vector L1 -> L2.
    Vector cross product defines side transitions.
    """
    v1 = (l2[0] - l1[0], l2[1] - l1[1])
    v2 = (t_curr[0] - t_prev[0], t_curr[1] - t_prev[1])
    cross_z = v1[0] * v2[1] - v1[1] * v2[0]
    return "entry" if cross_z > 0 else "exit"


def draw_gate_boundary_overlay(frame, cam_name, event_type="entry"):
    """
    Draw tailored gate corridor, threshold lines, and labels on frame for all 6 CCTV cameras.
    """
    if frame is None:
        return frame
    h, w = frame.shape[:2]
    name_lower = (cam_name or "").lower()
    is_entry = 'entrance' in name_lower or 'entry' in name_lower or event_type == 'entry'
    
    is_gate1_entry = name_lower == 'gate 1 entry'
    is_gate1_exit = name_lower == 'gate 1 exit'
    is_gate2_entry = name_lower == 'gate 2 entry'
    is_gate2_exit = name_lower == 'gate 2 exit'
    is_gate3_entry = name_lower == 'gate 3 entry'
    is_gate3_exit = name_lower == 'gate 3 exit'
    
    if is_gate1_entry:
        y_door = int(h * 0.44)
        x_left = int(w * 0.33)
        x_right = int(w * 0.62)
        cv2.line(frame, (x_left, y_door), (x_right, y_door), (0, 0, 255), 2)
        cv2.line(frame, (x_left, 0), (x_left, y_door), (0, 255, 255), 1)
        cv2.line(frame, (x_right, 0), (x_right, y_door), (0, 255, 255), 1)
        cv2.putText(frame, "GATE 1 ENTRY (GLASS DOOR)", (x_left + 5, y_door - 10), 
                    cv2.FONT_HERSHEY_SIMPLEX, 0.45, (0, 0, 255), 2)
    elif is_gate1_exit:
        p1 = (int(0.176 * w), int(0.953 * h))
        p2 = (int(0.704 * w), int(0.869 * h))
        cv2.line(frame, p1, p2, (0, 0, 255), 2)
        cv2.putText(frame, "GATE 1 EXIT (STEP BOUNDARY)", (p1[0] + 5, p1[1] - 10),
                    cv2.FONT_HERSHEY_SIMPLEX, 0.45, (0, 0, 255), 2)
    elif is_gate2_entry:
        y_line = int(h * 0.65)
        x_left = int(w * 0.33)
        x_right = int(w * 0.72)
        cv2.line(frame, (x_left, y_line), (x_right, y_line), (0, 0, 255), 2)
        cv2.line(frame, (x_left, 0), (x_left, y_line), (0, 255, 255), 1)
        cv2.line(frame, (x_right, 0), (x_right, y_line), (0, 255, 255), 1)
        cv2.putText(frame, "GATE 2 ENTRY (FLOOR MAT)", (x_left + 5, y_line - 10), 
                    cv2.FONT_HERSHEY_SIMPLEX, 0.45, (0, 0, 255), 2)
    elif is_gate2_exit:
        y_line = int(h * 0.68)
        x_left = int(w * 0.28)
        x_right = int(w * 0.58)
        cv2.line(frame, (x_left, y_line), (x_right, y_line), (0, 255, 255), 2)
        cv2.line(frame, (x_left, 0), (x_left, y_line), (0, 255, 255), 1)
        cv2.line(frame, (x_right, 0), (x_right, y_line), (0, 255, 255), 1)
        cv2.putText(frame, "GATE 2 EXIT (DOORSTEP)", (x_left + 5, y_line - 10), 
                    cv2.FONT_HERSHEY_SIMPLEX, 0.45, (0, 255, 255), 2)
    elif is_gate3_entry:
        p1 = (int(w * 0.36), int(h * 0.71))
        p2 = (int(w * 0.88), int(h * 0.98))
        x_left = int(w * 0.33)
        x_right = int(w * 0.95)
        cv2.line(frame, (x_left, 0), p1, (0, 255, 255), 1)
        cv2.line(frame, (x_right, 0), p2, (0, 255, 255), 1)
        cv2.line(frame, p1, p2, (0, 0, 255), 2)
        cv2.putText(frame, "GATE 3 ENTRY (SLANTED RAIL)", (p1[0] + 10, p1[1] - 10), 
                    cv2.FONT_HERSHEY_SIMPLEX, 0.5, (0, 0, 255), 2)
    elif is_gate3_exit:
        p1 = (int(w * 0.22), int(h * 0.77))
        p2 = (int(w * 0.58), int(h * 0.63))
        x_left = int(w * 0.18)
        x_right = int(w * 0.65)
        cv2.line(frame, (x_left, 0), p1, (0, 255, 255), 1)
        cv2.line(frame, (x_right, 0), p2, (0, 255, 255), 1)
        cv2.line(frame, p1, p2, (0, 255, 255), 2)
        cv2.putText(frame, "GATE 3 EXIT (SLANTED RAIL)", (p1[0] + 10, p1[1] - 10), 
                    cv2.FONT_HERSHEY_SIMPLEX, 0.5, (0, 255, 255), 2)
    else:
        y_line = int(h * (0.60 if is_entry else 0.55))
        x_left = int(w * (0.35 if is_entry else 0.32))
        x_right = int(w * (0.70 if is_entry else 0.55))
        cv2.line(frame, (0, y_line), (w, y_line), (0, 0, 255), 2)
        cv2.line(frame, (x_left, 0), (x_left, h), (0, 255, 255), 1)
        cv2.line(frame, (x_right, 0), (x_right, h), (0, 255, 255), 1)
        cv2.putText(frame, "ATTENDANCE BOUNDARY", (x_left + 10, y_line - 10), 
                    cv2.FONT_HERSHEY_SIMPLEX, 0.45, (0, 0, 255), 2)
    return frame


def draw_live_tracking_overlay(frame, proc_or_tracks, now=None):
    """
    Render live face detection boxes, employee identity badges,
    YOLO11 full-body brackets, ground contact, and motion tracking trails.
    Thread-safe and supports both CCTVStreamProcessor instance and tracks dict.
    """
    if frame is None or proc_or_tracks is None:
        return frame
        
    cur_time = now if now is not None else time.time()
    h, w = frame.shape[:2]
    
    tracks_list = []
    raw_dets = []
    raw_time = 0.0
    
    if hasattr(proc_or_tracks, "get_active_tracks"):
        try:
            tracks_list, raw_dets, raw_time = proc_or_tracks.get_active_tracks()
        except Exception:
            tracks_list = []
    elif isinstance(proc_or_tracks, dict):
        try:
            for tid, t in list(proc_or_tracks.items()):
                last_seen = t.get("last_seen_wall_time", t.get("last_seen_time", 0))
                if cur_time - last_seen <= 0.45:
                    tracks_list.append({
                        "tid": tid,
                        "emp_id": t.get("best_emp_id"),
                        "confidence": t.get("best_confidence", 0.0),
                        "centroids": list(t.get("centroids", [])),
                        "bboxes": list(t.get("bboxes", [])),
                        "body_bboxes": list(t.get("body_bboxes", [])),
                        "current_leg": t.get("current_leg"),
                        "last_seen": last_seen,
                        "age": cur_time - last_seen
                    })
        except Exception:
            pass

    # ── 1. If active tracks exist, draw high-definition tracking HUD ──
    for t in tracks_list:
        tid = t.get("tid")
        emp_id = t.get("emp_id")
        conf = t.get("confidence", 0.0)
        is_recognized = bool(emp_id and conf >= 0.35)
        
        # Suppress stationary non-employee tracks (e.g. parked motorcycles/scooters)
        if t.get("is_stationary", False) and not is_recognized:
            continue
        
        # 1a. Motion Trajectory Trail (glowing path of walking centroids)
        centroids = t.get("centroids", [])
        if len(centroids) >= 2:
            pts = [c for c in centroids[-15:] if c is not None]
            for i in range(1, len(pts)):
                c1 = (int(pts[i-1][0]), int(pts[i-1][1]))
                c2 = (int(pts[i][0]), int(pts[i][1]))
                alpha = i / len(pts)
                color = (int(255 * alpha), int(210 * alpha), int(30 * (1 - alpha)))
                thickness = 1 if i < len(pts) // 2 else 2
                cv2.line(frame, c1, c2, color, thickness)
                if i == len(pts) - 1:
                    cv2.circle(frame, c2, 4, (0, 255, 255), -1)

        # 1b. YOLO11 Body Tracking Bounding Box & Corner Brackets
        body_bboxes = t.get("body_bboxes", [])
        if body_bboxes:
            bx1, by1, bx2, by2 = map(int, body_bboxes[-1])
            bx1, by1 = max(0, bx1), max(0, by1)
            bx2, by2 = min(w, bx2), min(h, by2)
            
            if (bx2 - bx1) > 20 and (by2 - by1) > 30:
                body_color = (0, 235, 120) if is_recognized else (255, 200, 0)
                # Full sleek bounding box
                cv2.rectangle(frame, (bx1, by1), (bx2, by2), body_color, 2)
                
                # Corner accent lines (thickness 3) for premium HUD appearance
                d_len = min(22, (bx2 - bx1) // 4, (by2 - by1) // 4)
                cv2.line(frame, (bx1, by1), (bx1 + d_len, by1), body_color, 3)
                cv2.line(frame, (bx1, by1), (bx1, by1 + d_len), body_color, 3)
                cv2.line(frame, (bx2, by1), (bx2 - d_len, by1), body_color, 3)
                cv2.line(frame, (bx2, by1), (bx2, by1 + d_len), body_color, 3)
                cv2.line(frame, (bx1, by2), (bx1 + d_len, by2), body_color, 3)
                cv2.line(frame, (bx1, by2), (bx1, by2 - d_len), body_color, 3)
                cv2.line(frame, (bx2, by2), (bx2 - d_len, by2), body_color, 3)
                cv2.line(frame, (bx2, by2), (bx2, by2 - d_len), body_color, 3)
                
                # Small YOLO badge on upper corner
                yolo_tag = f" YOLO11 #{tid} "
                (yt_w, yt_h), _ = cv2.getTextSize(yolo_tag, cv2.FONT_HERSHEY_SIMPLEX, 0.38, 1)
                cv2.rectangle(frame, (bx1, max(0, by1 - yt_h - 4)), (bx1 + yt_w, by1), body_color, -1)
                cv2.putText(frame, yolo_tag, (bx1, by1 - 3), cv2.FONT_HERSHEY_SIMPLEX, 0.38, (0, 0, 0), 1, cv2.LINE_AA)
                
                # Ground contact marker (feet_point)
                curr_leg = t.get("current_leg")
                if curr_leg:
                    lx, ly = int(curr_leg[0]), int(curr_leg[1])
                    if 0 <= lx < w and 0 <= ly < h:
                        cv2.circle(frame, (lx, ly), 5, (0, 255, 255), -1)
                        cv2.circle(frame, (lx, ly), 9, (255, 200, 0), 1)

        # 1c. Face Bounding Box & Recognition Name Tag (Only draw if recognized or real face detected)
        has_face = t.get("has_real_face", False) or is_recognized
        face_bboxes = t.get("bboxes", [])
        if has_face and face_bboxes:
            fx1, fy1, fx2, fy2 = map(int, face_bboxes[-1])
            fx1, fy1 = max(0, fx1), max(0, fy1)
            fx2, fy2 = min(w, fx2), min(h, fy2)
            
            if (fx2 - fx1) > 12 and (fy2 - fy1) > 12:
                if is_recognized:
                    face_color = (0, 255, 70)   # Vivid Emerald Green
                    label_text = f" {emp_id.replace('_', ' ').title()} ({conf*100:.0f}%) "
                else:
                    face_color = (0, 180, 255)  # Bright Amber / Gold
                    label_text = f" Person #{tid} "
                
                # Face Box
                cv2.rectangle(frame, (fx1, fy1), (fx2, fy2), face_color, 2)
                
                # Text Badge above face
                (txt_w, txt_h), _ = cv2.getTextSize(label_text, cv2.FONT_HERSHEY_SIMPLEX, 0.45, 1)
                lbl_y1 = max(0, fy1 - txt_h - 8)
                lbl_y2 = fy1
                lbl_x1 = fx1
                lbl_x2 = min(w, fx1 + txt_w + 4)
                
                cv2.rectangle(frame, (lbl_x1, lbl_y1), (lbl_x2, lbl_y2), face_color, -1)
                cv2.putText(frame, label_text, (lbl_x1 + 2, lbl_y2 - 3), 
                            cv2.FONT_HERSHEY_SIMPLEX, 0.45, (0, 0, 0), 1, cv2.LINE_AA)

    # ── 2. Direct Instant Fallback: If no tracks active, render fresh raw detections ──
    if not tracks_list and raw_dets and (cur_time - raw_time <= 0.40):
        for rd in raw_dets:
            pb = rd.get("body_bbox")
            if pb:
                bx1, by1, bx2, by2 = map(int, pb)
                cv2.rectangle(frame, (max(0, bx1), max(0, by1)), (min(w, bx2), min(h, by2)), (255, 200, 0), 2)
                cv2.putText(frame, " YOLO11 Body ", (max(0, bx1), max(18, by1 - 4)), 
                            cv2.FONT_HERSHEY_SIMPLEX, 0.40, (0, 255, 255), 1, cv2.LINE_AA)
            fb = rd.get("bbox")
            if fb is not None:
                fx1, fy1, fx2, fy2 = map(int, fb)
                cv2.rectangle(frame, (max(0, fx1), max(0, fy1)), (min(w, fx2), min(h, fy2)), (0, 180, 255), 2)
                cv2.putText(frame, " Face Detected ", (max(0, fx1), max(18, fy1 - 4)), 
                            cv2.FONT_HERSHEY_SIMPLEX, 0.40, (0, 255, 255), 1, cv2.LINE_AA)

    return frame


# ==========================================================================
# CCTV STREAM PROCESSOR WITH ADVANCED SEQUENCE STATE MACHINE
# ==========================================================================

class CCTVStreamProcessor(threading.Thread):
    def __init__(self, camera_id, name, source, site_name, event_type, threshold=0.36, node_server="http://localhost:3000", invert_direction=False, ignore_roi=None):
        super().__init__()
        self.camera_id = camera_id
        self.name = name
        self.source = source  # Can be RTSP URL, file path, or webcam index (int)
        self.site_name = site_name
        self.event_type = event_type  # 'entry', 'exit', or 'auto'
        self.threshold = threshold
        self.node_server = node_server
        self.invert_direction = invert_direction
        self.ignore_roi = ignore_roi or []
        
        self.running = False
        self.latest_frame = None
        self.latest_frame_time = 0
        self.grab_thread = None

        # ── Producer-consumer inference pipeline ───────────────────────────────
        # maxsize=6: larger buffer supports 5 people in frame (each detection batch is heavier)
        # without dropping frames when the tracker briefly falls behind.
        self._detection_queue = queue.Queue(maxsize=6)
        self._inference_thread = None

        # Shared frame ring-buffer: avoids copying the full frame into every track.
        # Size=64 covers ~4 seconds at 15 FPS; supports 5 simultaneous tracks safely.
        self._frame_ring = []          # list of np.ndarray (no copy on insert)
        self._frame_ring_idx = 0       # next write position
        self._frame_ring_size = 64
        self._frame_ring_lock = threading.Lock()

        # Rolling continuous video buffer for smooth 4-6 second MP4 clips (60-70 frames @ 10 FPS = 6-7s window)
        self.video_ring = deque(maxlen=70)
        self.video_ring_lock = threading.Lock()
        self._last_video_frame_time = 0.0

        # In-memory LRU identity cache: prevents dropping known identity across brief detection misses
        self._id_cache = OrderedDict()  # key: track_id → (best_emp_id, best_conf, votes)
        self._id_cache_max = 20

        # Centroid tracker details (Multi-target face tracking)
        self.tracks = {}  # { track_id: { ... } }
        self.tracks_lock = threading.RLock()
        self.latest_raw_detections = []
        self.latest_raw_detections_time = 0.0
        self.next_track_id = 0
        self.max_disappeared_seconds = 4.5   # 4.5s after leaving camera field, movement is confirmed
        self.max_disappeared_unknown = 4.0   # 4.0s for unrecognized targets
        self.cooldowns = {}  # { "employee_id_eventtype": timestamp }
        self.cooldown_seconds = 2  # Reduced to 2s for rapid group entries
        
        # Door opening/closing detection state
        self.door_baseline = None
        self.door_state = "closed"  # "closed", "opening", "open", "closing"
        
        # Background subtractor for correlation motion tracking
        self.bg_subtractor = cv2.createBackgroundSubtractorMOG2(history=150, varThreshold=25, detectShadows=False)
        self.motion_tracks = {}
        self.next_motion_id = 0
        
        # Parse source if it's a webcam index (e.g. "0" -> 0)
        try:
            if str(source).isdigit():
                self.source = int(source)
        except Exception:
            pass

    def get_active_tracks(self):
        """Thread-safe snapshot of active tracks and recent detections for live HUD rendering."""
        with self.tracks_lock:
            res = []
            now = time.time()
            for tid, t in self.tracks.items():
                last_seen = t.get("last_seen_wall_time", t.get("last_seen_time", 0))
                # Only render targets active within the last 0.45 seconds (prevents lagging ghost boxes)
                if now - last_seen <= 0.45:
                    res.append({
                        "tid": tid,
                        "emp_id": t.get("best_emp_id"),
                        "confidence": t.get("best_confidence", 0.0),
                        "centroids": list(t.get("centroids", [])),
                        "bboxes": [b.copy() if hasattr(b, "copy") else list(b) for b in t.get("bboxes", [])],
                        "body_bboxes": [b.copy() if hasattr(b, "copy") else list(b) for b in t.get("body_bboxes", [])],
                        "current_leg": t.get("current_leg"),
                        "last_seen": last_seen,
                        "age": now - last_seen,
                        "is_stationary": t.get("is_stationary", False),
                        "has_real_face": t.get("has_real_face", False),
                        "motion_verified": t.get("motion_verified", False)
                    })
            raw_dets = [dict(d) for d in self.latest_raw_detections]
            return res, raw_dets, self.latest_raw_detections_time

    def check_correlation_mode(self):
        # Disable Dual-Camera Correlation Mode completely to prevent silent skips and drops.
        # Each camera is physically positioned for a specific direction (Entrance vs Exit)
        # and should operate independently.
        return False


    def _open_source(self):
        if isinstance(self.source, int):
            c = cv2.VideoCapture(self.source)
        else:
            os.environ["OPENCV_FFMPEG_CAPTURE_OPTIONS"] = "tls_verify;0;stimeout;5000000;rtsp_transport;tcp;fflags;nobuffer;max_delay;500000"
            c = cv2.VideoCapture(self.source, cv2.CAP_FFMPEG)
            c.set(cv2.CAP_PROP_BUFFERSIZE, 1)
        return c

    def run(self):
        self.running = True
        logger.info(f"[{self.name}] Starting multi-person stream capture on: {self.source}")
        
        cap = self._open_source()
        if not cap.isOpened():
            logger.warning(f"[{self.name}] Initial connection to {self.source} pending. Entering persistent retry grab loop...")

        # ── Frame-grab thread ─────────────────────────────────────────────────
        def grab_loop():
            nonlocal cap
            last_frame_time = time.time()
            while self.running:
                try:
                    # Persistent connect/reconnect if camera is offline or not opened
                    if cap is None or not cap.isOpened():
                        time.sleep(2.0)
                        if not self.running:
                            break
                        if cap is not None:
                            try:
                                cap.release()
                            except Exception:
                                pass
                        cap = self._open_source()
                        if cap.isOpened():
                            logger.info(f"[{self.name}] Connected to video source: {self.source}")
                            last_frame_time = time.time()
                        else:
                            time.sleep(3.0)
                            continue

                    # Grab latest frame from video source
                    ret, frame = cap.read()
                    if ret and frame is not None:
                        now_v = time.time()
                        self.latest_frame = frame
                        self.latest_frame_time = now_v
                        last_frame_time = now_v

                        # Store in rolling video ring: at 10 FPS when tracks exist, 1 FPS when idle
                        need_record = (len(self.tracks) > 0)
                        min_rec_interval = 0.10 if need_record else 1.0
                        if now_v - self._last_video_frame_time >= min_rec_interval:
                            self._last_video_frame_time = now_v
                            h_orig, w_orig = frame.shape[:2]
                            v_w = 640
                            v_h = int(h_orig * (640 / w_orig))
                            v_frame = cv2.resize(frame, (v_w, v_h), interpolation=cv2.INTER_LINEAR)
                            with self.video_ring_lock:
                                self.video_ring.append((now_v, v_frame))
                        time.sleep(0.01)
                    else:
                        if time.time() - last_frame_time > 5.0:
                            logger.warning(f"[{self.name}] RTSP stream inactive for 5s. Reconnecting...")
                            try:
                                cap.release()
                            except Exception:
                                pass
                            time.sleep(1.0)
                            cap = self._open_source()
                            last_frame_time = time.time()
                        else:
                            time.sleep(0.02)
                except Exception as e:
                    logger.error(f"[{self.name}] Error in grab loop: {e}")
                    time.sleep(1.0)

        self.grab_thread = threading.Thread(target=grab_loop, daemon=True)
        self.grab_thread.start()

        # ── Model init (shared singleton instance to eliminate thread oversubscription) ──
        from face_recognition_service import initialize_model
        self.model = initialize_model(model_name='buffalo_l')
        
        # Load initial embeddings
        embeddings_file = os.path.join(os.path.dirname(__file__), 'data', 'employee_embeddings.json')
        if os.path.exists(embeddings_file):
            self.model.load_embeddings(embeddings_file)
            try:
                self.last_embeddings_mtime = os.path.getmtime(embeddings_file)
            except Exception:
                self.last_embeddings_mtime = 0
        else:
            self.last_embeddings_mtime = 0

        # ── Inference thread (producer) ───────────────────────────────────────
        # Runs model.detect_faces() in its own thread so the tracking loop
        # (consumer) is never blocked waiting for InsightFace.
        def inference_loop():
            frame_counter = 0
            while self.running:
                try:
                    # Dynamically reload embeddings if database is updated on disk
                    if os.path.exists(embeddings_file):
                        try:
                            mtime = os.path.getmtime(embeddings_file)
                            if getattr(self, "last_embeddings_mtime", 0) != mtime:
                                logger.info(f"[{self.name}] Detected updated embeddings file on disk. Reloading...")
                                self.model.load_embeddings(embeddings_file)
                                self.last_embeddings_mtime = mtime
                                self._emb_matrix_len = -1
                        except Exception as reload_err:
                            logger.error(f"[{self.name}] Failed to reload embeddings: {reload_err}")

                    frame = self.latest_frame
                    frame_time = getattr(self, "latest_frame_time", time.time())
                    if frame is None or (time.time() - self.latest_frame_time > 5.0):
                        time.sleep(0.05)
                        continue

                    # Prevent re-inferencing on the exact same grabbed frame
                    if frame_time == getattr(self, "_last_proc_frame_time", 0.0):
                        time.sleep(0.02)
                        continue
                    self._last_proc_frame_time = frame_time

                    # Strict FPS pacing: 10 FPS with active tracks/people (100ms), 3.5 FPS when empty (280ms)
                    min_interval = 0.10 if (len(self.tracks) > 0 or getattr(self, '_had_active_pose', False)) else 0.28
                    now_t = time.time()
                    elapsed = now_t - getattr(self, "_last_infer_t", 0.0)
                    if elapsed < min_interval:
                        time.sleep(min_interval - elapsed)
                    else:
                        time.sleep(0.01)  # Always yield CPU time-slice to OS
                    self._last_infer_t = time.time()

                    # Store frame in shared ring buffer (no copy — ring holds references)
                    with self._frame_ring_lock:
                        idx = self._frame_ring_idx % self._frame_ring_size
                        if len(self._frame_ring) < self._frame_ring_size:
                            self._frame_ring.append(frame)
                        else:
                            self._frame_ring[idx] = frame
                        self._frame_ring_idx += 1
                        ring_ref_idx = idx  # tracker will use this index

                    # Ultra-fast YOLO11n-pose DirectML GPU engine (~7.8ms on RTX 5060)
                    h, w = frame.shape[:2]
                    raw_poses = self.model.detect_poses(frame, conf=0.38, imgsz=480)
                    
                    # Filter out poses that are entirely within ignore_roi (e.g. receptionist desk)
                    active_poses = []
                    for p in raw_poses:
                        hp = p["head_point"]
                        in_ignore = False
                        if self.ignore_roi:
                            for box in self.ignore_roi:
                                rx1, ry1, rx2, ry2 = box[0] * w, box[1] * h, box[2] * w, box[3] * h
                                if rx1 <= hp[0] <= rx2 and ry1 <= hp[1] <= ry2:
                                    in_ignore = True
                                    break
                        if not in_ignore:
                            active_poses.append(p)
                    self._had_active_pose = (len(active_poses) > 0)

                    # DirectML GPU Face Detection (~8.8ms on RTX 5060)
                    # Triggered whenever non-ignored active people are in view
                    raw_faces = []
                    proc_frame = frame
                    scale_x, scale_y = 1.0, 1.0
                    if len(active_poses) > 0:
                        raw_faces, proc_frame = self.model.detect_faces(frame)
                        proc_h, proc_w = proc_frame.shape[:2]
                        scale_x = w / proc_w
                        scale_y = h / proc_h

                    detections = []
                    matched_pose_indices = set()

                    for face in raw_faces:
                        bbox = face.bbox
                        x1, y1, x2, y2 = map(int, bbox)
                        
                        # Scale coordinates back to original size for tracking
                        x1_scaled = int(x1 * scale_x)
                        y1_scaled = int(y1 * scale_y)
                        x2_scaled = int(x2 * scale_x)
                        y2_scaled = int(y2 * scale_y)
                        cx_scaled = int((x1_scaled + x2_scaled) / 2)
                        cy_scaled = int((y1_scaled + y2_scaled) / 2)
                        bbox_scaled = np.array([x1_scaled, y1_scaled, x2_scaled, y2_scaled], dtype=np.float32)

                        # Match face to corresponding body and leg pose (closest head point to face center)
                        best_p = None
                        best_p_idx = -1
                        min_head_dist = float('inf')
                        for p_idx, p in enumerate(raw_poses):
                            if p_idx in matched_pose_indices:
                                continue
                            pb = p["body_bbox"]
                            if (pb[0] - 40 <= cx_scaled <= pb[2] + 40) and (pb[1] - 40 <= cy_scaled <= pb[1] + (pb[3] - pb[1]) * 0.55):
                                hp = p.get("head_point", ((pb[0]+pb[2])/2, pb[1]))
                                dist = ((hp[0] - cx_scaled)**2 + (hp[1] - cy_scaled)**2)**0.5
                                if dist < min_head_dist:
                                    min_head_dist = dist
                                    best_p = p
                                    best_p_idx = p_idx
                        
                        if best_p is not None:
                            matched_pose_indices.add(best_p_idx)
                            head_point = best_p["head_point"]
                            feet_point = best_p["feet_point"]
                            knees_y = best_p["knees_y"]
                            ankles_y = best_p["ankles_y"]
                            body_bbox = best_p["body_bbox"]
                        else:
                            # If pose was skipped this frame, look up last known leg offset for close track
                            last_track_leg = None
                            for t in self.tracks.values():
                                tc = t["centroids"][-1]
                                if abs(tc[0] - cx_scaled) < 80 and abs(tc[1] - cy_scaled) < 80:
                                    if "current_leg" in t:
                                        dx = cx_scaled - tc[0]
                                        dy = cy_scaled - tc[1]
                                        last_track_leg = (int(t["current_leg"][0] + dx), int(t["current_leg"][1] + dy))
                                        knees_y = (t.get("knees_y") or (cy_scaled + 80)) + dy
                                        ankles_y = float(last_track_leg[1])
                                        break
                            if last_track_leg is not None:
                                head_point = (cx_scaled, cy_scaled)
                                feet_point = last_track_leg
                                face_h = max(y2_scaled - y1_scaled, 25)
                                body_bbox = [x1_scaled - face_h, y1_scaled, x2_scaled + face_h, feet_point[1]]
                            else:
                                # Anthropometric estimation if pose partially obscured
                                face_h = max(y2_scaled - y1_scaled, 25)
                                est_h = min(h - y1_scaled, int(face_h * 6.8))
                                feet_point = (cx_scaled, min(h, y1_scaled + est_h))
                                head_point = (cx_scaled, cy_scaled)
                                knees_y = y1_scaled + est_h * 0.60
                                ankles_y = float(feet_point[1])
                                body_bbox = [x1_scaled - face_h, y1_scaled, x2_scaled + face_h, feet_point[1]]

                        # ── Exclusion Zone (ROI Masking) ──────────────────────────
                        roi_ignored = False
                        if self.ignore_roi:
                            for box in self.ignore_roi:
                                rx1, ry1, rx2, ry2 = box[0] * w, box[1] * h, box[2] * w, box[3] * h
                                if rx1 <= cx_scaled <= rx2 and ry1 <= cy_scaled <= ry2:
                                    roi_ignored = True
                                    break
                        if roi_ignored:
                            continue  # DISCARD COMPLETELY! Do not send to tracker or matcher.

                        # ── Liveness (Laplacian variance) ────────────────────────
                        # Top-angle cameras (Gate 1, Gate 3) see slightly blurry faces
                        # from above; lower the threshold to 80 for top-down angles.
                        liveness = False
                        is_topdown = any(n in self.name.lower() for n in ['gate 1', 'gate 3'])
                        liveness_thresh = 80.0 if is_topdown else 150.0
                        if x2_scaled > x1_scaled and y2_scaled > y1_scaled:
                            face_crop = frame[max(0, y1_scaled):min(h, y2_scaled), max(0, x1_scaled):min(w, x2_scaled)]
                            if face_crop.size > 0:
                                gray_crop = cv2.cvtColor(face_crop, cv2.COLOR_BGR2GRAY)
                                lap_var = cv2.Laplacian(gray_crop, cv2.CV_64F).var()
                                if lap_var > liveness_thresh:
                                    liveness = True

                        detections.append({
                            "bbox": bbox_scaled,
                            "centroid": (cx_scaled, cy_scaled),
                            "head_point": head_point,
                            "feet_point": feet_point,
                            "knees_y": knees_y,
                            "ankles_y": ankles_y,
                            "body_bbox": body_bbox,
                            "emp_id": None,
                            "confidence": 0.0,
                            "best_match": None,
                            "best_score": 0.0,
                            "liveness": liveness,
                            "roi_ignored": roi_ignored,
                            "ring_idx": ring_ref_idx,
                            "face_obj": face,
                            "enhanced_frame": proc_frame,
                        })

                    # Handle walking people whose face was missed on this frame (looking down/away)
                    # but whose body/legs are actively walking across the threshold
                    if len(self.tracks) > 0 and len(raw_poses) > len(matched_pose_indices):
                        for p_idx, p in enumerate(raw_poses):
                            if p_idx in matched_pose_indices:
                                continue
                            pb = p["body_bbox"]
                            feet_pt = p["feet_point"]
                            best_tid = None
                            min_pose_dist = float('inf')
                            for tid, t in self.tracks.items():
                                # Do not steal identity from a track if another detection already matched it this frame
                                last_leg = t.get("current_leg", t["centroids"][-1])
                                dist = ((feet_pt[0] - last_leg[0])**2 + (feet_pt[1] - last_leg[1])**2)**0.5
                                if dist < 85.0 and dist < min_pose_dist:
                                    min_pose_dist = dist
                                    best_tid = tid

                            if best_tid is not None:
                                t = self.tracks[best_tid]
                                est_w = pb[2] - pb[0]
                                syn_fx1 = int(p["head_point"][0] - est_w * 0.25)
                                syn_fy1 = int(pb[1])
                                syn_fx2 = int(p["head_point"][0] + est_w * 0.25)
                                syn_fy2 = int(pb[1] + (pb[3] - pb[1]) * 0.25)
                                detections.append({
                                    "bbox": np.array([syn_fx1, syn_fy1, syn_fx2, syn_fy2], dtype=np.float32),
                                    "centroid": (int(p["head_point"][0]), int(p["head_point"][1])),
                                    "head_point": p["head_point"],
                                    "feet_point": p["feet_point"],
                                    "knees_y": p["knees_y"],
                                    "ankles_y": p["ankles_y"],
                                    "body_bbox": p["body_bbox"],
                                    "emp_id": t.get("best_emp_id"),
                                    "confidence": t.get("best_confidence", 0.0),
                                    "best_match": t.get("best_emp_id"),
                                    "best_score": t.get("best_confidence", 0.0),
                                    "liveness": True,
                                    "roi_ignored": False,
                                    "ring_idx": ring_ref_idx,
                                    "face_obj": None,
                                    "enhanced_frame": proc_frame,
                                })
                                matched_pose_indices.add(p_idx)

                    # ── Register remaining unmatched YOLO11 poses as person tracks ──
                    # Ensures people entering with their back turned or looking at phones
                    # are immediately detected, motion-tracked, and located across the workplace!
                    if len(raw_poses) > len(matched_pose_indices):
                        for p_idx, p in enumerate(raw_poses):
                            if p_idx in matched_pose_indices:
                                continue
                            pb = p["body_bbox"]
                            hp = p["head_point"]
                            fp = p["feet_point"]
                            
                            # Check ROI ignore
                            roi_ignored = False
                            if self.ignore_roi:
                                for box in self.ignore_roi:
                                    rx1, ry1, rx2, ry2 = box[0] * w, box[1] * h, box[2] * w, box[3] * h
                                    if rx1 <= hp[0] <= rx2 and ry1 <= hp[1] <= ry2:
                                        roi_ignored = True
                                        break
                            if roi_ignored:
                                continue

                            est_w = pb[2] - pb[0]
                            syn_fx1 = int(hp[0] - est_w * 0.25)
                            syn_fy1 = int(pb[1])
                            syn_fx2 = int(hp[0] + est_w * 0.25)
                            syn_fy2 = int(pb[1] + (pb[3] - pb[1]) * 0.30)
                            
                            detections.append({
                                "bbox": np.array([syn_fx1, syn_fy1, syn_fx2, syn_fy2], dtype=np.float32),
                                "centroid": (int(hp[0]), int(hp[1])),
                                "head_point": hp,
                                "feet_point": fp,
                                "knees_y": p.get("knees_y"),
                                "ankles_y": p.get("ankles_y"),
                                "body_bbox": pb,
                                "emp_id": None,
                                "confidence": 0.0,
                                "best_match": None,
                                "best_score": 0.0,
                                "liveness": True,
                                "roi_ignored": False,
                                "ring_idx": ring_ref_idx,
                                "face_obj": None,
                                "enhanced_frame": proc_frame,
                            })
                            matched_pose_indices.add(p_idx)

                    # Store latest raw detections for zero-latency live HUD overlay
                    with self.tracks_lock:
                        self.latest_raw_detections = [
                            {
                                "bbox": det["bbox"].copy() if hasattr(det["bbox"], "copy") else list(det["bbox"]),
                                "body_bbox": list(det["body_bbox"]) if det.get("body_bbox") else None,
                                "emp_id": det.get("emp_id"),
                                "confidence": det.get("confidence", 0.0),
                                "centroid": det.get("centroid"),
                                "feet_point": det.get("feet_point"),
                            }
                            for det in detections
                        ]
                        self.latest_raw_detections_time = time.time()

                    # Push to queue (non-blocking: drop if tracker hasn't consumed yet)
                    try:
                        self._detection_queue.put_nowait((detections, ring_ref_idx, frame, frame_time))
                    except queue.Full:
                        pass  # Tracker is behind; drop this batch — next frame will be fresher
                    time.sleep(0.02)

                except Exception as e:
                    logger.error(f"[{self.name}] Error in inference loop: {e}")
                    traceback.print_exc()
                    time.sleep(0.1)

        self._inference_thread = threading.Thread(target=inference_loop, daemon=True, name=f"infer-{self.camera_id}")
        self._inference_thread.start()
        logger.info(f"[{self.name}] Inference thread started (fast detection-only + adaptive frame skip)")

        # ── Tracking thread (consumer / main loop) ────────────────────────────
        while self.running:
            try:
                # Block up to 0.4s waiting for the next detection batch
                try:
                    detections, ring_ref_idx, frame, frame_time = self._detection_queue.get(timeout=0.4)
                except queue.Empty:
                    # Periodically expire stale tracks even during idle periods (prevents dead track lingering)
                    self.expire_stale_tracks(time.time(), self.latest_frame)
                    continue

                correlation_mode = self.check_correlation_mode()

                if not correlation_mode:
                    self.detect_door_state(frame)

                self.update_tracker(detections, frame, frame_time)

                if correlation_mode:
                    self.detect_motion_and_track(frame, time.time())

            except Exception as e:
                logger.error(f"[{self.name}] Error in tracking loop: {e}")
                traceback.print_exc()

        logger.info(f"[{self.name}] Stopping stream capture")
        self.running = False
        cap.release()

    def detect_door_state(self, frame):
        """Estimate door state based on image diffs in the central ROI area"""
        h, w = frame.shape[:2]
        
        # Door region of interest (central 40% of the frame)
        door_y1, door_y2 = int(h * 0.3), int(h * 0.7)
        door_x1, door_x2 = int(w * 0.3), int(w * 0.7)
        door_roi = frame[door_y1:door_y2, door_x1:door_x2]
        
        gray_roi = cv2.cvtColor(door_roi, cv2.COLOR_BGR2GRAY)
        gray_roi = cv2.GaussianBlur(gray_roi, (21, 21), 0)
        
        if self.door_baseline is None:
            self.door_baseline = gray_roi
            self.door_state = "closed"
        else:
            # Calculate visual change compared to baseline
            frame_delta = cv2.absdiff(self.door_baseline, gray_roi)
            thresh = cv2.threshold(frame_delta, 25, 255, cv2.THRESH_BINARY)[1]
            change_pct = (np.sum(thresh == 255) / thresh.size) * 100.0
            
            # Slowly update running average baseline to absorb environmental light changes
            cv2.addWeighted(self.door_baseline, 0.98, gray_roi, 0.02, 0, self.door_baseline)
            
            # Estimate state transition
            if change_pct > 8.0:
                if self.door_state == "closed":
                    self.door_state = "opening"
                    logger.info(f"[{self.name}] [Sequence] Door state: closed -> opening (diff: {change_pct:.1f}%)")
                elif self.door_state == "opening" and change_pct > 15.0:
                    self.door_state = "open"
                    logger.info(f"[{self.name}] [Sequence] Door state: opening -> open (diff: {change_pct:.1f}%)")
            else:
                if self.door_state in ("opening", "open"):
                    self.door_state = "closing"
                    logger.info(f"[{self.name}] [Sequence] Door state: open -> closing (diff: {change_pct:.1f}%)")
                elif self.door_state == "closing":
                    self.door_state = "closed"
                    logger.info(f"[{self.name}] [Sequence] Door state: closing -> closed (stable baseline restored)")

    def expire_stale_tracks(self, now, frame=None):
        """Clean up or confirm tracks that have disappeared beyond threshold.
        Called on both active frames and during detection timeouts to prevent dead tracks from lingering.
        """
        frame_to_use = frame if frame is not None else getattr(self, "latest_frame", None)
        for tid in list(self.tracks.keys()):
            if tid not in self.tracks:
                continue
            disappeared_duration = now - self.tracks[tid]["last_seen_time"]
            frames_active = self.tracks[tid].get("frames_active", 0)
            has_emp = bool(self.tracks[tid].get("best_emp_id"))

            # Rapidly drop stationary unidentified objects (parked bikes/scooters)
            if self.tracks[tid].get("is_stationary", False) and not has_emp:
                max_disappear = 1.0
            elif not has_emp and frames_active < 2:
                max_disappear = 4.0
            else:
                max_disappear = self.max_disappeared_seconds if has_emp else self.max_disappeared_unknown

            if not self.tracks[tid].get("crossed", False) and disappeared_duration >= max_disappear:
                self.check_fallback_trajectory(tid, frame_to_use)

            if self.tracks[tid].get("crossed", False):
                if not self.tracks[tid].get("confirmed", False) and disappeared_duration >= max_disappear:
                    self.tracks[tid]["confirmed"] = True
                    crossing_dir_val = self.tracks[tid].get("crossing_direction")
                    curr_y_val = self.tracks[tid]["centroids"][-1][1]
                    logger.info(f"[{self.name}] [Path Track] Confirming expired track {tid} (direction: {crossing_dir_val}, final position: {curr_y_val})")
                    self.confirm_attendance_event(tid, self.tracks[tid].get("best_frame", frame_to_use))

                if disappeared_duration >= max_disappear:
                    self._id_cache.pop(tid, None)
                    del self.tracks[tid]
            elif disappeared_duration >= max_disappear:
                best_emp = self.tracks[tid].get("best_emp_id")
                logger.info(f"[{self.name}] Expiring uncrossed track {tid} (emp={best_emp}, frames={frames_active}) -- no line crossing confirmed.")
                self._id_cache.pop(tid, None)
                del self.tracks[tid]

    def update_tracker(self, detections, frame, frame_time=None):
        now = frame_time if frame_time is not None else time.time()
        
        # 1. Clean up stale tracks BEFORE Hungarian matching so ghost tracks are never resurrected
        self.expire_stale_tracks(now, frame)

        # If no active tracks, register all detections as new tracks
        if len(self.tracks) == 0:
            for det in detections:
                self.register_track(det, now, frame)
            return

        track_ids = list(self.tracks.keys())
        track_centroids = [self.tracks[tid]["centroids"][-1] for tid in track_ids]

        matched_detections = set()
        matched_tracks = set()

        # Hungarian Algorithm: Optimal 1-to-1 assignment
        MATCH_THRESHOLD = 75.0

        if len(detections) > 0 and len(track_ids) > 0:
            if detections:
                diags = []
                for det in detections:
                    bb = det["bbox"]
                    diag = ((bb[2] - bb[0]) ** 2 + (bb[3] - bb[1]) ** 2) ** 0.5
                    diags.append(diag)
                avg_diag = float(np.mean(diags))
                MATCH_THRESHOLD = max(110.0, avg_diag * 0.85)

            cost_matrix = np.zeros((len(detections), len(track_ids)), dtype=np.float32)
            for d_idx, det in enumerate(detections):
                dc = np.array(det["centroid"], dtype=np.float32)
                db = det.get("body_bbox")
                for t_idx, tc in enumerate(track_centroids):
                    tid = track_ids[t_idx]
                    dt = now - self.tracks[tid]["last_seen_time"]
                    # If track hasn't been seen for > 4.5 seconds, forbid matching
                    if dt > 4.5:
                        cost_matrix[d_idx, t_idx] = 1e6
                    else:
                        dist = float(np.linalg.norm(dc - np.array(tc, dtype=np.float32)))
                        # Incorporate Body IoU bonus to guarantee persistent tracking during fast walking
                        tb = self.tracks[tid].get("body_bboxes", [])[-1] if self.tracks[tid].get("body_bboxes") else None
                        if db and tb:
                            ix1 = max(db[0], tb[0])
                            iy1 = max(db[1], tb[1])
                            ix2 = min(db[2], tb[2])
                            iy2 = min(db[3], tb[3])
                            iw = max(0, ix2 - ix1)
                            ih = max(0, iy2 - iy1)
                            inter = iw * ih
                            area_d = max(1, (db[2] - db[0]) * (db[3] - db[1]))
                            area_t = max(1, (tb[2] - tb[0]) * (tb[3] - tb[1]))
                            union = area_d + area_t - inter
                            iou = inter / union if union > 0 else 0.0
                            dist = max(0.0, dist - (iou * 180.0))
                        cost_matrix[d_idx, t_idx] = dist

            if _HAS_SCIPY:
                row_ind, col_ind = linear_sum_assignment(cost_matrix)
                assignments = list(zip(row_ind, col_ind))
            else:
                assignments = []
                used_tracks = set()
                for d_idx in range(len(detections)):
                    best_t = int(np.argmin(cost_matrix[d_idx]))
                    if best_t not in used_tracks:
                        assignments.append((d_idx, best_t))
                        used_tracks.add(best_t)

            for d_idx, t_idx in assignments:
                tid = track_ids[t_idx]
                dt = now - self.tracks[tid]["last_seen_time"]
                if dt > 4.5:
                    continue  # Track is stale; do not match!
                dt_capped = min(dt, 3.5)
                track_threshold = MATCH_THRESHOLD + 120.0 * dt_capped
                # If detection matches the track's recognized employee, allow larger matching tolerance
                track_emp = self.tracks[tid].get("best_emp_id")
                det_emp = detections[d_idx].get("best_match")
                if track_emp and det_emp and track_emp == det_emp:
                    track_threshold *= 1.4
                if cost_matrix[d_idx, t_idx] < track_threshold:
                    self.update_track(tid, detections[d_idx], now, frame)
                    matched_detections.add(d_idx)
                    matched_tracks.add(tid)

        # ── Register every unmatched detection as a new independent track ──────
        MAX_CONCURRENT_TRACKS = 60
        for det_idx, det in enumerate(detections):
            if det_idx not in matched_detections:
                if det.get("roi_ignored", False):
                    logger.info(f"[{self.name}] Skipping registration of new track in ignored ROI area at centroid {det['centroid']}")
                    continue
                bbox = det["bbox"]
                w_box = bbox[2] - bbox[0]
                h_box = bbox[3] - bbox[1]
                if w_box < 15 or h_box < 15:
                    continue
                if len(self.tracks) >= MAX_CONCURRENT_TRACKS:
                    logger.warning(f"[{self.name}] Max concurrent tracks ({MAX_CONCURRENT_TRACKS}) reached. Dropping new detection.")
                    continue
                self.register_track(det, now, frame)

        # ── Expire or confirm remaining unmatched tracks ───────────────────────
        self.expire_stale_tracks(now, frame)


    def register_track(self, det, now, frame):
        tid = self.next_track_id
        self.next_track_id += 1
        bbox = det["bbox"]
        area = (bbox[2] - bbox[0]) * (bbox[3] - bbox[1])
        track_min_y = det["centroid"][1]
        track_max_y = det["centroid"][1]
        track_min_x = det["centroid"][0]
        track_max_x = det["centroid"][0]
        
        # Run selective recognition on the new track
        best_match = None
        best_score = 0.0
        face_obj = det.get("face_obj")
        
        w_box = bbox[2] - bbox[0]
        h_box = bbox[3] - bbox[1]
        
        logger.info(f"[{self.name}] [Register Track] Attempting track {tid} registration. bbox size: {w_box}x{h_box}, face_obj exists: {face_obj is not None}")
        
        if face_obj is not None and w_box >= 18 and h_box >= 18:
            face_obj = self.model.extract_embedding_for_face(det["enhanced_frame"], face_obj)
            if face_obj.embedding is not None and self.model.embeddings_db:
                embedding = face_obj.embedding / np.linalg.norm(face_obj.embedding)
                
                # Rebuild embedding matrix cache only when DB changes
                db_len = len(self.model.embeddings_db)
                if getattr(self, "_emb_matrix_len", -1) != db_len:
                    self._emb_ids = list(self.model.embeddings_db.keys())
                    self._emb_mat = np.array(list(self.model.embeddings_db.values()), dtype=np.float32)
                    self._emb_matrix_len = db_len
                    
                scores = self._emb_mat @ embedding
                best_idx = int(np.argmax(scores))
                best_score = float(scores[best_idx])
                best_match = self._emb_ids[best_idx]
                logger.info(f"[{self.name}] [Register Track] Track {tid} recognition outcome: best_match={best_match}, score={best_score:.3f} (thresh={self.threshold})")
            else:
                logger.warning(f"[{self.name}] [Register Track] Track {tid} embedding extraction failed or DB is empty.")
        
        face_matches = {}
        emp_confidences = {}
        if best_match and best_score >= self.threshold:
            face_matches[best_match] = 1
            emp_confidences[best_match] = best_score
            det["emp_id"] = best_match
            det["confidence"] = best_score
            det["best_match"] = best_match
            det["best_score"] = best_score
        else:
            det["emp_id"] = None
            det["confidence"] = 0.0
            det["best_match"] = None
            det["best_score"] = 0.0

        # Store only a lightweight reference index into the shared ring buffer
        # instead of copying the full frame into each track dictionary.
        ring_ref = det.get("ring_idx", None)

        curr_head = det.get("head_point", det["centroid"])
        curr_leg = det.get("feet_point", (det["centroid"][0], det["centroid"][1] + 120))

        self.tracks[tid] = {
            "centroids": [det["centroid"]],
            "head_centroids": [curr_head],
            "leg_centroids": [curr_leg],
            "current_head": curr_head,
            "current_leg": curr_leg,
            "leg_y_start": curr_leg[1],
            "leg_x_start": curr_leg[0],
            "track_min_leg_y": curr_leg[1],
            "track_max_leg_y": curr_leg[1],
            "body_bboxes": [det.get("body_bbox", det["bbox"])],
            "knees_y": det.get("knees_y"),
            "ankles_y": det.get("ankles_y"),
            "bboxes": [det["bbox"]],
            "emp_id": det["emp_id"],
            "confidence": det["confidence"],
            "frames_active": 1,
            "last_seen_time": now,
            "last_seen_wall_time": time.time(),
            "liveness_passed": det["liveness"],
            "motion_verified": False,
            "has_real_face": bool(face_obj is not None),
            "is_stationary": False,
            
            # Sequence state tracker variables
            "approaching": False,
            "door_open_seen": False,
            "crossed": False,
            "crossing_time": 0.0,
            "crossing_direction": "",
            "y_start_original": det["centroid"][1],
            "x_start_original": det["centroid"][0],
            
            # Best quality tracking variables
            "best_area": area,
            "best_frame": frame.copy() if frame is not None else None,
            "best_ring_ref": ring_ref,
            "best_bbox": det["bbox"],
            "best_body_bbox": det.get("body_bbox"),
            "best_recognized_frame": frame.copy() if (best_match and best_score >= self.threshold and frame is not None) else None,
            "best_recognized_bbox": det["bbox"] if (best_match and best_score >= self.threshold) else None,
            "best_recognized_body_bbox": det.get("body_bbox") if (best_match and best_score >= self.threshold) else None,
            "best_confidence_max": best_score if (best_match and best_score >= self.threshold) else 0.0,
            "best_recognized_time": now if (best_match and best_score >= self.threshold) else None,
            "best_frame_time": now,
            "best_emp_id": best_match if best_score >= self.threshold else None,
            "best_confidence": best_score if best_score >= self.threshold else 0.0,
            "confirmed": False,
            "face_matches": face_matches,
            "emp_confidences": emp_confidences,
            
            # Persistent extremes
            "track_min_y": track_min_y,
            "track_max_y": track_max_y,
            "track_min_x": track_min_x,
            "track_max_x": track_max_x,
            
            # Video frames buffer (lightweight ring references instead of copies)
            "frames_buffer": [],
            "rec_attempts": 1 if (face_obj is not None and w_box >= 25 and h_box >= 25) else 0,
        }
        logger.debug(f"[{self.name}] Registered new face track {tid}")

    def get_y_line(self, h):
        """Return the virtual attendance line Y-position calibrated to each camera's field of view.
        
        Entry cameras (Entrance CCTV): door appears in lower portion of frame.
            -> y_line at 65% of height by default.
        Exit cameras (Exit CCTV): door appears in upper portion of frame.
            -> y_line at 32% of height by default.
        Override per-camera via camera_configs.json: "y_line_percent": 0.55
        """
        # Per-camera y_line_percent override (set in camera_configs.json "y_line_percent": 0.55).
        # Lets you calibrate the virtual line to the real door position without code changes.
        if hasattr(self, '_y_line_percent') and self._y_line_percent is not None:
            return int(h * self._y_line_percent)
        is_gate1_entry = self.name.lower() == 'gate 1 entry'
        is_gate1_exit = self.name.lower() == 'gate 1 exit'
        is_gate3_entry = self.name.lower() == 'gate 3 entry'
        is_gate3_exit = self.name.lower() == 'gate 3 exit'
        if is_gate1_entry or is_gate1_exit or is_gate3_entry or is_gate3_exit:
            return False

        is_entry_cam = 'entrance' in self.name.lower() or 'entry' in self.name.lower() or self.event_type == 'entry'
        if is_entry_cam:
            return int(h * 0.45)
        else:
            return int(h * 0.35)

    def check_track_confirmation(self, crossing_dir, curr_y, y_line):
        """Check if the track ended up on the correct destination side of y_line.
        
        Entrance / Entry CCTV:
          - Entry: Walks from door (top) to office (bottom). So Y increases, ends at Y >= y_line + 25.
          - Exit: Walks from office (bottom) to door (top). So Y decreases, ends at Y <= y_line - 25.
        Exit CCTV:
          - Exit: Walks from office (top) to door/outside (bottom). So Y increases, ends at Y >= y_line + 25.
          - Entry: Walks from door/outside (bottom) to office (top). So Y decreases, ends at Y <= y_line - 25.
        """
        is_entry_cam = 'entrance' in self.name.lower() or 'entry' in self.name.lower() or self.event_type == 'entry'
        if is_entry_cam:
            if crossing_dir == "entry" and curr_y >= y_line + 25:
                return True
            elif crossing_dir == "exit" and curr_y <= y_line - 25:
                return True
        else:
            if crossing_dir == "exit" and curr_y >= y_line + 25:
                return True
            elif crossing_dir == "entry" and curr_y <= y_line - 25:
                return True
        return False

    def check_hysteresis_reset(self, crossing_dir, curr_y, y_start, y_line=None):
        """Check if the person returned back in the opposite direction of their initial crossing trajectory.
        
        Entrance / Entry CCTV:
          - Entry: Walks downwards (Y increases). Cancel if they walk back up (Y < y_start - 40 or Y < y_line - 20).
          - Exit: Walks upwards (Y decreases). Cancel if they walk back down (Y > y_start + 40 or Y > y_line + 20).
        Exit CCTV:
          - Exit: Walks downwards (Y increases). Cancel if they walk back up (Y < y_start - 40 or Y < y_line - 20).
          - Entry: Walks upwards (Y decreases). Cancel if they walk back down (Y > y_start + 40 or Y > y_line + 20).
        """
        is_entry_cam = 'entrance' in self.name.lower() or 'entry' in self.name.lower() or self.event_type == 'entry'
        if is_entry_cam:
            if crossing_dir == "entry" and (curr_y < y_start - 40 or (y_line is not None and curr_y < y_line - 20)):
                return True
            elif crossing_dir == "exit" and (curr_y > y_start + 40 or (y_line is not None and curr_y > y_line + 20)):
                return True
        else:
            if crossing_dir == "exit" and (curr_y < y_start - 40 or (y_line is not None and curr_y < y_line - 20)):
                return True
            elif crossing_dir == "entry" and (curr_y > y_start + 40 or (y_line is not None and curr_y > y_line + 20)):
                return True
        return False

    def is_approaching_line(self, centroids, h):
        """Check if centroid coordinates are moving towards the middle line"""
        if len(centroids) < 2:
            return False
        line_y = self.get_y_line(h)
        prev_dist = abs(centroids[-2][1] - line_y)
        curr_dist = abs(centroids[-1][1] - line_y)

        return curr_dist < prev_dist and curr_dist < 80.0

    def check_fallback_trajectory(self, tid, frame):
        """Fallback: confirm a crossing if the person showed clear directional movement
        within the designated door zone, using their original start coordinate to support partial tracks."""
        track = self.tracks[tid]
        has_emp = bool(track.get("best_emp_id") and track.get("best_confidence", 0.0) >= self.threshold)
        if len(track["centroids"]) < 2 and not has_emp:
            return

        h, w = frame.shape[:2] if frame is not None else (720, 1280)
        is_gate1_entry = self.name.lower() == 'gate 1 entry'
        is_gate1_exit  = self.name.lower() == 'gate 1 exit'
        is_gate2_entry = self.name.lower() == 'gate 2 entry'
        is_gate2_exit  = self.name.lower() == 'gate 2 exit'
        is_gate3_entry = self.name.lower() == 'gate 3 entry'
        is_gate3_exit  = self.name.lower() == 'gate 3 exit'

        y_start = track.get("y_start_original", track["centroids"][0][1])
        y_end = track["centroids"][-1][1]
        x_end = track["centroids"][-1][0]
        x_start = track.get("x_start_original", track["centroids"][0][0])

        leg_y_start = track.get("leg_y_start", y_start + 120)
        leg_x_start = track.get("leg_x_start", x_start)
        curr_leg = track.get("current_leg", (x_end, y_end + 120))
        curr_leg_x, leg_y_end = curr_leg

        crossed = False
        crossing_point = (int(x_end), int(y_end))
        crossing_dir = ""
        net_displacement = abs(y_end - y_start)
        in_door_zone = False

        # 1. Gate 1 Entry
        if is_gate1_entry:
            door_y = int(h * 0.44)
            door_head = int(h * 0.35)
            in_corridor = (0.30 * w <= curr_leg_x <= 0.65 * w) or (0.30 * w <= x_end <= 0.65 * w)
            if in_corridor:
                # Entry: starts outside/at door (top) and moves into office tiles (bottom)
                if (y_start <= door_head + 20 and y_end >= door_head + 25 and (y_end - y_start >= 25)) or \
                   (leg_y_start <= door_y + 15 and leg_y_end >= door_y + 25 and (leg_y_end - leg_y_start >= 25)):
                    crossed = True
                    crossing_dir = "entry"
                    crossing_point = (int(curr_leg_x), door_y)
                # Exit: starts inside office tiles (bottom) and moves out through glass door (top)
                elif (y_start >= door_head + 25 and y_end <= door_head - 15 and (y_start - y_end >= 25)) or \
                     (leg_y_start >= door_y + 25 and leg_y_end <= door_y - 15 and (leg_y_start - leg_y_end >= 25)):
                    crossed = True
                    crossing_dir = "exit"
                    crossing_point = (int(curr_leg_x), door_y)

        # 2. Gate 1 Exit (Porch step boundary - employees calling/standing on porch are NOT marked as exit)
        elif is_gate1_exit:
            p1x, p1y = 0.176 * w, 0.953 * h
            p2x, p2y = 0.704 * w, 0.869 * h
            dx = p2x - p1x
            dy = p2y - p1y
            line_len = max((dx**2 + dy**2)**0.5, 1.0)
            
            # Signed distance: d < 0 is on porch (standing/calling); d > 0 is outside (stepped down)
            d_leg_start = (dx * (leg_y_start - p1y) - dy * (leg_x_start - p1x)) / line_len
            d_leg_curr  = (dx * (leg_y_end - p1y)   - dy * (curr_leg_x - p1x)) / line_len
            
            in_corridor = (0.10 * w <= curr_leg_x <= 0.75 * w) or (0.10 * w <= x_end <= 0.75 * w)
            if in_corridor:
                # Exit (top-to-bottom): leaves porch (d < 0) and steps down past red line (d > 0)
                if d_leg_start <= -15 and d_leg_curr >= +10 and (d_leg_curr - d_leg_start >= 25):
                    crossed = True
                    crossing_dir = "exit"
                    crossing_point = (int(curr_leg_x), int(leg_y_end))
                # Entry (bottom-to-top): steps from ground up onto porch
                elif d_leg_start >= +15 and d_leg_curr <= -10 and (d_leg_start - d_leg_curr >= 25):
                    crossed = True
                    crossing_dir = "entry"
                    crossing_point = (int(curr_leg_x), int(leg_y_end))

        # 3. Gate 2 Entry
        elif is_gate2_entry:
            threshold_y = int(h * 0.65)
            threshold_head = int(h * 0.38)
            in_corridor = (0.28 * w <= curr_leg_x <= 0.76 * w) or (0.28 * w <= x_end <= 0.76 * w)
            if in_corridor:
                # Entry: starts outside bike parking (top) and moves into workshop (bottom)
                if (y_start <= threshold_head + 20 and y_end >= threshold_head + 25 and (y_end - y_start >= 25)) or \
                   (leg_y_start <= threshold_y + 15 and leg_y_end >= threshold_y + 25 and (leg_y_end - leg_y_start >= 25)):
                    crossed = True
                    crossing_dir = "entry"
                    crossing_point = (int(curr_leg_x), threshold_y)
                # Exit: starts inside workshop (bottom) and moves out to bike parking (top)
                elif (y_start >= threshold_head + 25 and y_end <= threshold_head - 15 and (y_start - y_end >= 25)) or \
                     (leg_y_start >= threshold_y + 25 and leg_y_end <= threshold_y - 15 and (leg_y_start - leg_y_end >= 25)):
                    crossed = True
                    crossing_dir = "exit"
                    crossing_point = (int(curr_leg_x), threshold_y)

        # 4. Gate 2 Exit
        elif is_gate2_exit:
            threshold_y = int(h * 0.68)
            threshold_head = int(h * 0.40)
            in_corridor = (0.26 * w <= curr_leg_x <= 0.60 * w) or (0.26 * w <= x_end <= 0.60 * w)
            if in_corridor:
                # Exit: starts inside workshop (top) and walks out to exterior doorstep (bottom)
                if (y_start <= threshold_head + 20 and y_end >= threshold_head + 25 and (y_end - y_start >= 25)) or \
                   (leg_y_start <= threshold_y + 15 and leg_y_end >= threshold_y + 25 and (leg_y_end - leg_y_start >= 25)):
                    crossed = True
                    crossing_dir = "exit"
                    crossing_point = (int(curr_leg_x), threshold_y)
                # Entry: starts on exterior doorstep (bottom) and walks into workshop (top)
                elif (y_start >= threshold_head + 25 and y_end <= threshold_head - 15 and (y_start - y_end >= 25)) or \
                     (leg_y_start >= threshold_y + 25 and leg_y_end <= threshold_y - 15 and (leg_y_start - leg_y_end >= 25)):
                    crossed = True
                    crossing_dir = "entry"
                    crossing_point = (int(curr_leg_x), threshold_y)

        # 5. Gate 3 Entry
        elif is_gate3_entry:
            p1x, p1y = 0.36 * w, 0.71 * h
            p2x, p2y = 0.88 * w, 0.98 * h
            dx = p2x - p1x
            dy = p2y - p1y
            length = max((dx**2 + dy**2)**0.5, 1.0)
            d_start = (dx * (leg_y_start - p1y) - dy * (leg_x_start - p1x)) / length
            d_end = (dx * (leg_y_end - p1y) - dy * (curr_leg_x - p1x)) / length
            in_corridor = (0.22 * w <= curr_leg_x <= 0.95 * w) or (0.22 * w <= x_end <= 0.95 * w)
            if in_corridor:
                # Entry: moves from yard (d < 0) into factory (d > 0)
                if d_start <= -15 and d_end >= +15 and (d_end - d_start >= 30):
                    crossed = True
                    crossing_dir = "entry"
                    crossing_point = (int(curr_leg_x), int(leg_y_end))
                # Exit: moves from factory (d > 0) out into yard (d < 0)
                elif d_start >= +15 and d_end <= -15 and (d_start - d_end >= 30):
                    crossed = True
                    crossing_dir = "exit"
                    crossing_point = (int(curr_leg_x), int(leg_y_end))

        # 6. Gate 3 Exit
        elif is_gate3_exit:
            q1x, q1y = 0.22 * w, 0.77 * h
            q2x, q2y = 0.58 * w, 0.63 * h
            dx = q2x - q1x
            dy = q2y - q1y
            length = max((dx**2 + dy**2)**0.5, 1.0)
            d_start = (dx * (leg_y_start - q1y) - dy * (leg_x_start - q1x)) / length
            d_end = (dx * (leg_y_end - q1y) - dy * (curr_leg_x - q1x)) / length
            in_corridor = (0.15 * w <= curr_leg_x <= 0.65 * w) or (0.15 * w <= x_end <= 0.65 * w)
            if in_corridor:
                # Entry: moves from yard (d > 0) into workshop (d < 0)
                if d_start >= +15 and d_end <= -15 and (d_start - d_end >= 30):
                    crossed = True
                    crossing_dir = "entry"
                    crossing_point = (int(curr_leg_x), int(leg_y_end))
                # Exit: moves from workshop (d < 0) out into yard (d > 0)
                elif d_start <= -15 and d_end >= +15 and (d_end - d_start >= 30):
                    crossed = True
                    crossing_dir = "exit"
                    crossing_point = (int(curr_leg_x), int(leg_y_end))

        else:
            y_line = self.get_y_line(h) or int(h * 0.50)
            if (y_start <= y_line + 40 and y_end >= y_line + 10) or (leg_y_start <= y_line + 40 and leg_y_end >= y_line + 10):
                crossing_dir = "entry" if ('entry' in self.name.lower() or self.event_type == 'entry') else "exit"
                crossed = True
            elif (y_start >= y_line - 40 and y_end <= y_line - 10) or (leg_y_start >= y_line - 40 and leg_y_end <= y_line - 10):
                crossing_dir = "exit" if ('entry' in self.name.lower() or self.event_type == 'entry') else "entry"
                crossed = True

        if crossed:
            track["crossed"] = True
            track["crossing_time"] = time.time()
            track["crossing_point"] = crossing_point
            if self.invert_direction and crossing_dir in ["entry", "exit"]:
                crossing_dir = "exit" if crossing_dir == "entry" else "entry"
            track["crossing_direction"] = crossing_dir
            logger.info(f"[{self.name}] [Fallback Path] Confirmed motion: {crossing_dir} (y_start={y_start:.0f} -> y_end={y_end:.0f}, leg_y={leg_y_end:.0f})")
            if frame is not None and track.get("best_frame") is None and track.get("best_recognized_frame") is None:
                last_bbox = track["bboxes"][-1] if track.get("bboxes") else [int(x_end-25), int(y_end-35), int(x_end+25), int(y_end+35)]
                area = (last_bbox[2] - last_bbox[0]) * (last_bbox[3] - last_bbox[1])
                track["best_area"] = area
                track["best_frame"] = frame.copy()
                track["best_bbox"] = last_bbox
        else:
            logger.debug(f"[{self.name}] [Fallback Path] Skipped uncrossed track: in_door_zone={in_door_zone}, net_displacement={net_displacement:.0f}")

    def update_track(self, tid, det, now, frame):
        track = self.tracks[tid]
        prev_centroid = track["centroids"][-1]
        curr_centroid = det["centroid"]

        track["centroids"].append(curr_centroid)
        track["bboxes"].append(det["bbox"])
        track["frames_active"] += 1

        curr_head = det.get("head_point", curr_centroid)
        curr_leg = det.get("feet_point", (curr_centroid[0], curr_centroid[1] + 120))

        if "head_centroids" not in track:
            track["head_centroids"] = [curr_head]
        else:
            track["head_centroids"].append(curr_head)
            if len(track["head_centroids"]) > 25:
                track["head_centroids"].pop(0)

        if "leg_centroids" not in track:
            track["leg_centroids"] = [curr_leg]
        else:
            track["leg_centroids"].append(curr_leg)
            if len(track["leg_centroids"]) > 25:
                track["leg_centroids"].pop(0)

        track["current_head"] = curr_head
        track["current_leg"] = curr_leg
        track["track_min_leg_y"] = min(track.get("track_min_leg_y", curr_leg[1]), curr_leg[1])
        track["track_max_leg_y"] = max(track.get("track_max_leg_y", curr_leg[1]), curr_leg[1])
        track["knees_y"] = det.get("knees_y")
        track["ankles_y"] = det.get("ankles_y")
        if det.get("body_bbox"):
            if "body_bboxes" not in track:
                track["body_bboxes"] = []
            track["body_bboxes"].append(det["body_bbox"])
            if len(track["body_bboxes"]) > 25:
                track["body_bboxes"].pop(0)
        
        # Calculate time gap before updating last_seen_time
        dt = now - track["last_seen_time"]
        track["last_seen_time"] = now
        track["last_seen_wall_time"] = time.time()
        
        # Track motion displacement from origin to filter out stationary parked bikes/objects
        x_orig = track.get("x_start_original", track["centroids"][0][0])
        y_orig = track.get("y_start_original", track["centroids"][0][1])
        disp = ((curr_centroid[0] - x_orig)**2 + (curr_centroid[1] - y_orig)**2)**0.5
        if disp > 25.0:
            track["motion_verified"] = True
            track["is_stationary"] = False
        elif track["frames_active"] >= 15 and track.get("best_emp_id") is None:
            track["is_stationary"] = True
            
        if det.get("face_obj") is not None:
            track["has_real_face"] = True
        
        # If the track has been lost for more than 0.4s (approx 6 frames at 15fps),
        # reset recognition attempts to verify the identity of the re-acquired target.
        if dt > 0.4:
            logger.info(f"[{self.name}] Track {tid} re-acquired after {dt:.2f}s gap. Resetting recognition attempts.")
            track["rec_attempts"] = 0

        # Calculate current bounding box area
        x1, y1, x2, y2 = det["bbox"]
        area = (x2 - x1) * (y2 - y1)
        
        # If this frame has a larger face area, update the best quality frame reference
        # Update the best quality frame reference:
        # Prioritize frames at or after crossing to ensure the snapshot belongs to the person who crossed.
        is_better = False
        if frame is not None:
            if track.get("crossed", False):
                # If already crossed, only update if the face is larger (closer/clearer)
                if area > track.get("best_area", 0):
                    is_better = True
            else:
                # Before crossing, use the largest face area
                if area > track.get("best_area", 0):
                    is_better = True
                    
        if is_better:
            track["best_area"] = area
            track["best_frame"] = frame  # keep reference; copy only at confirm time
            track["best_ring_ref"] = det.get("ring_idx")
            track["best_bbox"] = det["bbox"]

        # Run selective recognition on the active track
        best_match = None
        best_score = 0.0
        face_obj = det.get("face_obj")
        
        if face_obj is not None:
            track["rec_attempts"] = track.get("rec_attempts", 0)
            votes_count = sum(track.get("face_matches", {}).values())
            
            w_box = x2 - x1
            h_box = y2 - y1
            
            # Run recognition only while target is still unidentified (up to 5 attempts on valid face size)
            is_unidentified = (votes_count < 3 and track.get("best_emp_id") is None)
            should_recognize = (is_unidentified and track.get("rec_attempts", 0) < 5 and w_box >= 18 and h_box >= 18)
            
            if should_recognize:
                track["rec_attempts"] += 1
                logger.info(f"[{self.name}] [Update Track] Track {tid} (frame {track['frames_active']}): Running recognition. bbox size: {w_box}x{h_box}")
                face_obj = self.model.extract_embedding_for_face(det["enhanced_frame"], face_obj)
                
                if face_obj.embedding is not None and self.model.embeddings_db:
                    embedding = face_obj.embedding / np.linalg.norm(face_obj.embedding)
                    
                    # Rebuild embedding matrix cache only when DB changes
                    db_len = len(self.model.embeddings_db)
                    if getattr(self, "_emb_matrix_len", -1) != db_len:
                        self._emb_ids = list(self.model.embeddings_db.keys())
                        self._emb_mat = np.array(list(self.model.embeddings_db.values()), dtype=np.float32)
                        self._emb_matrix_len = db_len
                        
                    scores = self._emb_mat @ embedding
                    best_idx = int(np.argmax(scores))
                    best_score = float(scores[best_idx])
                    best_match = self._emb_ids[best_idx]
                    logger.info(f"[{self.name}] [Update Track] Track {tid} recognition outcome: best_match={best_match}, score={best_score:.3f} (thresh={self.threshold})")
                    
                    det["best_match"] = best_match
                    det["best_score"] = best_score
                    if best_score >= self.threshold:
                        det["emp_id"] = best_match
                        det["confidence"] = best_score
                    else:
                        det["emp_id"] = None
                        det["confidence"] = 0.0
                else:
                    det["best_match"] = None
                    det["best_score"] = 0.0
                    det["emp_id"] = None
                    det["confidence"] = 0.0
            else:
                det["best_match"] = None
                det["best_score"] = 0.0
                det["emp_id"] = None
                det["confidence"] = 0.0
        else:
            det["best_match"] = None
            det["best_score"] = 0.0
            det["emp_id"] = None
            det["confidence"] = 0.0

        # Update face matches frequency mapping for majority voting identity resolution
        best_match_resolved = det.get("best_match")
        best_score_resolved = det.get("best_score", 0.0)
        
        current_best = track.get("best_emp_id")
        
        if best_match_resolved and best_score_resolved >= self.threshold:
            # Handles recognized employee -> another recognized employee switch
            if current_best and best_match_resolved != current_best:
                logger.info(f"[{self.name}] Target switch detected in track {tid}: {current_best} -> {best_match_resolved}")
                
                # 1. If the previous person has already crossed, confirm their attendance immediately!
                if track.get("crossed") and not track.get("confirmed"):
                    track["confirmed"] = True
                    crossing_dir_val = track.get("crossing_direction")
                    curr_y_val = track["centroids"][-1][1]
                    logger.info(f"[{self.name}] [Path Track] Confirming expired/switched track {tid} for {current_best} (direction: {crossing_dir_val}, final position: {curr_y_val})")
                    self.confirm_attendance_event(tid, track.get("best_frame", frame))
                
                # 2. Spawn a fresh, dedicated track for the newly detected person so they are tracked
                # and evaluated for attendance independently without corrupting or inheriting the previous person's track!
                self.register_track(det, now, frame)
                return
        if "face_matches" not in track:
            track["face_matches"] = {}
        if "emp_confidences" not in track:
            track["emp_confidences"] = {}
            
        if best_match_resolved and best_score_resolved >= self.threshold:
            track["face_matches"][best_match_resolved] = track["face_matches"].get(best_match_resolved, 0) + 1
            track["emp_confidences"][best_match_resolved] = max(track["emp_confidences"].get(best_match_resolved, 0.0), best_score_resolved)
            
            # Resolve best matched employee ID by majority vote (tie-breaker: highest confidence)
            best_emp = None
            max_votes = -1
            best_conf = 0.0
            
            for emp, votes in track["face_matches"].items():
                conf = track["emp_confidences"].get(emp, 0.0)
                if votes > max_votes:
                    max_votes = votes
                    best_emp = emp
                    best_conf = conf
                elif votes == max_votes:
                    if conf > best_conf:
                        best_emp = emp
                        best_conf = conf
            
            track["best_emp_id"] = best_emp
            track["best_confidence"] = best_conf
            if frame is not None:
                curr_max = track.get("best_confidence_max", 0.0)
                # Lock snapshot & timestamp to highest-confidence detection so video slicing aligns with photo
                if track.get("best_recognized_frame") is None or best_score_resolved > curr_max:
                    track["best_recognized_frame"] = frame.copy()
                    track["best_recognized_bbox"] = det["bbox"]
                    track["best_recognized_body_bbox"] = det.get("body_bbox")
                    track["best_frame"] = frame.copy()
                    track["best_bbox"] = det["bbox"]
                    track["best_body_bbox"] = det.get("body_bbox")
                    track["best_confidence_max"] = best_score_resolved
                    track["best_recognized_time"] = now
                    track["best_frame_time"] = now
        
        if det["liveness"]:
            track["liveness_passed"] = True

        # Anti-Spoofing: Motion Verification
        if len(track["centroids"]) >= 3:
            xs = [c[0] for c in track["centroids"]]
            ys = [c[1] for c in track["centroids"]]
            std_x = np.std(xs)
            std_y = np.std(ys)
            if std_x > 0.4 or std_y > 0.4:
                track["motion_verified"] = True

        # Keep up to 25 centroids (was 15): longer history is critical for
        # slow-moving group members who take many frames to cross the line.
        if len(track["centroids"]) > 25:
            track["centroids"].pop(0)
            track["bboxes"].pop(0)

        # Update persistent extremes each frame (survives buffer trimming)
        track["track_min_y"] = min(track.get("track_min_y", curr_centroid[1]), curr_centroid[1])
        track["track_max_y"] = max(track.get("track_max_y", curr_centroid[1]), curr_centroid[1])
        track["track_min_x"] = min(track.get("track_min_x", curr_centroid[0]), curr_centroid[0])
        track["track_max_x"] = max(track.get("track_max_x", curr_centroid[0]), curr_centroid[0])

        # Buffer frames for video recording — store the live frame reference
        # (not a copy). At confirm time we snapshot the full buffer in one go.
        if frame is not None:
            if "frames_buffer" not in track:
                track["frames_buffer"] = []
            track["frames_buffer"].append(frame)  # reference, not copy
            if len(track["frames_buffer"]) > 180:
                track["frames_buffer"].pop(0)

        # Path tracking and crossing checks
        h, w = frame.shape[:2] if frame is not None else (720, 1280)
        is_entry_cam = 'entrance' in self.name.lower() or 'entry' in self.name.lower() or self.event_type == 'entry'
        is_exit_cam = 'exit' in self.name.lower() or self.event_type == 'exit'
        is_gate1_entry = self.name.lower() == 'gate 1 entry'
        is_gate1_exit  = self.name.lower() == 'gate 1 exit'
        is_gate2_entry = self.name.lower() == 'gate 2 entry'
        is_gate2_exit  = self.name.lower() == 'gate 2 exit'
        is_gate3_entry = self.name.lower() == 'gate 3 entry'
        is_gate3_exit  = self.name.lower() == 'gate 3 exit'

        x_start = track.get("x_start_original", track["centroids"][0][0])
        y_start = track.get("y_start_original", track["centroids"][0][1])
        prev_x, prev_y = prev_centroid
        curr_x, curr_y = curr_centroid

        # Retrieve simultaneous head and leg/feet trajectory coordinates
        curr_leg = track.get("current_leg", (curr_x, curr_y + 120))
        curr_leg_x, curr_leg_y = curr_leg
        prev_leg = track["leg_centroids"][-2] if len(track.get("leg_centroids", [])) >= 2 else (prev_x, prev_y + 120)
        prev_leg_x, prev_leg_y = prev_leg
        leg_y_start = track.get("leg_y_start", track.get("leg_centroids", [(x_start, y_start + 120)])[0][1])
        leg_x_start = track.get("leg_x_start", track.get("leg_centroids", [(x_start, y_start + 120)])[0][0])
        track_min_leg_y = track.get("track_min_leg_y", curr_leg_y)
        track_max_leg_y = track.get("track_max_leg_y", curr_leg_y)

        if not track.get("crossed", False):
            crossed = False
            crossing_point = None
            crossing_dir = ""

            # ── 1. GATE 1 ENTRY (Overhead Inside Ceiling Camera looking at Glass Door) ──
            if is_gate1_entry:
                door_y = int(h * 0.44)
                door_head = int(h * 0.35)
                # Doorway corridor: X in [0.30*W, 0.65*W] (filters out seated receptionist on left X < 0.30)
                in_corridor = (0.30 * w <= curr_leg_x <= 0.65 * w) or (0.30 * w <= curr_x <= 0.65 * w)
                if in_corridor and track["frames_active"] >= 2:
                    # Entry: starts outside/at door (top) and moves into office tiles (bottom)
                    head_entry = (y_start <= door_head + 20 and curr_y >= door_head + 25 and (curr_y - y_start >= 25))
                    leg_entry  = (leg_y_start <= door_y + 15 and curr_leg_y >= door_y + 25 and (curr_leg_y - leg_y_start >= 25))
                    # Exit: starts inside office tiles (bottom) and moves out through glass door (top)
                    head_exit  = (y_start >= door_head + 25 and curr_y <= door_head - 15 and (y_start - curr_y >= 25))
                    leg_exit   = (leg_y_start >= door_y + 25 and curr_leg_y <= door_y - 15 and (leg_y_start - curr_leg_y >= 25))

                    if head_entry or leg_entry:
                        crossed = True
                        crossing_dir = "entry"
                        crossing_point = (int(curr_leg_x if leg_entry else curr_x), door_y)
                        logger.info(f"[{self.name}] [Motion Track] Entry confirmed by {'LEG' if leg_entry else 'HEAD'} (head={curr_y:.0f}, leg={curr_leg_y:.0f}, door={door_y})")
                    elif head_exit or leg_exit:
                        crossed = True
                        crossing_dir = "exit"
                        crossing_point = (int(curr_leg_x if leg_exit else curr_x), door_y)
                        logger.info(f"[{self.name}] [Motion Track] Exit confirmed by {'LEG' if leg_exit else 'HEAD'} (head={curr_y:.0f}, leg={curr_leg_y:.0f}, door={door_y})")

            # ── 2. GATE 1 EXIT (Exterior Camera looking at Porch & Step Boundary) ──
            elif is_gate1_exit:
                p1x, p1y = 0.176 * w, 0.953 * h
                p2x, p2y = 0.704 * w, 0.869 * h
                dx_line = p2x - p1x
                dy_line = p2y - p1y
                line_len = max((dx_line**2 + dy_line**2)**0.5, 1.0)

                # Signed distance: d < 0 is on porch (standing/calling); d > 0 is outside (stepped down)
                def _dist_g1_exit(pt_x, pt_y):
                    return (dx_line * (pt_y - p1y) - dy_line * (pt_x - p1x)) / line_len

                in_corridor = (0.10 * w <= curr_leg_x <= 0.75 * w) or (0.10 * w <= curr_x <= 0.75 * w)
                if in_corridor and track["frames_active"] >= 2:
                    d_leg_start = _dist_g1_exit(leg_x_start, leg_y_start)
                    d_leg_curr  = _dist_g1_exit(curr_leg_x, curr_leg_y)

                    # Exit (top-to-bottom): leaves porch (d < 0) and steps down past red line (d > 0)
                    leg_exit  = (d_leg_start <= -15 and d_leg_curr >= +10 and (d_leg_curr - d_leg_start >= 25))
                    # Entry (bottom-to-top): steps up from ground (d > 0) onto porch (d < 0)
                    leg_entry = (d_leg_start >= +15 and d_leg_curr <= -10 and (d_leg_start - d_leg_curr >= 25))

                    if leg_exit:
                        crossed = True
                        crossing_dir = "exit"
                        crossing_point = (int(curr_leg_x), int(curr_leg_y))
                        logger.info(f"[{self.name}] [Motion Track] Exit confirmed by stepping across red step line (d_start={d_leg_start:.1f} -> d_curr={d_leg_curr:.1f})")
                    elif leg_entry:
                        crossed = True
                        crossing_dir = "entry"
                        crossing_point = (int(curr_leg_x), int(curr_leg_y))
                        logger.info(f"[{self.name}] [Motion Track] Entry confirmed by stepping up onto porch (d_start={d_leg_start:.1f} -> d_curr={d_leg_curr:.1f})")

            # ── 3. GATE 2 ENTRY (Interior Eye-Level Camera looking out to Motorbike Parking) ──
            elif is_gate2_entry:
                threshold_y = int(h * 0.65)  # Threshold line right at green doormat
                threshold_head = int(h * 0.38) # Head threshold for standing adult entering
                # Doorway corridor: X in [0.28*W, 0.76*W] (filters out workbench grinder on left X < 0.28)
                in_corridor = (0.28 * w <= curr_leg_x <= 0.76 * w) or (0.28 * w <= curr_x <= 0.76 * w)
                if in_corridor and track["frames_active"] >= 2:
                    # Entry: starts outside bike parking (top) and moves into workshop (bottom)
                    head_entry = (y_start <= threshold_head + 20 and curr_y >= threshold_head + 25 and (curr_y - y_start >= 25))
                    leg_entry  = (leg_y_start <= threshold_y + 15 and curr_leg_y >= threshold_y + 25 and (curr_leg_y - leg_y_start >= 25))
                    # Exit: starts inside workshop (bottom) and moves out to bike parking (top)
                    head_exit  = (y_start >= threshold_head + 25 and curr_y <= threshold_head - 15 and (y_start - curr_y >= 25))
                    leg_exit   = (leg_y_start >= threshold_y + 25 and curr_leg_y <= threshold_y - 15 and (leg_y_start - curr_leg_y >= 25))

                    if head_entry or leg_entry:
                        crossed = True
                        crossing_dir = "entry"
                        crossing_point = (int(curr_leg_x if leg_entry else curr_x), threshold_y)
                        logger.info(f"[{self.name}] [Motion Track] Entry confirmed by {'LEG' if leg_entry else 'HEAD'} (head={curr_y:.0f}, leg={curr_leg_y:.0f}, line={threshold_y})")
                    elif head_exit or leg_exit:
                        crossed = True
                        crossing_dir = "exit"
                        crossing_point = (int(curr_leg_x if leg_exit else curr_x), threshold_y)
                        logger.info(f"[{self.name}] [Motion Track] Exit confirmed by {'LEG' if leg_exit else 'HEAD'} (head={curr_y:.0f}, leg={curr_leg_y:.0f}, line={threshold_y})")

            # ── 4. GATE 2 EXIT (Exterior Eye-Level Camera looking into Workshop Door) ──
            elif is_gate2_exit:
                threshold_y = int(h * 0.68)  # Step threshold from workshop to exterior paving
                threshold_head = int(h * 0.40) # Head threshold for standing adult exiting
                # Doorway opening: X in [0.26*W, 0.60*W] (filters out parked motorcycles on sides)
                in_corridor = (0.26 * w <= curr_leg_x <= 0.60 * w) or (0.26 * w <= curr_x <= 0.60 * w)
                if in_corridor and track["frames_active"] >= 2:
                    # Exit: starts inside workshop (top) and walks out to exterior doorstep (bottom)
                    head_exit = (y_start <= threshold_head + 20 and curr_y >= threshold_head + 25 and (curr_y - y_start >= 25))
                    leg_exit  = (leg_y_start <= threshold_y + 15 and curr_leg_y >= threshold_y + 25 and (curr_leg_y - leg_y_start >= 25))
                    # Entry: starts on exterior doorstep (bottom) and walks into workshop (top)
                    head_entry = (y_start >= threshold_head + 25 and curr_y <= threshold_head - 15 and (y_start - curr_y >= 25))
                    leg_entry  = (leg_y_start >= threshold_y + 25 and curr_leg_y <= threshold_y - 15 and (leg_y_start - curr_leg_y >= 25))

                    if head_exit or leg_exit:
                        crossed = True
                        crossing_dir = "exit"
                        crossing_point = (int(curr_leg_x if leg_exit else curr_x), threshold_y)
                        logger.info(f"[{self.name}] [Motion Track] Exit confirmed by {'LEG' if leg_exit else 'HEAD'} (head={curr_y:.0f}, leg={curr_leg_y:.0f}, line={threshold_y})")
                    elif head_entry or leg_entry:
                        crossed = True
                        crossing_dir = "entry"
                        crossing_point = (int(curr_leg_x if leg_entry else curr_x), threshold_y)
                        logger.info(f"[{self.name}] [Motion Track] Entry confirmed by {'LEG' if leg_entry else 'HEAD'} (head={curr_y:.0f}, leg={curr_leg_y:.0f}, line={threshold_y})")

            # ── 5. GATE 3 ENTRY (Warehouse Ceiling Corner Camera with Slanted Guide Rail) ──
            elif is_gate3_entry:
                p1x, p1y = 0.36 * w, 0.71 * h
                p2x, p2y = 0.88 * w, 0.98 * h
                dx_line = p2x - p1x
                dy_line = p2y - p1y
                line_len = max((dx_line**2 + dy_line**2)**0.5, 1.0)
                
                # Signed orthogonal distance formula: d < 0 = outside yard; d > 0 = inside factory
                def _dist_g3_entry(pt_x, pt_y):
                    return (dx_line * (pt_y - p1y) - dy_line * (pt_x - p1x)) / line_len

                in_corridor = (0.22 * w <= curr_leg_x <= 0.95 * w) or (0.22 * w <= curr_x <= 0.95 * w)
                if in_corridor and track["frames_active"] >= 2:
                    d_head_start = _dist_g3_entry(x_start, y_start)
                    d_head_curr  = _dist_g3_entry(curr_x, curr_y)
                    d_leg_start  = _dist_g3_entry(leg_x_start, leg_y_start)
                    d_leg_curr   = _dist_g3_entry(curr_leg_x, curr_leg_y)

                    head_entry = (d_head_start <= -15 and d_head_curr >= +15 and (d_head_curr - d_head_start >= 30))
                    leg_entry  = (d_leg_start  <= -15 and d_leg_curr  >= +15 and (d_leg_curr  - d_leg_start  >= 30))
                    head_exit  = (d_head_start >= +15 and d_head_curr <= -15 and (d_head_start - d_head_curr >= 30))
                    leg_exit   = (d_leg_start  >= +15 and d_leg_curr  <= -15 and (d_leg_start  - d_leg_curr  >= 30))

                    if head_entry or leg_entry:
                        crossed = True
                        crossing_dir = "entry"
                        crossing_point = (int(curr_leg_x if leg_entry else curr_x), int(curr_leg_y if leg_entry else curr_y))
                        logger.info(f"[{self.name}] [Motion Track] Entry confirmed by {'LEG' if leg_entry else 'HEAD'} (d_start={d_leg_start:.1f} -> d_curr={d_leg_curr:.1f})")
                    elif head_exit or leg_exit:
                        crossed = True
                        crossing_dir = "exit"
                        crossing_point = (int(curr_leg_x if leg_exit else curr_x), int(curr_leg_y if leg_exit else curr_y))
                        logger.info(f"[{self.name}] [Motion Track] Exit confirmed by {'LEG' if leg_exit else 'HEAD'} (d_start={d_leg_start:.1f} -> d_curr={d_leg_curr:.1f})")

            # ── 6. GATE 3 EXIT (Exterior Eaves Camera with Slanted Guide Rail) ──
            elif is_gate3_exit:
                q1x, q1y = 0.22 * w, 0.77 * h
                q2x, q2y = 0.58 * w, 0.63 * h
                dx_line = q2x - q1x
                dy_line = q2y - q1y
                line_len = max((dx_line**2 + dy_line**2)**0.5, 1.0)
                
                # Signed orthogonal distance formula: d > 0 = outside yard; d < 0 = inside workshop
                def _dist_g3_exit(pt_x, pt_y):
                    return (dx_line * (pt_y - q1y) - dy_line * (pt_x - q1x)) / line_len

                in_corridor = (0.15 * w <= curr_leg_x <= 0.65 * w) or (0.15 * w <= curr_x <= 0.65 * w)
                if in_corridor and track["frames_active"] >= 2:
                    d_head_start = _dist_g3_exit(x_start, y_start)
                    d_head_curr  = _dist_g3_exit(curr_x, curr_y)
                    d_leg_start  = _dist_g3_exit(leg_x_start, leg_y_start)
                    d_leg_curr   = _dist_g3_exit(curr_leg_x, curr_leg_y)

                    # Entry: moves from yard (d > 0) into workshop (d < 0)
                    head_entry = (d_head_start >= +15 and d_head_curr <= -15 and (d_head_start - d_head_curr >= 30))
                    leg_entry  = (d_leg_start  >= +15 and d_leg_curr  <= -15 and (d_leg_start  - d_leg_curr  >= 30))
                    # Exit: moves from workshop (d < 0) out into yard (d > 0)
                    head_exit  = (d_head_start <= -15 and d_head_curr >= +15 and (d_head_curr - d_head_start >= 30))
                    leg_exit   = (d_leg_start  <= -15 and d_leg_curr  >= +15 and (d_leg_curr  - d_leg_start  >= 30))

                    if head_entry or leg_entry:
                        crossed = True
                        crossing_dir = "entry"
                        crossing_point = (int(curr_leg_x if leg_entry else curr_x), int(curr_leg_y if leg_entry else curr_y))
                        logger.info(f"[{self.name}] [Motion Track] Entry confirmed by {'LEG' if leg_entry else 'HEAD'} (d_start={d_leg_start:.1f} -> d_curr={d_leg_curr:.1f})")
                    elif head_exit or leg_exit:
                        crossed = True
                        crossing_dir = "exit"
                        crossing_point = (int(curr_leg_x if leg_exit else curr_x), int(curr_leg_y if leg_exit else curr_y))
                        logger.info(f"[{self.name}] [Motion Track] Exit confirmed by {'LEG' if leg_exit else 'HEAD'} (d_start={d_leg_start:.1f} -> d_curr={d_leg_curr:.1f})")

            else:
                # Generic fallback for any additional cameras
                y_line = self.get_y_line(h) or int(h * 0.50)
                head_entry = (prev_y <= y_line < curr_y)
                leg_entry = (prev_leg_y <= y_line < curr_leg_y)
                head_exit = (prev_y >= y_line > curr_y)
                leg_exit = (prev_leg_y >= y_line > curr_leg_y)

                if head_entry or leg_entry:
                    crossed = True
                    crossing_point = (int(curr_leg_x if leg_entry else curr_x), y_line)
                    crossing_dir = "entry" if is_entry_cam else "exit"
                elif head_exit or leg_exit:
                    crossed = True
                    crossing_point = (int(curr_leg_x if leg_exit else curr_x), y_line)
                    crossing_dir = "exit" if is_entry_cam else "entry"

            if crossed:
                track["crossed"] = True
                track["crossing_time"] = now
                track["crossing_point"] = crossing_point
                if self.invert_direction and crossing_dir in ["entry", "exit"]:
                    crossing_dir = "exit" if crossing_dir == "entry" else "entry"
                track["crossing_direction"] = crossing_dir
                logger.info(f"[{self.name}] [Path Track] Verified crossing at {crossing_point} for track {tid} with direction: {crossing_dir}")
                # Update best frame/bbox if no recognized frame was captured yet
                if frame is not None and track.get("best_recognized_frame") is None:
                    track["best_area"] = area
                    track["best_frame"] = frame
                    track["best_ring_ref"] = det.get("ring_idx")
                    track["best_bbox"] = det["bbox"]
                    track["best_frame_time"] = now
                    if det.get("best_match") and det.get("best_score", 0.0) >= self.threshold:
                        track["best_emp_id"] = det.get("best_match")
                        track["best_confidence"] = det.get("best_score")
                        track["best_recognized_time"] = now

        # Run fallback trajectory analysis if standard checks did not trigger
        if not track.get("crossed", False):
            self.check_fallback_trajectory(tid, frame)

        # ── Fast Immediate Crossing Confirmation ─────────────────────────────
        # Once crossed, confirm immediately as soon as identity is verified (confidence >= threshold),
        # without forcing the user to wait or disappear from the camera.
        if track.get("crossed", False) and not track.get("confirmed", False):
            has_emp = bool(track.get("best_emp_id") and track.get("best_confidence", 0.0) >= self.threshold)
            crossing_dir = track.get("crossing_direction", "")

            if has_emp:
                track["confirmed"] = True
                logger.info(f"[{self.name}] [Immediate Confirmation] Track {tid} ({track.get('best_emp_id')}) confirmed past threshold ({crossing_dir}).")
                self.confirm_attendance_event(tid, track.get("best_frame", frame))


    def confirm_attendance_event(self, tid, frame):
        track = self.tracks[tid]
        emp_id = track.get("best_emp_id")
        confidence = track.get("best_confidence", 0.0)
        bbox = track.get("best_bbox", track["bboxes"][-1])
        direction = track.get("crossing_direction", "entry")

        # Reset crossing flags to prevent duplicate loops
        track["crossed"] = False
        track["approaching"] = False
        track["door_open_seen"] = False

        is_unknown = False
        if not emp_id or confidence < self.threshold:
            emp_id = "unknown"
            is_unknown = True

            # 1. Require minimum active frames (real human walking in view >= 5 frames)
            if track.get("frames_active", 0) < 5:
                logger.info(f"[{self.name}] Skipping unknown visitor log for track {tid} (too short: {track.get('frames_active')} frames).")
                return

            # 2. Require face crop size and human face aspect ratio
            bx1, by1, bx2, by2 = bbox
            bw, bh = bx2 - bx1, by2 - by1
            aspect_ratio = bw / float(bh) if bh > 0 else 0.0
            if bw < 50 or bh < 50 or aspect_ratio < 0.60 or aspect_ratio > 1.45:
                logger.info(f"[{self.name}] Skipping unknown log for non-human shape on track {tid} ({bw:.0f}x{bh:.0f}, ratio={aspect_ratio:.2f}).")
                return

            # 3. Require liveness/sharpness (filters out blurry plant leaves, reflections on glass, car windows)
            if not track.get("liveness_passed", False):
                logger.info(f"[{self.name}] Skipping unknown log for blurry/reflection object on track {tid} (liveness failed).")
                return

            # 4. Require genuine walking trajectory displacement for unknown visitors (>= 45px)
            track_min_x = track.get("track_min_x", 0)
            track_max_x = track.get("track_max_x", 0)
            track_min_y = track.get("track_min_y", 0)
            track_max_y = track.get("track_max_y", 0)
            disp_x = abs(track_max_x - track_min_x)
            disp_y = abs(track_max_y - track_min_y)
            if disp_x < 45 and disp_y < 45:
                logger.info(f"[{self.name}] Skipping unknown visitor log for stationary track {tid} (disp={disp_x:.0f}x{disp_y:.0f}).")
                return

        # Resolve event direction from the verified physical crossing trajectory
        resolved_event = track.get("crossing_direction") or direction
        if not resolved_event or resolved_event not in ["entry", "exit"]:
            resolved_event = self.event_type

        # Cooldown check (only for recognized employees).
        # Key is per (employee, event_type) so entry cooldown does not block exit and vice versa.
        if emp_id != 'unknown':
            now = time.time()
            cooldown_key = f"{emp_id}_{resolved_event}"
            last_seen = self.cooldowns.get(cooldown_key, 0)
            if now - last_seen < self.cooldown_seconds:
                logger.debug(f"[{self.name}] Cooldown active for {emp_id} ({resolved_event}). Skipping.")
                return
            self.cooldowns[cooldown_key] = now

        logger.info(f"[{self.name}] [CONFIRMED] Employee {emp_id} attendance logged. Event: {resolved_event}")

        # Crop raw face from the best recognized frame before drawing audit markings
        target_frame = track.get("best_recognized_frame")
        if target_frame is None:
            target_frame = track.get("best_frame")
        if target_frame is None and frame is not None:
            target_frame = frame.copy()
            
        best_bbox_src = track.get("best_recognized_bbox")
        if best_bbox_src is None:
            best_bbox_src = track.get("best_bbox", bbox)
        
        raw_face_base64 = ""
        if target_frame is not None:
            try:
                h, w = target_frame.shape[:2]
                x1, y1, x2, y2 = map(int, best_bbox_src)
                pad_w = int((x2 - x1) * 0.15)
                pad_h = int((y2 - y1) * 0.15)
                crop_y1 = max(0, y1 - pad_h)
                crop_y2 = min(h, y2 + pad_h)
                crop_x1 = max(0, x1 - pad_w)
                crop_x2 = min(w, x2 + pad_w)
                face_crop = target_frame[crop_y1:crop_y2, crop_x1:crop_x2]
                
                if face_crop.size > 0:
                    _, crop_buf = cv2.imencode('.jpg', face_crop)
                    raw_face_base64 = base64.b64encode(crop_buf).decode('utf-8')
            except Exception as crop_err:
                logger.error(f"[{self.name}] Error cropping face: {crop_err}")

        # Render modern, precise visual audit frame synchronized to the exact recognition moment
        audit_frame = target_frame.copy() if target_frame is not None else np.zeros((720, 1280, 3), dtype=np.uint8)
        h, w = audit_frame.shape[:2]

        target_face_bbox = track.get("best_recognized_bbox")
        if target_face_bbox is None:
            target_face_bbox = track.get("best_bbox", bbox)

        target_body_bbox = track.get("best_recognized_body_bbox")
        if target_body_bbox is None:
            target_body_bbox = track.get("best_body_bbox")
        if target_body_bbox is None and track.get("body_bboxes"):
            target_body_bbox = track["body_bboxes"][-1]

        # 1. Sleek YOLO11 Full-Body Box (Electric Cyan HUD brackets)
        if target_body_bbox is not None:
            bx1, by1, bx2, by2 = map(int, target_body_bbox)
            bx1, by1 = max(0, bx1), max(0, by1)
            bx2, by2 = min(w, bx2), min(h, by2)
            if (bx2 - bx1) > 20 and (by2 - by1) > 30:
                body_color = (255, 210, 0)  # Cyan
                d_len = min(25, (bx2 - bx1) // 4, (by2 - by1) // 4)
                cv2.line(audit_frame, (bx1, by1), (bx1 + d_len, by1), body_color, 2)
                cv2.line(audit_frame, (bx1, by1), (bx1, by1 + d_len), body_color, 2)
                cv2.line(audit_frame, (bx2, by1), (bx2 - d_len, by1), body_color, 2)
                cv2.line(audit_frame, (bx2, by1), (bx2, by1 + d_len), body_color, 2)
                cv2.line(audit_frame, (bx1, by2), (bx1 + d_len, by2), body_color, 2)
                cv2.line(audit_frame, (bx1, by2), (bx1, by2 - d_len), body_color, 2)
                cv2.line(audit_frame, (bx2, by2), (bx2 - d_len, by2), body_color, 2)
                cv2.line(audit_frame, (bx2, by2), (bx2, by2 - d_len), body_color, 2)

        # 2. Sleek Face Recognition Box & Identity Tag (Vivid Emerald Green)
        if target_face_bbox is not None:
            fx1, fy1, fx2, fy2 = map(int, target_face_bbox)
            fx1, fy1 = max(0, fx1), max(0, fy1)
            fx2, fy2 = min(w, fx2), min(h, fy2)
            if (fx2 - fx1) > 12 and (fy2 - fy1) > 12:
                if is_unknown:
                    tag_color = (0, 0, 255)
                    label_text = f" Unknown Visitor "
                else:
                    tag_color = (0, 255, 80)
                    label_text = f" {emp_id.replace('_', ' ').title()} ({confidence*100:.1f}%) "

                cv2.rectangle(audit_frame, (fx1, fy1), (fx2, fy2), tag_color, 2)
                (txt_w, txt_h), _ = cv2.getTextSize(label_text, cv2.FONT_HERSHEY_SIMPLEX, 0.48, 1)
                lbl_y1 = max(0, fy1 - txt_h - 8)
                lbl_y2 = fy1
                lbl_x1 = fx1
                lbl_x2 = min(w, fx1 + txt_w)
                cv2.rectangle(audit_frame, (lbl_x1, lbl_y1), (lbl_x2, lbl_y2), tag_color, -1)
                cv2.putText(audit_frame, label_text, (lbl_x1, lbl_y2 - 3), 
                            cv2.FONT_HERSHEY_SIMPLEX, 0.48, (0, 0, 0), 1, cv2.LINE_AA)

        # 3. Clean Modern Header (No ugly boundary lines cluttering the capture)
        header_text = f" {self.name.upper()} | {resolved_event.upper()} VERIFIED "
        cv2.putText(audit_frame, header_text, (15, 30), cv2.FONT_HERSHEY_SIMPLEX, 0.65, (0, 255, 255), 2, cv2.LINE_AA)

        # Extract video clip time-aligned to the EXACT moment the photo was captured and crossing occurred
        t_photo = track.get("best_recognized_time") or track.get("best_frame_time") or track.get("crossing_time") or time.time()
        t_cross = track.get("crossing_time")
        if t_cross and abs(t_cross - t_photo) <= 5.0:
            t_center = (t_photo + t_cross) / 2.0
        else:
            t_center = t_photo

        _, buffer = cv2.imencode('.jpg', audit_frame)
        jpg_as_text = base64.b64encode(buffer).decode('utf-8')

        # Slice video and report attendance asynchronously in background thread so tracking thread is never blocked
        threading.Thread(
            target=self._slice_and_report_attendance,
            args=(t_center, t_photo, emp_id, confidence, jpg_as_text, resolved_event, raw_face_base64),
            daemon=True,
            name=f"vid-slice-{tid}"
        ).start()

    def _slice_and_report_attendance(self, t_center, t_photo, emp_id, confidence, jpg_as_text, resolved_event, raw_face_base64):
        try:
            # Ensure at least 2.5s of post-roll after the event center has landed in video_ring
            t_needed_post = t_center + 2.5
            time_to_wait = t_needed_post - time.time()
            if 0.05 < time_to_wait <= 2.5:
                time.sleep(time_to_wait)

            with self.video_ring_lock:
                ring_list = list(self.video_ring)

            frames_buffer = []
            if ring_list:
                # Find the frame in video_ring closest in time to t_center (photo/crossing)
                best_diff = float('inf')
                idx_center = len(ring_list) - 1
                for i, (t_v, _) in enumerate(ring_list):
                    diff = abs(t_v - t_center)
                    if diff < best_diff:
                        best_diff = diff
                        idx_center = i

                # Target 50 frames (5.0s @ 10 FPS): 25 frames approach + photo/crossing + 25 frames departure
                target_pre = 25
                target_post = 25
                frames_needed = 50

                idx_start = max(0, idx_center - target_pre)
                idx_end = min(len(ring_list), idx_center + target_post + 1)

                # Adjust slice window to get up to 50 frames while keeping idx_center centered
                if (idx_end - idx_start) < frames_needed:
                    idx_start = max(0, idx_end - frames_needed)
                if (idx_end - idx_start) < frames_needed:
                    idx_end = min(len(ring_list), idx_start + frames_needed)

                frames_buffer = [f for _, f in ring_list[idx_start:idx_end]]
                logger.info(f"[{self.name}] [Video Slicing] Sliced {len(frames_buffer)} frames centered at index {idx_center} (t_diff={best_diff:.3f}s from t_center={t_center:.3f}, photo_ts={t_photo:.3f}).")

            out_dir = r"D:\Whatsapp Attendance Tracking\public\uploads\camera_videos"
            if len(frames_buffer) > 0:
                def on_video_saved(v_url):
                    self.report_attendance(emp_id, confidence, jpg_as_text, resolved_event, raw_face_base64=raw_face_base64, video_url=v_url)
                
                try:
                    video_encode_queue.put_nowait((frames_buffer, out_dir, emp_id, self.name, on_video_saved))
                except queue.Full:
                    logger.warning(f"[{self.name}] Video encoder queue full. Reporting attendance immediately.")
                    self.report_attendance(emp_id, confidence, jpg_as_text, resolved_event, raw_face_base64=raw_face_base64, video_url="")
            else:
                self.report_attendance(emp_id, confidence, jpg_as_text, resolved_event, raw_face_base64=raw_face_base64, video_url="")
        except Exception as slice_err:
            logger.error(f"[{self.name}] Error in background video slicing: {slice_err}")
            self.report_attendance(emp_id, confidence, jpg_as_text, resolved_event, raw_face_base64=raw_face_base64, video_url="")

    def report_attendance(self, employee_id, confidence, image_base64_raw, event_type=None, status=None, raw_face_base64="", video_url=""):
        try:
            url = f"{self.node_server}/api/face/cctv-event"
            payload = {
                'employee_id': employee_id,
                'confidence': confidence,
                'camera_id': self.camera_id,
                'camera_name': self.name,
                'site_name': self.site_name,
                'event_type': event_type or self.event_type,
                'status': status,
                'image_base64': image_base64_raw,
                'raw_face_base64': raw_face_base64,
                'video_url': video_url
            }
            resp = requests.post(url, json=payload, timeout=5)
            if resp.status_code == 200:
                logger.info(f"[{self.name}] Successfully logged event for {employee_id} ({event_type or self.event_type}) on Node server")
            else:
                logger.error(f"[{self.name}] Node server rejected event ({resp.status_code}): {resp.text}")
        except Exception as e:
            logger.error(f"[{self.name}] Failed to report attendance to Node server: {e}")

    def detect_motion_and_track(self, frame, now):
        gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
        gray = cv2.GaussianBlur(gray, (21, 21), 0)
        fg_mask = self.bg_subtractor.apply(gray)
        _, fg_mask = cv2.threshold(fg_mask, 25, 255, cv2.THRESH_BINARY)
        fg_mask = cv2.dilate(fg_mask, None, iterations=2)
        
        contours, _ = cv2.findContours(fg_mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        
        detections = []
        for c in contours:
            area = cv2.contourArea(c)
            if area > 2000:
                (x, y, w, h) = cv2.boundingRect(c)
                cx = int(x + w / 2)
                cy = int(y + h / 2)
                detections.append({
                    "bbox": [x, y, x + w, y + h],
                    "centroid": (cx, cy)
                })
        
        self.update_motion_tracks(detections, now, frame)

    def register_motion_track(self, det, now):
        tid = self.next_motion_id
        self.next_motion_id += 1
        self.motion_tracks[tid] = {
            "centroids": [det["centroid"]],
            "bboxes": [det["bbox"]],
            "last_seen_time": now,
            "crossed": False
        }

    def update_single_motion_track(self, tid, det, now, frame):
        track = self.motion_tracks[tid]
        prev_centroid = track["centroids"][-1]
        curr_centroid = det["centroid"]
        
        track["centroids"].append(curr_centroid)
        track["bboxes"].append(det["bbox"])
        track["last_seen_time"] = now
        
        if len(track["centroids"]) > 15:
            track["centroids"].pop(0)
            track["bboxes"].pop(0)

        h, w = frame.shape[:2]
        p1 = (0, int(h * 0.5))
        p2 = (w, int(h * 0.5))

        if not track["crossed"] and segments_intersect(p1, p2, prev_centroid, curr_centroid):
            direction = crossing_direction(p1, p2, prev_centroid, curr_centroid)
            if self.invert_direction:
                direction = "exit" if direction == "entry" else "entry"
            track["crossed"] = True
            self.correlate_motion_crossing(tid, direction, frame, now)

    def update_motion_tracks(self, detections, now, frame):
        if len(self.motion_tracks) == 0:
            for det in detections:
                self.register_motion_track(det, now)
            return

        track_ids = list(self.motion_tracks.keys())
        track_centroids = [self.motion_tracks[tid]["centroids"][-1] for tid in track_ids]

        matched_detections = set()
        matched_tracks = set()

        for det_idx, det in enumerate(detections):
            det_centroid = det["centroid"]
            min_dist = float('inf')
            best_track_idx = -1
            
            for t_idx, t_centroid in enumerate(track_centroids):
                dist = np.linalg.norm(np.array(det_centroid) - np.array(t_centroid))
                if dist < min_dist:
                    min_dist = dist
                    best_track_idx = t_idx
            
            if min_dist < 100.0 and best_track_idx != -1:
                tid = track_ids[best_track_idx]
                if tid not in matched_tracks:
                    self.update_single_motion_track(tid, det, now, frame)
                    matched_detections.add(det_idx)
                    matched_tracks.add(tid)

        for det_idx, det in enumerate(detections):
            if det_idx not in matched_detections:
                self.register_motion_track(det, now)

        for tid in track_ids:
            if tid not in matched_tracks:
                disappeared_duration = now - self.motion_tracks[tid]["last_seen_time"]
                if disappeared_duration >= self.max_disappeared_seconds:
                    del self.motion_tracks[tid]

    def correlate_motion_crossing(self, tid, direction, frame, now):
        camera_role = self.event_type
        
        target_direction = None
        correlation_type = None
        if camera_role == 'entry' and direction == 'exit':
            target_direction = 'exit'
            correlation_type = 'exit'
        elif camera_role == 'exit' and direction == 'entry':
            target_direction = 'entry'
            correlation_type = 'entry'
            
        if not target_direction:
            return
            
        matched_emp_id = None
        matched_event = None
        
        with pending_correlations_lock:
            expired_keys = []
            for emp_id, event in pending_correlations.items():
                if now - event["timestamp"] > 5.0:
                    expired_keys.append(emp_id)
                    continue
                    
                if event["type"] == correlation_type:
                    matched_emp_id = emp_id
                    matched_event = event
                    break
                    
            for k in expired_keys:
                del pending_correlations[k]
                
            if matched_emp_id:
                del pending_correlations[matched_emp_id]

        if matched_emp_id:
            logger.info(f"[{self.name}] [CORRELATION SUCCESS] Matched motion crossing with pending {correlation_type} for {matched_emp_id}")
            self.confirm_correlated_attendance(matched_emp_id, matched_event["employee_name"], matched_event["confidence"], correlation_type, frame)
        else:
            logger.warning(f"[{self.name}] [CORRELATION FAILED] Motion crossing detected in {direction} direction, but no pending {correlation_type} event found within 5 seconds.")

    def confirm_correlated_attendance(self, emp_id, employee_name, confidence, event_type, frame):
        audit_frame = frame.copy()
        h, w = frame.shape[:2]
        p1 = (0, int(h * 0.5))
        p2 = (w, int(h * 0.5))
        
        cv2.line(audit_frame, p1, p2, (0, 0, 255), 3)
        cv2.putText(audit_frame, "CORRELATION VIRTUAL LINE", (10, p1[1] - 8), cv2.FONT_HERSHEY_SIMPLEX, 0.5, (0, 0, 255), 2)

        overlay = audit_frame.copy()
        cv2.rectangle(overlay, (10, 10), (320, 115), (0, 0, 0), -1)
        cv2.addWeighted(overlay, 0.6, audit_frame, 0.4, 0, audit_frame)
        cv2.rectangle(audit_frame, (10, 10), (320, 115), (0, 255, 255), 1)
        cv2.putText(audit_frame, f"DUAL-CAMERA CORRELATION ({event_type.upper()})", (15, 26), cv2.FONT_HERSHEY_SIMPLEX, 0.4, (0, 255, 255), 1, cv2.LINE_AA)
        cv2.putText(audit_frame, f"[OK] 1. Face Recognized on opposite Cam", (20, 48), cv2.FONT_HERSHEY_SIMPLEX, 0.45, (0, 255, 0), 1, cv2.LINE_AA)
        cv2.putText(audit_frame, f"     Employee: {emp_id}", (20, 64), cv2.FONT_HERSHEY_SIMPLEX, 0.4, (200, 200, 200), 1, cv2.LINE_AA)
        cv2.putText(audit_frame, f"[OK] 2. Motion Confirmed on this Cam", (20, 84), cv2.FONT_HERSHEY_SIMPLEX, 0.45, (0, 255, 0), 1, cv2.LINE_AA)
        cv2.putText(audit_frame, f"[OK] 3. Time Correlated (Match < 5s)", (20, 104), cv2.FONT_HERSHEY_SIMPLEX, 0.45, (0, 255, 0), 1, cv2.LINE_AA)

        _, buffer = cv2.imencode('.jpg', audit_frame)
        jpg_as_text = base64.b64encode(buffer).decode('utf-8')
        status_text = f"Verified Correlated {event_type.capitalize()}"
        self.report_attendance(emp_id, confidence, jpg_as_text, event_type, status_text)

    def stop_capture(self):
        self.running = False


def start_cctv_thread(camera_id, name, source, site_name, event_type, threshold=0.36, node_server="http://localhost:3000", invert_direction=False, y_line_percent=None, ignore_roi=None):
    with active_cameras_lock:
        if camera_id in active_cameras:
            existing = active_cameras[camera_id]
            # Check if camera is alive and configuration parameters match
            if (existing.running and existing.is_alive() and
                existing.source == source and
                existing.name == name and
                existing.threshold == threshold and
                existing.invert_direction == invert_direction and
                getattr(existing, '_y_line_percent', None) == y_line_percent and
                getattr(existing, 'ignore_roi', None) == (ignore_roi or [])):
                logger.info(f"Camera thread {camera_id} is already running with identical configuration. Skipping restart.")
                return True
                
            logger.info(f"Camera thread {camera_id} is already running. Stopping it...")
            existing.stop_capture()
            existing.join(timeout=5.0)
            if existing.is_alive():
                logger.warning(f"Old camera thread {camera_id} did not stop within 5 seconds. Forcing removal from active cache.")
            del active_cameras[camera_id]
            
        processor = CCTVStreamProcessor(camera_id, name, source, site_name, event_type, threshold, node_server, invert_direction, ignore_roi=ignore_roi)
        processor._y_line_percent = y_line_percent  # None = use default; float = override
        processor.daemon = True
        processor.start()
        active_cameras[camera_id] = processor
        logger.info(f"Started CCTV background thread for camera {camera_id} (y_line_percent={y_line_percent})")
        return True

def stop_cctv_thread(camera_id):
    with active_cameras_lock:
        if camera_id in active_cameras:
            processor = active_cameras[camera_id]
            processor.stop_capture()
            processor.join(timeout=2.0)
            del active_cameras[camera_id]
            logger.info(f"Stopped CCTV thread for camera {camera_id}")
            return True
        return False

def get_cctv_status():
    with active_cameras_lock:
        status = {}
        for cam_id, proc in active_cameras.items():
            status[cam_id] = {
                'camera_id': cam_id,
                'name': proc.name,
                'source': proc.source,
                'running': proc.running and proc.is_alive()
            }
        return status
