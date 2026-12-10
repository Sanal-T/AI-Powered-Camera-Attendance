"""Archive the configured gate video from 08:40 to 09:10 IST, independent of attendance."""
import json
import logging
import re
import subprocess
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from pathlib import Path

import imageio_ffmpeg

ROOT = Path(__file__).resolve().parents[1]
ARCHIVE = ROOT / "morning-recordings"
IST = timezone(timedelta(hours=5, minutes=30))
LOGGER = logging.getLogger("morning_recorder")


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


def main():
    ARCHIVE.mkdir(exist_ok=True)
    logging.basicConfig(filename=ARCHIVE / "recorder.log", level=logging.INFO,
                        format="%(asctime)s %(levelname)s %(message)s")
    prune(ARCHIVE, time.time())
    now = datetime.now(IST)
    start = now.replace(hour=8, minute=40, second=0, microsecond=0)
    end = start + timedelta(minutes=30)
    if not start <= now < end or (ARCHIVE / "paused.txt").exists():
        return
    cameras = json.loads((ROOT / "data/camera_configs.json").read_text(encoding="utf-8"))
    LOGGER.info("Morning recording started for %d cameras", len(cameras))
    with ThreadPoolExecutor(max_workers=max(1, len(cameras))) as pool:
        jobs = [pool.submit(record, key, camera, end.timestamp(), ARCHIVE / start.date().isoformat())
                for key, camera in cameras.items()]
        for job in jobs:
            job.result()


if __name__ == "__main__":
    main()
