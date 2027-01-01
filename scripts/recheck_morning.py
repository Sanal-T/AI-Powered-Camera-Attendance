"""Offline gate review. No camera connections or attendance database writes."""
import contextlib
import json
import os
import subprocess
import sys
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

import psutil

os.environ.update(ATTENDANCE_ARCHIVE_WORKER="1", ATTENDANCE_RECHECK_CPU_ONLY="1",
                  OPENBLAS_NUM_THREADS="1", OMP_NUM_THREADS="1", MKL_NUM_THREADS="1",
                  OPENCV_FFMPEG_THREADS="1")
if __name__ == "__main__":
    process = psutil.Process()
    process.nice(psutil.IDLE_PRIORITY_CLASS if os.name == "nt" else 15)
    if os.name == "nt":
        process.ionice(psutil.IOPRIO_VERYLOW)
        process.cpu_affinity(process.cpu_affinity()[-2:])

import cv2
import imageio_ffmpeg
import numpy as np
import requests
from recheck_unknown_attendance import GALLERY, initialize_model, unanimous_match, unit
from cctv_processor import _CAMERA_PUNCH_BOXES, _line_y_at_x, _gate2_approach, _arrow_alignment

ROOT = GALLERY.parents[1]
IST = timezone(timedelta(hours=5, minutes=30))
EXIT_RULES = {
    "gate 1 exit": _CAMERA_PUNCH_BOXES["gate 1 exit"],
    # Same doorway start and foot zone as CCTVStreamProcessor._evaluate_gate2_exit.
    "gate 2 exit": dict(event="exit", line_norm=((.28, .8741), (.62, .8741)),
                       start_x_range=(.25, .60), max_start_y_frac=.80,
                       min_drop_frac=.10, arrow_norm=((.45, .70), (.45, .94)),
                       min_arrow_cos=.35),
}


def tracking_delayed():
    url = os.environ.get("FACE_RECOGNITION_URL", "http://127.0.0.1:5000")
    try:
        cameras = requests.get(url.rstrip("/") + "/api/cctv/status", timeout=2).json()["cameras"]
        return any(c["running"] and c["last_frame_time"] - c["last_tracked_frame_time"] > 3
                   for c in cameras.values())
    except (requests.RequestException, ValueError, KeyError, TypeError, AttributeError):
        return True


def yield_to_live():
    while (psutil.cpu_percent() >= 75 or psutil.virtual_memory().available < 3 * 1024**3
           or tracking_delayed()):
        time.sleep(3)


def crossed(track, cfg, w, h):
    poses = track["approach_poses"]
    _, (x, y), _ = poses[-1]
    left, right = cfg["line_norm"]
    if not left[0] <= x/w <= right[0] or y < _line_y_at_x(cfg["line_norm"], w, h, x):
        return False
    if cfg.get("event") != "exit":
        return _gate2_approach(track, w, h, cfg) is not None
    if not track.get("current_pose_body") or len(poses) < 3 or y < max(p[1][1] for p in poses) - .03*h:
        return False
    # Require a measured approach from the doorway and movement along the exit arrow.
    left, right = cfg["start_x_range"]
    for i, (_, (sx, sy), chest) in enumerate(poses[:-2]):
        if not left*w <= sx <= right*w or sy > h*cfg["max_start_y_frac"]:
            continue
        if y-sy < h*cfg["min_drop_frac"] or poses[-1][2]-chest < .02*h:
            continue
        if _arrow_alignment(cfg["arrow_norm"], w, h, x-sx, y-sy)[0] < cfg["min_arrow_cos"]:
            continue
        if any(sy+.015*h <= py <= y-.015*h for _, (_, py), _ in poses[i+1:-1]):
            return True
    return False


def observe(model, frame, stamp, tracks, gate, source, offset):
    h, w = frame.shape[:2]
    cfg = EXIT_RULES[gate.lower()] if gate.endswith("Exit") else _CAMERA_PUNCH_BOXES[gate.lower()]
    poses = [p for p in model.detect_poses(frame, conf=.35)
             if .2*w < p["head_point"][0] < .8*w and not p["is_seated"]]
    # Only associate mutually nearest heads. Break ambiguous tracks in a crowd.
    previous = [t for t in tracks if stamp - t["last"] <= 1.0]
    distances = np.array([[np.linalg.norm(np.subtract(p["head_point"], t["head"])) / h
                           for t in previous] for p in poses])
    # Use a shared doorway crop so two walkers cannot both claim one face.
    by_pose = {}
    if poses and gate == "Gate 1 Entry":
        x = int(.24*w)
        crop = frame[:int(.85*h), x:w-x]
        faces, pixels = model.detect_faces(crop)
        scale = crop.shape[1]/pixels.shape[1]
        for face in faces:
            box = face.bbox * scale + [x, 0, x, 0]
            if box[2]-box[0] < 24 or face.det_score < .48:
                continue
            center = (box[:2]+box[2:])/2
            near = sorted((np.linalg.norm(center-p["head_point"]), i) for i, p in enumerate(poses))
            distance, closest = near[0]
            if distance > max(32, box[2]-box[0]) or (len(near)>1 and near[1][0]-distance < 18):
                continue
            by_pose.setdefault(closest, []).append(face)
    for i, pose in enumerate(poses):
        face = None
        vector = None
        if gate != "Gate 1 Entry":
            candidate, pixels, box = model.detect_face_in_pose_crop(frame, pose)
            if candidate is not None and box[2]-box[0] >= 24:
                center = (box[:2]+box[2:])/2
                near = [np.linalg.norm(center-p["head_point"]) for p in poses]
                if near[i] <= max(32, box[2]-box[0]) and sum(d < near[i]+18 for d in near) == 1:
                    face = candidate
        elif len(by_pose.get(i, [])) == 1:
            face = by_pose[i][0]
        if face is not None:
            embedding = model.extract_embedding_for_face(pixels, face).embedding
            vector = unit(embedding) if embedding is not None else None
        track = None
        if previous:
            j = distances[i].argmin()
            distance = distances[i, j]
            if (distance < .16 and np.count_nonzero(distances[i] < distance+.03) == 1
                    and np.count_nonzero(distances[:, j] < distance+.03) == 1):
                candidate = previous[j]
                last_face = candidate.get("last_face")
                if stamp-candidate["last"] <= .55 or (
                    vector is not None and last_face is not None
                    and stamp-last_face[0] <= 1.2 and vector @ last_face[1] >= .65
                ):
                    track = candidate
        if track is None:
            track = dict(approach_poses=[], current_pose_body=True, samples=[], crossing=None)
            tracks.append(track)
        track.update(last=stamp, head=pose["head_point"])
        history = track["approach_poses"]
        history.append((stamp, pose["feet_point"], pose["chest_point"][1]))
        history[:] = [item for item in history if stamp-item[0] <= 2.5]
        if not track["crossing"] and crossed(track, cfg, w, h):
            track["crossing"] = (stamp, source, offset)
            if gate == "Gate 1 Entry":
                track["crossing_head"] = pose["head_point"]
        if track["crossing"] and stamp-track["crossing"][0] > 1.5:
            continue
        if vector is not None:
            track["last_face"] = (stamp, vector)
            samples = track["samples"]
            samples[:] = [(at, v) for at, v in samples if stamp-at <= 4]
            if all(vector @ v < .995 for _, v in samples):
                samples.append((stamp, vector))


def decide(track, gate, matrix, ids):
    stamp, path, offset = track["crossing"]
    samples = [(at, v) for at, v in track["samples"] if stamp-2.5 <= at <= stamp+1.5]
    audit = dict(gate=gate, segment=path.name, offset=round(offset, 3),
                 timestamp=datetime.fromtimestamp(stamp, IST).isoformat(timespec="milliseconds"))
    match = unanimous_match([matrix @ v for _, v in samples], ids, audit)
    if match and match[0].startswith("unmapped:"):
        audit["reason"] = "unmapped face"
    elif match:
        # Require the matching face at the line, not only earlier in the approach.
        near = [v for at, v in samples if abs(at-stamp) <= 1]
        refs = matrix[np.array(ids) == match[0]]
        if near and max(float(np.max(refs @ v)) for v in near) >= .40:
            audit.update(employeeId=match[0], confidence=match[1])
        else:
            audit["reason"] = "identity uncertain at crossing"
    return audit


def review_crossing(model, track, gate, matrix, ids):
    event = decide(track, gate, matrix, ids)
    if gate != "Gate 1 Entry" or event["reason"] not in (
            "below employee threshold", "insufficient qualifying frames", "no distinct anchored face samples"):
        return event

    # Replay only this unresolved crossing at native frame rate. Keep the original timestamp.
    stamp, path, offset = track["crossing"]
    replay = []
    cap = cv2.VideoCapture(str(path), cv2.CAP_FFMPEG, [cv2.CAP_PROP_N_THREADS, 1])
    try:
        fps = cap.get(cv2.CAP_PROP_FPS)
        if not 1 <= fps <= 120:
            return event
        first = max(0, round((offset - 2.5) * fps))
        if not cap.set(cv2.CAP_PROP_POS_FRAMES, first):
            return event
        for index in range(first, int((offset + 1.5) * fps) + 1):
            if (index - first) % round(fps) == 0:
                yield_to_live()
            ok, frame = cap.read()
            if not ok:
                break
            frame_height = frame.shape[0]
            observe(model, frame, stamp + (index / fps - offset), replay, gate, path, index / fps)
    except cv2.error:
        return event
    finally:
        cap.release()

    crossings = [t for t in replay if t["crossing"] and abs(t["crossing"][0] - stamp) <= .35]
    if len(crossings) != 1:
        return event
    candidate = crossings[0]
    if np.linalg.norm(np.subtract(candidate["crossing_head"], track["crossing_head"])) > .08 * frame_height:
        return event
    # Retain distinct original votes so replay cannot erase a conflicting identity.
    samples = candidate["samples"]
    for at, vector in track["samples"]:
        if all(vector @ other < .995 for _, other in samples):
            samples.append((at, vector))
    return decide(dict(track, samples=samples), gate, matrix, ids)


def scan(model, files, gate, start, matrix, ids, duration=1800, checkpoint=None):
    tracks, events, segments, errors = [], [], [], []
    previous = None
    active_until = 0
    next_check = 0
    last = start
    first_index = 0
    fingerprint = [[p.name, p.stat().st_size, p.stat().st_mtime_ns] for p in files]
    if checkpoint and checkpoint.exists():
        try:
            saved = json.loads(checkpoint.read_text(encoding="utf8"))
            if saved.get("files") == fingerprint:
                if saved.get("complete"):
                    return saved["report"]
                # Replay the last completed segment to reconstruct tracks at its boundary.
                first_index = saved["index"]
                last = saved["last_before"]
                segments = saved["segments"][:-1]
                errors = saved["errors"][:saved["error_count_before"]]
                events = [e for e in saved["events"]
                          if datetime.fromisoformat(e["timestamp"]).timestamp() < saved["begin"]]
        except (OSError, ValueError, KeyError, TypeError):
            first_index, last = 0, start
            events, segments, errors = [], [], []

    def save_progress(value):
        if checkpoint:
            checkpoint.parent.mkdir(parents=True, exist_ok=True)
            temporary = checkpoint.with_suffix(".tmp")
            temporary.write_text(json.dumps({"files": fingerprint, **value}, allow_nan=False), encoding="utf8")
            temporary.replace(checkpoint)

    def expire(now):
        for track in tracks[:]:
            if now-track["last"] > 1.0 or (track["crossing"] and now-track["crossing"][0] > 1.5):
                if track["crossing"]:
                    events.append(review_crossing(model, track, gate, matrix, ids))
                tracks.remove(track)

    for file_index, path in enumerate(files[first_index:], first_index):
        cap = cv2.VideoCapture(str(path), cv2.CAP_FFMPEG, [cv2.CAP_PROP_N_THREADS, 1])
        try:
            fps, count = cap.get(5), int(cap.get(7))
            if not cap.isOpened() or not 1 <= fps <= 120 or count <= 0:
                errors.append(path.name + " unreadable")
                continue
            # FFmpeg closes each segment at its last frame. Discard copied or mistimed files.
            end = path.stat().st_mtime
            begin = end-count/fps
            if begin < start-3 or end > start+duration+5 or begin < last-3:
                errors.append(path.name + " inconsistent recording time")
                continue
            last_before, error_count_before = last, len(errors)
            if begin-last > 5:
                errors.append(f"{begin-last:.1f}s missing before {path.name}")
            last = end
            step = max(1, round(fps/6))
            index = 0
            while cap.grab():
                index += 1
                if (index-1) % step:
                    continue
                if (index-1) % (step*6) == 0 and time.monotonic() >= next_check:
                    yield_to_live()
                    next_check = time.monotonic() + 5
                ok, frame = cap.retrieve()
                if not ok:
                    errors.append(path.name + " decode failed")
                    break
                offset = (index-1)/fps
                stamp = begin+offset
                expire(stamp)
                small = cv2.resize(frame, (256,144), interpolation=cv2.INTER_AREA)
                gray = cv2.cvtColor(small[:, 58:198], cv2.COLOR_BGR2GRAY)
                moving = previous is None or np.mean(cv2.absdiff(gray, previous) > 22) > .008
                previous = gray
                if moving:
                    active_until = stamp + .7
                if stamp <= active_until:
                    observe(model, frame, stamp, tracks, gate, path, offset)
            segments.append(dict(file=path.name, frames=index, seconds=round(index/fps, 2)))
            if index < count-2:
                errors.append(path.name + " truncated")
            save_progress(dict(index=file_index, last_before=last_before, begin=begin,
                               error_count_before=error_count_before, segments=segments,
                               errors=errors, events=events))
        finally:
            cap.release()
    expire(float("inf"))
    if last < start+duration-5:
        errors.append(f"{start+duration-last:.1f}s missing at end")
    report = dict(gate=gate, segments=segments, errors=errors, events=events)
    save_progress(dict(complete=True, report=report))
    return report


def review(request):
    cv2.setNumThreads(1)
    yield_to_live()
    model = initialize_model()
    model.load_pose_model()
    if not model.pose_session or model.pose_session.get_providers() != ["CPUExecutionProvider"]:
        raise RuntimeError("CPU pose model unavailable")
    gallery = json.loads(GALLERY.read_text(encoding="utf8"))
    matrix = np.stack([unit(np.asarray(v, dtype=np.float32)) for v in gallery.values()])
    ids = [request["aliases"].get(k, "unmapped:"+k) for k in gallery]
    day = request["date"]
    evening = request.get("direction") == "exit"
    start = datetime.fromisoformat(day+("T17:00:00" if evening else "T06:30:00")).replace(tzinfo=IST).timestamp()
    duration = 5400 if evening else 160 * 60
    period = "evening" if evening else "morning"
    role = "Exit" if evening else "Entry"
    reports = []
    sources = {}
    for gate in (f"Gate 1 {role}", f"Gate 2 {role}"):
        files = sorted((ROOT/f"{period}-recordings"/day).glob(gate+" (*)/*.mp4"))
        sources.update({(gate, p.name): p for p in files})
        checkpoint = ROOT / f"{period}-recordings" / "review-progress" / f"{day}-{gate.replace(' ', '-')}.json"
        reports.append(scan(model, files, gate, start, matrix, ids, duration, checkpoint))
    eligible = request["eligible"]
    for event in sorted([e for r in reports for e in r["events"]], key=lambda e:e["timestamp"], reverse=evening):
        employee = event.get("employeeId")
        if not employee or employee not in eligible or not employee.replace("_", "").replace("-", "").isalnum():
            continue
        at = round(datetime.fromisoformat(event["timestamp"]).timestamp()*1000)
        if not start*1000 <= at < (start+duration)*1000:
            continue
        if (evening and at < eligible[employee]) or (not evening and at >= eligible[employee]):
            continue
        source = sources[event["gate"], event["segment"]]
        clip = ROOT/"public/uploads/camera_videos"/f"video_{at}_{employee}_{period}.mp4"
        clip.parent.mkdir(exist_ok=True, parents=True)
        if not clip.exists():
            temp = clip.with_suffix(".part.mp4")
            subprocess.run([imageio_ffmpeg.get_ffmpeg_exe(), "-nostdin", "-loglevel", "error",
                            "-y", "-ss", str(max(0, event["offset"]-3)), "-i", str(source),
                            "-t", "7", "-an", "-c:v", "copy", "-movflags", "+faststart", str(temp)],
                           timeout=45, check=True)
            temp.replace(clip)
        check = cv2.VideoCapture(str(clip))
        try:
            if not check.read()[0]:
                raise ValueError(f"Unreadable recovery clip {clip.name}")
        finally:
            check.release()
        event["videoUrl"] = "/uploads/camera_videos/"+clip.name
        del eligible[employee]
    return reports


if __name__ == "__main__":
    from morning_recorder import exclusive_run, ARCHIVE
    ARCHIVE.mkdir(exist_ok=True)
    with contextlib.redirect_stdout(sys.stderr):
        with exclusive_run("review.lock") as acquired:
            if not acquired:
                raise RuntimeError("Another archive review is running")
            result = review(json.load(sys.stdin))
    json.dump(result, sys.stdout, allow_nan=False)
