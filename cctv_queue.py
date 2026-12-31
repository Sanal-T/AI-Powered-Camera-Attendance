import sqlite3
import json
import time
from pathlib import Path
from contextlib import closing
import requests


def connect(folder):
    folder = Path(folder)
    folder.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(folder / 'events.sqlite', timeout=10)
    db.execute('PRAGMA journal_mode=WAL')
    db.execute('PRAGMA synchronous=FULL')
    db.execute('CREATE TABLE IF NOT EXISTS events(id TEXT PRIMARY KEY, url TEXT, body TEXT, due REAL DEFAULT 0, error TEXT)')
    return db


def enqueue(folder, url, payload):
    with closing(connect(folder)) as db, db:
        db.execute('INSERT OR IGNORE INTO events(id,url,body) VALUES(?,?,?)',
                   (payload['deliveryId'], url, json.dumps(payload)))


def flush(folder):
    for file in Path(folder).glob('*.json'):
        item = json.loads(file.read_text(encoding='utf8'))
        enqueue(folder, item['url'], item['payload'])
        file.unlink()
    with closing(connect(folder)) as db:
        rows = db.execute('SELECT id,url,body FROM events WHERE due<=? ORDER BY rowid LIMIT 20', (time.time(),)).fetchall()
        for key, url, body in rows:
            try:
                response = requests.post(url, json=json.loads(body), timeout=(3, 12))
                result = response.json() if response.ok else {}
                if result.get('success') is True or result.get('status') in ('already_checked_in', 'already_checked_out', 'blocked_wrong_camera_direction'):
                    with db:
                        db.execute('DELETE FROM events WHERE id=?', (key,))
                    continue
                error = str(response.status_code)
            except (requests.RequestException, ValueError) as exc:
                error = str(exc)
            with db:
                db.execute('UPDATE events SET due=?,error=? WHERE id=?', (time.time()+15, error, key))
            if error not in ('400','404','422'):
                break
