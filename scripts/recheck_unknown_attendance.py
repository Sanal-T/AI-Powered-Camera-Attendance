"""CPU-only second pass over saved crossing clips, anchored to the event face."""
import contextlib
import json
import os
import sys
from pathlib import Path

os.environ["ATTENDANCE_RECHECK_CPU_ONLY"] = "1"
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import cv2
import numpy as np

from face_recognition_service import initialize_model

THRESHOLD = 0.40
MARGIN = 0.035
GALLERY = Path(__file__).resolve().parents[1] / "data" / "employee_embeddings.json"


def unit(vector):
    norm = np.linalg.norm(vector)
    return vector / norm if np.isfinite(norm) and norm > 0 else None


def unanimous_match(scores, ids, audit=None):
    audit = {} if audit is None else audit
    audit.update(distinct_samples=len(scores), qualified_frames=0, above_threshold=0, best_score=None)
    votes = []
    for row in scores:
        # Group reference aliases belonging to the same employee.
        by_employee = {}
        for key, score in zip(ids, row):
            by_employee[key] = max(by_employee.get(key, -1.0), float(score))
        ranked = sorted(by_employee.items(), key=lambda item: item[1], reverse=True)
        if ranked:
            score = ranked[0][1]
            audit["best_score"] = max(score, audit["best_score"] or -1)
            audit["above_threshold"] += int(score >= THRESHOLD)
        if len(ranked) >= 2 and ranked[0][1] >= THRESHOLD and ranked[0][1] - ranked[1][1] >= MARGIN:
            votes.append(ranked[0])
    audit["qualified_frames"] = len(votes)
    audit["reason"] = ("conflicting employee votes" if len({k for k, _ in votes}) > 1 else
                       "no distinct anchored face samples" if not scores else
                       "below employee threshold" if not audit["above_threshold"] else
                       "insufficient qualifying frames")
    if len(votes) >= 3 and len({key for key, _ in votes}) == 1:
        audit["reason"] = "face consensus"
        return votes[0][0], float(np.median([score for _, score in votes]))
    return None


def linked_video_faces(video_faces, anchor_frame, anchor_face):
    """Follow the crop-matched face while its position is unambiguous."""
    linked = {anchor_frame: anchor_face}
    for direction in (-1, 1):
        previous = anchor_face[1]
        previous_index = anchor_frame
        velocity = np.zeros(2)
        missed = 0
        for index in range(anchor_frame + direction, -1 if direction < 0 else len(video_faces), direction):
            elapsed = abs(index - previous_index)
            predicted = previous + np.tile(velocity * elapsed, 2)
            matches = [candidate for candidate in video_faces[index]
                       if max(face_overlap(previous, candidate[1]), face_overlap(predicted, candidate[1])) >= 0.30]
            if len(matches) > 1:
                break
            if not matches:
                missed += 1
                if missed > 1:
                    break
                continue
            missed = 0
            linked[index] = matches[0]
            box = matches[0][1]
            velocity = ((box[:2] + box[2:]) - (previous[:2] + previous[2:])) / (2 * elapsed)
            previous, previous_index = box, index
    return linked


def face_overlap(first, second):
    overlap = np.maximum(0, np.minimum(first[2:], second[2:]) - np.maximum(first[:2], second[:2]))
    intersection = float(np.prod(overlap))
    union = float(np.prod(first[2:] - first[:2]) + np.prod(second[2:] - second[:2])) - intersection
    return intersection / union if union > 0 else 0.0


def inspect_clip(model, raw_path, video_path, matrix, ids, audit, sample_fps=None):
    raw = cv2.imread(raw_path)
    if raw is None:
        audit["reason"] = "unreadable saved crop"
        return None
    # The stored crop is tight; pad it to let the detector recover landmarks.
    pad = max(raw.shape[:2]) // 4
    crop = cv2.copyMakeBorder(raw, pad, pad, pad, pad, cv2.BORDER_REPLICATE)
    faces, pixels = model.detect_faces(crop)
    anchor = None
    if len(faces) == 1:
        face = model.extract_embedding_for_face(pixels, faces[0])
        if face.embedding is not None:
            anchor = unit(face.embedding)

    # A crop can be too tight or blurred for landmarks but still match its clip pixels.
    template = cv2.resize(cv2.cvtColor(raw, cv2.COLOR_BGR2GRAY), (48, 48)) if anchor is None else None
    usable_template = template is not None and template.std() > 0
    video_faces = []
    fallback_anchor = None
    best_crop_score = 0.0
    capture = cv2.VideoCapture(video_path)
    samples = []
    audit.update(frames_read=0, frames_with_faces=0, anchored_frames=0,
                 best_anchor_similarity=None, best_anchor_face_width=None,
                 ambiguous_frames=0, anchor_gallery_score=float(np.max(matrix @ anchor)) if anchor is not None else None,
                 crop_size=list(raw.shape[:2]))
    try:
        stride = max(1, int(np.ceil(capture.get(cv2.CAP_PROP_FRAME_COUNT) / 180)))
        if sample_fps:
            stride = max(stride, round(capture.get(cv2.CAP_PROP_FPS) / sample_fps))
        for index in range(180 * stride):
            if not capture.grab():
                break
            if index % stride:
                continue
            ok, frame = capture.retrieve()
            if not ok:
                continue
            faces, pixels = model.detect_faces(frame)
            audit["frames_read"] += 1
            audit["frames_with_faces"] += int(bool(len(faces)))
            candidates = []
            crop_matches = []
            for face in faces:
                if min(face.bbox[2:] - face.bbox[:2]) < 22:
                    continue
                fitted = model.extract_embedding_for_face(pixels, face)
                vector = unit(fitted.embedding) if fitted.embedding is not None else None
                if vector is None:
                    continue
                x1, y1, x2, y2 = map(int, face.bbox)
                candidate = (vector, face.bbox)
                candidates.append(candidate)
                if usable_template:
                    pad_x, pad_y = int((x2 - x1) * 0.15), int((y2 - y1) * 0.15)
                    roi = pixels[max(0, y1 - pad_y):y2 + pad_y, max(0, x1 - pad_x):x2 + pad_x]
                    if roi.size:
                        gray = cv2.resize(cv2.cvtColor(roi, cv2.COLOR_BGR2GRAY), (48, 48))
                        score = float(cv2.matchTemplate(gray, template, cv2.TM_CCOEFF_NORMED)[0, 0])
                        crop_matches.append((score, candidate))

            if crop_matches:
                crop_matches.sort(key=lambda item: item[0], reverse=True)
                score, candidate = crop_matches[0]
                if score > best_crop_score and (len(crop_matches) == 1 or score - crop_matches[1][0] >= 0.08):
                    best_crop_score, fallback_anchor = score, (len(video_faces), candidate)
            video_faces.append(candidates)
    finally:
        capture.release()
    if not audit["frames_read"]:
        audit["reason"] = "no readable video frames"
        return None
    if anchor is None:
        audit["best_crop_similarity"] = best_crop_score
        if best_crop_score < 0.80:
            audit["reason"] = "saved crop could not be linked to a video face"
            return None
        anchor_frame, anchor_face = fallback_anchor
        audit["anchor_source"] = "video frame matched to saved crop"
        audit["anchor_sample_index"] = anchor_frame
        audit["anchor_gallery_score"] = float(np.max(matrix @ anchor_face[0]))
        linked = linked_video_faces(video_faces, anchor_frame, anchor_face)
        audit["anchored_frames"] = len(linked)
        audit["linked_sample_indices"] = sorted(linked)
        for index in sorted(linked):
            vector = linked[index][0]
            if all(float(vector @ prior) < 0.995 for prior in samples):
                samples.append(vector)
        return unanimous_match([matrix @ sample for sample in samples], ids, audit)

    for frame_faces in video_faces:
        candidates = [(float(vector @ anchor), vector, int(box[2] - box[0])) for vector, box in frame_faces]
        candidates.sort(key=lambda item: item[0], reverse=True)
        if candidates and (audit["best_anchor_similarity"] is None or candidates[0][0] > audit["best_anchor_similarity"]):
            audit["best_anchor_similarity"] = candidates[0][0]
            audit["best_anchor_face_width"] = candidates[0][2]
        if not candidates or candidates[0][0] < 0.55:
            continue
        if len(candidates) > 1 and candidates[0][0] - candidates[1][0] < 0.08:
            audit["ambiguous_frames"] += 1
            continue
        audit["anchored_frames"] += 1
        vector = candidates[0][1]
        if all(float(vector @ prior) < 0.995 for prior in samples):
            samples.append(vector)
    return unanimous_match([matrix @ sample for sample in samples], ids, audit)


def main():
    request = json.load(sys.stdin)
    ids, gallery = [], []
    for key, values in json.loads(GALLERY.read_text(encoding="utf-8")).items():
        vector = unit(np.asarray(values, dtype=np.float32))
        if vector is not None and vector.shape == (512,):
            # Unmapped references still compete as possible runner-ups.
            ids.append(request["aliases"].get(key, "unmapped:" + key))
            gallery.append(vector)
    matrix = np.array(gallery, dtype=np.float32)
    cv2.setNumThreads(1)
    results = []
    with contextlib.redirect_stdout(sys.stderr):
        model = initialize_model()
        for job in request["jobs"]:
            try:
                audit = {}
                match = inspect_clip(model, job["face"], job["video"], matrix, ids, audit)
                results.append({"id": job["id"], "match": match, "audit": audit})
            except (cv2.error, ValueError, OSError) as error:
                print(f"Recheck {job['id']} failed: {error}", file=sys.stderr)
    json.dump(results, sys.stdout)


if __name__ == "__main__":
    main()
