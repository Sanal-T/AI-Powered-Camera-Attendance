"""Apply only verified results from the December 23 recovery audit through the attendance API."""
import base64
import datetime
import hashlib
import json
import time
from pathlib import Path

import requests

ROOT = Path(__file__).resolve().parents[1]
AUDIT = ROOT / "exports/attendance_recovery_audit_2026-12-23.jsonl"
RESULTS = ROOT / "exports/attendance_recovery_actions_2026-12-23.jsonl"
IST = datetime.timezone(datetime.timedelta(hours=5, minutes=30))


def instant(value):
    return datetime.datetime.fromisoformat(value.replace("Z", "+00:00"))


def auto_punch(punch):
    return (punch.get("source") == "Auto" or
            "auto check-out" in (punch.get("messageText") or "").lower() or
            "system auto-checkout" in (punch.get("messageText") or "").lower())


def recover(row):
    match = row.get("match")
    if not match or match[1] < .40 or row["audit"].get("qualified_frames", 0) < 3:
        return "unresolved"
    db = json.loads((ROOT / "data.json").read_text(encoding="utf8"))
    employee = next((e for e in db["employees"] if e["id"] == match[0] and e["status"] == "active"), None)
    detection = next((e for e in db["unknownDetections"] if e["id"] == row["id"]), None)
    if not employee or not detection:
        return "already resolved or inactive"
    if detection["timestamp"] != row["timestamp"] or detection["videoUrl"] != row["video"]:
        return "source changed"
    record = next((a for a in db["attendance"] if a["employeeId"] == employee["id"] and a["date"] == row["date"]), {})
    if record.get("isManualOverride") or record.get("status", "").lower() in ("leave", "holiday", "weekly off", "week off", "half-day leave"):
        return "protected record"
    if any(l.get("status") == "approved" and l.get("startDate", "") <= row["date"] <= l.get("endDate", "") and not l.get("isHalfDay")
           for l in (employee.get("leaveApplications") or [])):
        return "approved leave"
    at = instant(row["timestamp"])
    if row["direction"] == "entry":
        if record.get("checkIn"):
            return "already has check-in" if instant(record["checkIn"]) <= at else "earlier entry needs review"
    else:
        if not record.get("checkIn") or instant(record["checkIn"]) >= at:
            return "no earlier check-in"
        actual = [p for p in record.get("punches", []) if not auto_punch(p)]
        if actual:
            last = max(actual, key=lambda p: instant(p["time"]))
            if instant(last["time"]) >= at or (last["type"] == "out" and last.get("source") != "CCTV"):
                return "later or protected punch exists"
        if not record.get("autoCheckedOut") and record.get("checkOut"):
            if (at - instant(record["checkOut"])).total_seconds() < 45:
                return "checkout already recorded"
    if any(e.get("employeeId") == employee["id"] and e.get("eventType") == row["direction"]
           and abs((instant(e["timestamp"]) - at).total_seconds()) < 45 for e in db["cameraEvents"]):
        return "already recorded"
    video = ROOT / "public" / row["video"].lstrip("/")
    if not video.is_file():
        return "missing proof clip"
    camera = next((key for key, c in json.loads((ROOT / "data/camera_configs.json").read_text()).items()
                   if c["name"] == row["camera"] and c["event_type"] == row["direction"]), None)
    if not camera:
        return "camera unavailable"
    payload = dict(employee_id=employee["id"], confidence=match[1], camera_id=camera,
                   camera_name=row["camera"], site_name=detection.get("siteName") or "INTEREXT OFFICE",
                   event_type=row["direction"], timestamp=row["timestamp"], video_url=row["video"],
                   deliveryId=hashlib.sha256(("recovery-audit:" + row["id"]).encode()).hexdigest()[:32])
    if detection.get("imageUrl"):
        image = ROOT / "public" / detection["imageUrl"].lstrip("/")
        if image.is_file():
            payload["image_base64"] = base64.b64encode(image.read_bytes()).decode()
    response = requests.post("http://127.0.0.1:3000/api/face/cctv-event", json=payload, timeout=20)
    response.raise_for_status()
    result = response.json()
    return "recovered" if result.get("success") and result.get("attendance") else result.get("status", "not saved")


def main():
    seen = set()
    if RESULTS.exists():
        seen = {json.loads(line)["id"] for line in RESULTS.read_text(encoding="utf8").splitlines() if line}
    deadline = time.monotonic() + 3 * 3600
    while len(seen) < 86 and time.monotonic() < deadline:
        rows = AUDIT.read_text(encoding="utf8").splitlines()
        for line in rows:
            try:
                row = json.loads(line)
            except json.JSONDecodeError:
                continue
            if row["id"] in seen:
                continue
            try:
                outcome = recover(row)
            except (requests.RequestException, OSError, ValueError) as exc:
                print("Retrying", row["id"], type(exc).__name__, flush=True)
                continue
            with RESULTS.open("a", encoding="utf8") as out:
                out.write(json.dumps(dict(id=row["id"], date=row["date"], timestamp=row["timestamp"],
                                          direction=row["direction"], match=row.get("match"),
                                          outcome=outcome)) + "\n")
            seen.add(row["id"])
            if row.get("match"):
                print(row["date"], row["timestamp"], row["match"], outcome, flush=True)
        if len(seen) < 86:
            time.sleep(8)


if __name__ == "__main__":
    main()
