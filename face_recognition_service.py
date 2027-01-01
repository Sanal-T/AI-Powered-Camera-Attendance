"""
InsightFace-based Face Recognition Service for Camera Attendance
Handles face detection, embedding extraction, and employee matching
"""

import os
import re
import sys
import time
import json
import base64
import traceback
import threading
import tempfile
from pathlib import Path
from typing import Dict, List, Tuple, Optional
import numpy as np
from datetime import datetime
import logging

# Configure logging
logging.basicConfig(
    level=logging.INFO,
    format='[%(asctime)s] [%(levelname)s] %(message)s',
    handlers=[logging.StreamHandler()]
)
logger = logging.getLogger(__name__)

# Optimize ONNX Runtime CPU execution settings globally to prevent thread oversubscription
try:
    import onnxruntime as ort
    
    # Save original InferenceSession __init__
    original_init = ort.InferenceSession.__init__
    
    def optimized_init(self_session, model_path, sess_options=None, *args, **kwargs):
        if sess_options is None:
            sess_options = ort.SessionOptions()
        
        # Optimize CPU threads for multi-core host and prevent DirectML memory pattern bloat
        sess_options.intra_op_num_threads = 1 if os.environ.get('ATTENDANCE_ARCHIVE_WORKER') == '1' else 2
        sess_options.inter_op_num_threads = 1
        sess_options.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
        sess_options.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
        if 'DmlExecutionProvider' in ort.get_available_providers():
            sess_options.enable_mem_pattern = False
        
        # Pass the optimized options to the original constructor
        original_init(self_session, model_path, sess_options, *args, **kwargs)
        
    ort.InferenceSession.__init__ = optimized_init
    logger.info("[ORT-Speedup] Successfully patched ONNX Runtime InferenceSession for low-latency CPU inference.")
except Exception as ort_err:
    logger.warning(f"[ORT-Speedup] Failed to patch ONNX Runtime settings: {ort_err}")

# Bypass Windows Application Control policy blocking unused stringzilla.pyd inside albumentations
from unittest.mock import MagicMock
sys.modules.setdefault('stringzilla', MagicMock())
sys.modules.setdefault('albucore', MagicMock())
sys.modules.setdefault('albumentations', MagicMock())
sys.modules.setdefault('insightface.app.mask_renderer', MagicMock())

try:
    import insightface
    from insightface.app import FaceAnalysis
    from insightface.app.common import Face
    import cv2
except ImportError:
    logger.error("InsightFace not installed. Install with: pip install insightface opencv-python")
    sys.exit(1)


class FaceRecognitionModel:
    """Wrapper for InsightFace face recognition"""
    
    def __init__(self, model_name: str = 'buffalo_l'):
        """
        Initialize InsightFace model
        
        Args:
            model_name: Model preset ('buffalo_l' for best accuracy, 'buffalo_m' for speed)
        """
        self.model_name = model_name
        self.app = None
        self.embeddings_db = {}  # {employee_id: embedding_vector}
        self.lock = threading.Lock()
        self.onnx_lock = threading.Lock()
        self.pose_lock = threading.Lock()
        self.load_model()
    
    def load_model(self):
        """Load the InsightFace model with dual-resolution detectors.

        self.app      → high-resolution 640x640 detector (training & static recognition)
        self.fast_app → fast 640x640 detector (live CCTV hot loop)
        """
        try:
            logger.info(f"Loading InsightFace model: {self.model_name} (dual-res)")
            import onnxruntime as ort
            avail_providers = ort.get_available_providers()
            # For multi-threaded 6-camera RTSP concurrent inference, CPUExecutionProvider provides
            # rock-solid sub-20ms latency without DirectML Windows device suspension issues.
            preferred_order = ['CUDAExecutionProvider', 'DmlExecutionProvider', 'CPUExecutionProvider']
            if os.environ.get('ATTENDANCE_RECHECK_CPU_ONLY') == '1':
                preferred_order = ['CPUExecutionProvider']
            elif os.environ.get('ATTENDANCE_DISABLE_DIRECTML') == '1':
                preferred_order.remove('DmlExecutionProvider')
            providers = [p for p in preferred_order if p in avail_providers]
            if not providers:
                providers = ['CPUExecutionProvider']
            logger.info(f"InsightFace ONNX execution providers: {providers}")

            ctx_id = 0 if ('DmlExecutionProvider' in providers or 'CUDAExecutionProvider' in providers) else -1
            # High-resolution model for accurate training / static recognition
            self.app = FaceAnalysis(
                name=self.model_name,
                allowed_modules=['detection', 'recognition'],
                providers=providers
            )
            self.app.prepare(ctx_id=ctx_id, det_size=(640, 640), det_thresh=0.35)

            # Share model instance for live CCTV loop to eliminate duplicate 1.2GB memory allocation
            self.fast_app = self.app

            logger.info("InsightFace dual-res model loaded successfully")
        except Exception as e:
            logger.error(f"Failed to load model: {e}")
            raise

    def warm_up(self):
        """Run a blank frame through both detectors to pre-JIT the ONNX graph.

        Eliminates the first-frame latency spike (often 500ms+) that occurs when
        ONNX Runtime lazily compiles the computation graph on first real inference.
        """
        try:
            dummy = np.zeros((480, 640, 3), dtype=np.uint8)
            with self.onnx_lock:
                self.app.get(dummy)
            logger.info("[Warm-up] Detector pre-JITted successfully (zero first-frame latency).")
        except Exception as e:
            logger.warning(f"[Warm-up] Warm-up failed (non-fatal): {e}")

    def get_faces_fast(self, frame: np.ndarray):
        """Run face detection+embedding using the fast detector with 4K scaling & CLAHE contrast enhancement.

        Use this in the live CCTV inference thread for maximum throughput and accuracy.
        Resizes high-res/4K inputs to 720p target height, enhances contrast for shadows and
        varying skin tones using CLAHE, and scales detected coordinates back to original resolution.
        """
        h, w = frame.shape[:2]
        target_h = 720
        target_w = int(w * (target_h / h))
        
        # 1. Resize frame to target height for fast and accurate detection
        resized = cv2.resize(frame, (target_w, target_h), interpolation=cv2.INTER_AREA)
        
        # 2. Apply CLAHE (Contrast Limited Adaptive Histogram Equalization) to optimize 
        # detection for dark skin tones and shadows under outdoor/indoor lights.
        lab = cv2.cvtColor(resized, cv2.COLOR_BGR2LAB)
        l_channel, a_channel, b_channel = cv2.split(lab)
        clahe = cv2.createCLAHE(clipLimit=3.0, tileGridSize=(8, 8))
        cl = clahe.apply(l_channel)
        enhanced_lab = cv2.merge((cl, a_channel, b_channel))
        enhanced = cv2.cvtColor(enhanced_lab, cv2.COLOR_LAB2BGR)
        
        detector = getattr(self, 'fast_app', None) or self.app
        with self.onnx_lock:
            faces = detector.get(enhanced)
        
        # 3. Scale bounding boxes and landmarks back to original frame size (4K)
        scale_x = w / target_w
        scale_y = h / target_h
        for face in faces:
            bbox = face.bbox
            face.bbox = np.array([
                bbox[0] * scale_x,
                bbox[1] * scale_y,
                bbox[2] * scale_x,
                bbox[3] * scale_y
            ], dtype=np.float32)
            
            if getattr(face, 'kps', None) is not None:
                face.kps = np.array(face.kps, dtype=np.float32)
                face.kps[:, 0] *= scale_x
                face.kps[:, 1] *= scale_y
                
        return faces

    def detect_faces(self, frame: np.ndarray) -> Tuple[List[Face], np.ndarray]:
        """Detect all faces in frame using fast SCRFD detector model.
        
        Performs direct SCRFD inference without heavy full-frame CLAHE,
        saving CPU time and maintaining high framerates across multi-camera streams.
        """
        h, w = frame.shape[:2]
        target_h = min(h, 720)
        if h > target_h:
            target_w = int(w * (target_h / h))
            proc_frame = cv2.resize(frame, (target_w, target_h), interpolation=cv2.INTER_LINEAR)
        else:
            proc_frame = frame
        
        detector = getattr(self, 'fast_app', None) or self.app
        
        # Call the underlying detection model directly inside thread-safe lock
        with self.onnx_lock:
            bboxes, kpss = detector.det_model.detect(proc_frame, max_num=0, metric='default')
        if bboxes is None or bboxes.shape[0] == 0:
            return [], frame
            
        faces = []
        for i in range(bboxes.shape[0]):
            bbox = bboxes[i, 0:4]
            det_score = float(bboxes[i, 4])
            kps = kpss[i] if kpss is not None else None
            
            # Filter low-confidence false positives or tiny sub-pixel noise
            bw = bbox[2] - bbox[0]
            bh = bbox[3] - bbox[1]
            if det_score < 0.35 or bw < 16 or bh < 16:
                continue
            
            # Keep detection cheap, but align and recognize faces on the original camera pixels.
            if proc_frame is not frame:
                scale = np.array([w / proc_frame.shape[1], h / proc_frame.shape[0]], dtype=np.float32)
                bbox = (bbox.reshape(2, 2) * scale).ravel()
                if kps is not None:
                    kps = kps * scale
            face = Face(bbox=bbox, kps=kps, det_score=det_score)
            faces.append(face)
            
        return faces, frame

    def detect_face_in_pose_crop(self, frame: np.ndarray, pose: Dict) -> Tuple[Optional[Face], Optional[np.ndarray], Optional[np.ndarray]]:
        """Detect the best face inside a single person's upper-body crop.

        Upscales small crops so closely spaced or partially turned people can be
        detected and aligned sequentially one after another without losing accuracy.
        Returns (face_in_crop_coords, crop_proc_frame, full_frame_bbox) or (None, None, None).
        """
        if frame is None or not pose or "body_bbox" not in pose:
            return None, None, None
        h, w = frame.shape[:2]
        bx1, by1, bx2, by2 = pose["body_bbox"]
        bw, bh = max(1, bx2 - bx1), max(1, by2 - by1)

        cx1 = max(0, int(bx1 - bw * 0.25))
        cy1 = max(0, int(by1 - bh * 0.15))
        cx2 = min(w, int(bx2 + bw * 0.25))
        cy2 = min(h, int(by1 + bh * 0.55))
        if cx2 - cx1 < 24 or cy2 - cy1 < 24:
            return None, None, None

        crop = frame[cy1:cy2, cx1:cx2]
        ch, cw = crop.shape[:2]
        upscale = max(1.0, 320.0 / max(ch, cw))
        crop_in = cv2.resize(crop, (int(cw * upscale), int(ch * upscale)), interpolation=cv2.INTER_CUBIC) if upscale > 1.0 else crop

        c_faces, c_proc = self.detect_faces(crop_in)
        if not c_faces:
            return None, None, None

        hp = pose.get("head_point", ((bx1 + bx2) / 2.0, by1 + bh * 0.15))
        proc_scale_x = crop_in.shape[1] / c_proc.shape[1]
        proc_scale_y = crop_in.shape[0] / c_proc.shape[0]

        best_face = None
        best_full_bbox = None
        min_dist = float('inf')
        max_allowed = max(55.0, bw * 0.65)
        for cf in c_faces:
            if float(getattr(cf, 'det_score', 0.0)) < 0.48:
                continue
            fx1 = cx1 + (cf.bbox[0] * proc_scale_x) / upscale
            fy1 = cy1 + (cf.bbox[1] * proc_scale_y) / upscale
            fx2 = cx1 + (cf.bbox[2] * proc_scale_x) / upscale
            fy2 = cy1 + (cf.bbox[3] * proc_scale_y) / upscale
            fw_full = fx2 - fx1
            fh_full = fy2 - fy1
            if fw_full < 16.0 or fh_full < 16.0:
                continue
            f_ratio = fw_full / max(1.0, fh_full)
            if f_ratio < 0.55 or f_ratio > 1.35:
                continue
            fcx = (fx1 + fx2) / 2.0
            fcy = (fy1 + fy2) / 2.0
            dist = ((fcx - hp[0]) ** 2 + (fcy - hp[1]) ** 2) ** 0.5
            if dist <= max_allowed and dist < min_dist:
                min_dist = dist
                best_face = cf
                best_full_bbox = np.array([fx1, fy1, fx2, fy2], dtype=np.float32)

        if best_face is None:
            return None, None, None
        return best_face, c_proc, best_full_bbox

    def extract_embedding_for_face(self, frame: np.ndarray, face: Face) -> Face:
        """Run recognition (embedding extraction) on a single pre-detected face.
        
        Thread-safe execution. Includes adaptive local illumination and contrast
        normalization for backlit, shadowed, or underexposed faces (e.g. at glass doors
        and outdoor entry portals) to boost cosine similarity and recognition accuracy.
        """
        detector = getattr(self, 'fast_app', None) or self.app
        if 'recognition' not in detector.models:
            return face

        frame_for_rec = frame
        # Adaptive local illumination enhancement if face is in shadow / backlit
        if face.bbox is not None and len(face.bbox) >= 4:
            bx1, by1, bx2, by2 = map(int, face.bbox[:4])
            fh, fw = frame.shape[:2]
            # Add 25% margin around face to preserve background context for affine alignment
            mx = int((bx2 - bx1) * 0.25)
            my = int((by2 - by1) * 0.25)
            crop_x1 = max(0, bx1 - mx)
            crop_y1 = max(0, by1 - my)
            crop_x2 = min(fw, bx2 + mx)
            crop_y2 = min(fh, by2 + my)
            
            face_roi = frame[crop_y1:crop_y2, crop_x1:crop_x2]
            if face_roi.size > 0:
                gray_roi = cv2.cvtColor(face_roi, cv2.COLOR_BGR2GRAY)
                mean_lum = float(np.mean(gray_roi))
                
                # If shadowed or backlit (< 110 mean luminance)
                if mean_lum < 110.0:
                    enh_frame = frame.copy()
                    lab = cv2.cvtColor(face_roi, cv2.COLOR_BGR2LAB)
                    l_ch, a_ch, b_ch = cv2.split(lab)
                    clahe = cv2.createCLAHE(clipLimit=2.5, tileGridSize=(4, 4))
                    l_enh = clahe.apply(l_ch)
                    # Gamma lift dark features smoothly without blowing out highlights
                    gamma = 0.80
                    inv_gamma = 1.0 / gamma
                    table = np.array([((i / 255.0) ** inv_gamma) * 255 for i in range(256)]).astype("uint8")
                    l_enh = cv2.LUT(l_enh, table)
                    lab_enh = cv2.merge((l_enh, a_ch, b_ch))
                    enh_frame[crop_y1:crop_y2, crop_x1:crop_x2] = cv2.cvtColor(lab_enh, cv2.COLOR_LAB2BGR)
                    frame_for_rec = enh_frame

        with self.onnx_lock:
            detector.models['recognition'].get(frame_for_rec, face)
        return face

    def load_pose_model(self):
        """Ultra-fast zero-overhead ONNX Runtime inference session for YOLO11n-pose.
        Runs with DirectML GPU acceleration on NVIDIA RTX 5060 for sub-10ms latency.
        """
        if hasattr(self, 'pose_session') and self.pose_session is not None:
            return
        with self.pose_lock:
            if hasattr(self, 'pose_session') and self.pose_session is not None:
                return
            try:
                import onnxruntime as ort
                base_dir = os.path.dirname(__file__)
                candidates = [
                    os.path.join(base_dir, 'yolo11n-pose.onnx'),
                    'yolo11n-pose.onnx',
                ]
                model_path = next((c for c in candidates if os.path.exists(c)), 'yolo11n-pose.onnx')
                logger.info(f"[Pose-Tracker] Loading ultra-fast ONNX pose session from: {model_path}")

                opts = ort.SessionOptions()
                opts.intra_op_num_threads = 2
                opts.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
                opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL

                avail = [] if os.environ.get('ATTENDANCE_RECHECK_CPU_ONLY') == '1' else ort.get_available_providers()
                providers = []
                if 'CUDAExecutionProvider' in avail:
                    providers.append('CUDAExecutionProvider')
                if 'DmlExecutionProvider' in avail and os.environ.get('ATTENDANCE_DISABLE_DIRECTML') != '1':
                    providers.append('DmlExecutionProvider')
                    opts.enable_mem_pattern = False
                providers.append('CPUExecutionProvider')

                session = ort.InferenceSession(model_path, opts, providers=providers)
                # Warm up before publishing the session to camera threads.
                dummy = np.zeros((1, 3, 480, 480), dtype=np.float32)
                with self.onnx_lock:
                    session.run(None, {'images': dummy})
                self.pose_session = session
                logger.info(f"[Pose-Tracker] ONNX Runtime session initialized with: {session.get_providers()}")
                self.pose_model = True  # Flag to preserve hasattr checks
            except Exception as e:
                logger.error(f"[Pose-Tracker] Failed to load direct ONNX pose session: {e}")
                self.pose_session = None
                self.pose_model = None

    def detect_poses(self, frame: np.ndarray, conf: float = 0.45, imgsz: int = 480, nms_iou: float = 0.55) -> List[Dict]:
        """Detect person full bodies, head keypoints, torso, and leg/feet keypoints.
        Ultra-fast ~7.8ms DirectML GPU / CPU ONNX Runtime pipeline with human anatomy validation.
        """
        if not hasattr(self, 'pose_session') or self.pose_session is None:
            self.load_pose_model()
        if self.pose_session is None or frame is None:
            return []
            
        h, w = frame.shape[:2]
        try:
            # Aspect-preserving letterbox resize so 16:9 CCTV frames are never squashed
            scale = min(float(imgsz) / max(w, 1), float(imgsz) / max(h, 1))
            nw, nh = max(1, int(round(w * scale))), max(1, int(round(h * scale)))
            dw, dh = (imgsz - nw) // 2, (imgsz - nh) // 2
            resized = cv2.resize(frame, (nw, nh), interpolation=cv2.INTER_LINEAR)
            canvas = np.full((imgsz, imgsz, 3), 114, dtype=np.uint8)
            canvas[dh:dh + nh, dw:dw + nw] = resized
            blob = cv2.dnn.blobFromImage(canvas, 1.0 / 255.0, (imgsz, imgsz), swapRB=True, crop=False)

            # Serialize DirectML calls across the live models.
            with self.onnx_lock:
                preds = self.pose_session.run(None, {'images': blob})[0]  # shape: (1, 56, anchors)

            p = preds[0].T  # shape: (anchors, 56)
            scores = p[:, 4]
            mask = scores > conf
            p = p[mask]
            if len(p) == 0:
                return []

            scores = p[:, 4]
            cx, cy, bw, bh = p[:, 0], p[:, 1], p[:, 2], p[:, 3]

            x1 = (cx - bw / 2.0 - dw) / scale
            y1 = (cy - bh / 2.0 - dh) / scale
            x2 = (cx + bw / 2.0 - dw) / scale
            y2 = (cy + bh / 2.0 - dh) / scale

            boxes = np.stack([x1, y1, x2 - x1, y2 - y1], axis=1).tolist()
            indices = cv2.dnn.NMSBoxes(boxes, scores.tolist(), conf, nms_iou)
            if len(indices) == 0:
                return []

            to_x = lambda v: float(np.clip((v - dw) / scale, 0.0, float(w)))
            to_y = lambda v: float(np.clip((v - dh) / scale, 0.0, float(h)))

            poses = []
            for idx in np.array(indices).flatten():
                row = p[idx]
                score = float(scores[idx])
                bx1, by1 = max(0, int(x1[idx])), max(0, int(y1[idx]))
                bx2, by2 = min(w, int(x2[idx])), min(h, int(y2[idx]))
                bw_box = bx2 - bx1
                bh_box = by2 - by1
                if bw_box < 20 or bh_box < 35:
                    continue
                # Extract 17 keypoints: [x, y, visibility]
                kpts = row[5:].reshape(-1, 3)
                kpt_conf = 0.25
                valid_kpts = int(np.sum(kpts[:, 2] > kpt_conf))
                # Require stronger keypoint evidence on borderline detections (filters parked scooters/objects)
                min_kpts = 4 if score < 0.55 else 2
                if valid_kpts < min_kpts:
                    continue
                # Allow slightly wider upper-body boxes when clipped at the bottom edge with clear upper-body keypoints
                max_aspect = 1.55 if (by2 >= h * 0.94 and valid_kpts >= 5) else 1.15
                if bw_box > bh_box * max_aspect:
                    continue

                # Head: Nose (0), or Eyes (1, 2)
                nose = kpts[0]
                if nose[2] > kpt_conf and nose[0] > 0 and nose[1] > 0:
                    head_x = to_x(nose[0])
                    head_y = to_y(nose[1])
                elif kpts[1][2] > kpt_conf and kpts[2][2] > kpt_conf and kpts[1][0] > 0 and kpts[2][0] > 0:
                    head_x = to_x((kpts[1][0] + kpts[2][0]) / 2.0)
                    head_y = to_y((kpts[1][1] + kpts[2][1]) / 2.0)
                else:
                    head_x = float((bx1 + bx2) / 2.0)
                    head_y = float(by1 + (by2 - by1) * 0.15)

                # Shoulders (5, 6)
                valid_shoulders_x = [to_x(kpts[s][0]) for s in (5, 6) if kpts[s][1] > 0 and kpts[s][2] > kpt_conf]
                valid_shoulders = [to_y(kpts[s][1]) for s in (5, 6) if kpts[s][1] > 0 and kpts[s][2] > kpt_conf]
                shoulders_x = float(np.mean(valid_shoulders_x)) if valid_shoulders_x else float((bx1 + bx2) / 2.0)
                shoulders_y = float(np.mean(valid_shoulders)) if valid_shoulders else None

                # Hips (11, 12)
                valid_hips_x = [to_x(kpts[hp][0]) for hp in (11, 12) if kpts[hp][1] > 0 and kpts[hp][2] > kpt_conf]
                valid_hips = [to_y(kpts[hp][1]) for hp in (11, 12) if kpts[hp][1] > 0 and kpts[hp][2] > kpt_conf]
                avg_hip_x = float(np.mean(valid_hips_x)) if valid_hips_x else shoulders_x
                avg_hip_y = float(np.mean(valid_hips)) if valid_hips else None

                # Mid-chest level (approx. 30% down from shoulders toward hips; falls back gracefully when lower body exits bottom edge)
                if shoulders_y is not None and avg_hip_y is not None and avg_hip_y > shoulders_y:
                    chest_x = 0.7 * shoulders_x + 0.3 * avg_hip_x
                    chest_y = shoulders_y + 0.30 * (avg_hip_y - shoulders_y)
                elif shoulders_y is not None:
                    chest_x = shoulders_x
                    chest_y = shoulders_y + 0.18 * max(0.0, by2 - shoulders_y)
                else:
                    chest_x = float((bx1 + bx2) / 2.0)
                    chest_y = float(by1 + 0.35 * (by2 - by1))

                # Knees (13, 14)
                valid_knees = [to_y(kpts[k][1]) for k in (13, 14) if kpts[k][1] > 0 and kpts[k][2] > kpt_conf]
                knees_y = float(np.mean(valid_knees)) if valid_knees else None

                # Ankles (15, 16)
                valid_ankles = [k for k in (kpts[15], kpts[16]) if k[0] > 0 and k[1] > 0 and k[2] > kpt_conf]
                if valid_ankles:
                    feet_x = float(np.mean([to_x(k[0]) for k in valid_ankles]))
                    ankle_y = float(max(to_y(k[1]) for k in valid_ankles))
                    # When a close walker's body clips off the bottom edge, trust by2 over high/occluded ankle predictions
                    if by2 >= h * 0.96 and ankle_y < h * 0.88:
                        feet_y = float(by2)
                        ankles_y = None
                    else:
                        feet_y = ankle_y
                        ankles_y = ankle_y
                else:
                    feet_x = float((bx1 + bx2) / 2.0)
                    feet_y = float(by2)
                    ankles_y = None
                
                # Seated check
                is_seated = False
                if avg_hip_y and knees_y and (by2 - by1) > 30:
                    torso_len = abs(avg_hip_y - (shoulders_y or (by1 + 20)))
                    leg_vertical_span = abs((ankles_y or by2) - avg_hip_y)
                    if leg_vertical_span < torso_len * 0.85:
                        is_seated = True
                        
                poses.append({
                    "body_bbox": [bx1, by1, bx2, by2],
                    "score": score,
                    "head_point": (int(head_x), int(head_y)),
                    "chest_point": (int(chest_x), int(chest_y)),
                    "feet_point": (int(feet_x), int(feet_y)),
                    "knees_y": knees_y,
                    "ankles_y": ankles_y,
                    "ground_y": feet_y,
                    "is_seated": is_seated,
                    "shoulders_y": shoulders_y,
                    "hips_y": avg_hip_y
                })
            return poses
        except Exception as e:
            logger.warning(f"[Pose-Tracker] Direct ONNX pose inference error: {e}")
            return []

    
    def _load_image_array(self, image_path_or_data) -> Optional[np.ndarray]:
        try:
            from PIL import Image, ImageOps
            import io
            
            image_array = None
            if isinstance(image_path_or_data, np.ndarray):
                # Input is already a BGR OpenCV numpy array
                image_array = image_path_or_data.copy()
            elif isinstance(image_path_or_data, str) and image_path_or_data.startswith('data:image'):
                # Handle base64 encoded image
                image_data = image_path_or_data.split(',')[1]
                image_bytes = base64.b64decode(image_data)
                image = Image.open(io.BytesIO(image_bytes))
                # Apply EXIF transpose to automatically rotate photos based on orientation metadata
                image = ImageOps.exif_transpose(image)
                image_array = cv2.cvtColor(np.array(image.convert('RGB')), cv2.COLOR_RGB2BGR)
            elif isinstance(image_path_or_data, str):
                # Load from file path
                if not os.path.exists(image_path_or_data):
                    logger.error(f"Image file does not exist: {image_path_or_data}")
                    return None
                image = Image.open(image_path_or_data)
                # Apply EXIF transpose to automatically rotate photos based on orientation metadata
                image = ImageOps.exif_transpose(image)
                image_array = cv2.cvtColor(np.array(image.convert('RGB')), cv2.COLOR_RGB2BGR)
            else:
                logger.error("Unsupported image input type")
                return None

            # Only downscale very large images (>1280px) to preserve face detail on RTSP streams.
            # Previously capped at 480px which crushed small faces on sub-streams.
            h, w = image_array.shape[:2]
            max_size = 1280
            if max(h, w) > max_size:
                scale = max_size / max(h, w)
                image_array = cv2.resize(image_array, (int(w * scale), int(h * scale)), interpolation=cv2.INTER_AREA)
                logger.info(f"Downscaled image from {w}x{h} to {int(w*scale)}x{int(h*scale)}")
            return image_array
        except Exception as e:
            logger.error(f"Error loading image array: {e}")
            traceback.print_exc()
            return None

    def extract_face_embedding(self, image_path_or_data, raise_errors: bool = False) -> Optional[np.ndarray]:
        """
        Extract face embedding from image
        
        Args:
            image_path_or_data: Path to image, base64 encoded image data, or numpy BGR image array
            raise_errors: If True, raise ValueError for validation failures
            
        Returns:
            Face embedding vector (512-dim) or None if no face detected
        """
        try:
            image_array = self._load_image_array(image_path_or_data)
            if image_array is None:
                return None
            
            # Detect faces and get embeddings
            with self.onnx_lock:
                faces = self.app.get(image_array)
            
            if len(faces) == 0:
                logger.warning("No face detected in image")
                if raise_errors:
                    raise ValueError("No face detected")
                return None
            
            if len(faces) > 1:
                logger.warning("Multiple faces detected in image")
                if raise_errors:
                    raise ValueError("Multiple faces detected")
            
            # Use the largest/most prominent face
            face = max(faces, key=lambda x: x.bbox[2] * x.bbox[3])  # Sort by area
            embedding = face.embedding
            
            logger.info(f"Successfully extracted face embedding from image")
            return embedding
            
        except Exception as e:
            if isinstance(e, ValueError) and raise_errors:
                raise e
            logger.error(f"Error extracting face embedding: {e}")
            traceback.print_exc()
            return None

    def recognize_faces(self, image_path_or_data, threshold: float = 0.51) -> List[Tuple[str, float]]:
        """
        Recognize multiple employees from image
        
        Args:
            image_path_or_data: Path to image, base64 data, or numpy BGR image array
            threshold: Cosine similarity threshold (0-1). Higher = stricter matching
            
        Returns:
            List of tuples of (employee_id, confidence) for all matched faces
        """
        if not self.embeddings_db:
            logger.warning("No embeddings database loaded")
            return []
        
        # Load image array
        image_array = self._load_image_array(image_path_or_data)
        if image_array is None:
            return []
        
        # Detect faces and get embeddings
        with self.onnx_lock:
            faces = self.app.get(image_array)
        
        if len(faces) == 0:
            logger.warning("No face detected in image")
            raise ValueError("No face detected")
            
        results = []
        for face in faces:
            embedding = face.embedding
            if embedding is None:
                continue
            
            # Normalize embedding
            embedding = embedding / np.linalg.norm(embedding)
            
            # Find best match using cosine similarity
            best_match = None
            best_score = 0
            
            for emp_id, emp_embedding in self.embeddings_db.items():
                similarity = np.dot(embedding, emp_embedding)
                
                if similarity > best_score:
                    best_score = similarity
                    best_match = emp_id
            
            if best_score >= threshold:
                base_match = self.strip_prototype_suffix(best_match)
                logger.info(f"Face recognized: {base_match} (confidence: {best_score:.3f})")
                results.append((base_match, float(best_score)))
            else:
                logger.info(f"No match found for a detected face (best score: {best_score:.3f}, threshold: {threshold})")
        
        # Deduplicate matches (if two faces match the same employee, keep the higher confidence one)
        unique_matches = {}
        for emp_id, score in results:
            if emp_id not in unique_matches or score > unique_matches[emp_id]:
                unique_matches[emp_id] = score
                
        return list(unique_matches.items())

    @staticmethod
    def strip_prototype_suffix(employee_id: str) -> str:
        """Strip internal multi-prototype suffix (e.g. '__cctv') from an embedding key."""
        return re.sub(r'__cctv(?:_\d+)?$|__proto_\d+$', '', str(employee_id or ''))

    @staticmethod
    def _normalize_vector(vec) -> Optional[np.ndarray]:
        if vec is None:
            return None
        arr = np.asarray(vec, dtype=np.float32)
        norm = float(np.linalg.norm(arr))
        if not np.isfinite(norm) or norm <= 0.0:
            return None
        return arr / norm

    def _extract_cctv_crop_embedding(self, image_path: str) -> Optional[np.ndarray]:
        """Extract an embedding from a tight, often dark CCTV crop using border padding and local CLAHE."""
        image_array = self._load_image_array(image_path)
        if image_array is None:
            return None

        h, w = image_array.shape[:2]
        if min(h, w) < 220:
            padded = cv2.copyMakeBorder(image_array, h, h, w, w, cv2.BORDER_REPLICATE)
            scale = max(1.0, 240.0 / max(1, min(h, w)))
            proc_img = cv2.resize(padded, (0, 0), fx=scale, fy=scale, interpolation=cv2.INTER_CUBIC)
        else:
            proc_img = image_array

        with self.onnx_lock:
            faces = self.app.get(proc_img)
        if len(faces) == 0:
            logger.warning(f"No face detected in CCTV crop: {image_path}")
            return None
        if len(faces) > 1:
            logger.warning(f"Multiple faces detected in CCTV crop: {image_path}")
            return None

        face = self.extract_embedding_for_face(proc_img, faces[0])
        return face.embedding

    def train_employee_embeddings(self, employee_images_dir: str, force_retrain: bool = False, save_callback=None, target_employee=None) -> Dict[str, np.ndarray]:
        """
        Train/build embeddings database from employee images with image embeddings cache.
        Normalizes individual samples before averaging, filters outliers, and builds a dedicated
        '<employee_id>__cctv' prototype when an employee has both studio photos and valid CCTV crops.
        """
        embeddings_db = self.embeddings_db.copy()
        
        if not os.path.exists(employee_images_dir):
            logger.warning(f"Employee images directory not found: {employee_images_dir}")
            return embeddings_db
        
        employee_dirs = [
            d for d in os.listdir(employee_images_dir)
            if d not in ('raw_faces', 'data')
            and '__cctv' not in d
            and (target_employee is None or d == target_employee)
            and os.path.isdir(os.path.join(employee_images_dir, d))
        ]
        
        logger.info(f"Training embeddings for {len(employee_dirs)} employees (force_retrain={force_retrain})")
        
        # Load image embedding cache
        cache_path = os.path.abspath(os.path.join(os.path.dirname(employee_images_dir), 'data', 'image_embeddings_cache.json')).replace('\\', '/')
        image_cache = {}
        cache_updated = False
        if os.path.exists(cache_path):
            try:
                with open(cache_path, 'r') as f:
                    image_cache = json.load(f)
                logger.info(f"Loaded {len(image_cache)} cached image embeddings.")
            except Exception as cache_err:
                logger.warning(f"Could not load image embeddings cache: {cache_err}")

        if force_retrain and target_employee is None:
            valid_dirs = set(employee_dirs)
            for existing_key in list(embeddings_db.keys()):
                if self.strip_prototype_suffix(existing_key) not in valid_dirs:
                    embeddings_db.pop(existing_key, None)
        
        for employee_id in employee_dirs:
            # Skip if already trained and not forcing a retrain
            if employee_id in embeddings_db and not force_retrain and target_employee is None:
                logger.info(f"Skipping already trained employee: {employee_id}")
                continue
                
            employee_path = os.path.join(employee_images_dir, employee_id)
            image_files = [
                f for f in os.listdir(employee_path)
                if f.lower().endswith(('.jpg', '.jpeg', '.png', '.bmp'))
            ]
            
            if not image_files:
                logger.warning(f"No images found for employee {employee_id}")
                continue
            
            studio_samples = []  # list of (filename, unit_vec)
            cctv_samples = []    # list of (filename, unit_vec)
            
            for image_file in image_files:
                is_cctv = image_file.startswith('cctv_')
                cache_key = f"{employee_id}/{image_file}#cctv_v2" if is_cctv else f"{employee_id}/{image_file}"
                embedding = None
                if cache_key in image_cache:
                    embedding = np.array(image_cache[cache_key], dtype=np.float32)
                else:
                    image_path = os.path.join(employee_path, image_file)
                    if is_cctv:
                        embedding = self._extract_cctv_crop_embedding(image_path)
                    else:
                        embedding = self.extract_face_embedding(image_path)
                    if embedding is not None:
                        image_cache[cache_key] = embedding.tolist()
                        cache_updated = True
                
                unit_emb = self._normalize_vector(embedding)
                if unit_emb is not None:
                    if is_cctv:
                        cctv_samples.append((image_file, unit_emb))
                    else:
                        studio_samples.append((image_file, unit_emb))
                else:
                    logger.warning(f"Failed to extract embedding from {employee_id}/{image_file}")
            
            cctv_proto_key = f"{employee_id}__cctv"
            trained_any = False

            if studio_samples:
                # Filter corrupted studio outliers against a frontal/median reference
                center_vecs = [v for fn, v in studio_samples if fn.startswith('center_') and '_aug_' not in fn]
                ref_vecs = center_vecs if center_vecs else [v for _, v in studio_samples]
                ref_mean = self._normalize_vector(np.mean(ref_vecs, axis=0))
                if len(studio_samples) >= 4 and ref_mean is not None:
                    filtered_studio = [v for _, v in studio_samples if float(np.dot(v, ref_mean)) >= 0.35]
                    if len(filtered_studio) < 2:
                        filtered_studio = [v for _, v in studio_samples]
                else:
                    filtered_studio = [v for _, v in studio_samples]

                studio_centroid = self._normalize_vector(np.mean(filtered_studio, axis=0))
                if studio_centroid is not None:
                    embeddings_db[employee_id] = studio_centroid
                    trained_any = True
                    logger.info(f"Trained {len(filtered_studio)}/{len(studio_samples)} studio images for employee {employee_id}")

                    # Keep a dedicated CCTV-angle prototype so large studio sets don't drown out CCTV crops
                    valid_cctv = [v for _, v in cctv_samples if float(np.dot(v, studio_centroid)) >= 0.18]
                    if valid_cctv:
                        cctv_centroid = self._normalize_vector(np.mean(valid_cctv, axis=0))
                        if cctv_centroid is not None:
                            embeddings_db[cctv_proto_key] = cctv_centroid
                            logger.info(f"Trained CCTV prototype ({len(valid_cctv)}/{len(cctv_samples)} crops) for {employee_id}")
                    else:
                        embeddings_db.pop(cctv_proto_key, None)
            elif cctv_samples:
                cctv_centroid = self._normalize_vector(np.mean([v for _, v in cctv_samples], axis=0))
                if cctv_centroid is not None:
                    embeddings_db[employee_id] = cctv_centroid
                    embeddings_db.pop(cctv_proto_key, None)
                    trained_any = True
                    logger.info(f"Trained {len(cctv_samples)} CCTV-only images for employee {employee_id}")

            if trained_any:
                # Save dynamically after each employee is trained to preserve progress
                self.embeddings_db = embeddings_db
                if save_callback:
                    try:
                        save_callback()
                    except Exception as callback_err:
                        logger.error(f"Error in save_callback: {callback_err}")
            else:
                logger.warning(f"No valid embeddings for employee {employee_id}")
        
        self.embeddings_db = embeddings_db
        
        # Save updated cache to disk
        if cache_updated:
            try:
                os.makedirs(os.path.dirname(cache_path), exist_ok=True)
                with open(cache_path, 'w') as f:
                    json.dump(image_cache, f)
                logger.info(f"Saved {len(image_cache)} image embeddings to cache.")
            except Exception as cache_err:
                logger.warning(f"Could not save image embeddings cache: {cache_err}")
                
        logger.info(f"Training complete. {len(embeddings_db)} employees in database")
        return embeddings_db
    
    def save_embeddings(self, save_path: str):
        """Save embeddings database to file"""
        try:
            save_path = os.path.abspath(save_path).replace('\\', '/')
            # Convert numpy arrays to lists for JSON serialization
            embeddings_json = {
                emp_id: embedding.tolist() 
                for emp_id, embedding in self.embeddings_db.items()
            }
            
            temporary_path = None
            try:
                with tempfile.NamedTemporaryFile(mode='w', dir=os.path.dirname(save_path), delete=False) as f:
                    temporary_path = f.name
                    json.dump(embeddings_json, f)
                for attempt in range(5):
                    try:
                        os.replace(temporary_path, save_path)
                        break
                    except PermissionError:
                        if attempt == 4:
                            raise
                        time.sleep(0.05 * (attempt + 1))
            finally:
                if temporary_path and os.path.exists(temporary_path):
                    os.unlink(temporary_path)

            logger.info(f"Embeddings saved to {save_path}")
            return True
        except Exception as e:
            logger.error(f"Failed to save embeddings: {e}")
            return False

    def load_embeddings(self, load_path: str):
        """Load embeddings database from file"""
        try:
            load_path = os.path.abspath(load_path).replace('\\', '/')
            with open(load_path, 'r') as f:
                embeddings_json = json.load(f)
            
            # Convert lists back to numpy arrays
            self.embeddings_db = {
                emp_id: np.array(embedding)
                for emp_id, embedding in embeddings_json.items()
            }
            
            logger.info(f"Loaded embeddings for {len(self.embeddings_db)} employees from {load_path}")
        except Exception as e:
            logger.error(f"Failed to load embeddings: {e}")
    
    def recognize_face(self, image_path_or_data, threshold: float = 0.51) -> Optional[Tuple[str, float]]:
        """
        Recognize employee from image
        
        Args:
            image_path_or_data: Path to image, base64 data, or numpy BGR image array
            threshold: Cosine similarity threshold (0-1). Higher = stricter matching
            
        Returns:
            Tuple of (employee_id, confidence) or None if no match found
        """
        if not self.embeddings_db:
            logger.warning("No embeddings database loaded")
            return None
        
        # Extract embedding from input image
        input_embedding = self.extract_face_embedding(image_path_or_data, raise_errors=True)
        if input_embedding is None:
            logger.warning("Could not extract embedding from input image")
            return None
        
        # Normalize embedding
        input_embedding = input_embedding / np.linalg.norm(input_embedding)
        
        # Find best match using cosine similarity
        best_match = None
        best_score = 0
        
        for emp_id, emp_embedding in self.embeddings_db.items():
            # Cosine similarity
            similarity = np.dot(input_embedding, emp_embedding)
            
            if similarity > best_score:
                best_score = similarity
                best_match = emp_id
        
        if best_score >= threshold:
            base_match = self.strip_prototype_suffix(best_match)
            logger.info(f"Face recognized: {base_match} (confidence: {best_score:.3f})")
            return (base_match, float(best_score))
        else:
            logger.info(f"No match found (best score: {best_score:.3f}, threshold: {threshold})")
            return None
    
    def get_all_embeddings_info(self) -> Dict:
        """Get info about loaded embeddings database"""
        return {
            'model_name': self.model_name,
            'employees_count': len(self.embeddings_db),
            'employee_ids': list(self.embeddings_db.keys()),
            'timestamp': datetime.now().isoformat()
        }


# Global model instance
face_model = None


def initialize_model(model_name: str = 'buffalo_l') -> FaceRecognitionModel:
    """Initialize the face recognition model (singleton, with warm-up)."""
    global face_model
    if face_model is None:
        face_model = FaceRecognitionModel(model_name=model_name)
        face_model.warm_up()  # Pre-JIT both detectors to avoid first-frame spike
    return face_model


def main():
    """CLI for testing face recognition"""
    import argparse
    
    parser = argparse.ArgumentParser(description='InsightFace Face Recognition Service')
    parser.add_argument('--train', type=str, help='Train embeddings from directory')
    parser.add_argument('--recognize', type=str, help='Recognize face in image')
    parser.add_argument('--save', type=str, help='Save embeddings to file')
    parser.add_argument('--load', type=str, help='Load embeddings from file')
    parser.add_argument('--threshold', type=float, default=0.51, help='Recognition threshold')
    parser.add_argument('--model', type=str, default='buffalo_l', help='Model name')
    
    args = parser.parse_args()
    
    # Initialize model
    model = initialize_model(args.model)
    
    if args.train:
        logger.info(f"Training embeddings from {args.train}")
        embeddings = model.train_employee_embeddings(args.train)
        logger.info(f"Trained embeddings for {len(embeddings)} employees")
        
        if args.save:
            model.save_embeddings(args.save)
    
    if args.load:
        logger.info(f"Loading embeddings from {args.load}")
        model.load_embeddings(args.load)
    
    if args.recognize:
        logger.info(f"Recognizing face in {args.recognize}")
        result = model.recognize_face(args.recognize, threshold=args.threshold)
        if result:
            emp_id, confidence = result
            logger.info(f"Recognized: {emp_id} ({confidence:.3f})")
        else:
            logger.info("No match found")
    
    # Print model info
    logger.info(json.dumps(model.get_all_embeddings_info(), indent=2))


if __name__ == '__main__':
    main()
