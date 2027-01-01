"""Archive configured gate video independently of attendance."""
import json
import logging
import msvcrt
import re
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path

import imageio_ffmpeg

ROOT = Path(__file__).resolve().parents[1]
ARCHIVE = ROOT / "morning-recordings"
EVENING_ARCHIVE = ROOT / "evening-recordings"
IST = timezone(timedelta(hours=5, minutes=30))
LOGGER = logging.getLogger("morning_recorder")


@contextmanager
def exclusive_run(name):
    with (ARCHIVE / name).open("a+b") as lock:
        lock.seek(0)
        try:
            msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
        except OSError:
            yield False
            return
        yield True


def record(camera_id, camera, deadline, folder):
    name = re.sub(r"[^\w -]", "_", camera["name"]).strip() or "Camera"
    safe_id = re.sub(r"[^\w-]", "_", camera_id)
    dest = folder / f"{name} ({safe_id})"
    dest.mkdir(parents=True, exist_ok=True)
    while time.time() < deadline:
        start = datetime.now(IST)
        pattern = dest / (start.strftime("%H-%M-%S") + "_%03d.mp4")
        cmd = [imageio_ffmpeg.get_ffmpeg_exe(), "-nostdin", "-hide_banner", "-loglevel", "error",
               "-rtsp_transport", "tcp", "-timeout", "5000000", "-i", camera["source"],
               "-map", "0:v:0", "-c:v", "copy", "-an", "-t", str(max(1, deadline-time.time())),
               "-f", "segment", "-segment_time", "300", "-reset_timestamps", "1",
               "-segment_format_options", "movflags=frag_keyframe+empty_moov+default_base_moof",
               str(pattern)]
        try:
            subprocess.run(cmd, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                           stderr=subprocess.DEVNULL, timeout=max(1, deadline-time.time()+2),
                           check=True, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        except (OSError, subprocess.SubprocessError) as exc:
            if time.time() < deadline:
                LOGGER.warning("%s recording interrupted (%s)", name, type(exc).__name__)
        if time.time() < deadline:
            time.sleep(min(1, deadline-time.time()))


def prune(folder, now):
    for clip in folder.glob("????-??-??/*/*.mp4"):
        if clip.stat().st_mtime <= now - 48*3600:
            clip.unlink(missing_ok=True)
            for directory in (clip.parent, clip.parent.parent):
                if directory.exists() and not any(directory.iterdir()):
                    directory.rmdir()


def record_window(evening=False):
    now = datetime.now(IST)
    start = now.replace(hour=17 if evening else 6, minute=0 if evening else 30,
                        second=0, microsecond=0)
    end = start + timedelta(minutes=90 if evening else 160)
    folder = EVENING_ARCHIVE if evening else ARCHIVE
    if not start <= now < end or (ARCHIVE / "paused.txt").exists():
        return
    # The original scheduled task is also an interactive fallback.
    with exclusive_run("recording.lock") as acquired:
        if not acquired:
            return
        cameras = json.loads((ROOT / "data/camera_configs.json").read_text(encoding="utf-8"))
        if evening:
            cameras = {key: camera for key, camera in cameras.items()
                       if camera["name"] in ("Gate 1 Exit", "Gate 2 Exit") and camera["event_type"] == "exit"}
        LOGGER.info("%s recording started for %d cameras at %s IST (scheduled %s)",
                    "Evening" if evening else "Morning", len(cameras), now.strftime("%H:%M:%S"), start.strftime("%H:%M"))
        with ThreadPoolExecutor(max_workers=max(1, len(cameras))) as pool:
            jobs = [pool.submit(record, key, camera, end.timestamp(), folder / start.date().isoformat())
                    for key, camera in cameras.items()]
            for job in jobs:
                job.result()


def main():
    ARCHIVE.mkdir(exist_ok=True)
    if "--evening" in sys.argv:
        EVENING_ARCHIVE.mkdir(exist_ok=True)
        logging.basicConfig(filename=EVENING_ARCHIVE / "recorder.log", level=logging.INFO,
                            format="%(asctime)s %(levelname)s %(message)s")
        prune(EVENING_ARCHIVE, time.time())
        record_window(evening=True)
        return
    logging.basicConfig(filename=ARCHIVE / "recorder.log", level=logging.INFO,
                        format="%(asctime)s %(levelname)s %(message)s")
    if "--watch" not in sys.argv:
        prune(ARCHIVE, time.time())
        record_window()
        return

    with exclusive_run("watcher.lock") as acquired:
        if not acquired:
            return
        LOGGER.info("Boot recorder watcher started")
        last_pruned_day = None
        while True:
            try:
                today = datetime.now(IST).date()
                if today != last_pruned_day:
                    prune(ARCHIVE, time.time())
                    last_pruned_day = today
                record_window()
            except Exception:
                LOGGER.exception("Morning recorder attempt failed")
            time.sleep(5)


if __name__ == "__main__":
    main()
