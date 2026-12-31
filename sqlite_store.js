const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const DATA_DIR = path.join(__dirname, 'data');
const SQLITE_PATH = path.join(DATA_DIR, 'attendance.db');

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

class SqliteStore {
  constructor(dbPath = SQLITE_PATH) {
    this.dbPath = dbPath;
    this.db = null;
    this._lastHashes = new Map();
  }

  open() {
    if (this.db) return this.db;
    ensureDataDir();
    const db = new DatabaseSync(this.dbPath);
    db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA busy_timeout = 5000;
      PRAGMA temp_store = MEMORY;
    `);
    this._initSchema(db);
    this.db = db;
    return db;
  }

  _initSchema(db) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        json TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS employees (
        id TEXT PRIMARY KEY,
        user_id TEXT,
        name TEXT,
        phone TEXT,
        status TEXT,
        mode_of_work TEXT,
        site_id TEXT,
        json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_employees_status ON employees(status);
      CREATE INDEX IF NOT EXISTS idx_employees_phone ON employees(phone);

      CREATE TABLE IF NOT EXISTS sites (
        id TEXT PRIMARY KEY,
        name TEXT,
        json TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS holidays (
        id TEXT PRIMARY KEY,
        date TEXT,
        json TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS cctv_cameras (
        id TEXT PRIMARY KEY,
        name TEXT,
        status TEXT,
        event_type TEXT,
        json TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS attendance_daily (
        id TEXT PRIMARY KEY,
        employee_id TEXT,
        date TEXT,
        status TEXT,
        source TEXT,
        is_manual_override INTEGER DEFAULT 0,
        json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_attendance_emp_date ON attendance_daily(employee_id, date);
      CREATE INDEX IF NOT EXISTS idx_attendance_date ON attendance_daily(date);

      CREATE TABLE IF NOT EXISTS punches (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        attendance_id TEXT NOT NULL,
        employee_id TEXT,
        date TEXT,
        time TEXT,
        type TEXT,
        source TEXT,
        site_name TEXT,
        camera_id TEXT,
        camera_name TEXT,
        confidence REAL,
        delivery_id TEXT,
        message_text TEXT,
        video_url TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_punches_att ON punches(attendance_id);
      CREATE INDEX IF NOT EXISTS idx_punches_emp_date ON punches(employee_id, date);
      CREATE INDEX IF NOT EXISTS idx_punches_source_date ON punches(source, date);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_punches_delivery_unique ON punches(delivery_id) WHERE delivery_id IS NOT NULL AND delivery_id != '';

      CREATE TABLE IF NOT EXISTS camera_events (
        id TEXT PRIMARY KEY,
        employee_id TEXT,
        date TEXT,
        event_type TEXT,
        camera_id TEXT,
        timestamp TEXT,
        json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_camera_events_date ON camera_events(date);

      CREATE TABLE IF NOT EXISTS unknown_detections (
        id TEXT PRIMARY KEY,
        date TEXT,
        camera_name TEXT,
        timestamp TEXT,
        json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_unknown_date ON unknown_detections(date);

      CREATE TABLE IF NOT EXISTS pending_messages (
        id TEXT PRIMARY KEY,
        sender TEXT,
        timestamp TEXT,
        type TEXT,
        json TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS payroll (
        id TEXT PRIMARY KEY,
        employee_id TEXT,
        month TEXT,
        json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_payroll_month ON payroll(month);

      CREATE TABLE IF NOT EXISTS processed_message_ids (
        id TEXT PRIMARY KEY,
        json TEXT,
        added_at TEXT
      );

      CREATE TABLE IF NOT EXISTS archived_selfies (
        id TEXT PRIMARY KEY,
        json TEXT NOT NULL
      );
    `);
  }

  hasData() {
    const db = this.open();
    const row = db.prepare("SELECT value FROM meta WHERE key = 'migrated_at'").get();
    return Boolean(row && row.value);
  }

  loadAll() {
    const db = this.open();
    const parseRows = (sql) => db.prepare(sql).all().map(r => JSON.parse(r.json));
    const settingsRow = db.prepare("SELECT json FROM settings WHERE key = 'default'").get();

    const data = {
      employees: parseRows("SELECT json FROM employees"),
      sites: parseRows("SELECT json FROM sites"),
      holidays: parseRows("SELECT json FROM holidays"),
      cctvCameras: parseRows("SELECT json FROM cctv_cameras"),
      attendance: parseRows("SELECT json FROM attendance_daily"),
      cameraEvents: parseRows("SELECT json FROM camera_events"),
      unknownDetections: parseRows("SELECT json FROM unknown_detections"),
      pending_messages: parseRows("SELECT json FROM pending_messages"),
      payroll: parseRows("SELECT json FROM payroll"),
      selfies: parseRows("SELECT json FROM archived_selfies"),
      processed_message_ids: db.prepare("SELECT id, json FROM processed_message_ids ORDER BY rowid ASC").all().map(r => (r.json ? JSON.parse(r.json) : r.id)),
      settings: settingsRow ? JSON.parse(settingsRow.json) : {}
    };

    // Snapshot serialized hashes for fast incremental diffing on subsequent writes
    this._primeHashes(data);
    return data;
  }

  _primeHashes(data) {
    this._lastHashes.clear();
    const hashTable = (name, arr, idFn) => {
      const m = new Map();
      if (Array.isArray(arr)) {
        for (const item of arr) {
          const id = idFn(item);
          if (!id) continue;
          m.set(id, JSON.stringify(item));
        }
      }
      this._lastHashes.set(name, m);
    };
    hashTable('employees', data.employees, x => x && x.id);
    hashTable('sites', data.sites, x => x && x.id);
    hashTable('holidays', data.holidays, x => x && x.id);
    hashTable('cctvCameras', data.cctvCameras, x => x && x.id);
    hashTable('attendance', data.attendance, x => x && x.id);
    hashTable('cameraEvents', data.cameraEvents, x => x && x.id);
    hashTable('unknownDetections', data.unknownDetections, x => x && x.id);
    hashTable('pending_messages', data.pending_messages, x => x && x.id);
    hashTable('payroll', data.payroll, x => x && x.id);
    hashTable('selfies', data.selfies, x => x && x.id);
    this._lastHashes.set('settings', JSON.stringify(data.settings || {}));
    const pidSet = new Set();
    if (Array.isArray(data.processed_message_ids)) {
      for (const m of data.processed_message_ids) {
        const k = this._msgIdKey(m);
        if (k) pidSet.add(k);
      }
    }
    this._lastHashes.set('processed_ids', pidSet);
  }

  _msgIdKey(mid) {
    if (!mid) return '';
    if (typeof mid === 'string') return mid;
    if (typeof mid === 'object') {
      return String(mid._serialized || mid['$1'] || mid.id || JSON.stringify(mid));
    }
    return String(mid);
  }

  _upsertPunchesForAttendance(db, attRecord) {
    if (!attRecord || !attRecord.id) return;
    db.prepare("DELETE FROM punches WHERE attendance_id = ?").run(attRecord.id);
    if (!Array.isArray(attRecord.punches) || attRecord.punches.length === 0) return;

    const ins = db.prepare(`
      INSERT OR IGNORE INTO punches (
        attendance_id, employee_id, date, time, type, source, site_name,
        camera_id, camera_name, confidence, delivery_id, message_text, video_url
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const p of attRecord.punches) {
      if (!p) continue;
      ins.run(
        attRecord.id,
        attRecord.employeeId || null,
        attRecord.date || null,
        p.time || null,
        p.type || null,
        p.source || attRecord.source || 'WhatsApp',
        p.siteName || attRecord.siteName || null,
        p.cameraId || null,
        p.cameraName || null,
        typeof p.confidence === 'number' ? p.confidence : null,
        p.deliveryId || null,
        p.messageText || null,
        p.videoUrl || null
      );
    }
  }

  syncAll(data, markMigrated = false) {
    const db = this.open();
    const isInitial = markMigrated || !this._lastHashes.has('employees');

    db.exec('BEGIN IMMEDIATE');
    try {
      const syncCollection = (cacheKey, table, arr, idFn, upsertSql, paramFn, afterUpsert = null, afterDelete = null) => {
        const list = Array.isArray(arr) ? arr.filter(Boolean) : [];
        const prevMap = isInitial ? new Map() : (this._lastHashes.get(cacheKey) || new Map());
        const nextMap = new Map();
        const upsertStmt = db.prepare(upsertSql);
        const delStmt = db.prepare(`DELETE FROM ${table} WHERE id = ?`);

        if (isInitial) {
          db.exec(`DELETE FROM ${table}`);
          if (table === 'attendance_daily') db.exec('DELETE FROM punches');
        }

        for (const item of list) {
          const id = String(idFn(item) || '');
          if (!id) continue;
          const serialized = JSON.stringify(item);
          nextMap.set(id, serialized);
          if (isInitial || prevMap.get(id) !== serialized) {
            upsertStmt.run(...paramFn(id, item, serialized));
            if (afterUpsert) afterUpsert(item);
          }
        }

        if (!isInitial) {
          for (const oldId of prevMap.keys()) {
            if (!nextMap.has(oldId)) {
              delStmt.run(oldId);
              if (afterDelete) afterDelete(oldId);
            }
          }
        }

        this._lastHashes.set(cacheKey, nextMap);
      };

      syncCollection(
        'employees', 'employees', data.employees, x => x.id,
        `INSERT OR REPLACE INTO employees (id, user_id, name, phone, status, mode_of_work, site_id, json) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        (id, x, s) => [id, x.userId || null, x.name || null, x.phone || null, x.status || null, x.modeOfWork || null, x.siteId || null, s]
      );

      syncCollection(
        'sites', 'sites', data.sites, x => x.id,
        `INSERT OR REPLACE INTO sites (id, name, json) VALUES (?, ?, ?)`,
        (id, x, s) => [id, x.name || null, s]
      );

      syncCollection(
        'holidays', 'holidays', data.holidays, x => x.id || x.date,
        `INSERT OR REPLACE INTO holidays (id, date, json) VALUES (?, ?, ?)`,
        (id, x, s) => [id, x.date || null, s]
      );

      syncCollection(
        'cctvCameras', 'cctv_cameras', data.cctvCameras, x => x.id,
        `INSERT OR REPLACE INTO cctv_cameras (id, name, status, event_type, json) VALUES (?, ?, ?, ?, ?)`,
        (id, x, s) => [id, x.name || null, x.status || null, x.eventType || null, s]
      );

      const delPunchesStmt = db.prepare('DELETE FROM punches WHERE attendance_id = ?');
      syncCollection(
        'attendance', 'attendance_daily', data.attendance, x => x.id,
        `INSERT OR REPLACE INTO attendance_daily (id, employee_id, date, status, source, is_manual_override, json) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        (id, x, s) => [id, x.employeeId || null, x.date || null, x.status || null, x.source || null, x.isManualOverride ? 1 : 0, s],
        (item) => this._upsertPunchesForAttendance(db, item),
        (oldId) => delPunchesStmt.run(oldId)
      );

      syncCollection(
        'cameraEvents', 'camera_events', data.cameraEvents, x => x.id,
        `INSERT OR REPLACE INTO camera_events (id, employee_id, date, event_type, camera_id, timestamp, json) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        (id, x, s) => [id, x.employeeId || null, x.date || null, x.eventType || null, x.cameraId || null, x.timestamp || null, s]
      );

      syncCollection(
        'unknownDetections', 'unknown_detections', data.unknownDetections, x => x.id,
        `INSERT OR REPLACE INTO unknown_detections (id, date, camera_name, timestamp, json) VALUES (?, ?, ?, ?, ?)`,
        (id, x, s) => [id, x.date || null, x.cameraName || null, x.timestamp || null, s]
      );

      syncCollection(
        'pending_messages', 'pending_messages', data.pending_messages, x => x.id,
        `INSERT OR REPLACE INTO pending_messages (id, sender, timestamp, type, json) VALUES (?, ?, ?, ?, ?)`,
        (id, x, s) => [id, x.sender || null, x.timestamp || null, x.type || null, s]
      );

      syncCollection(
        'payroll', 'payroll', data.payroll, x => x.id,
        `INSERT OR REPLACE INTO payroll (id, employee_id, month, json) VALUES (?, ?, ?, ?)`,
        (id, x, s) => [id, x.employeeId || null, x.month || null, s]
      );

      syncCollection(
        'selfies', 'archived_selfies', data.selfies, x => x.id,
        `INSERT OR REPLACE INTO archived_selfies (id, json) VALUES (?, ?)`,
        (id, x, s) => [id, s]
      );

      const settingsJson = JSON.stringify(data.settings || {});
      if (isInitial || this._lastHashes.get('settings') !== settingsJson) {
        db.prepare(`INSERT OR REPLACE INTO settings (key, json) VALUES ('default', ?)`).run(settingsJson);
        this._lastHashes.set('settings', settingsJson);
      }

      const incomingIds = Array.isArray(data.processed_message_ids) ? data.processed_message_ids : [];
      const prevIds = isInitial ? new Set() : (this._lastHashes.get('processed_ids') || new Set());
      const nextIds = new Set();
      const insIdStmt = db.prepare(`INSERT OR IGNORE INTO processed_message_ids (id, json, added_at) VALUES (?, ?, ?)`);
      const nowIso = new Date().toISOString();
      if (isInitial) {
        db.exec('DELETE FROM processed_message_ids');
      }
      for (const mid of incomingIds) {
        const key = this._msgIdKey(mid);
        if (!key) continue;
        nextIds.add(key);
        if (isInitial || !prevIds.has(key)) {
          insIdStmt.run(key, typeof mid === 'string' ? null : JSON.stringify(mid), nowIso);
        }
      }
      if (!isInitial && prevIds.size > nextIds.size) {
        const delIdStmt = db.prepare('DELETE FROM processed_message_ids WHERE id = ?');
        for (const oldKey of prevIds) {
          if (!nextIds.has(oldKey)) delIdStmt.run(oldKey);
        }
      }
      this._lastHashes.set('processed_ids', nextIds);

      if (markMigrated) {
        db.prepare(`INSERT OR REPLACE INTO meta (key, value) VALUES ('migrated_at', ?)`).run(nowIso);
        db.prepare(`INSERT OR REPLACE INTO meta (key, value) VALUES ('schema_version', '1')`).run();
      }

      db.exec('COMMIT');
      return true;
    } catch (err) {
      try { db.exec('ROLLBACK'); } catch (_) {}
      throw err;
    }
  }

  getPunchesBySource(source, { startDate, endDate, search, limit = 500 } = {}) {
    const db = this.open();
    const clauses = [];
    const params = [];
    if (source) {
      clauses.push('LOWER(p.source) = LOWER(?)');
      params.push(source);
    }
    if (startDate) {
      clauses.push('p.date >= ?');
      params.push(startDate);
    }
    if (endDate) {
      clauses.push('p.date <= ?');
      params.push(endDate);
    }
    if (search) {
      clauses.push('(LOWER(COALESCE(e.name, "")) LIKE ? OR LOWER(COALESCE(p.message_text, "")) LIKE ? OR LOWER(COALESCE(p.site_name, "")) LIKE ?)');
      const q = `%${String(search).toLowerCase()}%`;
      params.push(q, q, q);
    }
    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const cap = Math.min(Math.max(parseInt(limit, 10) || 500, 1), 2000);
    params.push(cap);
    return db.prepare(`
      SELECT p.*, e.name AS employee_name, e.user_id AS user_id
      FROM punches p
      LEFT JOIN employees e ON e.id = p.employee_id
      ${whereSql}
      ORDER BY p.date DESC, p.time DESC
      LIMIT ?
    `).all(...params);
  }

  backupTo(destPath) {
    const db = this.open();
    // Vacuum-into produces a clean, consistent single-file snapshot even under active WAL writes
    const escaped = destPath.replace(/'/g, "''");
    if (fs.existsSync(destPath)) {
      fs.unlinkSync(destPath);
    }
    db.exec(`VACUUM INTO '${escaped}'`);
    return destPath;
  }

  getCounts() {
    const db = this.open();
    const count = (t) => db.prepare(`SELECT COUNT(*) AS c FROM ${t}`).get().c;
    return {
      employees: count('employees'),
      sites: count('sites'),
      holidays: count('holidays'),
      cctvCameras: count('cctv_cameras'),
      attendance: count('attendance_daily'),
      punches: count('punches'),
      cameraEvents: count('camera_events'),
      unknownDetections: count('unknown_detections'),
      pending_messages: count('pending_messages'),
      payroll: count('payroll'),
      processed_message_ids: count('processed_message_ids'),
      archived_selfies: count('archived_selfies')
    };
  }
}

module.exports = { SqliteStore, SQLITE_PATH };
