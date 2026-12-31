import os
import re
import cv2
import json
import time
import queue
import uuid
import threading
import requests
import numpy as np
import base64
import logging
import traceback
from datetime import datetime, timezone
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

# Cross-camera global cooldown to prevent paired Entry/Exit cameras at the same gate
# from double-logging the exact same crossing within 45 seconds.
_GLOBAL_EVENT_LOCK = threading.Lock()
_GLOBAL_EVENT_COOLDOWNS = {}  # { (emp_id, resolved_event): timestamp }
_GLOBAL_COOLDOWN_SECONDS = 45.0
_GLOBAL_LAST_EVENTS = {}  # Employee -> (direction, crossing timestamp, verified gate name)
_GLOBAL_OPPOSITE_GRACE_SECONDS = 15.0

_CUSTOM_FACE_MAPPINGS = {
    "akash_rana": "emp_2058",
    "alex_gigi": "emp_2087",
    "anandhu_sunil": "emp_2029",
    "anish_kumar_mk": "emp_1796116985275",
    "james_t_m": "emp_2038",
    "prasanth_em": "emp_2025",
    "ramees": "emp_1795696925228",
    "ramees_a": "emp_1795696925228",
    "remees": "emp_1795696925228",
    "ratheesh_ks": "emp_2048",
    "pratheesh_ks": "emp_1002",
    "pratheesh_k_s": "emp_1002",
    "rebeesh_ks": "emp_1004",
    "shinod_n_t": "emp_2001",
}


def _strip_prototype_suffix(face_id):
    if not face_id:
        return face_id
    return re.sub(r"__cctv(?:_\d+)?$|__proto_\d+$", "", str(face_id))


def _resolve_employee_from_db(face_id, employees):
    """Mirror server.js resolveEmployeeFromFaceId so face IDs map consistently to DB records."""
    if not face_id or not employees:
        return None
    face_id = _strip_prototype_suffix(face_id)
    for emp in employees:
        if emp.get("id") == face_id:
            return emp
    mapped_id = _CUSTOM_FACE_MAPPINGS.get(face_id)
    if mapped_id:
        for emp in employees:
            if emp.get("id") == mapped_id:
                return emp
    clean_input = re.sub(r"_+", "_", re.sub(r"[^a-z0-9]", "_", str(face_id).lower())).strip("_")
    input_compact = clean_input.replace("_", "")
    input_words = [w for w in clean_input.split("_") if w]
    for emp in employees:
        name = emp.get("name")
        if not name:
            continue
        clean_db = re.sub(r"_+", "_", re.sub(r"[^a-z0-9]", "_", name.lower())).strip("_")
        if clean_db == clean_input or clean_db.replace("_", "") == input_compact:
            return emp
        if len(input_words) == 1 and input_words[0] in clean_db.split("_"):
            return emp
    return None


def _parse_iso_ts(val):
    if not val:
        return 0.0
    try:
        return datetime.fromisoformat(str(val).replace("Z", "+00:00")).timestamp()
    except Exception:
        return 0.0


_RUNTIME_STATE_LOCK = threading.Lock()
_RUNTIME_STATE_CACHE = {"ts": 0.0, "employees": [], "attendanceStates": {}, "date": ""}
_RUNTIME_STATE_TTL = 10.0

_EVENT_SPOOL_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "data", "event_spool")
_EVENT_SPOOL_LOCK = threading.Lock()
_EVENT_SPOOL_THREAD_STARTED = False


def _fetch_runtime_state(node_server="http://localhost:3000", fallback_sqlite_path=None):
    """Fetch employees & today's IN/OUT states via loopback HTTP (cached 10s), SQLite RO fallback."""
    now = time.time()
    with _RUNTIME_STATE_LOCK:
        if now - _RUNTIME_STATE_CACHE["ts"] < _RUNTIME_STATE_TTL and _RUNTIME_STATE_CACHE["employees"]:
            return _RUNTIME_STATE_CACHE["employees"], _RUNTIME_STATE_CACHE["attendanceStates"]

    employees = []
    states = {}
    today = datetime.now().strftime("%Y-%m-%d")
    fetched = False
    try:
        resp = requests.get(f"{node_server}/api/cctv/runtime-state", timeout=(1.0, 2.5))
        if resp.ok:
            data = resp.json()
            employees = data.get("employees") or []
            states = data.get("attendanceStates") or {}
            today = data.get("date") or today
            fetched = True
    except Exception:
        pass

    if not fetched:
        db_path = fallback_sqlite_path or os.path.join(os.path.dirname(os.path.abspath(__file__)), "data", "attendance.db")
        if os.path.exists(db_path):
            try:
                import sqlite3
                conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True, timeout=1.5)
                try:
                    for (raw_json,) in conn.execute("SELECT json FROM employees WHERE status IS NULL OR status != 'inactive'"):
                        employees.append(json.loads(raw_json))
                    for emp_id, status in conn.execute("SELECT employee_id, status FROM attendance_daily WHERE date = ?", (today,)):
                        if status in ("checked-in", "late", "Late Check-in"):
                            states[emp_id] = "in"
                        elif status == "out-for-lunch":
                            states[emp_id] = "lunch"
                        elif status in ("completed", "Early Check-out"):
                            states[emp_id] = "out"
                    fetched = True
                finally:
                    conn.close()
            except Exception as sql_err:
                logger.debug(f"[Runtime State] SQLite RO fallback failed: {sql_err}")

    if fetched:
        with _RUNTIME_STATE_LOCK:
            _RUNTIME_STATE_CACHE["ts"] = now
            _RUNTIME_STATE_CACHE["employees"] = employees
            _RUNTIME_STATE_CACHE["attendanceStates"] = states
            _RUNTIME_STATE_CACHE["date"] = today
        return employees, states

    with _RUNTIME_STATE_LOCK:
        return _RUNTIME_STATE_CACHE["employees"], _RUNTIME_STATE_CACHE["attendanceStates"]


def _spool_cctv_event(url, payload):
    """Persist failed CCTV event JSON atomically to disk so zero punches are ever lost."""
    try:
        os.makedirs(_EVENT_SPOOL_DIR, exist_ok=True)
        did = str(payload.get("deliveryId") or uuid.uuid4().hex)
        target = os.path.join(_EVENT_SPOOL_DIR, f"{did}.json")
        tmp = f"{target}.tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump({"url": url, "payload": payload, "queuedAt": time.time()}, f)
        os.replace(tmp, target)
        logger.warning(f"[Event Spool] Queued undelivered event {did} ({payload.get('employee_id')}) on disk.")
    except Exception as err:
        logger.error(f"[Event Spool] Failed to persist event to disk: {err}")


def _flush_event_spool_once():
    if not os.path.isdir(_EVENT_SPOOL_DIR):
        return
    with _EVENT_SPOOL_LOCK:
        files = sorted(
            [f for f in os.listdir(_EVENT_SPOOL_DIR) if f.endswith(".json")],
            key=lambda fn: os.path.getmtime(os.path.join(_EVENT_SPOOL_DIR, fn))
        )
    for fn in files[:20]:
        fpath = os.path.join(_EVENT_SPOOL_DIR, fn)
        try:
            with open(fpath, "r", encoding="utf-8") as f:
                entry = json.load(f)
            url = entry.get("url")
            payload = entry.get("payload")
            if not url or not payload:
                os.remove(fpath)
                continue
            resp = requests.post(url, json=payload, timeout=(3, 12))
            if resp.status_code < 300 or resp.status_code in (400, 422):
                os.remove(fpath)
                logger.info(f"[Event Spool] Flushed {fn} (HTTP {resp.status_code}).")
            else:
                # Server error or transient — stop batch and retry next cycle
                break
        except (requests.Timeout, requests.ConnectionError):
            break
        except Exception as err:
            logger.debug(f"[Event Spool] Error flushing {fn}: {err}")
            break


def _ensure_event_spool_thread():
    global _EVENT_SPOOL_THREAD_STARTED
    with _EVENT_SPOOL_LOCK:
        if _EVENT_SPOOL_THREAD_STARTED:
            return
        _EVENT_SPOOL_THREAD_STARTED = True

    def _loop():
        while True:
            try:
                _flush_event_spool_once()
            except Exception:
                pass
            time.sleep(5.0)

    t = threading.Thread(target=_loop, name="cctv-event-spool", daemon=True)
    t.start()


def get_employee_attendance_state(face_id, data_json_path, target_date=None, node_server="http://localhost:3000"):
    """Return 'in', 'out', 'out-for-lunch', or 'none' via cached HTTP runtime-state (no data.json lock)."""
    if not face_id or face_id == "unknown":
        return "none"
    employees, states = _fetch_runtime_state(node_server=node_server)
    employee = _resolve_employee_from_db(face_id, employees)
    if not employee:
        return "none"
    emp_db_id = employee.get("id")
    if target_date is None or target_date == datetime.now().strftime("%Y-%m-%d"):
        return states.get(emp_db_id, "none")
    # Fallback for historical target_date in unit tests / recheck
    if not data_json_path or not os.path.exists(data_json_path):
        return "none"
    try:
        with open(data_json_path, "r", encoding="utf-8") as f:
            db = json.load(f)
    except Exception as err:
        logger.debug(f"[Attendance State] Could not read {data_json_path}: {err}")
        return "none"
    local_date = target_date
    attendance = db.get("attendance") or []
    record = next(
        (a for a in attendance if a.get("employeeId") == emp_db_id and a.get("date") == local_date),
        None,
    )
    if not record:
        return "none"

    status = record.get("status")
    if status in ("absent", "leave"):
        return "none"

    checkout_ts = _parse_iso_ts(record.get("checkOut"))
    punches = list(record.get("punches") or [])
    if punches:
        punches.sort(key=lambda p: _parse_iso_ts(p.get("time")))
        last_punch = punches[-1]
        last_type = last_punch.get("type")
        if last_type == "out" or (checkout_ts > 0 and checkout_ts >= _parse_iso_ts(last_punch.get("time"))):
            return "out"
        if last_type == "in":
            return "out-for-lunch" if status == "out-for-lunch" else "in"

    if record.get("checkOut"):
        return "out"
    is_late_pending_scan = (status == "late" and not record.get("scannedCheckIn"))
    if record.get("checkIn") and not is_late_pending_scan:
        return "out-for-lunch" if status == "out-for-lunch" else "in"
    return "none"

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

def _face_iou(first, second):
    width = max(0, min(first[2], second[2]) - max(first[0], second[0]))
    height = max(0, min(first[3], second[3]) - max(first[1], second[1]))
    intersection = width * height
    areas = sum((box[2] - box[0]) * (box[3] - box[1]) for box in (first, second))
    return intersection / max(areas - intersection, 1)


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


_CAMERA_PUNCH_BOXES = {
    "gate 1 entry": {
        "label": "GATE 1 ENTRY ZONE",
        "event": "entry",
        "norm_pts": (
            (0.3480, 0.6050),
            (0.5850, 0.5850),
            (0.6880, 1.0000),
            (0.3410, 1.0000),
        ),
        "line_norm": ((0.3470, 0.8743), (0.6350, 0.8301)),
        "line_color": (255, 130, 0),
        "label_pos": (0.35, 0.57),
        "arrow_norm": ((0.4760, 0.6566), (0.5080, 0.8389)),
        "track_flag": "in_entry_box",
        "require_real_face": True,
        "feet_line_cross": True,
        "require_in_poly": True,
        "poly_margin": -8.0,
        "corridor_x_range": (0.33, 0.70),
        "start_x_range": (0.32, 0.64),
        "max_start_y_frac": 0.81,
        "min_drop_frac": 0.08,
        "min_arrow_cos": 0.45,
        "use_recent_approach": True,
        "remember_transit": True,
    },
    "gate 1 exit": {
        "label": "GATE 1 EXIT LINE",
        "event": "exit",
        "line_norm": ((0.2400, 0.9550), (0.7100, 0.9450)),
        "label_pos": (0.25, 0.92),
        "arrow_norm": ((0.2800, 0.7200), (0.4600, 0.9700)),
        "track_flag": "in_exit_box",
        "require_real_face": True,
        "feet_line_cross": True,
        "corridor_x_range": (0.18, 0.76),
        "start_x_range": (0.14, 0.55),
        "max_start_y_frac": 0.87,
        "start_line_margin_frac": 0.01,
        "min_drop_frac": 0.08,
        "min_arrow_cos": 0.35,
        "use_recent_approach": True,
        "allow_bottom_exit_fallback": True,
        "bottom_clip_chest_fallback": True,
        "max_chest_start_y_frac": 0.65,
        "fallback_min_chest_y_frac": 0.70,
        "min_chest_drop_frac": 0.14,
        "remember_transit": True,
    },
    "gate 2 entry": {
        "label": "GATE 2 ENTRY LINE",
        "event": "entry",
        "line_norm": ((0.3525, 0.8670), (0.6494, 0.8929)),
        "label_pos": (0.36, 0.84),
        "arrow_norm": ((0.5039, 0.7617), (0.5059, 0.9482)),
        "track_flag": "in_entry_box",
        "require_real_face": True,
        "feet_line_cross": True,
        "occluded_entry_fallback": True,
        "corridor_x_range": (0.22, 0.70),
        "start_x_range": (0.28, 0.72),
        "max_start_y_frac": 0.895,
        "start_line_margin_frac": 0.015,
        "min_drop_frac": 0.05,
        "min_arrow_cos": 0.30,
        "require_pose_approach": True,
    },
    "gate 3 entry": {
        "label": "GATE 3 ENTRY PUNCH BOX",
        "event": "entry",
        "norm_pts": (
            (0.2408, 0.7686),
            (0.3153, 0.6602),
            (0.4689, 0.8048),
            (0.4186, 0.9081),
        ),
        "label_pos": (0.24, 0.64),
        "track_flag": "in_entry_box",
        "margin": -12.0,
        "fallback_margin": -12.0,
        "include_shin": False,
        "require_real_face": True,
        "min_frames": 2,
        "min_displacement_px": 15.0,
        "arrow_norm": ((0.41, 0.70), (0.34, 0.81)),
        "block_outward_xy": (35.0, 25.0),
        "outward_min_start_y_frac": 0.70,
    },
    "gate 3 exit": {
        "label": "GATE 3 EXIT ZONE",
        "event": "exit",
        "norm_pts": (
            (0.3694, 0.8200),
            (0.5486, 0.8062),
            (0.5604, 0.9210),
            (0.3528, 0.9543),
        ),
        "label_pos": (0.35, 0.79),
        "zone_color": (0, 165, 255),
        "track_flag": "in_exit_box",
        "margin": 0.0,
        "fallback_margin": 0.0,
        "feet_only": True,
        "include_shin": False,
        "require_real_face": True,
        "stand_and_look": True,
        "arrow_norm": ((0.46, 0.75), (0.46, 0.89)),
        "min_box_frames": 3,
        "require_recognized_emp": True,
        "remember_transit": False,
    },
}


def _resolve_track_chest(curr_leg, body_bbox=None, track=None):
    """Estimate current chest (x, y) preferring YOLO keypoints stored on track."""
    if track is not None and track.get("current_chest") is not None:
        return float(track["current_chest"][0]), float(track["current_chest"][1])
    if body_bbox is not None:
        bx1, by1, bx2, by2 = body_bbox
        return (float(bx1) + float(bx2)) / 2.0, float(by1) + 0.35 * (float(by2) - float(by1))
    if track is not None and track.get("centroids"):
        hx, hy = track["centroids"][-1]
        return float(hx), float(hy) + 0.25 * max(0.0, float(curr_leg[1]) - float(hy))
    return float(curr_leg[0]), float(curr_leg[1])


def _line_y_at_x(line_norm, w, h, x_px):
    """Interpolate the Y pixel position on a normalized line segment at x_px."""
    (lx1, ly1), (lx2, ly2) = line_norm
    x1p, y1p, x2p, y2p = lx1 * w, ly1 * h, lx2 * w, ly2 * h
    tx = min(max((x_px - x1p) / max(x2p - x1p, 1.0), 0.0), 1.0)
    return y1p + tx * (y2p - y1p)


def _arrow_alignment(arrow_norm, w, h, mvx, mvy):
    """Compute cosine alignment and unit projection onto normalized arrow vector."""
    (ax1, ay1), (ax2, ay2) = arrow_norm
    adx, ady = (ax2 - ax1) * w, (ay2 - ay1) * h
    alen = max((adx ** 2 + ady ** 2) ** 0.5, 1.0)
    ux, uy = adx / alen, ady / alen
    mv_len = (mvx ** 2 + mvy ** 2) ** 0.5
    proj = mvx * ux + mvy * uy
    cos_align = (proj / mv_len) if mv_len > 1e-3 else 0.0
    return cos_align, proj


def _gate2_approach(track, w, h, cfg):
    """Require measured progress on both sides of an intermediate pose."""
    poses = track.get("approach_poses", [])
    if not track.get("current_pose_body") or len(poses) < 3:
        return None
    _, (_, feet), chest = poses[-1]
    # A single jump to a foreground person's legs cannot establish an approach.
    left, right = cfg["start_x_range"]
    for i in range(len(poses) - 3, -1, -1):
        _, (x, start), start_chest = poses[i]
        if not w * left <= x <= w * right:
            continue
        if start > _line_y_at_x(cfg["line_norm"], w, h, x) - h * 0.01:
            continue
        if feet - start < h * cfg["min_drop_frac"] or chest - start_chest < h * 0.02:
            continue
        if any(start + h * 0.015 <= y <= feet - h * 0.015 for _, (_, y), _ in poses[i+1:-1]):
            return x, start
    return None


def _evaluate_directional_line_cross(cfg, w, h, curr_leg, body_bbox=None, track=None, is_fallback=False):
    """Evaluate directional red-line crossing for chest_line_cross (Gate 1 Exit) or feet_line_cross (Gate 2 Entry)."""
    if (cfg.get("require_real_face") and track is not None and not track.get("has_real_face", False)) or track is None:
        return False, cfg

    if cfg.get("chest_line_cross"):
        px, py = _resolve_track_chest(curr_leg, body_bbox=body_bbox, track=track)
        sx = float(track.get("chest_x_start", px))
        sy = float(track.get("chest_y_start", py))
        start_x_check = float(track.get("leg_x_start", px))
        smin_x, smax_x = cfg.get("corridor_x_range", (0.18, 0.82))
        max_sy = h * cfg.get("max_chest_start_y_frac", 0.68)
        min_drop_frac = cfg.get("min_chest_drop_frac", 0.24)
        tol_frac = cfg.get("active_line_tol_frac", 0.06)
    else:
        px, py = float(curr_leg[0]), float(curr_leg[1])
        sx = float(track.get("leg_x_start", px))
        sy = float(track.get("leg_y_start", py))
        smin_x, smax_x = cfg.get("start_x_range", cfg.get("corridor_x_range", (0.26, 0.72)))
        max_sy = h * cfg.get("max_start_y_frac", 0.875)
        if cfg.get("require_pose_approach"):
            approach = _gate2_approach(track, w, h, cfg)
            if approach is None:
                return False, cfg
            sx, sy = approach
        if cfg.get("use_recent_approach"):
            # A track can first appear outside the walkway or pause before reaching it.
            for ax, ay in reversed(track.get("leg_centroids", ())):
                if (w * smin_x <= ax <= w * smax_x and ay <= max_sy
                        and ay <= _line_y_at_x(cfg["line_norm"], w, h, ax) - h * 0.01
                        and py - ay >= h * cfg.get("min_drop_frac", 0.08)
                        and _arrow_alignment(cfg["arrow_norm"], w, h, px - ax, py - ay)[0]
                        >= cfg["min_arrow_cos"]):
                    sx, sy = ax, ay
                    break
        start_x_check = sx
        if cfg.get("start_line_margin_frac"):
            start_line_y = _line_y_at_x(cfg["line_norm"], w, h, sx)
            max_sy = max(max_sy, start_line_y + h * cfg["start_line_margin_frac"])
        min_drop_frac = cfg.get("min_drop_frac", 0.08)
        tol_frac = 0.0

    xmin_c, xmax_c = cfg.get("corridor_x_range", (0.18, 0.82))
    in_corridor = (w * xmin_c <= px <= w * xmax_c) and (w * smin_x <= start_x_check <= w * smax_x)
    if cfg.get("require_in_poly") and cfg.get("norm_pts"):
        box_poly = np.array([[int(w * nx), int(h * ny)] for nx, ny in cfg["norm_pts"]], np.int32)
        in_corridor = in_corridor and (
            cv2.pointPolygonTest(box_poly, (px, py), True) >= cfg.get("poly_margin", -10.0)
        )
    started_above = sy <= min(max_sy, _line_y_at_x(cfg["line_norm"], w, h, sx) - h * 0.01)

    mvx, mvy = px - sx, py - sy
    min_arrow_cos = cfg.get("min_arrow_cos", 0.45)
    cos_align, _ = _arrow_alignment(cfg["arrow_norm"], w, h, mvx, mvy)
    dir_ok = (mvy >= h * min_drop_frac) and (cos_align >= min_arrow_cos)

    line_y = _line_y_at_x(cfg["line_norm"], w, h, px)
    crossed = (py >= line_y - h * tol_frac)
    if cfg.get("allow_bottom_exit_fallback") or not crossed:
        last_bb = body_bbox or (track["body_bboxes"][-1] if track.get("body_bboxes") else None)
        max_leg_y = max(float(track.get("track_max_leg_y", curr_leg[1])), float(curr_leg[1]))
        if cfg.get("chest_line_cross") and is_fallback and not crossed:
            bottom_exiting = (
                (last_bb is not None and float(last_bb[3]) >= h * 0.97) or max_leg_y >= (line_y - h * 0.04)
            ) and (max_leg_y >= line_y - h * 0.04)
            if bottom_exiting and py >= h * cfg.get("fallback_min_chest_y_frac", 0.82):
                crossed = True
        elif cfg.get("allow_bottom_exit_fallback"):
            peak_y = max_leg_y
            if is_fallback and last_bb is not None and float(last_bb[3]) >= h * 0.96:
                peak_y = max(peak_y, float(last_bb[3]))
            if peak_y >= line_y:
                peak_mvy = peak_y - sy
                peak_cos, _ = _arrow_alignment(cfg["arrow_norm"], w, h, mvx, peak_mvy)
                if peak_mvy >= h * min_drop_frac and peak_cos >= min_arrow_cos:
                    dir_ok = True
                    crossed = True
            if (not crossed) and cfg.get("bottom_clip_chest_fallback") and last_bb is not None and float(last_bb[3]) >= h * 0.94:
                cx_now, cy_now = _resolve_track_chest(curr_leg, body_bbox=body_bbox, track=track)
                csx = float(track.get("chest_x_start", cx_now))
                csy = float(track.get("chest_y_start", cy_now))
                chest_drop = cy_now - csy
                chest_cos, _ = _arrow_alignment(cfg["arrow_norm"], w, h, cx_now - csx, chest_drop)
                if (
                    csy <= h * cfg.get("max_chest_start_y_frac", 0.62)
                    and cy_now >= h * cfg.get("fallback_min_chest_y_frac", 0.68)
                    and chest_drop >= h * cfg.get("min_chest_drop_frac", 0.14)
                    and chest_cos >= min_arrow_cos
                ):
                    dir_ok = True
                    crossed = True

    # The face-based feet estimate can already be past the line at registration.
    # For Gate 2, independently confirm forward motion when the person's actual
    # YOLO body reaches the near edge and their chest advances through the doorway.
    if (cfg.get("occluded_entry_fallback") and track.get("current_pose_body")
            and track.get("frames_active", 0) >= 3 and body_bbox is not None
            and body_bbox[3] >= h * 0.96):
        cx, cy = _resolve_track_chest(curr_leg, body_bbox=body_bbox, track=track)
        csx = float(track.get("chest_x_start", cx))
        csy = float(track.get("chest_y_start", cy))
        chest_drop = cy - csy
        chest_cos, _ = _arrow_alignment(cfg["arrow_norm"], w, h, cx - csx, chest_drop)
        if (w * smin_x <= csx <= w * smax_x and w * xmin_c <= cx <= w * xmax_c
                and csy <= h * 0.62 and cy >= h * 0.68
                and chest_drop >= h * 0.14 and chest_cos >= min_arrow_cos):
            track[cfg["track_flag"]] = True
            return True, cfg

    peak = track.get("track_max_leg_y", py)
    if cfg.get("require_pose_approach"):
        peak = max(point[1] for _, point, _ in track["approach_poses"])
    if py < float(peak) - h * 0.04 and not cfg.get("chest_line_cross"):
        return False, cfg
    triggered = bool(in_corridor and started_above and dir_ok and crossed)
    if triggered:
        track[cfg["track_flag"]] = True
    elif cfg.get("remember_transit") and dir_ok and track.get(cfg["track_flag"], False):
        triggered = True
    return triggered, cfg


def _evaluate_punch_box(cam_key, w, h, curr_leg, body_bbox=None, track=None, is_fallback=False):
    """Evaluate whether a tracked person satisfies the configured punch region or directional line."""
    cfg = _CAMERA_PUNCH_BOXES.get(cam_key)
    if not cfg:
        return False, None

    if cfg.get("chest_line_cross") or cfg.get("feet_line_cross"):
        return _evaluate_directional_line_cross(
            cfg, w, h, curr_leg, body_bbox=body_bbox, track=track, is_fallback=is_fallback
        )

    box_poly = np.array([[int(w * nx), int(h * ny)] for nx, ny in cfg["norm_pts"]], np.int32)
    pts = [curr_leg]
    if body_bbox is not None and not cfg.get("feet_only"):
        bx1, by1, bx2, by2 = body_bbox
        pts.append(((bx1 + bx2) / 2.0, float(by2)))
        if cfg["include_shin"]:
            pts.append(((bx1 + bx2) / 2.0, (by1 + 2.0 * by2) / 3.0))

    margin = cfg["fallback_margin"] if is_fallback else cfg["margin"]
    in_box = any(
        cv2.pointPolygonTest(box_poly, (float(pt[0]), float(pt[1])), True) >= margin
        for pt in pts
    )
    if track is not None:
        leg_x_start = float(track.get("leg_x_start", curr_leg[0]))
        leg_y_curr = float(curr_leg[1])
        leg_y_start = float(track.get("leg_y_start", leg_y_curr))
        frames_ok = track.get("frames_active", 1) >= cfg.get("min_frames", 1)
        if cfg.get("entry_through_box"):
            dx_min, dx_max = cfg.get("door_x_range", (0.33, 0.62))
            max_sy = h * cfg.get("max_start_y_frac", 0.72)
            min_iy = h * cfg.get("min_inside_y_frac", 0.67)
            min_dy = cfg.get("min_downward_px", 22.0)
            valid_entry_path = (
                frames_ok
                and (w * dx_min <= leg_x_start <= w * dx_max)
                and (leg_y_start <= max_sy)
                and (leg_y_curr >= min_iy)
                and ((leg_y_curr - leg_y_start) >= min_dy)
            )
            if in_box and valid_entry_path:
                track[cfg["track_flag"]] = True
            else:
                in_box = bool(cfg.get("remember_transit") and track.get(cfg["track_flag"], False))
        elif cfg.get("arrow_walk_through"):
            (ax1, ay1), (ax2, ay2) = cfg["arrow_norm"]
            adx, ady = (ax2 - ax1) * w, (ay2 - ay1) * h
            alen = max((adx ** 2 + ady ** 2) ** 0.5, 1.0)
            ux, uy = adx / alen, ady / alen
            mvx = float(curr_leg[0]) - leg_x_start
            mvy = leg_y_curr - leg_y_start
            mv_len = (mvx ** 2 + mvy ** 2) ** 0.5
            proj = mvx * ux + mvy * uy
            cos_align = (proj / mv_len) if mv_len > 1e-3 else 0.0
            sx_min, sx_max = cfg.get("start_x_range", (0.0, 1.0))
            max_sy = h * cfg.get("max_start_y_frac", 1.0)
            min_proj = max(cfg.get("min_arrow_proj_px", 22.0), w * cfg.get("min_arrow_proj_frac", 0.0))
            min_dy = max(cfg.get("min_downward_px", 18.0), h * cfg.get("min_downward_frac", 0.0))
            valid_arrow = (
                frames_ok
                and (w * sx_min <= leg_x_start <= w * sx_max)
                and (leg_y_start <= max_sy)
                and proj >= min_proj
                and mvy >= min_dy
                and cos_align >= cfg.get("min_arrow_cos", 0.50)
            )
            if in_box and valid_arrow:
                track[cfg["track_flag"]] = True
            else:
                in_box = bool(cfg.get("remember_transit") and track.get(cfg["track_flag"], False))
        elif cfg.get("stand_and_look"):
            has_face = track.get("has_real_face", False)
            if not is_fallback:
                if in_box and has_face:
                    track["box_dwell_frames"] = track.get("box_dwell_frames", 0) + 1
                else:
                    track["box_dwell_frames"] = 0
            min_dwell = cfg.get("min_box_frames", 3)
            dwell_ok = in_box and track.get("box_dwell_frames", 0) >= min_dwell
            emp_ok = (not cfg.get("require_recognized_emp")) or bool(track.get("best_emp_id") and track.get("best_confidence", 0.0) >= 0.42)
            in_box = bool(dwell_ok and has_face and emp_ok)
        else:
            upward_px = leg_y_start - leg_y_curr
            reverse_detected = False
            if cfg.get("block_reverse_exit"):
                if (leg_y_start >= h * cfg.get("reverse_min_start_y_frac", 0.76) and upward_px >= cfg.get("reverse_min_upward_px", 20.0)) or upward_px >= cfg.get("max_upward_anywhere_px", 35.0):
                    reverse_detected = True
            if cfg.get("block_outward_xy"):
                ox, oy = cfg["block_outward_xy"]
                if leg_y_start >= h * cfg.get("outward_min_start_y_frac", 0.70) and (float(curr_leg[0]) - leg_x_start) >= ox and upward_px >= oy:
                    reverse_detected = True
            if cfg.get("block_inward_entry"):
                if leg_y_start >= h * cfg.get("inward_min_start_y_frac", 0.85) and upward_px >= cfg.get("inward_min_upward_px", 30.0):
                    reverse_detected = True

            min_disp = cfg.get("min_displacement_px", 0.0)
            disp_ok = True if min_disp <= 0 else (
                abs(float(curr_leg[0]) - leg_x_start) >= min_disp
                or abs(leg_y_curr - leg_y_start) >= min_disp
            )

            if reverse_detected:
                in_box = False
                track[cfg["track_flag"]] = False
            elif in_box and frames_ok and disp_ok:
                track[cfg["track_flag"]] = True
            elif cfg.get("remember_transit"):
                in_box = bool(track.get(cfg["track_flag"], False))
            else:
                in_box = bool(in_box and frames_ok and disp_ok)
    if cam_key in ("gate 3 entry", "gate 3 exit") and track is not None:
        dx = float(curr_leg[0]) - leg_x_start
        dy = float(curr_leg[1]) - leg_y_start
        alignment, projection = _arrow_alignment(cfg["arrow_norm"], w, h, dx, dy)
        # Require an approach from outside the zone, even when confirming an expired track.
        start_distance = cv2.pointPolygonTest(box_poly, (leg_x_start, leg_y_start), True)
        in_box = bool(in_box and start_distance < 0 and dy >= h * 0.02
                      and projection >= h * 0.04 and alignment >= 0.45)
    if cfg.get("require_real_face") and (track is None or not track.get("has_real_face")):
        in_box = False
    return in_box, cfg


def draw_gate_boundary_overlay(frame, cam_name, event_type="entry", custom_punch_zone=None):
    """
    Draw custom Stand-in-Box polygon when configured, else tailored gate corridor/lines.
    """
    if frame is None:
        return frame
    h, w = frame.shape[:2]
    if custom_punch_zone and isinstance(custom_punch_zone, list) and len(custom_punch_zone) >= 3:
        pts = np.array(
            [[min(w - 2, max(1, int(w * float(p[0])))), min(h - 2, max(1, int(h * float(p[1]))))] for p in custom_punch_zone],
            np.int32
        ).reshape((-1, 1, 2))
        zone_color = (0, 220, 120) if event_type == 'entry' else (0, 180, 255)
        overlay = frame.copy()
        cv2.fillPoly(overlay, [pts], zone_color)
        cv2.addWeighted(overlay, 0.22, frame, 0.78, 0, frame)
        cv2.polylines(frame, [pts], True, zone_color, 3)
        x0, y0 = int(pts[0][0][0]), max(20, int(pts[0][0][1]) - 8)
        cv2.putText(frame, f"STAND BOX ({event_type.upper()})", (x0, y0),
                    cv2.FONT_HERSHEY_SIMPLEX, 0.55, zone_color, 2)
        return frame
    name_lower = (cam_name or "").lower()
    is_entry = 'entrance' in name_lower or 'entry' in name_lower or event_type == 'entry'
    
    is_gate1_entry = name_lower == 'gate 1 entry'
    is_gate1_exit = name_lower == 'gate 1 exit'
    is_gate2_entry = name_lower == 'gate 2 entry'
    is_gate2_exit = name_lower == 'gate 2 exit'
    is_gate3_entry = name_lower == 'gate 3 entry'
    is_gate3_exit = name_lower == 'gate 3 exit'
    
    if is_gate2_exit:
        rx1, ry1 = int(w * 0.2875), int(h * 0.8741)
        rx2, ry2 = int(w * 0.6125), int(h * 0.9852)
        box_pts = np.array([[rx1, ry1], [rx2, ry1], [rx2, ry2], [rx1, ry2]], np.int32).reshape((-1, 1, 2))
        overlay = frame.copy()
        cv2.fillPoly(overlay, [box_pts], (0, 200, 255))
        cv2.addWeighted(overlay, 0.20, frame, 0.80, 0, frame)
        cv2.polylines(frame, [box_pts], True, (0, 255, 255), 2)
        cv2.arrowedLine(frame, (int(w * 0.43), int(h * 0.68)), (int(w * 0.45), int(h * 0.93)), (0, 255, 0), 3, tipLength=0.25)
        cv2.putText(frame, "GATE 2 EXIT ZONE", (rx1 + 5, ry1 - 8),
                    cv2.FONT_HERSHEY_SIMPLEX, 0.48, (0, 255, 255), 2)
    elif name_lower in _CAMERA_PUNCH_BOXES:
        cfg = _CAMERA_PUNCH_BOXES[name_lower]
        zone_color = cfg.get("zone_color", (0, 0, 255))
        if cfg.get("norm_pts"):
            box_pts = np.array(
                [[min(w - 2, max(1, int(w * nx))), min(h - 2, max(1, int(h * ny)))] for nx, ny in cfg["norm_pts"]],
                np.int32
            ).reshape((-1, 1, 2))
            overlay = frame.copy()
            cv2.fillPoly(overlay, [box_pts], zone_color)
            cv2.addWeighted(overlay, 0.25, frame, 0.75, 0, frame)
            cv2.polylines(frame, [box_pts], True, zone_color, 3)
        if cfg.get("line_norm"):
            (lx1, ly1), (lx2, ly2) = cfg["line_norm"]
            p1 = (min(w - 2, max(1, int(w * lx1))), min(h - 3, max(1, int(h * ly1))))
            p2 = (min(w - 2, max(1, int(w * lx2))), min(h - 3, max(1, int(h * ly2))))
            cv2.line(frame, p1, p2, cfg.get("line_color", (0, 0, 255)), 3)
        if cfg.get("arrow_norm"):
            (ax1, ay1), (ax2, ay2) = cfg["arrow_norm"]
            cv2.arrowedLine(
                frame, (int(w * ax1), int(h * ay1)), (int(w * ax2), int(h * ay2)),
                (0, 255, 0), 3, tipLength=0.25
            )
        lx, ly = cfg["label_pos"]
        cv2.putText(frame, cfg["label"], (int(w * lx), int(h * ly)),
                    cv2.FONT_HERSHEY_SIMPLEX, 0.5, zone_color, 2)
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
        is_recognized = bool(emp_id and conf >= 0.42)
        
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
    def __init__(self, camera_id, name, source, site_name, event_type, threshold=0.42, node_server="http://localhost:3000", invert_direction=False, ignore_roi=None):
        super().__init__()
        self.camera_id = camera_id
        self.name = name
        self.source = source  # Can be RTSP URL, file path, or webcam index (int)
        self.site_name = site_name
        self.event_type = event_type  # 'entry', 'exit', or 'auto'
        self.threshold = max(float(threshold), 0.42)
        self.node_server = node_server
        self.invert_direction = invert_direction
        self.ignore_roi = ignore_roi or []
        self.data_json_path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "data.json")
        self._canonical_emp_cache = {}
        self._canonical_employees = []
        self._canonical_emp_mtime = None
        self._canonical_emp_lock = threading.Lock()
        
        self.running = False
        self.latest_sample = (0.0, None)
        self.captured_frames = 0
        self.inferred_frames = 0
        self.tracked_frames = 0
        self.dropped_batches = 0
        self.last_tracking_result = (0.0, 0.0)
        self.grab_thread = None

        # ── Producer-consumer inference pipeline ───────────────────────────────
        # maxsize=6: larger buffer supports 5 people in frame (each detection batch is heavier)
        # without dropping frames when the tracker briefly falls behind.
        self._detection_queue = queue.Queue(maxsize=6)
        self._inference_thread = None

        # Rolling continuous video buffer for 4-6 second MP4 clips (90 frames @ 10 FPS = 9s window)
        self.video_ring = deque(maxlen=90)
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
        self.max_disappeared_unknown = 2.0   # 2.0s for unrecognized targets so stale tracks do not hijack new people
        self.cooldowns = {}  # { "employee_id_eventtype": timestamp }
        self.cooldown_seconds = 15  # Per-employee per-direction cooldown to prevent double-firing on same crossing
        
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
            os.environ.setdefault("OPENCV_FFMPEG_CAPTURE_OPTIONS", "rtsp_transport;tcp")
            params = [cv2.CAP_PROP_OPEN_TIMEOUT_MSEC, 5000,
                      cv2.CAP_PROP_READ_TIMEOUT_MSEC, 5000]
            if hasattr(cv2, "CAP_PROP_N_THREADS"):
                params.extend([cv2.CAP_PROP_N_THREADS, 2])
            c = cv2.VideoCapture(self.source, cv2.CAP_FFMPEG, params)
        return c

    def run(self):
        self.running = True
        logger.info(f"[{self.name}] Starting multi-person stream capture")
        
        # Only the grab thread opens, reads and releases the native decoder.
        def grab_loop():
            cap = None
            last_frame_time = time.time()
            while self.running:
                try:
                    # Persistent connect/reconnect if camera is offline or not opened
                    if cap is None or not cap.isOpened():
                        if not self.running:
                            break
                        if cap is not None:
                            try:
                                cap.release()
                            except Exception:
                                pass
                        cap = self._open_source()
                        if cap.isOpened():
                            logger.info(f"[{self.name}] Connected to video source")
                            last_frame_time = time.time()
                        else:
                            time.sleep(3.0)
                            continue

                    # Grab latest frame from video source
                    ret, frame = cap.read()
                    if ret and frame is not None:
                        now_v = time.time()
                        self.latest_sample = (now_v, frame)
                        self.captured_frames += 1
                        last_frame_time = now_v

                        # Store in rolling video ring: at 10 FPS when tracks exist, 0.5 FPS when idle
                        need_record = (len(self.tracks) > 0)
                        min_rec_interval = 0.10 if need_record else 2.0
                        if now_v - self._last_video_frame_time >= min_rec_interval:
                            self._last_video_frame_time = now_v
                            h_orig, w_orig = frame.shape[:2]
                            v_w = 640
                            v_h = int(h_orig * (640 / w_orig))
                            v_frame = cv2.resize(frame, (v_w, v_h), interpolation=cv2.INTER_LINEAR)
                            with self.video_ring_lock:
                                self.video_ring.append((now_v, v_frame))
                        # Drain RTSP packets at camera rate without artificial sleep buildup
                    else:
                        if time.time() - last_frame_time > 5.0:
                            logger.warning(f"[{self.name}] RTSP stream inactive for 5s. Reconnecting...")
                            try:
                                cap.release()
                            except Exception:
                                pass
                            time.sleep(1.0)
                            cap = None
                        else:
                            time.sleep(0.02)
                except Exception as e:
                    logger.error(f"[{self.name}] Error in grab loop: {e}")
                    if cap is not None:
                        cap.release()
                        cap = None
                    time.sleep(1.0)
            if cap is not None:
                cap.release()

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

                    active = bool(self.tracks or getattr(self, "_had_active_pose", False))
                    active_fps = 15 if self.name.lower() in ("gate 2 entry", "gate 2 exit") else 10
                    min_interval = 1.0 / active_fps if active else 0.33
                    now_t = time.time()
                    elapsed = now_t - getattr(self, "_last_infer_t", 0.0)
                    if elapsed < min_interval:
                        time.sleep(min_interval - elapsed)
                    else:
                        time.sleep(0.005)  # Yield CPU time-slice to OS
                    frame_time, frame = self.latest_sample
                    if frame is None or time.time() - frame_time > 5 or not self.running:
                        time.sleep(0.05)
                        continue
                    if frame_time == getattr(self, "_last_proc_frame_time", 0.0):
                        time.sleep(0.02)
                        continue
                    self._last_proc_frame_time = frame_time
                    self._last_infer_t = time.time()

                    # Ultra-fast YOLO11n-pose DirectML GPU engine (~6.5ms on RTX 5060)
                    h, w = frame.shape[:2]
                    raw_poses = self.model.detect_poses(frame, conf=0.45, imgsz=480)
                    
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

                    # DirectML GPU Face Detection
                    # Triggered when active people/tracks are in view, plus low-rate idle safety sweep (~5s)
                    frame_counter += 1
                    raw_faces = []
                    proc_frame = frame
                    scale_x, scale_y = 1.0, 1.0
                    if len(active_poses) > 0 or len(self.tracks) > 0 or (frame_counter % 15 == 0):
                        raw_faces, proc_frame = self.model.detect_faces(frame)
                        proc_h, proc_w = proc_frame.shape[:2]
                        scale_x = w / proc_w
                        scale_y = h / proc_h

                    detections = []
                    matched_pose_indices = set()
                    scaled_faces = []
                    for face in raw_faces:
                        x1, y1, x2, y2 = map(int, face.bbox)
                        x1_scaled = int(x1 * scale_x)
                        y1_scaled = int(y1 * scale_y)
                        x2_scaled = int(x2 * scale_x)
                        y2_scaled = int(y2 * scale_y)
                        cx_scaled = int((x1_scaled + x2_scaled) / 2)
                        cy_scaled = int((y1_scaled + y2_scaled) / 2)
                        bbox_scaled = np.array([x1_scaled, y1_scaled, x2_scaled, y2_scaled], dtype=np.float32)
                        scaled_faces.append((face, bbox_scaled, cx_scaled, cy_scaled))

                    # Match closest face-head pairs globally so a trailing person cannot greedily claim a foreground pose
                    pose_candidates = []
                    for f_idx, (_, _, cx_scaled, cy_scaled) in enumerate(scaled_faces):
                        for p_idx, p in enumerate(active_poses):
                            pb = p["body_bbox"]
                            bw_p = max(1.0, pb[2] - pb[0])
                            bh_p = max(1.0, pb[3] - pb[1])
                            if (pb[0] - 15 <= cx_scaled <= pb[2] + 15) and (pb[1] - 20 <= cy_scaled <= pb[1] + max(45.0, bh_p * 0.38)):
                                hp = p.get("head_point", ((pb[0] + pb[2]) / 2, pb[1]))
                                dist = ((hp[0] - cx_scaled)**2 + (hp[1] - cy_scaled)**2)**0.5
                                if dist <= max(45.0, bw_p * 0.45):
                                    pose_candidates.append((dist, f_idx, p_idx))

                    pose_candidates.sort(key=lambda item: item[0])
                    face_to_pose = {}
                    for _, f_idx, p_idx in pose_candidates:
                        if f_idx not in face_to_pose and p_idx not in matched_pose_indices:
                            face_to_pose[f_idx] = p_idx
                            matched_pose_indices.add(p_idx)

                    for f_idx, (face, bbox_scaled, _, _) in enumerate(scaled_faces):
                        p_idx = face_to_pose.get(f_idx, -1)
                        best_p = active_poses[p_idx] if p_idx >= 0 else None
                        det_obj = self._build_face_detection(
                            frame, w, h, bbox_scaled, face, proc_frame, best_p
                        )
                        if det_obj is not None:
                            detections.append(det_obj)
                        elif p_idx >= 0:
                            matched_pose_indices.discard(p_idx)

                    # ── Sequential Per-Person Face Crop Detection ─────────────
                    # When multiple people are in view (or a pose's face was missed/occluded
                    # in full-frame SCRFD), inspect each unmatched person one after another.
                    if len(active_poses) > len(matched_pose_indices):
                        for p_idx, p in enumerate(active_poses):
                            if p_idx in matched_pose_indices:
                                continue
                            crop_face, crop_proc, crop_full_bbox = self.model.detect_face_in_pose_crop(frame, p)
                            if crop_face is None or crop_full_bbox is None:
                                continue
                            # Adjacent faces can have centers less than 24 pixels apart.
                            # Discard only crops that substantially overlap an existing face.
                            if any(_face_iou(crop_full_bbox, d["bbox"]) >= 0.55 for d in detections):
                                continue

                            det_obj = self._build_face_detection(
                                frame, w, h, crop_full_bbox, crop_face, crop_proc, p
                            )
                            if det_obj is not None:
                                matched_pose_indices.add(p_idx)
                                detections.append(det_obj)

                    # Associate body-only detections once, in the tracking thread.
                    # Proximity alone cannot establish identity in a group.
                    # ── Register remaining unmatched YOLO11 poses as person tracks ──
                    # Ensures people entering with their back turned or looking at phones
                    # are immediately detected, motion-tracked, and located across the workplace!
                    if len(active_poses) > len(matched_pose_indices):
                        for p_idx, p in enumerate(active_poses):
                            if p_idx in matched_pose_indices:
                                continue
                            pb = p["body_bbox"]
                            hp = p["head_point"]
                            fp = p["feet_point"]
                            est_w = pb[2] - pb[0]
                            syn_fx1 = int(hp[0] - est_w * 0.25)
                            syn_fy1 = int(pb[1])
                            syn_fx2 = int(hp[0] + est_w * 0.25)
                            syn_fy2 = int(pb[1] + (pb[3] - pb[1]) * 0.30)
                            
                            detections.append({
                                "bbox": np.array([syn_fx1, syn_fy1, syn_fx2, syn_fy2], dtype=np.float32),
                                "centroid": (int(hp[0]), int(hp[1])),
                                "head_point": hp,
                                "chest_point": p.get("chest_point"),
                                "feet_point": fp,
                                "pose_body": True,
                                "knees_y": p.get("knees_y"),
                                "ankles_y": p.get("ankles_y"),
                                "body_bbox": pb,
                                "emp_id": None,
                                "confidence": 0.0,
                                "best_match": None,
                                "best_score": 0.0,
                                "liveness": True,
                                "roi_ignored": False,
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

                    self.inferred_frames += 1

                    # Push to queue (non-blocking: drop if tracker hasn't consumed yet)
                    try:
                        self._detection_queue.put_nowait((detections, frame, frame_time))
                    except queue.Full:
                        try:
                            self._detection_queue.get_nowait()
                            self.dropped_batches += 1
                        except queue.Empty:
                            pass
                        self._detection_queue.put_nowait((detections, frame, frame_time))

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
                    detections, frame, frame_time = self._detection_queue.get(timeout=0.4)
                except queue.Empty:
                    # Periodically expire stale tracks even during idle periods (prevents dead track lingering)
                    self.expire_stale_tracks(time.time(), self.latest_sample[1])
                    continue

                correlation_mode = self.check_correlation_mode()

                if not correlation_mode:
                    self.detect_door_state(frame)

                self.update_tracker(detections, frame, frame_time)
                self.tracked_frames += 1
                self.last_tracking_result = (time.time(), frame_time)

                if correlation_mode:
                    self.detect_motion_and_track(frame, time.time())

            except Exception as e:
                logger.error(f"[{self.name}] Error in tracking loop: {e}")
                traceback.print_exc()

        logger.info(f"[{self.name}] Stopping stream capture")
        self.running = False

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
        frame_to_use = frame if frame is not None else self.latest_sample[1]
        for tid in list(self.tracks.keys()):
            if tid not in self.tracks:
                continue
            disappeared_duration = now - self.tracks[tid]["last_seen_time"]
            frames_active = self.tracks[tid].get("frames_active", 0)
            has_emp = bool(self.tracks[tid].get("best_emp_id"))

            # Rapidly drop stationary or fleeting unidentified objects (parked bikes/scooters)
            if self.tracks[tid].get("is_stationary", False) and not has_emp:
                max_disappear = 1.0
            elif not has_emp and frames_active < 2:
                max_disappear = 1.2
            else:
                max_disappear = self.max_disappeared_seconds if has_emp else self.max_disappeared_unknown

            if not self.tracks[tid].get("crossed", False) and disappeared_duration >= max_disappear:
                self.check_fallback_trajectory(tid, frame_to_use, is_expiring=True)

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

    def _build_face_detection(self, frame, w, h, bbox_scaled, face_obj, enhanced_frame, matched_pose):
        """Construct a detection payload combining face geometry, liveness, ROI check, and body/leg pose."""
        x1_s, y1_s, x2_s, y2_s = map(int, bbox_scaled)
        cx_s = int((x1_s + x2_s) / 2)
        cy_s = int((y1_s + y2_s) / 2)

        if self.ignore_roi:
            for box in self.ignore_roi:
                rx1, ry1, rx2, ry2 = box[0] * w, box[1] * h, box[2] * w, box[3] * h
                if rx1 <= cx_s <= rx2 and ry1 <= cy_s <= ry2:
                    return None

        det_score = float(getattr(face_obj, "det_score", 1.0)) if face_obj is not None else 0.0
        fw_s = max(1, x2_s - x1_s)
        fh_s = max(1, y2_s - y1_s)
        f_ratio = fw_s / float(fh_s)

        if matched_pose is not None:
            # Guard against mirror/headlight false positives on borderline YOLO poses
            min_face_det = 0.50 if matched_pose.get("score", 0.0) < 0.55 else 0.42
            if face_obj is not None and (det_score < min_face_det or f_ratio < 0.55 or f_ratio > 1.35):
                return None
            head_point = matched_pose["head_point"]
            chest_point = matched_pose.get("chest_point")
            feet_point = matched_pose["feet_point"]
            knees_y = matched_pose["knees_y"]
            ankles_y = matched_pose["ankles_y"]
            body_bbox = matched_pose["body_bbox"]
        else:
            # Reject weak/non-face reflections (e.g. windshields) when no YOLO person body supports the detection
            if det_score < 0.50 or f_ratio < 0.55 or f_ratio > 1.35:
                return None
            # Anthropometric estimation from this person's own head prevents stealing another person's legs
            face_h = max(y2_s - y1_s, 25)
            est_h = min(h - y1_s, int(face_h * 6.8))
            feet_point = (cx_s, min(h, y1_s + est_h))
            head_point = (cx_s, cy_s)
            chest_point = (cx_s, min(h, int(y1_s + est_h * 0.30)))
            knees_y = y1_s + est_h * 0.60
            ankles_y = float(feet_point[1])
            body_bbox = [x1_s - face_h, y1_s, x2_s + face_h, feet_point[1]]

        liveness = False
        sharpness = 0.0
        is_topdown = any(n in self.name.lower() for n in ['gate 1', 'gate 3'])
        liveness_thresh = 80.0 if is_topdown else 150.0
        if x2_s > x1_s and y2_s > y1_s:
            face_crop = frame[max(0, y1_s):min(h, y2_s), max(0, x1_s):min(w, x2_s)]
            if face_crop.size > 0:
                gray_crop = cv2.cvtColor(face_crop, cv2.COLOR_BGR2GRAY)
                sharpness = float(cv2.Laplacian(gray_crop, cv2.CV_64F).var())
                liveness = sharpness > liveness_thresh

        return {
            "bbox": bbox_scaled,
            "centroid": (cx_s, cy_s),
            "head_point": head_point,
            "chest_point": chest_point,
            "feet_point": feet_point,
            "pose_body": matched_pose is not None,
            "knees_y": knees_y,
            "ankles_y": ankles_y,
            "body_bbox": body_bbox,
            "emp_id": None,
            "confidence": 0.0,
            "best_match": None,
            "best_score": 0.0,
            "liveness": liveness,
            "sharpness": sharpness,
            "roi_ignored": False,
            "face_obj": face_obj,
            "enhanced_frame": enhanced_frame,
        }

    def _canonical_emp_id(self, face_id):
        """Resolve an embedding key (e.g. 'ramees' or 'ramees_a') to its canonical DB employee id."""
        if not face_id or face_id == "unknown":
            return face_id
        try:
            employees, _ = _fetch_runtime_state(node_server=getattr(self, "node_server", "http://localhost:3000"))
            with self._canonical_emp_lock:
                emp_sig = len(employees)
                if self._canonical_emp_mtime != emp_sig:
                    self._canonical_employees = employees
                    self._canonical_emp_cache = {}
                    self._canonical_emp_mtime = emp_sig
                if face_id in self._canonical_emp_cache:
                    return self._canonical_emp_cache[face_id]
                emp = _resolve_employee_from_db(face_id, self._canonical_employees)
                resolved = emp.get("id") if (emp and emp.get("id")) else face_id
                self._canonical_emp_cache[face_id] = resolved
                return resolved
        except Exception:
            return self._canonical_emp_cache.get(face_id, face_id)

    def _recognize_detection(self, det):
        """Run ArcFace embedding extraction and cosine matching for a detection (cached per-frame)."""
        if det.get("_recognized_done"):
            return det.get("best_match"), det.get("best_score", 0.0)
        det["_recognized_done"] = True
        face_obj = det.get("face_obj")
        bbox = det["bbox"]
        w_box = bbox[2] - bbox[0]
        h_box = bbox[3] - bbox[1]
        if face_obj is None or w_box < 22 or h_box < 22:
            return None, 0.0

        face_obj = self.model.extract_embedding_for_face(det["enhanced_frame"], face_obj)
        if face_obj.embedding is None:
            return None, 0.0

        norm = np.linalg.norm(face_obj.embedding)
        if not np.isfinite(norm) or norm <= 0:
            return None, 0.0
        embedding = face_obj.embedding / norm
        if self.name.lower() == "gate 2 entry":
            det["tracking_embedding"] = embedding
        if not self.model.embeddings_db:
            return None, 0.0
        db_len = len(self.model.embeddings_db)
        if getattr(self, "_emb_matrix_len", -1) != db_len:
            self._emb_ids = list(self.model.embeddings_db.keys())
            self._emb_mat = np.array(list(self.model.embeddings_db.values()), dtype=np.float32)
            self._emb_matrix_len = db_len

        scores = self._emb_mat @ embedding
        best_idx = int(np.argmax(scores))
        best_score = float(scores[best_idx])
        best_match = self._emb_ids[best_idx]

        # Guard against ambiguous borderline matches where two different employees score nearly identically
        if best_score >= self.threshold and best_score < 0.54 and len(scores) > 1:
            best_canon = self._canonical_emp_id(best_match)
            second_best = -1.0
            for idx_s, sc in enumerate(scores):
                sc_f = float(sc)
                if sc_f > second_best and self._canonical_emp_id(self._emb_ids[idx_s]) != best_canon:
                    second_best = sc_f
            if second_best > 0.0 and (best_score - second_best) < 0.035:
                logger.debug(
                    f"[{self.name}] Ambiguous borderline match suppressed: {best_match}={best_score:.3f} vs next={second_best:.3f}"
                )
                det["best_match"] = None
                det["best_score"] = 0.0
                det["emp_id"] = None
                det["confidence"] = 0.0
                return None, 0.0

        best_match = _strip_prototype_suffix(best_match)
        det["best_match"] = best_match
        det["best_score"] = best_score
        if best_score >= self.threshold:
            det["emp_id"] = best_match
            det["confidence"] = best_score
        else:
            det["emp_id"] = None
            det["confidence"] = 0.0
        return best_match, best_score

    def _resolve_track_identity(self, track):
        """Resolve canonical majority identity; require >=2 votes when peak score < 0.52."""
        face_matches = track.get("face_matches") or {}
        emp_confidences = track.get("emp_confidences") or {}
        if not face_matches:
            return None, 0.0, 0

        canon_votes = {}
        canon_best_alias = {}
        for emp, votes in face_matches.items():
            canon = self._canonical_emp_id(emp)
            conf = emp_confidences.get(emp, 0.0)
            canon_votes[canon] = canon_votes.get(canon, 0) + votes
            prev = canon_best_alias.get(canon)
            if prev is None or (conf, votes) > (prev[1], prev[2]):
                canon_best_alias[canon] = (emp, conf, votes)

        best_emp = None
        max_votes = -1
        best_conf = 0.0
        for canon, total_votes in canon_votes.items():
            alias_emp, alias_conf, _ = canon_best_alias[canon]
            if total_votes > max_votes or (total_votes == max_votes and alias_conf > best_conf):
                max_votes = total_votes
                best_emp = alias_emp
                best_conf = alias_conf

        if best_emp and (best_conf >= 0.52 or max_votes >= 2):
            return best_emp, best_conf, max_votes
        return None, 0.0, max_votes

    def _deduplicate_active_track_identities(self, now):
        """Ensure two simultaneously visible tracks on the same camera never claim the same employee."""
        by_canon = {}
        for tid, t in self.tracks.items():
            emp = t.get("best_emp_id")
            if not emp:
                continue
            if now - t.get("last_seen_time", 0.0) > 1.0:
                continue
            canon = self._canonical_emp_id(emp)
            votes = sum(
                v for k, v in (t.get("face_matches") or {}).items()
                if self._canonical_emp_id(k) == canon
            )
            conf = t.get("best_confidence", 0.0)
            by_canon.setdefault(canon, []).append((votes, conf, tid))

        for canon, entries in by_canon.items():
            if len(entries) <= 1:
                continue
            entries.sort(reverse=True)
            _, _, winner_tid = entries[0]
            for _, _, loser_tid in entries[1:]:
                lt = self.tracks.get(loser_tid)
                if not lt or lt.get("confirmed"):
                    continue
                logger.info(
                    f"[{self.name}] [Unique-ID Guard] Clearing duplicate '{canon}' from track {loser_tid} (kept on stronger track {winner_tid})."
                )
                lt["best_emp_id"] = None
                lt["best_confidence"] = 0.0
                lt["emp_id"] = None
                lt["confidence"] = 0.0
                lt["face_matches"] = {
                    k: v for k, v in (lt.get("face_matches") or {}).items()
                    if self._canonical_emp_id(k) != canon
                }
                lt["emp_confidences"] = {
                    k: v for k, v in (lt.get("emp_confidences") or {}).items()
                    if self._canonical_emp_id(k) != canon
                }

    def _same_recent_face(self, track, det, now):
        """Bridge a brief occlusion using face-to-face continuity, even without an enrolled match."""
        previous = track.get("tracking_embedding")
        current = det.get("tracking_embedding")
        if previous is None or current is None or now - track.get("tracking_embedding_time", 0) > 1.2:
            return False
        old_emp = track.get("best_emp_id")
        new_emp = det.get("best_match") if det.get("best_score", 0.0) >= self.threshold else None
        if old_emp and new_emp and self._canonical_emp_id(old_emp) != self._canonical_emp_id(new_emp):
            return False
        return float(np.dot(previous, current)) >= .65

    def update_tracker(self, detections, frame, frame_time=None):
        now = frame_time if frame_time is not None else time.time()
        
        # 1. Clean up stale tracks BEFORE Hungarian matching so ghost tracks are never resurrected
        self.expire_stale_tracks(now, frame)

        # Sequential per-person pre-recognition when multiple people/tracks are active
        # so every face is identified one after the other and Hungarian never swaps identities.
        prefer_head_position = self.name.lower() == "gate 2 entry"
        recheck_identity = any(
            (track.get("best_emp_id") or (prefer_head_position and track.get("tracking_embedding") is not None))
            and now - track["last_seen_time"] > 0.4
            for track in self.tracks.values()
        )
        if len(detections) >= 2 or (detections and (len(self.tracks) >= 2 or recheck_identity)):
            for det in detections:
                if det.get("face_obj") is not None:
                    self._recognize_detection(det)

        # If no active tracks, register all detections as new tracks
        if len(self.tracks) == 0:
            for det in detections:
                self.register_track(det, now, frame)
            self._deduplicate_active_track_identities(now)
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
                det_emp = det.get("best_match")
                det_score = det.get("best_score", 0.0)
                det_canon = self._canonical_emp_id(det_emp) if (det_emp and det_score >= self.threshold) else None
                for t_idx, tc in enumerate(track_centroids):
                    tid = track_ids[t_idx]
                    dt = now - self.tracks[tid]["last_seen_time"]
                    track_emp = self.tracks[tid].get("best_emp_id")
                    track_canon = self._canonical_emp_id(track_emp) if track_emp else None
                    max_gap = 4.5 if track_emp else 1.2
                    # Forbid attaching to stale tracks (especially anonymous tracks that may belong to someone else)
                    if dt > max_gap:
                        cost_matrix[d_idx, t_idx] = 1e6
                    elif (prefer_head_position or self.tracks[tid].get("confirmed")) and track_canon and dt > 0.4 and det_canon != track_canon and not (
                            prefer_head_position and dt <= 1.0 and CCTVStreamProcessor._same_recent_face(self, self.tracks[tid], det, now)):
                        # Gate 2 overlaps can transfer a waiting person's identity even before a punch.
                        cost_matrix[d_idx, t_idx] = 1e6
                    elif track_canon and det_canon and track_canon != det_canon:
                        # Strictly prevent Person B's face from attaching to Person A's track
                        cost_matrix[d_idx, t_idx] = 1e6
                    elif (prefer_head_position and dt > .4 and not track_canon
                          and self.tracks[tid].get("crossed")
                          and not CCTVStreamProcessor._same_recent_face(self, self.tracks[tid], det, now)):
                        # Keep verified anonymous crossings intact until they can be logged.
                        cost_matrix[d_idx, t_idx] = 1e6
                    elif (prefer_head_position and dt > .4 and not track_canon
                          and self.tracks[tid].get("tracking_embedding") is not None
                          and det.get("tracking_embedding") is not None
                          and now - self.tracks[tid].get("tracking_embedding_time", 0) <= 1.2
                          and not CCTVStreamProcessor._same_recent_face(self, self.tracks[tid], det, now)):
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
                            if prefer_head_position:
                                # Overlapping bodies must not zero out the cost of a different head.
                                dist *= 1.0 - iou * 0.25
                            else:
                                dist = max(0.0, dist - (iou * 180.0))
                        if track_canon and det_canon and track_canon == det_canon:
                            dist = max(0.0, dist - 90.0)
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
                track_emp = self.tracks[tid].get("best_emp_id")
                max_gap = 4.5 if track_emp else 1.2
                if dt > max_gap:
                    continue  # Track is stale; do not match!
                if track_emp:
                    track_threshold = MATCH_THRESHOLD + 120.0 * min(dt, 3.5)
                else:
                    track_threshold = MATCH_THRESHOLD + 70.0 * min(dt, 1.2)
                # If detection matches the track's recognized employee (including alias folders), allow larger tolerance
                det_emp = detections[d_idx].get("best_match")
                if track_emp and det_emp and self._canonical_emp_id(track_emp) == self._canonical_emp_id(det_emp):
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

        self._deduplicate_active_track_identities(now)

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
        
        if face_obj is not None and w_box >= 22 and h_box >= 22:
            best_match, best_score = self._recognize_detection(det)
            if best_match:
                logger.info(f"[{self.name}] [Register Track] Track {tid} recognition outcome: best_match={best_match}, score={best_score:.3f} (thresh={self.threshold})")
            else:
                logger.warning(f"[{self.name}] [Register Track] Track {tid} embedding extraction failed or DB is empty.")

        face_matches = {}
        emp_confidences = {}
        if best_match and best_score >= self.threshold:
            face_matches[best_match] = 1
            emp_confidences[best_match] = best_score
            det["best_match"] = best_match
            det["best_score"] = best_score
        else:
            det["best_match"] = None
            det["best_score"] = 0.0

        resolved_emp, resolved_conf, _ = self._resolve_track_identity(
            {"face_matches": face_matches, "emp_confidences": emp_confidences}
        )
        det["emp_id"] = resolved_emp
        det["confidence"] = resolved_conf

        curr_head = det.get("head_point", det["centroid"])
        curr_leg = det.get("feet_point", (det["centroid"][0], det["centroid"][1] + 120))
        curr_chest = det.get("chest_point") or _resolve_track_chest(
            curr_leg, body_bbox=det.get("body_bbox"), track={"centroids": [det["centroid"]]}
        )
        curr_chest = (int(curr_chest[0]), int(curr_chest[1]))

        self.tracks[tid] = {
            "centroids": [det["centroid"]],
            "head_centroids": [curr_head],
            "chest_centroids": [curr_chest],
            "leg_centroids": [curr_leg],
            "current_head": curr_head,
            "current_chest": curr_chest,
            "current_pose_body": det.get("pose_body", False),
            "tracking_embedding": det.get("tracking_embedding"),
            "tracking_embedding_time": now,
            "approach_poses": [(now, curr_leg, curr_chest[1])] if det.get("pose_body") else [],
            "current_leg": curr_leg,
            "chest_x_start": curr_chest[0],
            "chest_y_start": curr_chest[1],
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
            "best_bbox": det["bbox"],
            "review_face": (frame.copy(), det["bbox"], area, det.get("body_bbox"), now) if face_obj is not None and det["liveness"] and frame is not None else None,
            "review_face_sharpness": det.get("sharpness", 0.0),
            "attempted_face_sharpness": det.get("sharpness", 0.0) if w_box >= 22 and h_box >= 22 else 0.0,
            "best_body_bbox": det.get("body_bbox"),
            "best_recognized_frame": frame.copy() if (best_match and best_score >= self.threshold and frame is not None) else None,
            "best_recognized_bbox": det["bbox"] if (best_match and best_score >= self.threshold) else None,
            "best_recognized_body_bbox": det.get("body_bbox") if (best_match and best_score >= self.threshold) else None,
            "best_confidence_max": best_score if (best_match and best_score >= self.threshold) else 0.0,
            "best_recognized_time": now if (best_match and best_score >= self.threshold) else None,
            "best_frame_time": now,
            "best_emp_id": resolved_emp,
            "best_confidence": resolved_conf,
            "confirmed": False,
            "face_matches": face_matches,
            "emp_confidences": emp_confidences,
            "rec_misses_since_hit": 0,
            
            # Persistent extremes
            "track_min_y": track_min_y,
            "track_max_y": track_max_y,
            "track_min_x": track_min_x,
            "track_max_x": track_max_x,
            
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
        is_gate2_entry = self.name.lower() == 'gate 2 entry'
        is_gate3_entry = self.name.lower() == 'gate 3 entry'
        is_gate3_exit = self.name.lower() == 'gate 3 exit'
        if is_gate1_entry or is_gate1_exit or is_gate2_entry or is_gate3_entry or is_gate3_exit:
            return False

        is_entry_cam = 'entrance' in self.name.lower() or 'entry' in self.name.lower() or self.event_type == 'entry'
        if is_entry_cam:
            return int(h * 0.45)
        else:
            return int(h * 0.35)

    def _get_camera_role(self):
        """Return the strict single function ('entry' or 'exit') of this camera."""
        name_lower = (self.name or "").lower()
        if "exit" in name_lower:
            return "exit"
        if "entry" in name_lower or "entrance" in name_lower:
            return "entry"
        if self.event_type in ("entry", "exit"):
            return self.event_type
        return None

    def _is_direction_allowed(self, direction):
        """Ensure an entry camera only marks entry and an exit camera only marks exit."""
        role = self._get_camera_role()
        return role is None or direction == role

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

    def _evaluate_custom_punch_zone(self, w, h, track, curr_leg, now):
        """Stand-in-Box dwell logic for Entry & Exit: trigger once after dwelling inside configured polygon."""
        zone = getattr(self, "punch_zone", None)
        if not zone or not isinstance(zone, list) or len(zone) < 3:
            return None  # Not configured — fall back to legacy gate rules
        poly_px = np.array(
            [[int(float(pt[0]) * w), int(float(pt[1]) * h)] for pt in zone],
            dtype=np.float32
        )
        inside = cv2.pointPolygonTest(poly_px, (float(curr_leg[0]), float(curr_leg[1])), False) >= 0
        if inside:
            track["zone_leave_ts"] = None
            if track.get("zone_punched", False):
                return False, None
            if track.get("zone_enter_ts") is None:
                track["zone_enter_ts"] = now
            dwell = now - float(track["zone_enter_ts"])
            min_dwell = max(0.2, float(getattr(self, "dwell_seconds", 1.0) or 1.0))
            need_face = bool(getattr(self, "require_face_facing", True))
            if dwell >= min_dwell and (not need_face or track.get("has_real_face", False)):
                track["zone_punched"] = True
                return True, (int(curr_leg[0]), int(curr_leg[1]))
            return False, None
        else:
            track["zone_enter_ts"] = None
            if track.get("zone_punched", False):
                if track.get("zone_leave_ts") is None:
                    track["zone_leave_ts"] = now
                elif now - float(track["zone_leave_ts"]) >= 2.0:
                    track["zone_punched"] = False
                    track["zone_leave_ts"] = None
            return False, None

    def _evaluate_gate2_exit(self, w, h, track, curr_leg, is_fallback=False):
        """Evaluate directional exit crossing for Gate 2 Exit: must exit door and step through foot zone (0.2875..0.6125, 0.8741..0.9852)."""
        if not track.get("has_real_face", False):
            return False, None
        min_frames = 2 if is_fallback else 3
        if track.get("frames_active", 0) < min_frames:
            return False, None

        curr_leg_x, curr_leg_y = float(curr_leg[0]), float(curr_leg[1])
        leg_x_start = float(track.get("leg_x_start", curr_leg_x))
        leg_y_start = float(track.get("leg_y_start", curr_leg_y))
        zone_y_top = int(h * 0.8741)

        # Must start inside/at the doorway (not already outside in the yard) and end inside the foot-crossing zone
        started_at_door = (0.25 * w <= leg_x_start <= 0.60 * w) and (leg_y_start <= int(h * 0.80))
        in_foot_zone_x = (0.2800 * w <= curr_leg_x <= 0.6200 * w)
        last_bb = track["body_bboxes"][-1] if track.get("body_bboxes") else None
        bottom_clipped = is_fallback and last_bb is not None and float(last_bb[3]) >= h * 0.95
        crossed_foot_zone = (curr_leg_y >= zone_y_top) or bottom_clipped

        min_drop = max(55.0, h * 0.10)
        net_drop_ok = ((curr_leg_y - leg_y_start) >= min_drop) or (bottom_clipped and (h * 0.95 - leg_y_start) >= min_drop)
        # Reject if the person stepped back inside after peaking near the doorstep (e.g. glancing back)
        max_leg_y = float(track.get("track_max_leg_y", curr_leg_y))
        not_reversing = (curr_leg_y >= max_leg_y - h * 0.03)

        if started_at_door and in_foot_zone_x and crossed_foot_zone and net_drop_ok and not_reversing:
            return True, (int(curr_leg_x), zone_y_top)

        if leg_y_start >= int(h * 0.78) - 10 and curr_leg_y <= int(h * 0.78) - 20 and (leg_y_start - curr_leg_y >= 20):
            tag = "Fallback Path" if is_fallback else "Motion Track"
            logger.debug(
                f"[{self.name}] [{tag}] Ignoring inward entry motion on exit-only camera "
                f"(leg={leg_y_start:.0f}->{curr_leg_y:.0f}, zone_y={zone_y_top})"
            )
        return False, None

    def check_fallback_trajectory(self, tid, frame, is_expiring=False):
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

        # 1. Designated Imaginary Punch Boxes (Gate 1 Entry/Exit, Gate 2 Entry, Gate 3 Entry/Exit)
        if self.name.lower() in _CAMERA_PUNCH_BOXES:
            cam_cfg = _CAMERA_PUNCH_BOXES[self.name.lower()]
            use_fb = is_expiring if cam_cfg.get("chest_line_cross") else True
            last_body_bbox = track["body_bboxes"][-1] if track.get("body_bboxes") else None
            in_box, cfg = _evaluate_punch_box(
                self.name.lower(), w, h, curr_leg, body_bbox=last_body_bbox, track=track, is_fallback=use_fb
            )
            if in_box:
                crossed = True
                crossing_dir = cfg["event"]
                crossing_point = (int(curr_leg_x), int(leg_y_end))

        # 4. Gate 2 Exit (Red line at doorstep threshold: 0.78H, inside corridor 0.28W - 0.58W)
        elif is_gate2_exit:
            ok, cp = self._evaluate_gate2_exit(w, h, track, curr_leg, is_fallback=True)
            if ok:
                crossed = True
                crossing_dir = "exit"
                crossing_point = cp

        else:
            y_line = self.get_y_line(h) or int(h * 0.50)
            if (y_start <= y_line - 10 and y_end >= y_line + 10) or (leg_y_start <= y_line - 10 and leg_y_end >= y_line + 10):
                crossing_dir = "entry" if ('entry' in self.name.lower() or self.event_type == 'entry') else "exit"
                crossed = True
            elif (y_start >= y_line + 10 and y_end <= y_line - 10) or (leg_y_start >= y_line + 10 and leg_y_end <= y_line - 10):
                crossing_dir = "exit" if ('entry' in self.name.lower() or self.event_type == 'entry') else "entry"
                crossed = True

        if crossed:
            if self.invert_direction and crossing_dir in ["entry", "exit"]:
                crossing_dir = "exit" if crossing_dir == "entry" else "entry"
            if not self._is_direction_allowed(crossing_dir):
                logger.info(f"[{self.name}] [Role Guard] Ignoring '{crossing_dir}' fallback motion on '{self._get_camera_role()}'-only camera.")
                return
            track["crossed"] = True
            track["crossing_time"] = time.time()
            track["observed_crossing"] = False
            track["crossing_point"] = crossing_point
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
        curr_chest = det.get("chest_point") or _resolve_track_chest(
            curr_leg, body_bbox=det.get("body_bbox"), track={"centroids": [curr_centroid]}
        )
        curr_chest = (int(curr_chest[0]), int(curr_chest[1]))

        if "head_centroids" not in track:
            track["head_centroids"] = [curr_head]
        else:
            track["head_centroids"].append(curr_head)
            if len(track["head_centroids"]) > 25:
                track["head_centroids"].pop(0)

        if "chest_centroids" not in track:
            track["chest_centroids"] = [curr_chest]
            track.setdefault("chest_x_start", curr_chest[0])
            track.setdefault("chest_y_start", curr_chest[1])
        else:
            track["chest_centroids"].append(curr_chest)
            if len(track["chest_centroids"]) > 25:
                track["chest_centroids"].pop(0)

        if "leg_centroids" not in track:
            track["leg_centroids"] = [curr_leg]
        else:
            track["leg_centroids"].append(curr_leg)
            if len(track["leg_centroids"]) > 25:
                track["leg_centroids"].pop(0)

        track["current_head"] = curr_head
        track["current_chest"] = curr_chest
        track["current_pose_body"] = det.get("pose_body", False)
        if self.name.lower() == "gate 2 entry" and track["current_pose_body"]:
            poses = track["approach_poses"]
            if poses and now - poses[-1][0] > 0.4:
                # A brief occlusion can hide the exact crossing frame. Keep the
                # measured approach only when the returning face confirms the
                # same identity; the directional checks still require intermediate poses.
                previous_employee = track.get("best_emp_id")
                same_employee = (
                    now - poses[-1][0] <= 1.0
                    and det.get("face_obj") is not None
                    and previous_employee and det.get("best_match")
                    and det.get("best_score", 0.0) >= self.threshold
                    and self._canonical_emp_id(previous_employee) == self._canonical_emp_id(det["best_match"])
                )
                same_face = now - poses[-1][0] <= 1.0 and CCTVStreamProcessor._same_recent_face(self, track, det, now)
                if not same_employee and not same_face:
                    poses.clear()
            poses.append((now, curr_leg, curr_chest[1]))
            poses[:] = [sample for sample in poses if now - sample[0] <= 2.5]
            del poses[:-25]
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
            track.pop("last_identity_hit", None)
            logger.info(f"[{self.name}] Track {tid} re-acquired after {dt:.2f}s gap. Resetting recognition attempts.")
            track["rec_attempts"] = 0
            # Never inherit an earlier anonymous crossing across a >=0.8s disappearance gap
            if dt > 0.8 and track.get("best_emp_id") is None and not (
                dt <= 1.0 and CCTVStreamProcessor._same_recent_face(self, track, det, now)
            ):
                track["crossed"] = False
                track["crossing_time"] = 0.0
                track["crossing_direction"] = ""
                track["in_box_frames"] = 0
                track["in_entry_box"] = False
                track["in_exit_box"] = False
                track["leg_x_start"] = curr_leg[0]
                track["leg_y_start"] = curr_leg[1]
                track["chest_x_start"] = curr_chest[0]
                track["chest_y_start"] = curr_chest[1]
                track["x_start_original"] = curr_centroid[0]
                track["y_start_original"] = curr_centroid[1]
                track["leg_centroids"] = [curr_leg]
                track["track_min_leg_y"] = curr_leg[1]
                track["track_max_leg_y"] = curr_leg[1]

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
                    
        face_obj = det.get("face_obj")
        if is_better and (face_obj is not None or track.get("review_face") is None):
            track["best_area"] = area
            track["best_frame"] = frame  # keep reference; copy only at confirm time
            track["best_bbox"] = det["bbox"]
            track["best_body_bbox"] = det.get("body_bbox")

        # Run selective recognition on the active track
        best_match = None
        best_score = 0.0
        review_face = track.get("review_face")
        gate2 = self.name.lower() in ("gate 2 entry", "gate 2 exit")
        sharpness = det.get("sharpness", 0.0)
        better_review = review_face is None or area > review_face[2]
        if gate2 and review_face is not None:
            better_review = sharpness * area ** 0.5 > track.get("review_face_sharpness", 0.0) * review_face[2] ** 0.5
            # Prefer a crop that can pass the unknown visitor size filter.
            previous_box = review_face[1]
            previous_large = min(previous_box[2] - previous_box[0], previous_box[3] - previous_box[1]) >= 50
            current_large = min(x2 - x1, y2 - y1) >= 50
            if current_large != previous_large:
                better_review = current_large
        if (face_obj is not None and det["liveness"] and frame is not None
                and better_review):
            track["review_face"] = (frame.copy(), det["bbox"], area, det.get("body_bbox"), now)
            track["review_face_sharpness"] = sharpness
        
        if face_obj is not None:
            track["rec_attempts"] = track.get("rec_attempts", 0)
            track["total_rec_attempts"] = track.get("total_rec_attempts", 0)
            votes_count = sum(track.get("face_matches", {}).values())
            
            w_box = x2 - x1
            h_box = y2 - y1
            
            # Keep running recognition as target approaches to capture a clearer, closer face view.
            # Avoid burning all attempts on tiny distant faces (<28px) or stagnant tracks.
            curr_best_conf = track.get("best_confidence", 0.0)
            best_area = track.get("best_face_area", 0)
            best_attempted_area = track.get("best_attempted_area", 0)
            curr_area = w_box * h_box
            is_unidentified = track.get("best_emp_id") is None
            is_small_face = (w_box < 28 or h_box < 28)
            is_closer_unidentified = is_unidentified and (curr_area >= best_attempted_area * 1.35) and not is_small_face
            is_clearer_view = (curr_area >= best_area * 1.15) or (curr_best_conf < 0.50)

            within_cap = (track["total_rec_attempts"] < 45) and (
                (track["rec_attempts"] < 20) or (is_closer_unidentified and track["rec_attempts"] < 35)
            )
            small_face_ok = (not is_small_face) or (track["rec_attempts"] < 6) or (track["frames_active"] % 3 == 0)
            stagnant_throttle = (not is_unidentified) or (track["rec_attempts"] < 10) or is_closer_unidentified or (track["frames_active"] % 4 == 0)
            should_recognize = (within_cap and small_face_ok and stagnant_throttle and w_box >= 22 and h_box >= 22 and (is_unidentified or is_clearer_view))
            best_sharpness = track.get("attempted_face_sharpness", 0.0)
            # Reserve a few attempts for a sharper view after the regular attempts run out.
            retry_clear_face = (
                gate2 and is_unidentified and not is_small_face and det["liveness"]
                and sharpness > best_sharpness * 1.15 and track.get("clear_face_retries", 0) < 4
            )
            if retry_clear_face and not should_recognize:
                track["clear_face_retries"] = track.get("clear_face_retries", 0) + 1
            
            if should_recognize or retry_clear_face:
                track["rec_attempts"] += 1
                track["total_rec_attempts"] += 1
                track["best_attempted_area"] = max(best_attempted_area, curr_area)
                track["attempted_face_sharpness"] = max(best_sharpness, sharpness)
                logger.info(f"[{self.name}] [Update Track] Track {tid} (frame {track['frames_active']}): Running recognition. bbox size: {w_box}x{h_box}")
                best_match, best_score = self._recognize_detection(det)
                if best_match:
                    logger.info(f"[{self.name}] [Update Track] Track {tid} recognition outcome: best_match={best_match}, score={best_score:.3f} (thresh={self.threshold})")
                # Decay weak unconfirmed locks if subsequent clear-face frames fail to re-confirm
                cur_emp = track.get("best_emp_id")
                if cur_emp and not track.get("confirmed") and track.get("best_confidence", 0.0) < 0.54 and w_box >= 26 and h_box >= 26:
                    matched_same = bool(
                        best_match
                        and best_score >= self.threshold
                        and self._canonical_emp_id(best_match) == self._canonical_emp_id(cur_emp)
                    )
                    if matched_same:
                        track["rec_misses_since_hit"] = 0
                    else:
                        track["rec_misses_since_hit"] = track.get("rec_misses_since_hit", 0) + 1
                        # Six frames at 15 FPS can erase a consensus just before the line.
                        # Only bridge a short continuous run with the same leading candidate.
                        if not best_match or self._canonical_emp_id(best_match) != self._canonical_emp_id(cur_emp):
                            track.pop("last_identity_hit", None)
                        recent_consensus = (
                            gate2 and track["face_matches"].get(cur_emp, 0) >= 3
                            and now - track.get("last_identity_hit", float("-inf")) <= 0.75
                        )
                        if track["rec_misses_since_hit"] >= 6 and not recent_consensus:
                            logger.info(
                                f"[{self.name}] [Decay] Clearing unconfirmed weak identity '{cur_emp}' on track {tid} after 6 non-matching clear frames."
                            )
                            track["best_emp_id"] = None
                            track["best_confidence"] = 0.0
                            track["emp_id"] = None
                            track["confidence"] = 0.0
                            track["face_matches"] = {}
                            track["emp_confidences"] = {}
                            track["rec_misses_since_hit"] = 0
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
            # Handles recognized employee -> another recognized employee switch (ignoring alias embeddings)
            if current_best and self._canonical_emp_id(best_match_resolved) != self._canonical_emp_id(current_best):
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
            track["last_identity_hit"] = now
            track["emp_confidences"][best_match_resolved] = max(track["emp_confidences"].get(best_match_resolved, 0.0), best_score_resolved)
            track["rec_misses_since_hit"] = 0

            best_emp, best_conf, _ = self._resolve_track_identity(track)
            if best_emp:
                track["best_emp_id"] = best_emp
                track["best_confidence"] = best_conf
            if frame is not None:
                curr_max = track.get("best_confidence_max", 0.0)
                curr_face_area = (det["bbox"][2] - det["bbox"][0]) * (det["bbox"][3] - det["bbox"][1])
                prev_best_area = track.get("best_face_area", 0)
                # Prioritize a clearer/closer face view if area is substantially larger, or higher confidence score
                is_substantially_better = (best_score_resolved >= self.threshold and curr_face_area >= prev_best_area * 1.25)
                if track.get("best_recognized_frame") is None or best_score_resolved > curr_max or is_substantially_better:
                    track["best_recognized_frame"] = frame.copy()
                    track["best_recognized_bbox"] = det["bbox"]
                    track["best_recognized_body_bbox"] = det.get("body_bbox")
                    track["best_frame"] = track["best_recognized_frame"]
                    track["best_bbox"] = det["bbox"]
                    track["best_body_bbox"] = det.get("body_bbox")
                    track["best_confidence_max"] = max(best_score_resolved, curr_max)
                    track["best_face_area"] = max(curr_face_area, prev_best_area)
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

        if det.get("tracking_embedding") is not None:
            track["tracking_embedding"] = det["tracking_embedding"]
            track["tracking_embedding_time"] = now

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

            # ── 0. CUSTOM STAND-IN-BOX ZONE (Entry & Exit) — takes priority when configured ──
            _pz = getattr(self, "punch_zone", None)
            custom_res = self._evaluate_custom_punch_zone(w, h, track, curr_leg, now) if (isinstance(_pz, list) and len(_pz) >= 3) else None
            if isinstance(custom_res, tuple) and len(custom_res) == 2:
                in_box_ok, box_pt = custom_res
                if in_box_ok:
                    crossed = True
                    crossing_point = box_pt
                    crossing_dir = self.event_type if self.event_type in ("entry", "exit") else ("exit" if is_exit_cam else "entry")
                    logger.info(
                        f"[{self.name}] [Stand-in-Box] Dwell completed ({float(getattr(self, 'dwell_seconds', 1.0)):.2f}s) "
                        f"at {crossing_point}. Triggering {crossing_dir} punch."
                    )

            # ── 1, 2, 3, 5 & 6. DESIGNATED IMAGINARY PUNCH BOXES (Gate 1 Entry/Exit, Gate 2 Entry, Gate 3 Entry/Exit) ──
            elif self.name.lower() in _CAMERA_PUNCH_BOXES:
                in_box, cfg = _evaluate_punch_box(
                    self.name.lower(), w, h, curr_leg, body_bbox=det.get("body_bbox"), track=track
                )
                if in_box:
                    track[cfg["track_flag"]] = True
                    track["in_box_frames"] = track.get("in_box_frames", 0) + 1
                    crossed = True
                    crossing_dir = cfg["event"]
                    if cfg.get("chest_line_cross") and track.get("current_chest") is not None:
                        crossing_point = (int(track["current_chest"][0]), int(track["current_chest"][1]))
                        logger.info(
                            f"[{self.name}] [{cfg['event'].title()} Line] Chest crossed exit line in green direction "
                            f"at {crossing_point} (frame={track['in_box_frames']}). Triggering {cfg['event']} punch."
                        )
                    elif cfg.get("feet_line_cross"):
                        crossing_point = (int(curr_leg_x), int(curr_leg_y))
                        logger.info(
                            f"[{self.name}] [{cfg['event'].title()} Line] Directional crossing verified "
                            f"at {crossing_point} (frame={track['in_box_frames']}). Triggering {cfg['event']} punch."
                        )
                    else:
                        crossing_point = (int(curr_leg_x), int(curr_leg_y))
                        logger.info(
                            f"[{self.name}] [{cfg['event'].title()} Box] Person inside designated punch box "
                            f"at {crossing_point} (frame={track['in_box_frames']}). Triggering {cfg['event']} punch."
                        )

            # ── 4. GATE 2 EXIT (Exterior Eye-Level Camera looking into Workshop Door) ──
            elif is_gate2_exit:
                ok, cp = self._evaluate_gate2_exit(w, h, track, curr_leg, is_fallback=False)
                if ok:
                    crossed = True
                    crossing_dir = "exit"
                    crossing_point = cp
                    logger.info(f"[{self.name}] [Motion Track] Exit confirmed by LEG across doorstep line (leg={leg_y_start:.0f}->{curr_leg_y:.0f}, line={int(h * 0.78)})")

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
                if self.invert_direction and crossing_dir in ["entry", "exit"]:
                    crossing_dir = "exit" if crossing_dir == "entry" else "entry"
                if not self._is_direction_allowed(crossing_dir):
                    logger.info(f"[{self.name}] [Role Guard] Ignoring '{crossing_dir}' crossing on '{self._get_camera_role()}'-only camera (track {tid}).")
                    crossed = False
                    crossing_dir = ""
                else:
                    track["crossed"] = True
                    track["crossing_time"] = now
                    track["crossing_point"] = crossing_point
                    track["observed_crossing"] = True
                    track["crossing_pose_verified"] = bool(det.get("pose_body"))
                    track["crossing_direction"] = crossing_dir
                    logger.info(f"[{self.name}] [Path Track] Verified crossing at {crossing_point} for track {tid} with direction: {crossing_dir}")
                    # Update best frame/bbox if no recognized or real-face frame was captured yet
                    if frame is not None and track.get("best_recognized_frame") is None and (det.get("face_obj") is not None or track.get("review_face") is None):
                        track["best_area"] = area
                        track["best_frame"] = frame
                        track["best_bbox"] = det["bbox"]
                        track["best_body_bbox"] = det.get("body_bbox")
                        track["best_frame_time"] = now

        # Run fallback trajectory analysis if standard checks did not trigger
        if not track.get("crossed", False) and self.name.lower() not in _CAMERA_PUNCH_BOXES and not is_gate2_exit:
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
        safe_unknown_crop = True
        review_face = track.get("review_face")
        if not emp_id or confidence < self.threshold:
            cam_cfg = _CAMERA_PUNCH_BOXES.get(self.name.lower(), {})
            if cam_cfg.get("require_recognized_emp"):
                logger.info(f"[{self.name}] Skipping unknown log on track {tid} (recognized employee required).")
                return
            emp_id = "unknown"
            is_unknown = True
            if review_face is not None:
                bbox = review_face[1]

            # 1. Require minimum active frames (real human walking in view >= 5 frames)
            if track.get("frames_active", 0) < 5:
                logger.info(f"[{self.name}] Skipping unknown visitor log for track {tid} (too short: {track.get('frames_active')} frames).")
                return

            # 2. Require face crop size and human face aspect ratio
            bx1, by1, bx2, by2 = bbox
            bw, bh = bx2 - bx1, by2 - by1
            aspect_ratio = bw / float(bh) if bh > 0 else 0.0
            pose_verified = bool(track.get("observed_crossing") and track.get("crossing_pose_verified")
                                 and track.get("has_real_face"))
            safe_unknown_crop = bool(review_face is not None and bw >= 22 and bh >= 22
                                     and .60 <= aspect_ratio <= 1.45)
            if (bw < 50 or bh < 50 or aspect_ratio < 0.60 or aspect_ratio > 1.45) and not pose_verified:
                logger.info(f"[{self.name}] Skipping unknown log for non-human shape on track {tid} ({bw:.0f}x{bh:.0f}, ratio={aspect_ratio:.2f}).")
                return

            # 3. Require liveness/sharpness (filters out blurry plant leaves, reflections on glass, car windows)
            if not track.get("liveness_passed", False) and not pose_verified:
                logger.info(f"[{self.name}] Skipping unknown log for blurry/reflection object on track {tid} (liveness failed).")
                return
            if pose_verified and not safe_unknown_crop:
                logger.info(f"[{self.name}] Saving verified unknown crossing for track {tid} with video evidence only.")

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
        if not self._is_direction_allowed(resolved_event):
            logger.warning(f"[{self.name}] [Role Guard] Refused '{resolved_event}' event on '{self._get_camera_role()}'-only camera (track {tid}).")
            return

        # A missed return can leave an earlier OUT on file. Forward later verified
        # exits with their clips so the server can compare actual crossing times.
        if emp_id != 'unknown' and resolved_event == "entry":
            att_state = get_employee_attendance_state(emp_id, getattr(self, "data_json_path", None))
            if att_state == "in":
                logger.info(f"[{self.name}] [Attendance State] Skipping duplicate check-in for {emp_id} -- already checked in (awaiting check-out).")
                return

        # Cooldown check (only for recognized employees).
        # Key is per (canonical employee, event_type) so alias folders share cooldowns without blocking opposite direction.
        if emp_id != 'unknown':
            now = time.time()
            canon_emp_id = self._canonical_emp_id(emp_id)
            cooldown_key = f"{canon_emp_id}_{resolved_event}"
            last_seen = self.cooldowns.get(cooldown_key, 0)
            if now - last_seen < self.cooldown_seconds:
                logger.debug(f"[{self.name}] Local cooldown active for {emp_id} ({resolved_event}). Skipping.")
                return

            crossing_ts = track.get("crossing_time") or now
            gate, _, role = self.name.lower().rpartition(" ")
            verified_gate = gate if (
                track.get("observed_crossing") and gate in ("gate 1", "gate 2")
                and role == resolved_event
            ) else None
            with _GLOBAL_EVENT_LOCK:
                last_ev = _GLOBAL_LAST_EVENTS.get(canon_emp_id)
                if last_ev is not None:
                    prev_type, prev_ts, prev_gate = last_ev
                    verified_return = verified_gate and verified_gate == prev_gate and crossing_ts > prev_ts
                    if prev_type != resolved_event and not verified_return and (
                        abs(now - prev_ts) < _GLOBAL_OPPOSITE_GRACE_SECONDS
                        or abs(crossing_ts - prev_ts) < _GLOBAL_OPPOSITE_GRACE_SECONDS
                    ):
                        logger.info(
                            f"[{self.name}] [Opposite-Direction Guard] Skipping {resolved_event} for {emp_id} "
                            f"within {_GLOBAL_OPPOSITE_GRACE_SECONDS:.0f}s of recent {prev_type}."
                        )
                        return
                global_key = (canon_emp_id, resolved_event)
                last_global = _GLOBAL_EVENT_COOLDOWNS.get(global_key, 0)
                if now - last_global < _GLOBAL_COOLDOWN_SECONDS:
                    logger.info(f"[{self.name}] Cross-camera cooldown active for {emp_id} ({resolved_event}, {now - last_global:.1f}s ago). Skipping duplicate.")
                    return
                _GLOBAL_EVENT_COOLDOWNS[global_key] = now
                _GLOBAL_LAST_EVENTS[canon_emp_id] = (resolved_event, crossing_ts, verified_gate)

            self.cooldowns[cooldown_key] = now

        logger.info(f"[{self.name}] [CONFIRMED] Employee {emp_id} attendance logged. Event: {resolved_event}")

        # Crop raw face from the best recognized frame before drawing audit markings
        target_frame = track.get("best_recognized_frame")
        if is_unknown and review_face is not None:
            target_frame = review_face[0]
        if target_frame is None:
            target_frame = track.get("best_frame")
        if target_frame is None and frame is not None:
            target_frame = frame.copy()
            
        best_bbox_src = track.get("best_recognized_bbox")
        if is_unknown and review_face is not None:
            best_bbox_src = review_face[1]
        if best_bbox_src is None:
            best_bbox_src = track.get("best_bbox", bbox)
        
        raw_face_base64 = ""
        if target_frame is not None and (not is_unknown or safe_unknown_crop):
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
        if is_unknown and review_face is not None:
            target_face_bbox = review_face[1]
        if target_face_bbox is None:
            target_face_bbox = track.get("best_bbox", bbox)

        target_body_bbox = track.get("best_recognized_body_bbox")
        if is_unknown and review_face is not None and len(review_face) > 3:
            target_body_bbox = review_face[3]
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

        # Extract dynamic video clip spanning from recognition/approach through completed crossing (+2.0s post-roll)
        t_photo = track.get("best_recognized_time") or track.get("best_frame_time") or track.get("crossing_time") or time.time()
        if is_unknown and review_face is not None:
            t_photo = review_face[4]
        t_cross = track.get("crossing_time") or time.time()
        t_first = min(t_photo, t_cross)
        t_last = max(t_photo, t_cross)

        # Start 1.5s before first key moment (capped at 15s before crossing so video stays focused)
        t_start = max(t_first - 1.5, t_last - 15.0)
        # End 2.0s after crossing/action completion so leaving/entering is fully visible
        t_end = t_last + 2.0

        _, buffer = cv2.imencode('.jpg', audit_frame)
        jpg_as_text = base64.b64encode(buffer).decode('utf-8')

        # Slice video and report attendance asynchronously in background thread so tracking thread is never blocked
        threading.Thread(
            target=self._slice_and_report_attendance,
            args=(t_start, t_end, t_photo, t_cross, emp_id, confidence, jpg_as_text, resolved_event, raw_face_base64, target_frame if is_unknown and review_face is not None else None),
            daemon=True,
            name=f"vid-slice-{tid}"
        ).start()

    def _slice_and_report_attendance(self, t_start, t_end, t_photo, t_cross, emp_id, confidence, jpg_as_text, resolved_event, raw_face_base64, review_frame=None):
        try:
            # Ensure post-roll frames after t_last have landed in video_ring (up to 2.0s wait)
            time_to_wait = t_end - time.time()
            if 0.05 < time_to_wait <= 2.5:
                time.sleep(time_to_wait)

            with self.video_ring_lock:
                ring_list = list(self.video_ring)

            window = [(ts, f) for ts, f in ring_list if t_start <= ts <= t_end]
            # Sparse ring sampling can omit the exact frame that supplied the visitor crop.
            if review_frame is not None and all(ts != t_photo for ts, _ in window):
                h, w = review_frame.shape[:2]
                size = (window[0][1].shape[1], window[0][1].shape[0]) if window else (640, int(h * 640 / w))
                window.append((t_photo, cv2.resize(review_frame, size)))
                window.sort(key=lambda item: item[0])
            frames_buffer = [f for _, f in window]
            if frames_buffer:
                logger.info(f"[{self.name}] [Video Slicing] Sliced {len(frames_buffer)} frames ({len(frames_buffer)/10.0:.1f}s) covering t_photo={t_photo:.2f} to t_cross={t_cross:.2f} (+2s post-roll).")

            out_dir = r"D:\Whatsapp Attendance Tracking\public\uploads\camera_videos"
            if len(frames_buffer) > 0:
                def on_video_saved(v_url):
                    self.report_attendance(emp_id, confidence, jpg_as_text, resolved_event, raw_face_base64=raw_face_base64, video_url=v_url, crossing_time=t_cross)
                
                try:
                    video_encode_queue.put_nowait((frames_buffer, out_dir, emp_id, self.name, on_video_saved))
                except queue.Full:
                    logger.warning(f"[{self.name}] Video encoder queue full. Reporting attendance immediately.")
                    self.report_attendance(emp_id, confidence, jpg_as_text, resolved_event, raw_face_base64=raw_face_base64, video_url="", crossing_time=t_cross)
            else:
                self.report_attendance(emp_id, confidence, jpg_as_text, resolved_event, raw_face_base64=raw_face_base64, video_url="", crossing_time=t_cross)
        except Exception as slice_err:
            logger.error(f"[{self.name}] Error in background video slicing: {slice_err}")
            self.report_attendance(emp_id, confidence, jpg_as_text, resolved_event, raw_face_base64=raw_face_base64, video_url="", crossing_time=t_cross)

    def report_attendance(self, employee_id, confidence, image_base64_raw, event_type=None, status=None, raw_face_base64="", video_url="", crossing_time=None):
        _ensure_event_spool_thread()
        url = f"{self.node_server}/api/face/cctv-event"
        payload = {
            'employee_id': employee_id,
            'deliveryId': uuid.uuid4().hex,
            'timestamp': datetime.fromtimestamp(crossing_time or time.time(), timezone.utc).isoformat(),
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
        try:
            for attempt in range(3):
                try:
                    resp = requests.post(url, json=payload, timeout=(3, 12))
                    if resp.status_code < 500 or attempt == 2:
                        if resp.status_code >= 500:
                            _spool_cctv_event(url, payload)
                            return
                        resp.raise_for_status()
                        result = resp.json()
                        logger.info(f"[{self.name}] Attendance response: {result.get('status', 'recorded')}")
                        return
                except (requests.Timeout, requests.ConnectionError):
                    if attempt == 2:
                        _spool_cctv_event(url, payload)
                        return
                time.sleep(2 ** attempt)
        except Exception as e:
            logger.error(f"[{self.name}] Failed to report attendance to Node server: {e}")
            _spool_cctv_event(url, payload)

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


def start_cctv_thread(camera_id, name, source, site_name, event_type, threshold=0.42, node_server="http://localhost:3000", invert_direction=False, y_line_percent=None, ignore_roi=None, punch_zone=None, dwell_seconds=1.0, require_face_facing=True):
    effective_threshold = max(float(threshold), 0.42)
    with active_cameras_lock:
        if camera_id in active_cameras:
            existing = active_cameras[camera_id]
            # Check if camera is alive and configuration parameters match (compare clamped threshold!)
            if (existing.running and existing.is_alive() and
                existing.source == source and
                existing.name == name and
                abs(existing.threshold - effective_threshold) < 1e-6 and
                existing.invert_direction == invert_direction and
                getattr(existing, '_y_line_percent', None) == y_line_percent and
                getattr(existing, 'ignore_roi', None) == (ignore_roi or []) and
                getattr(existing, 'punch_zone', None) == (punch_zone or None) and
                abs(float(getattr(existing, 'dwell_seconds', 1.0)) - float(dwell_seconds or 1.0)) < 1e-6):
                logger.info(f"Camera thread {camera_id} is already running with identical configuration. Skipping restart.")
                return True
                
            logger.info(f"Camera thread {camera_id} is already running. Stopping it...")
            existing.stop_capture()
            existing.join(timeout=5.0)
            if existing.is_alive():
                logger.warning(f"Old camera thread {camera_id} did not stop within 5 seconds. Forcing removal from active cache.")
            del active_cameras[camera_id]
            
        processor = CCTVStreamProcessor(camera_id, name, source, site_name, event_type, effective_threshold, node_server, invert_direction, ignore_roi=ignore_roi)
        processor._y_line_percent = y_line_percent  # None = use default; float = override
        processor.punch_zone = punch_zone or None
        processor.dwell_seconds = float(dwell_seconds or 1.0)
        processor.require_face_facing = bool(require_face_facing)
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
            tracking_time, tracked_frame_time = proc.last_tracking_result
            status[cam_id] = {
                'camera_id': cam_id,
                'name': proc.name,
                'source': proc.source,
                'running': proc.running and proc.is_alive()
                and (proc.grab_thread is None or proc.grab_thread.is_alive())
                and (proc._inference_thread is None or proc._inference_thread.is_alive()),
                'last_frame_time': proc.latest_sample[0],
                'last_tracking_time': tracking_time,
                'last_tracked_frame_time': tracked_frame_time,
                'captured_frames': proc.captured_frames,
                'inferred_frames': proc.inferred_frames,
                'tracked_frames': proc.tracked_frames,
                'dropped_batches': proc.dropped_batches
            }
        return status
