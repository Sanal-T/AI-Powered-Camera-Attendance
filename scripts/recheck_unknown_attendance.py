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


def inspect_clip(model, raw_path, video_path, matrix, ids, audit):
    raw = cv2.imread(raw_path)
    if raw is None:
        audit["reason"] = "unreadable saved crop"
        return None
    # The stored crop is tight; pad it to let the detector recover landmarks.
    pad = max(raw.shape[:2]) // 4
    crop = cv2.copyMakeBorder(raw, pad, pad, pad, pad, cv2.BORDER_REPLICATE)
    faces, pixels = model.detect_faces(crop)
    if len(faces) != 1:
        audit["reason"] = "saved crop did not yield exactly one face"
        return None
    face = model.extract_embedding_for_face(pixels, faces[0])
    anchor = unit(face.embedding) if face.embedding is not None else None
    if anchor is None:
        audit["reason"] = "unusable saved face embedding"
        return None

    capture = cv2.VideoCapture(video_path)
    samples = []
    audit.update(frames_read=0, frames_with_faces=0, anchored_frames=0,
                 best_anchor_similarity=None, best_anchor_face_width=None,
                 ambiguous_frames=0, anchor_gallery_score=float(np.max(matrix @ anchor)),
                 crop_size=list(raw.shape[:2]))
    try:
        stride = max(1, int(np.ceil(capture.get(cv2.CAP_PROP_FRAME_COUNT) / 180)))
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
            for face in faces:
                if min(face.bbox[2:] - face.bbox[:2]) < 22:
                    continue
                fitted = model.extract_embedding_for_face(pixels, face)
                vector = unit(fitted.embedding) if fitted.embedding is not None else None
                if vector is not None:
                    candidates.append((float(vector @ anchor), vector, int(face.bbox[2] - face.bbox[0])))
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
    finally:
        capture.release()
    if not audit["frames_read"]:
        audit["reason"] = "no readable video frames"
        return None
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
