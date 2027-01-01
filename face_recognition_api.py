"""
Flask API wrapper for InsightFace Face Recognition Service
Provides HTTP endpoints for camera attendance integration
"""

import os
import json
import logging
import argparse
import threading
from flask import Flask, request, jsonify, Response
import cv2
import time
import numpy as np
from werkzeug.utils import secure_filename
import traceback
from face_recognition_service import initialize_model, FaceRecognitionModel

# Configure Flask app
app = Flask(__name__)
app.config['MAX_CONTENT_LENGTH'] = 50 * 1024 * 1024  # 50MB max
app.config['UPLOAD_FOLDER'] = os.path.join(os.path.dirname(__file__), 'uploads', 'face_training')
os.makedirs(app.config['UPLOAD_FOLDER'], exist_ok=True)

# Configure logging
logging.basicConfig(
    level=logging.INFO,
    format='[%(asctime)s] [%(levelname)s] [Flask] %(message)s'
)
logger = logging.getLogger(__name__)

# Run at NORMAL priority for reliable multi-camera face recognition latency
try:
    import psutil
    _cur_p = psutil.Process()
    _cur_p.nice(psutil.NORMAL_PRIORITY_CLASS)
    logger.info("[Optimizer] Set process priority to NORMAL for reliable attendance processing.")
except Exception:
    pass

# Initialize model
model = None
EMBEDDINGS_FILE = os.path.join(os.path.dirname(__file__), 'data', 'employee_embeddings.json')
CAMERA_CONFIGS_FILE = os.path.join(os.path.dirname(__file__), 'data', 'camera_configs.json')

camera_config_lock = threading.Lock()
training_lock = threading.Lock()

def _save_camera_config(camera_id, config):
    """Persist camera config to disk so cameras survive Python API restarts."""
    with camera_config_lock:
        configs = {}
        try:
            if os.path.exists(CAMERA_CONFIGS_FILE):
                with open(CAMERA_CONFIGS_FILE, 'r') as f:
                    configs = json.load(f)
        except Exception as e:
            logger.warning(f"Could not load camera configs (corrupted?): {e}. Initializing empty config.")
            configs = {}
        
        try:
            configs[camera_id] = config
            with open(CAMERA_CONFIGS_FILE, 'w') as f:
                json.dump(configs, f, indent=2)
        except Exception as e:
            logger.warning(f"Could not save camera config: {e}")

def _remove_camera_config(camera_id):
    """Remove a camera config from persistent storage."""
    with camera_config_lock:
        configs = {}
        try:
            if not os.path.exists(CAMERA_CONFIGS_FILE):
                return
            with open(CAMERA_CONFIGS_FILE, 'r') as f:
                configs = json.load(f)
        except Exception as e:
            logger.warning(f"Could not load camera configs (corrupted?): {e}. Resetting file.")
            configs = {}
            
        try:
            configs.pop(camera_id, None)
            with open(CAMERA_CONFIGS_FILE, 'w') as f:
                json.dump(configs, f, indent=2)
        except Exception as e:
            logger.warning(f"Could not remove camera config: {e}")

def _restore_cameras():
    """Auto-restore all previously running cameras after startup."""
    import threading, cctv_processor
    def _do_restore():
        time.sleep(2)  # Wait for model to be fully ready
        if not os.path.exists(CAMERA_CONFIGS_FILE):
            return
        try:
            with open(CAMERA_CONFIGS_FILE, 'r') as f:
                configs = json.load(f)
            for camera_id, cfg in configs.items():
                try:
                    node_server = os.environ.get('NODE_SERVER_URL', 'http://localhost:3000')
                    cctv_processor.start_cctv_thread(
                        camera_id,
                        cfg['name'],
                        cfg['source'],
                        cfg.get('site_name', 'Office'),
                        cfg.get('event_type', 'auto'),
                        max(float(cfg.get('threshold', 0.42)), 0.42),
                        node_server,
                        cfg.get('invert_direction', False),
                        cfg.get('y_line_percent'),
                        cfg.get('ignore_roi'),
                        cfg.get('punch_zone'),
                        cfg.get('dwell_seconds', 1.0),
                        cfg.get('require_face_facing', True)
                    )
                    logger.info(f"[Auto-Restore] Restarted camera: {cfg['name']}")
                except Exception as ex:
                    logger.error(f"[Auto-Restore] Failed to restore {camera_id}: {ex}")
        except Exception as e:
            logger.error(f"[Auto-Restore] Failed to read camera configs: {e}")
    threading.Thread(target=_do_restore, daemon=True).start()

def init_model():
    """Initialize face recognition model"""
    global model
    try:
        model = initialize_model(model_name='buffalo_l')
        
        # Try to load existing embeddings
        if os.path.exists(EMBEDDINGS_FILE):
            model.load_embeddings(EMBEDDINGS_FILE)
            logger.info(f"Loaded existing embeddings: {len(model.embeddings_db)} employees")
        
        return model
    except Exception as e:
        logger.error(f"Failed to initialize model: {e}")
        traceback.print_exc()
        return None


@app.route('/health', methods=['GET'])
def health_check():
    """Health check endpoint"""
    return jsonify({
        'status': 'ok',
        'model_loaded': model is not None,
        'embeddings_count': len(model.embeddings_db) if model else 0
    })


@app.route('/api/face/train', methods=['POST'])
def train_embeddings():
    """
    Train face recognition embeddings from employee images
    
    Expected request: 
    - Form data with 'images_dir' (path to employee images) or
    - Files uploaded in multipart form
    - Optional: 'force' (boolean string, 'true' to force retrain all)
    """
    try:
        if not model:
            return jsonify({'error': 'Model not initialized'}), 500
        
        # Get images directory from request (support form data, json, or default folder)
        req_json = request.get_json(silent=True) or {}
        images_dir = request.form.get('images_dir') or req_json.get('images_dir')
        force_val = str(request.form.get('force') or req_json.get('force') or 'false').lower()
        force_retrain = force_val in ('true', '1', 'yes')
        employee_id = request.form.get('employee_id') or req_json.get('employee_id')
        
        if not images_dir:
            default_d = r"D:\Whatsapp Attendance Tracking\uploads\face_training"
            default_rel = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'uploads', 'face_training')
            if os.path.exists(default_d):
                images_dir = default_d
            elif os.path.exists(default_rel):
                images_dir = default_rel
            else:
                return jsonify({'error': 'images_dir parameter required and default directory not found'}), 400

        # Auto-resolve Windows drive substitution (D: vs E:)
        if not os.path.exists(images_dir):
            if images_dir.lower().startswith('e:'):
                alt = 'd:' + images_dir[2:]
                if os.path.exists(alt):
                    images_dir = alt
            elif images_dir.lower().startswith('d:'):
                alt = 'e:' + images_dir[2:]
                if os.path.exists(alt):
                    images_dir = alt

        if not os.path.exists(images_dir):
            return jsonify({'error': f'Directory not found: {images_dir}'}), 404
        
        logger.info(f"Training embeddings from {images_dir} (force: {force_retrain}, target: {employee_id})")
        trained = False

        def save_cb():
            nonlocal trained
            os.makedirs(os.path.dirname(EMBEDDINGS_FILE), exist_ok=True)
            if not model.save_embeddings(EMBEDDINGS_FILE):
                raise OSError("Could not save training embeddings")
            trained = True

        with training_lock:
            embeddings = model.train_employee_embeddings(
                images_dir,
                force_retrain=force_retrain,
                save_callback=save_cb,
                target_employee=employee_id,
            )
            if employee_id and not trained:
                return jsonify({'error': 'No usable training images found for this employee'}), 422
            if not trained:
                save_cb()

        return jsonify({
            'success': True,
            'message': f'Trained embeddings for {len(embeddings)} employees',
            'employees': list(embeddings.keys()),
            'embeddings_saved': EMBEDDINGS_FILE
        })
    
    except Exception as e:
        logger.error(f"Training error: {e}")
        traceback.print_exc()
        return jsonify({'error': str(e)}), 500


@app.route('/api/face/recognize', methods=['POST'])
def recognize_face():
    """
    Recognize employee from camera image
    
    Expected request:
    - JSON: {'image': 'base64_image_data'} or
    - Files: {'image': file_object}
    Optional:
    - {'threshold': 0.51}
    """
    try:
        if not model:
            return jsonify({'error': 'Model not initialized'}), 500
        
        if len(model.embeddings_db) == 0:
            return jsonify({'error': 'No employee embeddings trained yet'}), 400
        
        threshold = request.form.get('threshold', None, type=float)
        if threshold is None and request.is_json:
            body = request.get_json(silent=True) or {}
            threshold = float(body.get('threshold', 0.51))
        threshold = threshold if threshold is not None else 0.51
        
        # Get image data
        image_data = None
        
        # Check for file upload
        if 'image' in request.files:
            file = request.files['image']
            # Save temporarily and process
            temp_path = os.path.join(app.config['UPLOAD_FOLDER'], 'temp_recognition.jpg')
            file.save(temp_path)
            image_data = temp_path
        
        # Check for base64 in form data
        elif 'image_base64' in request.form:
            image_data = request.form['image_base64']
        
        # Check for base64 in JSON
        elif request.is_json:
            data = request.get_json()
            if 'image' in data:
                image_data = data['image']
        
        if not image_data:
            return jsonify({'error': 'No image provided'}), 400
        
        logger.info(f"Recognizing face (threshold: {threshold})")
        
        # Recognize faces
        results = model.recognize_faces(image_data, threshold=threshold)
        
        if results:
            first_emp, first_conf = results[0]
            matches_list = [{'employee_id': emp_id, 'confidence': conf} for emp_id, conf in results]
            return jsonify({
                'success': True,
                'employee_id': first_emp,
                'confidence': first_conf,
                'matched': True,
                'matches': matches_list
            })
        else:
            return jsonify({
                'success': True,
                'matched': False,
                'message': 'No matching employee found',
                'matches': []
            })
    
    except ValueError as val_err:
        logger.warning(f"Validation error: {val_err}")
        return jsonify({
            'success': False,
            'matched': False,
            'error': str(val_err)
        }), 400
    except Exception as e:
        logger.error(f"Recognition error: {e}")
        traceback.print_exc()
        return jsonify({'error': str(e)}), 500


@app.route('/api/face/embeddings', methods=['GET'])
def get_embeddings_info():
    """Get information about loaded embeddings"""
    try:
        if not model:
            return jsonify({'error': 'Model not initialized'}), 500
        
        info = model.get_all_embeddings_info()
        return jsonify(info)
    
    except Exception as e:
        logger.error(f"Error getting embeddings info: {e}")
        return jsonify({'error': str(e)}), 500


@app.route('/api/face/save-embeddings', methods=['POST'])
def save_embeddings():
    """Manually save current embeddings to file"""
    try:
        if not model:
            return jsonify({'error': 'Model not initialized'}), 500
        
        os.makedirs(os.path.dirname(EMBEDDINGS_FILE), exist_ok=True)
        model.save_embeddings(EMBEDDINGS_FILE)
        
        return jsonify({
            'success': True,
            'message': 'Embeddings saved',
            'file': EMBEDDINGS_FILE
        })
    
    except Exception as e:
        logger.error(f"Error saving embeddings: {e}")
        return jsonify({'error': str(e)}), 500


@app.route('/api/face/load-embeddings', methods=['POST'])
def load_embeddings():
    """Load embeddings from file"""
    try:
        if not model:
            return jsonify({'error': 'Model not initialized'}), 500
        
        file_path = request.form.get('file_path', EMBEDDINGS_FILE)
        
        if not os.path.exists(file_path):
            return jsonify({'error': f'File not found: {file_path}'}), 404
        
        model.load_embeddings(file_path)
        
        return jsonify({
            'success': True,
            'message': f'Loaded embeddings for {len(model.embeddings_db)} employees',
            'employees': list(model.embeddings_db.keys())
        })
    
    except Exception as e:
        logger.error(f"Error loading embeddings: {e}")
        return jsonify({'error': str(e)}), 500


@app.route('/api/cctv/start', methods=['POST'])
def cctv_start():
    try:
        # Support both JSON and Form parameters
        data = request.get_json() if request.is_json else {}
        camera_id = data.get('camera_id') or request.form.get('camera_id')
        name = data.get('name') or request.form.get('name')
        source = data.get('source') or request.form.get('source')
        site_name = data.get('site_name') or request.form.get('site_name', 'Office')
        event_type = data.get('event_type') or request.form.get('event_type', 'auto')
        threshold = float(data.get('threshold') or request.form.get('threshold', 0.51))
        
        # invert_direction can be boolean or string 'true'/'false'
        invert_dir_val = data.get('invert_direction') or request.form.get('invert_direction', 'false')
        invert_direction = str(invert_dir_val).lower() == 'true'
        
        node_server = os.environ.get('NODE_SERVER_URL', 'http://localhost:3000')
        
        if not camera_id or not name or not source:
            return jsonify({'error': 'camera_id, name, and source are required'}), 400
        
        y_line_percent = data.get('y_line_percent') if isinstance(data, dict) else None
        ignore_roi = data.get('ignore_roi') if isinstance(data, dict) else None
        punch_zone = data.get('punch_zone') if isinstance(data, dict) else None
        dwell_seconds = float(data.get('dwell_seconds', 1.0)) if isinstance(data, dict) else 1.0
        require_face_facing = bool(data.get('require_face_facing', True)) if isinstance(data, dict) else True

        # Persist config so we can restore after restart
        _save_camera_config(camera_id, {
            'name': name, 'source': source, 'site_name': site_name,
            'event_type': event_type, 'threshold': threshold,
            'invert_direction': invert_direction,
            'y_line_percent': y_line_percent,
            'ignore_roi': ignore_roi,
            'punch_zone': punch_zone,
            'dwell_seconds': dwell_seconds,
            'require_face_facing': require_face_facing
        })

        import cctv_processor
        success = cctv_processor.start_cctv_thread(
            camera_id, name, source, site_name, event_type, threshold, node_server,
            invert_direction, y_line_percent, ignore_roi,
            punch_zone, dwell_seconds, require_face_facing
        )
        
        return jsonify({'success': success, 'message': f'CCTV thread started for camera {name}'})
    except Exception as e:
        logger.error(f"Error starting CCTV stream: {e}")
        return jsonify({'error': str(e)}), 500


@app.route('/api/cctv/stop', methods=['POST'])
def cctv_stop():
    try:
        data = request.get_json() if request.is_json else {}
        camera_id = data.get('camera_id') or request.form.get('camera_id')
        
        if not camera_id:
            return jsonify({'error': 'camera_id is required'}), 400
        
        # Remove from persistent config when explicitly stopped
        _remove_camera_config(camera_id)

        import cctv_processor
        success = cctv_processor.stop_cctv_thread(camera_id)
        
        return jsonify({'success': success, 'message': f'CCTV thread stopped for camera {camera_id}'})
    except Exception as e:
        logger.error(f"Error stopping CCTV stream: {e}")
        return jsonify({'error': str(e)}), 500


@app.route('/api/cctv/status', methods=['GET'])
def cctv_status():
    try:
        import cctv_processor
        status = cctv_processor.get_cctv_status()
        return jsonify({'success': True, 'cameras': status, 'gateDwellVersion': 3})
    except Exception as e:
        logger.error(f"Error getting CCTV status: {e}")
        return jsonify({'error': str(e)}), 500


class CameraSnapshotAccessFilter(logging.Filter):
    def filter(self, record):
        # A four-camera dashboard can write 60 successful snapshot requests per second.
        message = record.getMessage()
        return not (
            record.levelno == logging.INFO
            and '"GET /api/cctv/snapshot/' in message
            and 'HTTP/1.1" 200 ' in message
        )


logging.getLogger("werkzeug").addFilter(CameraSnapshotAccessFilter())


_snapshot_cache = {}
_snapshot_cache_lock = threading.Lock()


@app.route('/api/cctv/stream/<camera_id>', methods=['GET'])
def cctv_stream(camera_id):
    try:
        import cctv_processor
        show_lines = request.args.get('show_lines', '0') == '1'
        show_tracking = request.args.get('show_tracking', '1') == '1'
        quality = max(50, min(90, int(request.args.get('quality', 78))))
        max_w = int(request.args.get('max_width', 960))
        
        def generate_frames():
            last_sent_ft = 0.0
            last_jpeg = None
            while True:
                proc = None
                with cctv_processor.active_cameras_lock:
                    proc = cctv_processor.active_cameras.get(camera_id)

                frame = None
                cur_ft = 0.0
                cur_ft, raw_ref = proc.latest_sample if proc and proc.running else (0, None)
                fresh = raw_ref is not None and time.time() - cur_ft <= 5
                if fresh:
                    if cur_ft != last_sent_ft or last_jpeg is None:
                        if raw_ref is not None:
                            frame = raw_ref.copy()
                            if show_tracking:
                                cctv_processor.draw_live_tracking_overlay(frame, proc)
                            if show_lines:
                                cctv_processor.draw_gate_boundary_overlay(frame, proc.name, proc.event_type, getattr(proc, "punch_zone", None))

                if frame is not None:
                    sh, sw = frame.shape[:2]
                    if sw > max_w:
                        stream_frame = cv2.resize(frame, (max_w, int(sh * max_w / sw)), interpolation=cv2.INTER_LINEAR)
                    else:
                        stream_frame = frame
                    ret, jpeg = cv2.imencode('.jpg', stream_frame, [cv2.IMWRITE_JPEG_QUALITY, quality])
                    if ret:
                        last_sent_ft = cur_ft
                        last_jpeg = jpeg.tobytes()
                        yield (b'--frame\r\n'
                               b'Content-Type: image/jpeg\r\n\r\n' + last_jpeg + b'\r\n')
                elif not fresh:
                    last_jpeg = None
                    placeholder = np.zeros((360, 640, 3), dtype=np.uint8)
                    cv2.putText(placeholder, "Connecting to camera...", (150, 180), 
                                cv2.FONT_HERSHEY_SIMPLEX, 0.7, (128, 128, 128), 2)
                    ret, jpeg = cv2.imencode('.jpg', placeholder, [cv2.IMWRITE_JPEG_QUALITY, 70])
                    if ret:
                        yield (b'--frame\r\n'
                               b'Content-Type: image/jpeg\r\n\r\n' + jpeg.tobytes() + b'\r\n')
                    time.sleep(0.9)
                
                time.sleep(0.066)  # ~15 FPS stream reduces JPEG encoding load by 40%

        return Response(generate_frames(), mimetype='multipart/x-mixed-replace; boundary=frame')
    except Exception as e:
        logger.error(f"Error streaming CCTV camera {camera_id}: {e}")
        return jsonify({'error': str(e)}), 500


@app.route('/api/cctv/snapshot/<camera_id>', methods=['GET'])
def cctv_snapshot(camera_id):
    try:
        import cctv_processor
        show_lines = request.args.get('show_lines', '0') == '1'
        show_tracking = request.args.get('show_tracking', '1') == '1'
        quality = max(50, min(90, int(request.args.get('quality', 75))))
        max_w = int(request.args.get('max_width', 640))

        cache_key = (camera_id, show_lines, show_tracking, quality, max_w)
        with cctv_processor.active_cameras_lock:
            proc = cctv_processor.active_cameras.get(camera_id)

        frame = None
        frame_time, raw_ref = proc.latest_sample if proc and proc.running else (0, None)
        if raw_ref is not None and time.time() - frame_time <= 5:
            with _snapshot_cache_lock:
                cached = _snapshot_cache.get(cache_key)
                if cached and cached[0] == frame_time:
                    return Response(cached[1], mimetype='image/jpeg')
            frame = raw_ref.copy()
            if show_tracking:
                cctv_processor.draw_live_tracking_overlay(frame, proc)
            if show_lines:
                cctv_processor.draw_gate_boundary_overlay(frame, proc.name, proc.event_type, getattr(proc, "punch_zone", None))
        
        if frame is not None:
            sh, sw = frame.shape[:2]
            if sw > max_w:
                snap_frame = cv2.resize(frame, (max_w, int(sh * max_w / sw)), interpolation=cv2.INTER_LINEAR)
            else:
                snap_frame = frame
            ret, jpeg = cv2.imencode('.jpg', snap_frame, [cv2.IMWRITE_JPEG_QUALITY, quality])
            if ret:
                jpeg_bytes = jpeg.tobytes()
                with _snapshot_cache_lock:
                    _snapshot_cache[cache_key] = (frame_time, jpeg_bytes)
                return Response(jpeg_bytes, mimetype='image/jpeg')
        
        placeholder = np.zeros((360, 640, 3), dtype=np.uint8)
        cv2.putText(placeholder, "Connecting to camera...", (150, 180), 
                    cv2.FONT_HERSHEY_SIMPLEX, 0.7, (128, 128, 128), 2)
        ret, jpeg = cv2.imencode('.jpg', placeholder)
        if ret:
            return Response(jpeg.tobytes(), mimetype='image/jpeg')
        return jsonify({'error': 'Failed to generate placeholder'}), 500
    except Exception as e:
        logger.error(f"Error snapshotting CCTV camera {camera_id}: {e}")
        return jsonify({'error': str(e)}), 500



@app.route('/api/cctv/debug_tracks', methods=['GET'])
def cctv_debug_tracks():
    """Diagnostic endpoint to inspect active tracks and live detections across all cameras."""
    try:
        import cctv_processor
        data = {}
        now = time.time()
        with cctv_processor.active_cameras_lock:
            for cam_id, proc in cctv_processor.active_cameras.items():
                tracks, raw_dets, raw_t = proc.get_active_tracks() if hasattr(proc, "get_active_tracks") else ([], [], 0.0)
                data[cam_id] = {
                    "name": proc.name,
                    "running": proc.running,
                    "active_tracks_count": len(tracks),
                    "active_tracks": [
                        {
                            "tid": t.get("tid"),
                            "emp_id": t.get("emp_id"),
                            "confidence": round(t.get("confidence", 0.0), 3),
                            "age": round(t.get("age", 0.0), 2),
                            "has_body": bool(t.get("body_bboxes")),
                            "has_face": bool(t.get("bboxes")),
                            "centroids_count": len(t.get("centroids", [])),
                        }
                        for t in tracks
                    ],
                    "raw_detections_count": len(raw_dets),
                    "raw_detections_age": round(now - raw_t, 2) if raw_t > 0 else None
                }
        return jsonify({"success": True, "timestamp": now, "cameras": data})
    except Exception as e:
        return jsonify({"error": str(e)}), 500


def _watch_attendance_pipeline():
    """Let the supervisor reload a stalled shared inference pipeline."""
    from cctv_processor import get_cctv_status

    stalled_since = None
    while True:
        time.sleep(5)
        now = time.time()
        capturing = [
            cam for cam in get_cctv_status().values()
            if cam['running'] and now - cam['last_frame_time'] < 5
        ]
        # Isolated source outages already have their own reconnect loop.
        if not capturing or any(now - cam['last_tracking_time'] < 10 for cam in capturing):
            stalled_since = None
            continue
        if stalled_since is None:
            stalled_since = time.monotonic()
        elif time.monotonic() - stalled_since >= 45:
            logger.error("Capture is live but tracking stalled for all live cameras. Restarting camera service.")
            os._exit(1)


@app.route('/api/admin/restart', methods=['POST', 'GET'])
def admin_restart():
    """Cleanly exit this process so run_face_api.bat supervisor restarts it immediately."""
    logger.info("[Supervisor] Admin requested restart. Exiting process cleanly...")
    def _do_exit():
        time.sleep(0.5)
        os._exit(0)
    threading.Thread(target=_do_exit, daemon=True).start()
    return jsonify({"success": True, "message": "Server restarting in 0.5s..."})


@app.errorhandler(404)
def not_found(error):
    return jsonify({'error': 'Endpoint not found'}), 404


@app.errorhandler(500)
def server_error(error):
    logger.error(f"Server error: {error}")
    return jsonify({'error': 'Internal server error'}), 500


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description='InsightFace Face Recognition Service')
    parser.add_argument('--train', type=str, help='Train embeddings from directory')
    parser.add_argument('--force', action='store_true', help='Force retrain all employees')
    parser.add_argument('--save', type=str, default=EMBEDDINGS_FILE, help='Save embeddings to this file after training')
    parser.add_argument('--serve', action='store_true', help='Start the Flask server after initialization')
    parser.add_argument('--supervised', action='store_true', help='Recover from a stalled pipeline via an external supervisor')
    args = parser.parse_args()

    def _serve_http():
        try:
            from waitress import serve
            logger.info("Starting production Waitress WSGI server on http://0.0.0.0:5000 (threads=8)")
            serve(app, host='0.0.0.0', port=5000, threads=8, channel_timeout=30)
        except Exception as wsgi_err:
            logger.warning(f"Waitress unavailable ({wsgi_err}); falling back to threaded Flask.")
            app.run(
                host='0.0.0.0',
                port=5000,
                debug=False,
                use_reloader=False,
                threaded=True
            )

    logger.info("Initializing Face Recognition Service...")
    init_model()

    if args.train:
        if not os.path.exists(args.train):
            logger.error(f'Training directory not found: {args.train}')
            raise SystemExit(1)

        logger.info(f"Training embeddings from {args.train} (force={args.force})")

        def save_cb():
            os.makedirs(os.path.dirname(args.save), exist_ok=True)
            model.save_embeddings(args.save)

        embeddings = model.train_employee_embeddings(
            args.train,
            force_retrain=args.force,
            save_callback=save_cb
        )
        save_cb()
        logger.info(f"Training complete. Saved embeddings for {len(embeddings)} employees to {args.save}")
        if args.serve:
            _serve_http()
        raise SystemExit(0)

    # Auto-restore cameras that were running before any restart
    _restore_cameras()
    if args.supervised:
        threading.Thread(target=_watch_attendance_pipeline, daemon=True).start()
    _serve_http()
