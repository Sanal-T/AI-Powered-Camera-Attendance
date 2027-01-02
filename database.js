const phones = require('./public/phone-match');
const hybrid = require('./hybrid');
const fs = require('fs');
const path = require('path');
const XLSX = require('xlsx');
const { randomUUID } = require('node:crypto');
const { Worker, isMainThread, workerData } = require('node:worker_threads');
require('dotenv').config({path:path.join(__dirname,'.env')});
const PostgresStore = require('./postgres_store');

const DB_PATH = path.join(__dirname, 'data.json');
const BACKUPS_DIR = path.join(__dirname, 'backups');
const EXCEL_PATH = path.join(__dirname, 'Attendance_Payroll.xlsx');

const SOURCE_PRIORITY = {
  'MANUAL': 100,
  'Manual': 100,
  'WhatsApp': 80,
  'Biometric': 70,
  'Punching Machine': 70,
  'Selfie': 60,
  'CCTV': 50,
  'Auto': 10
};

function getLocalDateString(dateInput = new Date()) {
  const d = new Date(dateInput);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

// Default Database Schema with elegant seed data
const DEFAULT_DB = {
  employees: [],
  sites: [
    {
      id: "site_a",
      name: "Site A (Main Yard)",
      description: "Primary warehouse and logistic yard",
      createdAt: new Date().toISOString()
    },
    {
      id: "site_b",
      name: "Site B (North Construction)",
      description: "Residential construction zone block B",
      createdAt: new Date().toISOString()
    }
  ],
  attendance: [],
  settings: {
    whatsappGroupName: "ATTENDANCE",
    shiftStartTime: "08:00",
    shiftEndTime: "17:00",
    standardFullDayHours: 8.0,
    standardHalfDayHours: 4.0,
    basicRatio: 0.50,
    daRatio: 0.25,
    allowancesRatio: 0.25,
    overtimeRateMultiplier: 1.00,
    travelTimePaidRatio: 0.50,
    lopDeductionRate: 1.00,
    pfContributionRate: 12.00,
    esicContributionRate: 0.75,
    ptDeductionStandard: 200.00
  },
  pending_messages: [],
  selfies: [],
  holidays: [],
  processed_message_ids: [],
  cctvCameras: []
};

class Database {
  constructor() {
    this.dbCache = null;
    const cluster = path.join(__dirname, 'attendance-pg');
    if (fs.existsSync(cluster) && process.env.ATTENDANCE_DATABASE_URL?.includes('@127.0.0.1:55432/')) {
      const ctl = path.join(process.env.ProgramFiles, 'PostgreSQL', '16', 'bin', 'pg_ctl.exe');
      const {spawnSync,execFileSync} = require('node:child_process');
      const opts = {windowsHide:true,stdio:'ignore'};
      const ready = path.join(path.dirname(ctl), 'pg_isready.exe');
      if (spawnSync(ready,['-h','127.0.0.1','-p','55432','-U','attendance'],opts).status === 2) {
        execFileSync(ctl,['start','-D',cluster,'-l',path.join(cluster,'server.log'),'-w'],opts);
      }
    }
    this.pg = new PostgresStore();
    this.isSyncingExcel = false;
    this.pendingExcelSync = false;
    this.isBatching = false;
    this.batchDb = null;
    this.saveTimeout = null;
    this.isSaving = false;
    this.pendingSave = false;
    this.lastBackupTime = Date.now();
    this.init();


  }

  startTransaction() {
    this.transactionDepth = (this.transactionDepth || 0) + 1;
    if (this.isBatching) return;
    this.isBatching = true;
    this.batchDb = this.read();
    console.log("[Database] Started batch update transaction (in-memory caching active).");
  }

  rollbackTransaction() {
    this.transactionDepth = 0;
    this.isBatching = false;
    this.batchDb = null;
    this.dbCache = null;
    this.dbCache = this.pg.request('reload');
  }

  commitTransaction(deliveryId) {
    if (this.transactionDepth > 0) {
      this.transactionDepth--;
    }
    if (this.transactionDepth === 0 && this.isBatching && this.batchDb) {
      this.isBatching = false;
      const db = this.batchDb;
      this.batchDb = null;
      this.writeAtomic(db, false, deliveryId);
      console.log("[Database] Committed batch update transaction (disk write finalized).");
      this.syncToExcelAsync();
    }
  }

  // Initialize DB file
  init() {
    if (!fs.existsSync(BACKUPS_DIR)) {
      fs.mkdirSync(BACKUPS_DIR, { recursive: true });
    }

    if (!process.env.ATTENDANCE_DATABASE_URL) throw Error('Missing ATTENDANCE_DATABASE_URL');
    this.dbCache = this.pg.request('open');
    const marker = path.join(__dirname, 'data', 'postgres-migrated');
    if (!this.dbCache) {
      if (fs.existsSync(marker)) throw Error('Empty PostgreSQL after cutover. Restore backup before starting.');
      const backup = path.join(BACKUPS_DIR, 'pre-postgres-' + Date.now() + '.json');
      fs.copyFileSync(DB_PATH, backup, fs.constants.COPYFILE_EXCL);
      const source = fs.readFileSync(backup);
      this.dbCache = JSON.parse(source);
      this.applySalaryPlan();
      const audit = JSON.parse(fs.readFileSync(path.join(BACKUPS_DIR, 'pre_overhaul_2026-12-31', 'data.json')));
      const suspect = new Set(audit.attendance.filter(a => /^(2012|2016|2027)-/.test(a.date))
        .map(a => JSON.stringify([a.id,a.employeeId,a.date])));
      this.dbCache.quarantinedAttendance = [];
      this.dbCache.attendance = this.dbCache.attendance.filter(row => {
        if (!suspect.has(JSON.stringify([row.id,row.employeeId,row.date]))) return true;
        this.dbCache.quarantinedAttendance.push(row);
        return false;
      });
      if (!source.equals(fs.readFileSync(DB_PATH))) throw Error('Legacy database changed during migration');
      this.pg.request('migrate',this.dbCache);
      console.log('Verified PostgreSQL migration from',backup);
    }
    if (!fs.existsSync(marker)) fs.writeFileSync(marker,new Date().toISOString());
    this.finishInit();
  }

  applySalaryPlan() {
    const planPath = path.join(BACKUPS_DIR, 'salary-review-20261231.json');
    if (fs.existsSync(planPath)) {
      try {
        const raw = fs.readFileSync(planPath);
        const digest = require('node:crypto').createHash('sha256').update(raw).digest('hex');
        if (digest !== '1602133b9e68237a9e35e7fce6e80750eab45b568eda69534c067d4ce26fd1f4') return;
        const employees = this.dbCache.employees.map(employee => ({ ...employee }));
        for (const row of JSON.parse(raw)) {
          const matches = employees.filter(e => e.id === row.id);
          const employee = matches[0];
          if (matches.length !== 1 || employee.name !== row.name || String(employee.userId) !== row.userId ||
              Object.entries(row.before).some(([key, value]) => (employee[key] ?? null) !== value)) {
            throw new Error('Salary source changed for ' + row.name);
          }
          Object.assign(employee, row.after);
        }
        const updated = { ...this.dbCache, employees };
        this.dbCache = updated;
        console.log('[Database] Applied nine verified salary updates.');
      } catch (err) {
        throw err;
      }
    }
  }

  finishInit() {
    // Auto-seed exactly the 12 user-provided calendar holidays if missing, empty, or outdated
    const db = this.read();
    if (!db.holidays || db.holidays.length === 0 || db.holidays.some(h => h.name === "Mannam Jayanthi" || h.name === "Maundy Thursday")) {
      db.holidays = [
        { "date": "2026-01-26", "name": "Republic Day" },
        { "date": "2026-03-20", "name": "Ramzan" },
        { "date": "2026-04-03", "name": "Good Friday" },
        { "date": "2026-04-15", "name": "Vishu" },
        { "date": "2026-08-12", "name": "Karkidaka Vavu" },
        { "date": "2026-08-15", "name": "Independence Day" },
        { "date": "2026-08-24", "name": "Onam Celebration" },
        { "date": "2026-08-25", "name": "First Onam" },
        { "date": "2026-08-26", "name": "Thiruvonam" },
        { "date": "2026-10-02", "name": "Gandhi Jayanti" },
        { "date": "2026-10-20", "name": "Pooja (Mahanavami)" },
        { "date": "2026-12-25", "name": "Christmas Day" }
      ];
      this.writeAtomic(db);
      console.log(`[Database Init] Seeding calendar with exactly ${db.holidays.length} holidays from the company calendar.`);
    }
    
    // Ensure processed_message_ids array exists in existing databases
    const messageIds = [...new Set((db.processed_message_ids || []).map(phones.messageId).filter(Boolean))];
    if (!db.processed_message_ids || db.processed_message_ids.length !== messageIds.length ||
        db.processed_message_ids.some(id=>typeof id!=='string')) {
      db.processed_message_ids = messageIds;
      this.writeAtomic(db);
    }
    
    // Perform initial Excel compilation on boot
    this.syncToExcelAsync();
  }

  // Read DB safely
  read() {
    if (this.isBatching && this.batchDb) {
      return this.batchDb;
    }
    if (this.dbCache) {
      return this.dbCache;
    }
    throw Error('PostgreSQL cache unavailable');
  }

  writeAtomic(data, immediate = false, deliveryId) {
    this.dbCache = data;
    if (this.isBatching) {
      this.batchDb = data;
      return true;
    }
    try {
      this.pg.request('save', data, deliveryId);
    } catch (err) {
      this.dbCache = null;
      this.dbCache = this.pg.request('reload');
      throw err;
    }
    if (Date.now() - this.lastBackupTime > 3600000) {
      this.lastBackupTime = Date.now();
      this.createBackup(data);
    }
    return true;
  }

  flushToDiskSync() { return this.writeAtomic(this.dbCache); }
  flushToDisk() { return this.flushToDiskSync(); }

  createBackup(data) {
    try {
      const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
      const backupPath = path.join(BACKUPS_DIR, `data-${timestamp}.json`);
      fs.writeFileSync(backupPath, JSON.stringify(data), 'utf8');
      
      // Rotate backups: keep only last 5 files
      const files = fs.readdirSync(BACKUPS_DIR)
        .filter(f => f.startsWith('data-') && f.endsWith('.json'))
        .map(f => ({ name: f, path: path.join(BACKUPS_DIR, f), time: fs.statSync(path.join(BACKUPS_DIR, f)).mtime }))
        .sort((a, b) => b.time - a.time);
      
      if (files.length > 5) {
        for (let i = 5; i < files.length; i++) {
          try { fs.unlinkSync(files[i].path); } catch(e) {}
        }
      }
    } catch (err) {
      console.error("Backup creation failed:", err);
    }
  }

  getPunchesBySource(source, options = {}) {
    const db = this.read();
    const empById = new Map((db.employees || []).map(e => [e.id, e]));
    const rows = [];
    for (const att of (db.attendance || [])) {
      if (!att || !Array.isArray(att.punches)) continue;
      if (options.startDate && att.date < options.startDate) continue;
      if (options.endDate && att.date > options.endDate) continue;
      const emp = empById.get(att.employeeId);
      for (const p of att.punches) {
        if (!p) continue;
        const pSrc = p.source || att.source || 'WhatsApp';
        if (source && String(pSrc).toLowerCase() !== String(source).toLowerCase()) continue;
        rows.push({
          attendance_id: att.id,
          employee_id: att.employeeId,
          employee_name: emp ? emp.name : att.employeeName,
          user_id: emp ? emp.userId : '',
          date: att.date,
          time: p.time,
          type: p.type,
          source: pSrc,
          site_name: p.siteName || att.siteName || '',
          camera_id: p.cameraId || '',
          camera_name: p.cameraName || '',
          confidence: p.confidence ?? null,
          message_text: p.messageText || att.messageText || '',
          video_url: p.videoUrl || ''
        });
      }
    }
    return rows.sort((a, b) => String(b.time || b.date).localeCompare(String(a.time || a.date))).slice(0, options.limit || 500);
  }

  archiveHistoricalCameraEvents(events) {
    if (!events || events.length === 0) return;
    try {
      const archiveDir = path.join(BACKUPS_DIR, 'archives');
      if (!fs.existsSync(archiveDir)) fs.mkdirSync(archiveDir, { recursive: true });
      const archivePath = path.join(archiveDir, 'cameraEvents_archive.json');
      let existing = [];
      if (fs.existsSync(archivePath)) {
        try { existing = JSON.parse(fs.readFileSync(archivePath, 'utf8')); } catch (e) {}
      }
      if (!Array.isArray(existing)) existing = [];
      const existingIds = new Set(existing.map(e => e && e.id).filter(Boolean));
      const newEvents = [];
      for (const ev of events) {
        if (!ev) continue;
        if (ev.id && existingIds.has(ev.id)) continue;
        if (ev.id) existingIds.add(ev.id);
        const { imageBase64, ...rest } = ev;
        newEvents.push(rest);
      }
      if (newEvents.length === 0) return;
      existing = existing.concat(newEvents);
      fs.writeFileSync(archivePath, JSON.stringify(existing), 'utf8');
    } catch (e) {
      console.warn('[Database] Failed to archive camera events:', e.message);
    }
  }

  getArchivedCameraEvents({ employeeId, date } = {}) {
    try {
      const archivePath = path.join(BACKUPS_DIR, 'archives', 'cameraEvents_archive.json');
      if (!fs.existsSync(archivePath)) return [];
      const parsed = JSON.parse(fs.readFileSync(archivePath, 'utf8'));
      if (!Array.isArray(parsed)) return [];
      return parsed.filter(e => {
        if (!e) return false;
        if (employeeId && e.employeeId !== employeeId) return false;
        if (date) {
          const evDate = e.date || (e.timestamp ? getLocalDateString(e.timestamp) : '');
          if (evDate !== date) return false;
        }
        return true;
      });
    } catch (e) {
      console.warn('[Database] Failed to read archived camera events:', e.message);
      return [];
    }
  }

  archiveHistoricalUnknownDetections(events) {
    if (!events || events.length === 0) return;
    try {
      const archiveDir = path.join(BACKUPS_DIR, 'archives');
      if (!fs.existsSync(archiveDir)) fs.mkdirSync(archiveDir, { recursive: true });
      const archivePath = path.join(archiveDir, 'unknownDetections_archive.json');
      let existing = [];
      if (fs.existsSync(archivePath)) {
        try { existing = JSON.parse(fs.readFileSync(archivePath, 'utf8')); } catch (e) {}
      }
      existing = existing.concat(events);
      fs.writeFileSync(archivePath, JSON.stringify(existing), 'utf8');
    } catch (e) {
      console.warn('[Database] Failed to archive unknown detections:', e.message);
    }
  }

  // Recover from latest backup if main db corrupted
  toTitleCase(name) {
    if (!name) return "";
    return name
      .toString()
      .trim()
      .toLowerCase()
      .replace(/(?:^|\s|\(|-|\.|\[|\/)([a-z])/g, function(match) {
        return match.toUpperCase();
      });
  }

  // --- Employees Table ---
  getEmployees() {
    return (this.read().employees || []).filter(e => e && e.id && e.name);
  }

  saveEmployee(employee) {
    if (employee && employee.name) {
      employee.name = this.toTitleCase(employee.name);
    }
    const db = this.read();
    const index = db.employees.findIndex(e => e.id === employee.id);
    
    let saved;
    if (index >= 0) {
      db.employees[index] = { ...db.employees[index], ...employee };
      if (db.employees[index].name) {
        db.employees[index].name = this.toTitleCase(db.employees[index].name);
      }
      saved = db.employees[index];
    } else {
      employee.id = employee.id || `emp_${Date.now()}`;
      employee.status = employee.status || 'active';
      employee.createdAt = employee.createdAt || new Date().toISOString();
      employee.dailyRate = Number(employee.dailyRate) || 0.0;
      employee.hourlyRate = Number(employee.hourlyRate) || 0.0;
      db.employees.push(employee);
      saved = employee;
    }
    
    // Recalculate attendance records for the current month to apply any changed shift times/rates
    const currentMonthLabel = getLocalDateString().substring(0, 7); // "YYYY-MM"
    db.attendance = (db.attendance || []).map(record => {
      if (record.employeeId === saved.id && record.date && record.date.startsWith(currentMonthLabel) && !record.isManualOverride) {
        try {
          if (record.workAssignments?.length && record.status !== 'leave') {
            hybrid.applyWorkday(record,this.getEmployeeShiftForDate(saved,record.date));
          }
          const updatedRecord = this.calculateShift(saved, record.checkIn, record.checkOut, record);
          record.duration = updatedRecord.durationMinutes;
          record.regularHours = updatedRecord.regularHours;
          record.otHours = updatedRecord.otHours;
          record.extraHours = updatedRecord.extraHours;
          record.isHalfDay = updatedRecord.isHalfDay;
          record.isFullDay = updatedRecord.isFullDay;
          record.calculatedWage = updatedRecord.calculatedWage;
          
          // Re-evaluate check-in lateness
          const { shiftStart } = this.getEmployeeShiftForDate(saved, record.date);
          if (record.checkIn && shiftStart && shiftStart.includes(':')) {
            const checkInDate = new Date(record.checkIn);
            const checkInH = checkInDate.getHours();
            const checkInM = checkInDate.getMinutes();
            const [startH, startM] = shiftStart.split(':').map(Number);
            const checkInMinutes = checkInH * 60 + checkInM;
            const shiftStartMinutes = startH * 60 + startM;
            
            if (checkInMinutes > shiftStartMinutes) {
              record.isLate = true;
              if (!record.status || record.status === 'completed' || record.status === 'active') {
                record.status = record.checkOut ? 'Late Check-in' : 'late';
              }
            } else {
              record.isLate = false;
              if (record.status === 'late' || record.status === 'Late Check-in') {
                record.status = record.checkOut ? 'completed' : 'active';
              }
            }
          }

          // Re-evaluate early checkout
          const { shiftEnd } = this.getEmployeeShiftForDate(saved, record.date);
          if (record.checkOut && shiftEnd && shiftEnd.includes(':')) {
            const checkOutDate = new Date(record.checkOut);
            const coHour = checkOutDate.getHours();
            const coMinute = checkOutDate.getMinutes();
            const checkOutMinutes = coHour * 60 + coMinute;
            const [shEndHour, shEndMin] = shiftEnd.split(':').map(Number);
            const shiftEndMinutes = shEndHour * 60 + shEndMin;
            
            if (checkOutMinutes < shiftEndMinutes - 5) {
              record.isEarlyCheckout = true;
              if (!record.status || record.status === 'completed' || record.status === 'active') {
                record.status = 'Early Check-out';
              }
            } else {
              record.isEarlyCheckout = false;
              if (record.status === 'Early Check-out') {
                record.status = 'completed';
              }
            }
          }
        } catch (e) {
          console.error("[saveEmployee] Recalculation failed for record on", record.date, e);
        }
      }
      return record;
    });

    this.writeAtomic(db);
    this.syncToExcelAsync();
    return saved;
  }

  deleteEmployee(id) {
    const db = this.read();
    db.employees = db.employees.filter(e => e.id !== id);
    this.writeAtomic(db);
    this.syncToExcelAsync();
  }

  // --- Sites Table ---
  getSites() {
    return (this.read().sites || []).filter(s => s && s.id && s.name);
  }

  saveSite(site) {
    const db = this.read();
    const index = db.sites.findIndex(s => s.id === site.id);
    
    if (index >= 0) {
      db.sites[index] = { ...db.sites[index], ...site };
    } else {
      site.id = site.id || `site_${Date.now()}`;
      site.createdAt = site.createdAt || new Date().toISOString();
      db.sites.push(site);
    }
    
    this.writeAtomic(db);
    this.syncToExcelAsync();
    return site;
  }

  deleteSite(id) {
    const db = this.read();
    db.sites = db.sites.filter(s => s.id !== id);
    this.writeAtomic(db);
    this.syncToExcelAsync();
  }

  // --- Settings Table ---
  getSettings() {
    return this.read().settings;
  }

  getEmployeeShiftForDate(employee, dateStr) {
    const settings = this.getSettings();
    let start = employee?.shiftStart || settings?.shiftStartTime || "09:00";
    let end = employee?.shiftEnd || settings?.shiftEndTime || "17:00";

    if (employee && employee.customShifts && dateStr) {
      try {
        let dayName;
        const dateParts = dateStr.split('-');
        if (dateParts.length === 3) {
          const d = new Date(Number(dateParts[0]), Number(dateParts[1]) - 1, Number(dateParts[2]));
          if (!isNaN(d.getTime())) {
            const days = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
            dayName = days[d.getDay()];
          }
        }
        if (dayName && employee.customShifts[dayName] && employee.customShifts[dayName].enabled) {
          start = employee.customShifts[dayName].shiftStart || start;
          end = employee.customShifts[dayName].shiftEnd || end;
        }
      } catch (e) {
        console.error("[getEmployeeShiftForDate] Failed to resolve weekday override:", e);
      }
    }
    return { shiftStart: start, shiftEnd: end };
  }

  saveSettings(newSettings) {
    const db = this.read();
    
    // If the group name has changed, clear the stale group ID
    if (newSettings.whatsappGroupName !== undefined && newSettings.whatsappGroupName !== db.settings.whatsappGroupName) {
      db.settings.whatsappGroupId = "";
    }
    
    db.settings = { ...db.settings, ...newSettings };
    // Coerce settings numbers
    db.settings.standardFullDayHours = Number(db.settings.standardFullDayHours) || 8.0;
    db.settings.standardHalfDayHours = Number(db.settings.standardHalfDayHours) || 4.0;
    db.settings.basicRatio = Number(db.settings.basicRatio) !== undefined && !isNaN(Number(db.settings.basicRatio)) ? Number(db.settings.basicRatio) : 0.50;
    db.settings.daRatio = Number(db.settings.daRatio) !== undefined && !isNaN(Number(db.settings.daRatio)) ? Number(db.settings.daRatio) : 0.25;
    db.settings.allowancesRatio = Number(db.settings.allowancesRatio) !== undefined && !isNaN(Number(db.settings.allowancesRatio)) ? Number(db.settings.allowancesRatio) : 0.25;
    db.settings.overtimeRateMultiplier = Number(db.settings.overtimeRateMultiplier) !== undefined && !isNaN(Number(db.settings.overtimeRateMultiplier)) ? Number(db.settings.overtimeRateMultiplier) : 1.00;
    db.settings.travelTimePaidRatio = Number(db.settings.travelTimePaidRatio) !== undefined && !isNaN(Number(db.settings.travelTimePaidRatio)) ? Number(db.settings.travelTimePaidRatio) : 0.50;
    db.settings.lopDeductionRate = Number(db.settings.lopDeductionRate) !== undefined && !isNaN(Number(db.settings.lopDeductionRate)) ? Number(db.settings.lopDeductionRate) : 1.00;
    db.settings.pfContributionRate = Number(db.settings.pfContributionRate) !== undefined && !isNaN(Number(db.settings.pfContributionRate)) ? Number(db.settings.pfContributionRate) : 12.00;
    db.settings.esicContributionRate = Number(db.settings.esicContributionRate) !== undefined && !isNaN(Number(db.settings.esicContributionRate)) ? Number(db.settings.esicContributionRate) : 0.75;
    db.settings.ptDeductionStandard = Number(db.settings.ptDeductionStandard) !== undefined && !isNaN(Number(db.settings.ptDeductionStandard)) ? Number(db.settings.ptDeductionStandard) : 200.00;
    this.writeAtomic(db);
    this.syncToExcelAsync();
    return db.settings;
  }

  // --- Pending Messages Table ---
  getPendingMessages() {
    return this.read().pending_messages || [];
  }

  savePendingMessage(msg) {
    const db = this.read();
    msg.id = msg.id || `msg_${Date.now()}_${Math.floor(Math.random() * 1000000)}`;
    // Use provided timestamp (actual WhatsApp message send time) — fall back to now only if not supplied
    msg.timestamp = msg.timestamp || new Date().toISOString();
    
    if (!db.pending_messages) db.pending_messages = [];
    
    // Each unmatched worker in a team report needs an independent review.
    const duplicate = db.pending_messages.find(m => phones.same(m.sender, msg.sender) &&
      (msg.reportKey ? m.reportKey === msg.reportKey : !m.reportKey && m.messageText === msg.messageText &&
        m.timestamp === msg.timestamp));
    if (duplicate) return duplicate;
    db.pending_messages.push(msg);
    this.writeAtomic(db);
    return msg;
  }

  deletePendingMessage(id) {
    const db = this.read();
    db.pending_messages = (db.pending_messages || []).filter(m => m.id !== id);
    this.writeAtomic(db);
  }

  // --- Processed Message IDs ---
  getProcessedMessageIds() {
    return this.read().processed_message_ids || [];
  }

  saveProcessedMessageId(id) {
    this.saveProcessedMessageIds([id]);
  }

  saveProcessedMessageIds(ids) {
    const db = this.read();
    if (!db.processed_message_ids) db.processed_message_ids = [];
    const set = new Set(db.processed_message_ids);
    let updated = false;
    for (const id of ids.map(phones.messageId).filter(Boolean)) {
      if (!set.has(id)) {
        db.processed_message_ids.push(id);
        set.add(id);
        updated = true;
      }
    }
    if (updated) {
      if (db.processed_message_ids.length > 5000) {
        db.processed_message_ids = db.processed_message_ids.slice(-3000);
      }
      this.writeAtomic(db);
    }
  }

  clearProcessedAndPendingMessages(msgIdsToClear, matchedMessages) {
    const db = this.read();
    let updated = false;

    if (db.processed_message_ids && msgIdsToClear.length > 0) {
      const initialLength = db.processed_message_ids.length;
      db.processed_message_ids = db.processed_message_ids.filter(id => !msgIdsToClear.includes(id));
      if (db.processed_message_ids.length !== initialLength) {
        updated = true;
      }
    }

    if (db.pending_messages && matchedMessages.length > 0) {
      const initialLength = db.pending_messages.length;
      db.pending_messages = db.pending_messages.filter(pendingMsg => {
        const isMatch = matchedMessages.some(m => 
          m.id === pendingMsg.id || 
          (!pendingMsg.reportKey && m.timestamp===pendingMsg.timestamp &&
            phones.same(m.sender, pendingMsg.sender) && m.body === pendingMsg.messageText)
        );
        return !isMatch;
      });
      if (db.pending_messages.length !== initialLength) {
        updated = true;
      }
    }

    if (updated) {
      this.writeAtomic(db);
    }
    return updated;
  }


  getHospitalUsageForMonth(employeeId, monthStr, excludeDate = null, db = null) {
    const activeDb = db || this.read();
    const monthLogs = (activeDb.attendance || []).filter(log => 
      log.employeeId === employeeId && 
      log.date.startsWith(monthStr) && 
      log.date !== excludeDate &&
      log.isHospitalCase === true
    );
    
    let days = 0;
    let hours = 0;
    monthLogs.forEach(log => {
      days += 1;
      hours += Number(log.hospitalHours || 0);
    });
    
    return { days, hours };
  }

  // --- Attendance Table with dynamic absenteeism & shift calculations ---
  
  calculateShift(employee, checkInTime, checkOutTime, record = null) {
    const settings = this.getSettings();
    let F = settings.standardFullDayHours || 8.0; // Full Day Limit (e.g. 8)
    let h = settings.standardHalfDayHours || 4.0; // Half Day Limit (e.g. 4)
    
    let overtimeBaseHours = F;
    
    let dateStr = record?.date;
    if (!dateStr && checkInTime) {
      try {
        const checkInDate = new Date(checkInTime);
        if (!isNaN(checkInDate.getTime())) {
          dateStr = getLocalDateString(checkInDate);
        }
      } catch (e) {}
    }

    const { shiftStart, shiftEnd } = this.getEmployeeShiftForDate(employee, dateStr);

    if (shiftStart && shiftEnd) {
      try {
        const [startH, startM] = shiftStart.split(':').map(Number);
        const [endH, endM] = shiftEnd.split(':').map(Number);
        let shiftMinutes = (endH * 60 + endM) - (startH * 60 + startM);
        if (shiftMinutes < 0) shiftMinutes += 24 * 60;
        const shiftHours = shiftMinutes / 60;
        
        F = shiftHours >= 9.0 ? shiftHours - 1.0 : shiftHours;
        h = F / 2.0;
        overtimeBaseHours = shiftHours;
      } catch (err) {
        console.warn(`[calculateShift] Failed to parse custom shift times for ${employee.name}:`, err.message);
      }
    }
    
    let dailyRate = Number(employee.dailyRate) || 0.0;
    let hourlyRate = Number(employee.hourlyRate) || 0.0;
    if (hourlyRate === 0 && F > 0 && dailyRate > 0) {
      hourlyRate = Number((dailyRate / F).toFixed(2));
    }
    let isInvalidDate = false;
    const checkInStr = String(checkInTime || "");
    const checkOutStr = String(checkOutTime || "");
    const customHoursMatch = checkInStr.match(/(\d+(?:\.\d+)?)\s*(?:hour|hours|hr|hrs)?\s*work/i) ||
                             checkOutStr.match(/(\d+(?:\.\d+)?)\s*(?:hour|hours|hr|hrs)?\s*work/i);

    // Guard: If either check-in or check-out is missing and no custom hours text matched, shift is incomplete (0 hours)
    if (!customHoursMatch && (!checkInTime || !checkOutTime || !checkInStr.trim() || !checkOutStr.trim())) {
      return {
        durationMinutes: 0,
        totalHours: 0.0,
        regularHours: 0.0,
        otHours: 0.0,
        extraHours: 0.0,
        isHalfDay: false,
        isFullDay: false,
        calculatedWage: 0.0
      };
    }

    // Check if shift falls on a holiday (excluding Sundays)
    if (!customHoursMatch) {
      try {
        const checkInDate = new Date(checkInTime);
        if (!isNaN(checkInDate.getTime())) {
          const dateStr = getLocalDateString(checkInDate);
          const isSunday = checkInDate.getDay() === 0;
          const db = this.read();
          const holidays = db.holidays || [];
          const isHoliday = holidays.some(hol => hol.date === dateStr);
          
          const isOfficeStaff = employee.modeOfWork && employee.modeOfWork.toLowerCase().trim() === 'office staff';
          if (isHoliday && !isSunday && isOfficeStaff) {
            dailyRate = dailyRate * 2.0;
            hourlyRate = hourlyRate * 2.0;
          }
        }
      } catch (e) {
        console.error("Failed to evaluate holiday rate multiplier:", e);
      }
    }
    
    let totalHours = 0.0;
    let durationMinutes = 0;

    if (customHoursMatch) {
      totalHours = parseFloat(customHoursMatch[1]);
      durationMinutes = Math.round(totalHours * 60);
      isInvalidDate = true;
    }



    if (!isInvalidDate) {
      try {
        const checkIn = new Date(checkInTime);
        const checkOut = new Date(checkOutTime);
        
        if (checkInTime && checkOutTime && !isNaN(checkIn.getTime()) && !isNaN(checkOut.getTime()) && checkIn.getTime() > 86400000 && checkOut.getTime() > 86400000) {
          // For 10:30 PM auto-checkouts, cap shift math at scheduled shiftEnd when check-in occurred before shiftEnd
          let effectiveCheckOut = checkOut;
          if (record && record.autoCheckedOut && shiftEnd && shiftEnd.includes(':')) {
            try {
              const baseDateStr = dateStr || getLocalDateString(checkIn);
              const [shEndH, shEndM] = shiftEnd.split(':').map(Number);
              const shiftEndDate = new Date(`${baseDateStr}T${String(shEndH).padStart(2, '0')}:${String(shEndM).padStart(2, '0')}:00`);
              if (!isNaN(shiftEndDate.getTime()) && checkIn < shiftEndDate && effectiveCheckOut > shiftEndDate) {
                effectiveCheckOut = shiftEndDate;
              }
            } catch (e) {}
          }

          // Total decimal hours worked
          let diffMs = effectiveCheckOut - checkIn;
          
          // Deduct lunch break duration if both lunchOut and lunchIn are populated
          if (record && record.lunchOut && record.lunchIn) {
            const lOut = new Date(record.lunchOut);
            const lIn = new Date(record.lunchIn);
            const lunchDiffMs = lIn - lOut;
            if (lunchDiffMs > 0) {
              diffMs -= lunchDiffMs;
            }
          }

          // Add hospital hours if this is an exempt hospital case
          if (record && record.isHospitalExempt && record.hospitalHours) {
            diffMs += Number(record.hospitalHours) * 3600000;
          }
          
          if (record?.workAssignments?.length && record.paidIntervals?.length && !record.isManualOverride) {
            // A gate exit during assigned field work isn't a lunch break.
            diffMs = record.paidIntervals.reduce((sum, p) => sum + Date.parse(p.end) - Date.parse(p.start), 0);
          }
          durationMinutes = Math.max(0, Math.floor(diffMs / 60000));
          totalHours = Number((durationMinutes / 60).toFixed(2));
        }
      } catch (err) {
        console.error("Error parsing dates in calculateShift:", err);
      }
    }
    
    let regularHours = 0.0;
    let otHours = 0.0;
    let extraHours = 0.0;
    let isHalfDay = false;
    let isFullDay = false;
    let calculatedWage = 0.0;
    
    const isOfficeStaff = employee.modeOfWork && employee.modeOfWork.toLowerCase().trim() === 'office staff';
    const isEligible = employee.otEligible !== undefined ? (employee.otEligible === true || employee.otEligible === 'true') : !isOfficeStaff;
    const isAutoClosed = !!(record && record.autoCheckedOut);
    const travelHours = Math.max(0, Number(record?.travelHours) || 0);
    const travelPaidRatio = settings.travelTimePaidRatio !== undefined ? Number(settings.travelTimePaidRatio) : 0.50;
    const travelPay = travelHours * travelPaidRatio * hourlyRate;

    const forceHalfDay = record?.status === 'half-day leave' &&
      (record.halfDayPeriod || record.isManualOverride || /^manual$/i.test(record.source || ''));
    if (totalHours >= F && !forceHalfDay) {
      // Full Day + Overtime metadata
      isFullDay = true;
      regularHours = F;
      if (!isEligible || isAutoClosed) {
        otHours = 0.0;
      } else {
        const exactOT = totalHours - overtimeBaseHours;
        const graceHours = (Number(employee.otGraceMinutes) || 0) / 60;
        const billableOT = exactOT - graceHours;
        if (billableOT > 0) {
          const otMinutes = Math.round(billableOT * 60);
          if (otMinutes < 50) {
            otHours = 0.0;
          } else {
            const hoursPart = Math.floor(otMinutes / 60);
            const minutesPart = otMinutes % 60;
            otHours = minutesPart >= 50 ? hoursPart + 1.0 : hoursPart * 1.0;
          }
        } else {
          otHours = 0.0;
        }
      }
    } else if (totalHours >= h || forceHalfDay) {
      // Half Day + Extra Hours metadata
      isHalfDay = true;
      regularHours = h;
      if (isEligible) {
        extraHours = Math.max(0.0, Number((totalHours - h).toFixed(2)));
      }
    } else {
      // Under Half-Day
      regularHours = totalHours;
    }

    if (isEligible && record?.workAssignments?.length && record.earlyApprovedFrom) {
      const approvedEarly = Math.max(0,(record.earlyMinutes || 0)-(record.unapprovedEarlyMinutes || 0));
      // Approved early minutes must not be rounded into a second overtime payment.
      otHours = Number(Math.max(otHours, Math.min(totalHours,approvedEarly/60)).toFixed(2));
    }
    if (isEligible) {
      // Hourly pay * total hours (including overtime) + travel time at travelPaidRatio (default 0.5)
      calculatedWage = Number(((totalHours * hourlyRate) + travelPay).toFixed(2));
    } else if (isFullDay) {
      calculatedWage = Number((dailyRate + travelPay).toFixed(2));
    } else if (isHalfDay) {
      calculatedWage = Number(((dailyRate * 0.5) + travelPay).toFixed(2));
    } else {
      calculatedWage = Number(((totalHours * hourlyRate) + travelPay).toFixed(2));
    }
    
    return {
      durationMinutes,
      totalHours,
      regularHours,
      otHours,
      extraHours,
      isHalfDay,
      isFullDay,
      calculatedWage
    };
  }

  recalculateMonthCalculatedPay(monthStr = '2026-12', options = {}) {
    const { force = false, backupDir = BACKUPS_DIR } = options;
    const db = this.read();
    if (!db.settings) db.settings = {};
    const flagKey = `payRecalculatedAt_${monthStr}`;
    if (!force && db.settings[flagKey]) {
      return { skipped: true, monthStr, updated: 0 };
    }

    if (db) {
      try {
        if (!fs.existsSync(backupDir)) fs.mkdirSync(backupDir, { recursive: true });
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        const backupPath = path.join(backupDir, `data_pre_${monthStr}_pay_recalc_${stamp}.json`);
        fs.writeFileSync(backupPath, JSON.stringify(db), {flag:'wx'});
        console.log(`[Database] Pre-recalc backup saved to ${backupPath}`);
      } catch (bakErr) {
        console.error('[Database] Aborting pay recalculation because backup failed:', bakErr.message);
        return { skipped: true, error: bakErr.message, updated: 0 };
      }
    }

    const empMap = new Map((db.employees || []).map(e => [e.id, e]));
    let updated = 0;
    let skippedManual = 0;
    let unchanged = 0;

    for (const rec of (db.attendance || [])) {
      if (!rec || !rec.date || !rec.date.startsWith(monthStr)) continue;
      if (rec.isManualOverride) {
        skippedManual++;
        continue;
      }
      if (!rec.checkIn || !rec.checkOut || rec.status === 'absent' || rec.status === 'leave') {
        continue;
      }
      const emp = empMap.get(rec.employeeId);
      if (!emp) continue;

      const math = this.calculateShift(emp, rec.checkIn, rec.checkOut, rec);
      const oldWage = Number(rec.calculatedWage) || 0;
      const newWage = Number(math.calculatedWage) || 0;
      if (Math.abs(oldWage - newWage) > 0.009) {
        rec.calculatedWage = newWage;
        updated++;
      } else {
        unchanged++;
      }
    }

    db.settings[flagKey] = new Date().toISOString();
    this.writeAtomic(db, true);
    this.syncToExcelAsync();
    console.log(`[Database] Recalculated ${monthStr} pay: ${updated} updated, ${unchanged} unchanged, ${skippedManual} manual overrides preserved.`);
    return { skipped: false, monthStr, updated, unchanged, skippedManual };
  }

  // Get raw records in database
  getRawAttendance() {
    return this.read().attendance;
  }

  // Get attendance sheet for a specific date (YYYY-MM-DD)
  // Cross-references with active employees to dynamically add "Absent" entries
  getAttendanceForDate(dateStr, db = null) {
    const activeDb = db || this.read();
    const employees = (activeDb.employees || []).filter(e => e && e.status === 'active');
    const logs = hybrid.payrollDays((activeDb.attendance || []).filter(log => log && log.date === dateStr));
    
    // Map out employees already logged
    const loggedMap = new Map();
    logs.forEach(log => {
      if (log && log.employeeId) {
        loggedMap.set(log.employeeId, log);
      }
    });

    const fullSheet = [];

    // Process all active employees
    employees.forEach(emp => {
      if (loggedMap.has(emp.id)) {
        // Return existing record
        fullSheet.push(loggedMap.get(emp.id));
      } else {
        // Dynamically compute Absent record
        fullSheet.push({
          id: `abs_${emp.id}_${dateStr}`,
          employeeId: emp.id,
          employeeName: emp.name,
          siteName: "—",
          date: dateStr,
          checkIn: null,
          checkOut: null,
          duration: 0,
          regularHours: 0.0,
          otHours: 0.0,
          extraHours: 0.0,
          isHalfDay: false,
          isFullDay: false,
          calculatedWage: 0.0,
          messageText: "",
          status: "absent"
        });
      }
    });

    return fullSheet;
  }

  // Get attendance range for reporting/export
  getAttendanceForRange(startDateStr, endDateStr) {
    const start = new Date(startDateStr);
    const end = new Date(endDateStr);
    const list = [];
    
    const db = this.read();
    
    // Loop over each day in range safely in UTC
    for (let d = new Date(start); d <= end; d.setUTCDate(d.getUTCDate() + 1)) {
      const dateStr = d.toISOString().split('T')[0];
      const dailySheet = this.getAttendanceForDate(dateStr, db);
      list.push(...dailySheet);
    }
    
    return list;
  }

  // Camera attendance events are kept separately from the primary attendance sheet
  getCameraEvents() {
    const db = this.read();
    if (!db.cameraEvents) {
      db.cameraEvents = [];
      this.writeAtomic(db);
    }
    return db.cameraEvents;
  }

  pruneCameraEventsToRecentDays(days = 3, existingDb = null) {
    const db = existingDb || this.read();
    if (!Array.isArray(db.cameraEvents) || db.cameraEvents.length === 0) {
      return { kept: 0, archived: 0 };
    }

    const retainDays = Math.max(1, Number(days) || 3);
    const cutoff = new Date();
    cutoff.setHours(0, 0, 0, 0);
    cutoff.setDate(cutoff.getDate() - (retainDays - 1));
    const cutoffStr = getLocalDateString(cutoff);

    const getEvDate = (ev) => ev.date || (ev.timestamp ? getLocalDateString(ev.timestamp) : '');
    const distinctDates = Array.from(
      new Set(db.cameraEvents.map(ev => (ev ? getEvDate(ev) : '')).filter(Boolean))
    ).sort((a, b) => b.localeCompare(a));
    const keptActiveDates = new Set(distinctDates.slice(0, retainDays));

    const toKeep = [];
    const toArchive = [];
    for (const ev of db.cameraEvents) {
      if (!ev) continue;
      const evDate = getEvDate(ev);
      if (!evDate || evDate >= cutoffStr || keptActiveDates.has(evDate)) {
        toKeep.push(ev);
      } else {
        toArchive.push(ev);
      }
    }

    if (toArchive.length > 0) {
      this.archiveHistoricalCameraEvents(toArchive);
      db.cameraEvents = toKeep;
      if (!existingDb) {
        this.writeAtomic(db);
      }
    }

    return { kept: db.cameraEvents.length, archived: toArchive.length, cutoffStr };
  }

  saveCameraEvent(event) {
    const db = this.read();
    if (!db.cameraEvents) db.cameraEvents = [];

    // Ensure event metadata
    event.id = event.id || `cam_${randomUUID()}`;
    event.employeeName = event.employeeName || '';
    event.eventType = event.eventType || 'entry';
    event.siteName = event.siteName || 'Office';
    event.timestamp = event.timestamp || new Date().toISOString();
    event.date = event.date || getLocalDateString(event.timestamp);
    event.status = event.status || 'recorded';
    event.createdAt = event.createdAt || new Date().toISOString();

    // Save optional image bytes to a camera uploads folder
    if (event.imageBase64 && event.imageFilename) {
      try {
        const uploadsDir = path.join(__dirname, 'public', 'uploads', 'camera');
        if (!fs.existsSync(uploadsDir)) {
          fs.mkdirSync(uploadsDir, { recursive: true });
        }

        const cleanFilename = event.imageFilename.replace(/[^a-zA-Z0-9.\-_]/g, '_');
        const filename = `${event.id}_${cleanFilename}`;
        const filepath = path.join(uploadsDir, filename);
        const buffer = Buffer.from(event.imageBase64, 'base64');
        fs.writeFileSync(filepath, buffer);
        event.imageUrl = `/uploads/camera/${filename}`;
      } catch (imgErr) {
        console.warn('[CameraEvent] Failed to save attached image:', imgErr.message);
      }
      delete event.imageBase64;
    }

    const existingIndex = db.cameraEvents.findIndex(e => e.id === event.id);
    if (existingIndex >= 0) {
      db.cameraEvents[existingIndex] = { ...db.cameraEvents[existingIndex], ...event };
    } else {
      db.cameraEvents.push(event);
    }

    this.pruneCameraEventsToRecentDays(3, db);
    this.writeAtomic(db);
    return event;
  }

  getUnknownDetections() {
    const db = this.read();
    if (!db.unknownDetections) {
      db.unknownDetections = [];
      this.writeAtomic(db);
    }
    return db.unknownDetections;
  }

  saveUnknownDetection(event) {
    const db = this.read();
    if (!db.unknownDetections) db.unknownDetections = [];

    event.id = event.id || `unk_${Date.now()}_${Math.floor(Math.random() * 1000000)}`;
    event.cameraName = event.cameraName || 'CCTV Camera';
    event.siteName = event.siteName || 'Office';
    event.timestamp = event.timestamp || new Date().toISOString();
    event.date = event.date || event.timestamp.split('T')[0];
    event.confidence = event.confidence || 0.0;
    event.createdAt = event.createdAt || new Date().toISOString();

    if (event.imageBase64) {
      try {
        const uploadsDir = path.join(__dirname, 'public', 'uploads', 'camera');
        if (!fs.existsSync(uploadsDir)) {
          fs.mkdirSync(uploadsDir, { recursive: true });
        }
        const filename = `${event.id}.jpg`;
        const filepath = path.join(uploadsDir, filename);
        const buffer = Buffer.from(event.imageBase64, 'base64');
        fs.writeFileSync(filepath, buffer);
        event.imageUrl = `/uploads/camera/${filename}`;
        delete event.imageBase64;
      } catch (imgErr) {
        console.warn('[UnknownDetection] Failed to save attached image:', imgErr.message);
      }
    }

    if (event.raw_face_base64) {
      try {
        const uploadsDir = path.join(__dirname, 'public', 'uploads', 'camera');
        if (!fs.existsSync(uploadsDir)) {
          fs.mkdirSync(uploadsDir, { recursive: true });
        }
        const filename = `raw_${event.id}.jpg`;
        const filepath = path.join(uploadsDir, filename);
        const buffer = Buffer.from(event.raw_face_base64, 'base64');
        fs.writeFileSync(filepath, buffer);
        event.rawFaceUrl = `/uploads/camera/${filename}`;
        delete event.raw_face_base64;
      } catch (imgErr) {
        console.warn('[UnknownDetection] Failed to save raw face image:', imgErr.message);
      }
    }

    const existingIndex = db.unknownDetections.findIndex(e => e.id === event.id);
    if (existingIndex >= 0) {
      db.unknownDetections[existingIndex] = { ...db.unknownDetections[existingIndex], ...event };
    } else {
      db.unknownDetections.push(event);
      if (db.unknownDetections.length > 1000) {
        const toArchive = db.unknownDetections.slice(0, db.unknownDetections.length - 500);
        this.archiveHistoricalUnknownDetections(toArchive);
        db.unknownDetections = db.unknownDetections.slice(-500);
      }
    }

    this.writeAtomic(db, false, event.id.match(/^cctv_log_([a-f0-9]{32})$/)?.[1]);
    return event;
  }

  deleteUnknownDetection(id) {
    const db = this.read();
    if (!db.unknownDetections) return false;
    const index = db.unknownDetections.findIndex(e => e.id === id);
    if (index >= 0) {
      const event = db.unknownDetections[index];
      if (event.imageUrl) {
        try {
          const filepath = path.join(__dirname, 'public', event.imageUrl);
          if (fs.existsSync(filepath)) {
            // Keep files on disk to support TransactionManager undo deletes
            // fs.unlinkSync(filepath);
          }
        } catch(e) {}
      }
      if (event.rawFaceUrl) {
        try {
          const filepath = path.join(__dirname, 'public', event.rawFaceUrl);
          if (fs.existsSync(filepath)) {
            // Keep files on disk to support TransactionManager undo deletes
            // fs.unlinkSync(filepath);
          }
        } catch(e) {}
      }
      db.unknownDetections.splice(index, 1);
      this.writeAtomic(db);
      return true;
    }
    return false;
  }

  // CCTV camera management
  getCctvCameras() {
    const db = this.read();
    if (!db.cctvCameras) {
      db.cctvCameras = [];
      this.writeAtomic(db);
    }
    return db.cctvCameras;
  }

  saveCctvCamera(camera) {
    const db = this.read();
    if (!db.cctvCameras) db.cctvCameras = [];

    camera.id = camera.id || `cctv_${Date.now()}_${Math.floor(Math.random() * 1000000)}`;
    camera.name = camera.name || 'CCTV Camera';
    camera.source = camera.source || '';
    camera.siteId = camera.siteId || '';
    camera.eventType = camera.eventType || 'auto'; // 'entry', 'exit', or 'auto'
    camera.status = camera.status !== undefined ? camera.status : 'inactive'; // 'active' or 'inactive'
    camera.invertDirection = camera.invertDirection !== undefined ? !!camera.invertDirection : false;
    camera.updatedAt = new Date().toISOString();

    const existingIndex = db.cctvCameras.findIndex(c => c.id === camera.id);
    if (existingIndex >= 0) {
      db.cctvCameras[existingIndex] = { ...db.cctvCameras[existingIndex], ...camera };
    } else {
      camera.createdAt = new Date().toISOString();
      db.cctvCameras.push(camera);
    }

    this.writeAtomic(db);
    return camera;
  }

  deleteCctvCamera(id) {
    const db = this.read();
    if (!db.cctvCameras) return false;

    const initialLength = db.cctvCameras.length;
    db.cctvCameras = db.cctvCameras.filter(c => c.id !== id);
    
    if (db.cctvCameras.length !== initialLength) {
      this.writeAtomic(db);
      return true;
    }
    return false;
  }

  ensurePunches(record) {
    if (!record.punches) {
      record.punches = [];
    }
    
    // Auto-resolve source for any existing punches that lack one
    record.punches.forEach(p => {
      if (!p.source) {
        if (record.source === 'MANUAL' || record.source === 'Manual' || record.isManualOverride) {
          p.source = record.source || 'MANUAL';
        } else if (p.messageText && (p.messageText.includes('CCTV') || p.messageText.includes('Camera') || p.messageText.includes('Face recognized') || p.messageText.includes('CCTV Face recognized'))) {
          p.source = 'CCTV';
        } else if (p.messageText && (p.messageText.includes('Selfie') || p.messageText.includes('Geofence') || p.messageText.includes('selfie') || p.messageText.includes('Webcam Scan'))) {
          p.source = 'Selfie';
        } else if (p.messageText && (p.messageText.includes('Manually') || p.messageText.includes('Manual') || p.messageText.includes('Admin'))) {
          p.source = 'Manual';
        } else {
          p.source = 'WhatsApp';
        }
      }
    });

    // Add checkIn if not present
    if (record.checkIn) {
      const exists = record.punches.some(p => p.time === record.checkIn && p.type === 'in');
      if (!exists) {
        let source = 'WhatsApp';
        if (record.source === 'MANUAL' || record.source === 'Manual' || record.isManualOverride) {
          source = record.source || 'MANUAL';
        } else if (record.verificationMethod === 'Face Recognition' || (record.messageText && (record.messageText.includes('CCTV') || record.messageText.includes('Camera') || record.messageText.includes('Face recognized')))) {
          if (record.siteName && record.siteName.includes('Webcam Scan')) {
            source = 'Selfie';
          } else {
            source = 'CCTV';
          }
        } else if (record.messageText && (record.messageText.includes('Selfie') || record.messageText.includes('Geofence') || record.messageText.includes('Webcam Scan'))) {
          source = 'Selfie';
        }
        record.punches.push({
          time: record.checkIn,
          type: 'in',
          siteName: record.siteName || '—',
          messageText: record.messageText || '',
          source: source
        });
      }
    }
    
    // Add checkOut if not present
    if (record.checkOut) {
      const exists = record.punches.some(p => p.time === record.checkOut && p.type === 'out');
      if (!exists) {
        let source = 'WhatsApp';
        if (record.source === 'MANUAL' || record.source === 'Manual' || record.isManualOverride) {
          source = record.source || 'MANUAL';
        } else if (record.verificationMethod === 'Face Recognition' || (record.messageText && (record.messageText.includes('CCTV') || record.messageText.includes('Camera') || record.messageText.includes('Face recognized')))) {
          if (record.siteName && record.siteName.includes('Webcam Scan')) {
            source = 'Selfie';
          } else {
            source = 'CCTV';
          }
        } else if (record.messageText && (record.messageText.includes('Selfie') || record.messageText.includes('Geofence') || record.messageText.includes('Webcam Scan'))) {
          source = 'Selfie';
        }
        record.punches.push({
          time: record.checkOut,
          type: 'out',
          siteName: record.siteName || '—',
          messageText: record.messageText || '',
          source: source
        });
      }
    }
    
    // Preserve chronological punches (including explicit 'Auto' 10:30 PM checkouts)
    // Sort punches chronologically
    record.punches.sort((a, b) => new Date(a.time) - new Date(b.time));
  }

  // Save/Update attendance log
  // Handles manual adjustments and triggers shift calculations
  approveWorkday({id, date, employeeId, action, reportKey, earlyMinutes}) {
    const current = this.read().attendance.find(r => r.id === id && r.date === date && r.employeeId === employeeId);
    if (!current?.workAssignments?.length || current.isManualOverride || current.status === 'leave')
      throw Error('This day cannot be approved. Refresh the log.');
    const row = structuredClone(current);
    const emp = this.getEmployees().find(e => e.id === employeeId);
    const shift = this.getEmployeeShiftForDate(emp,date);
    if (action === 'site') {
      const job = row.workAssignments.find(j => j.reportKey === reportKey);
      if (!job || job.siteId || job.approvedAt) throw Error('Site already reviewed or unavailable.');
      job.approvedAt = new Date().toISOString();
    } else if (action === 'early') {
      hybrid.applyWorkday(row,shift);
      if (!row.unapprovedEarlyMinutes || row.earlyMinutes !== earlyMinutes) throw Error('Early time changed. Refresh before approval.');
      row.earlyApprovedFrom = row.firstWorkStart;
      row.earlyApprovedAt = new Date().toISOString();
    } else throw Error('Choose a site or early time to approve.');
    return this.saveAttendance(row);
  }

  saveAttendance(record) {
    const db = this.read();
    const employee = db.employees.find(e => e.id === record.employeeId);
    
    if (!employee) {
      throw new Error(`Employee with ID ${record.employeeId} not found.`);
    }

    // Set defaults
    record.id = record.id || `att_${Date.now()}_${Math.floor(Math.random() * 1000000)}`;
    record.employeeName = employee.name;
    record.date = record.date || getLocalDateString();

    const existingIndex = db.attendance.findIndex(a => a.employeeId === record.employeeId && a.date === record.date);
    const priorDay = db.attendance[existingIndex];
    if (priorDay?.isManualOverride && !record.isManualOverride && !/^manual$/i.test(record.source || '')) return priorDay;
    if (priorDay?.workAssignments?.length && record.source === 'MANUAL' && !record.isManualOverride) {
      throw Error('Use manual override to change an assigned workday.');
    }
    // Manual override forces punches to exactly matching new times
    if (record.isManualOverride) {
      record.punches = [];
      if (record.checkIn) {
        record.punches.push({ time: record.checkIn, type: 'in', siteName: record.siteName || '—', messageText: 'Manually Entered Check-In' });
      }
      if (record.checkOut) {
        record.punches.push({ time: record.checkOut, type: 'out', siteName: record.siteName || '—', messageText: 'Manually Entered Check-Out' });
      }
    }
    if (priorDay?.workAssignments?.length && !record.isManualOverride && record.status !== 'leave') {
      record.workAssignments ??= priorDay.workAssignments;
      record.earlyApprovedFrom ??= priorDay.earlyApprovedFrom;
      record.priorTravelHours ??= priorDay.priorTravelHours;
      record.punches ??= [];
    }
    if (!record.workAssignments?.length || record.isManualOverride) this.ensurePunches(record);

    // Smart Multi-Shift Merging:
    // If a record for the same employee and date already exists under a different ID, merge them.
    if (existingIndex >= 0) {
      const existing = db.attendance[existingIndex];
      if (existing.id !== record.id) {
        // Skip merge if existing has manual override
        if (existing.isManualOverride && !record.isManualOverride && record.source !== 'MANUAL' && record.source !== 'Manual') {
          console.log(`[Database] Skipping update/merge for employee ${record.employeeName} on ${record.date} because a manual override is active.`);
          return existing;
        }

        if (record.status === 'leave') {
          // Full-day leave overrides existing check-in/work record
          const existingMsgs = existing.messageText ? existing.messageText.split('|').map(m => m.trim()).filter(Boolean) : [];
          const incomingMsgs = record.messageText ? record.messageText.split('|').map(m => m.trim()).filter(Boolean) : [];
          const combinedMsgs = [...new Set([...existingMsgs, ...incomingMsgs])];
          
          record.messageText = combinedMsgs.join(' | ');
          record.checkIn = null;
          record.checkOut = null;
          record.punches = [];
          record.status = 'leave';
          record.duration = 0;
          record.regularHours = 0;
          record.otHours = 0;
          record.extraHours = 0;
          record.isHalfDay = false;
          record.isFullDay = false;
          record.calculatedWage = 0;
          record.isLate = false;
          record.id = existing.id;
        } else if (existing.status === 'leave') {
          // Incoming check-in overrides existing leave record
          const existingMsgs = existing.messageText ? existing.messageText.split('|').map(m => m.trim()).filter(Boolean) : [];
          const incomingMsgs = record.messageText ? record.messageText.split('|').map(m => m.trim()).filter(Boolean) : [];
          const combinedMsgs = [...new Set([...existingMsgs, ...incomingMsgs])];
          
          record.messageText = combinedMsgs.join(' | ');
          record.id = existing.id;
          // Rest of saveAttendance will process incoming check-in
        } else {
          // Standard Multi-Shift Merging:
          // Build punches for both existing and incoming
          if (!existing.workAssignments?.length) this.ensurePunches(existing);
          if (!record.punches.length) this.ensurePunches(record);

          // Filter out prior Auto-Checkout punches only when an incoming real check-out replaces them
          const cleanIncomingPunches = record.punches.filter(p => !p.messageText || !p.messageText.includes('System Auto-Checkout'));
          const hasRealOutPunch = cleanIncomingPunches.some(p => p.type === 'out' && p.source !== 'Auto');
          const cleanExistingPunches = hasRealOutPunch
            ? existing.punches.filter(p => p.source !== 'Auto' && (!p.messageText || (!p.messageText.includes('System Auto-Checkout') && !p.messageText.includes('Auto Check-Out'))))
            : [...existing.punches];
          if (hasRealOutPunch) {
            record.autoCheckedOut = false;
          } else if (existing.autoCheckedOut) {
            record.autoCheckedOut = true;
          }

          // Combine and de-duplicate punches within a 3-minute window per type (keeps distinct lunch/multi-shift punches)
          const combinedPunches = [...cleanExistingPunches, ...cleanIncomingPunches]
            .filter(p => p && p.time)
            .sort((a, b) => new Date(a.time) - new Date(b.time));
          const uniquePunches = [];
          const lastMsByType = {};
          const PUNCH_DEDUPE_WINDOW_MS = 3 * 60 * 1000;
          for (const p of combinedPunches) {
            const tMs = new Date(p.time).getTime();
            const pType = (p.type || 'in') + (record.workAssignments?.length ? ':' + p.source : '');
            const prevMs = lastMsByType[pType];
            // A verified exit followed by re-entry starts a new visit, even inside the window.
            if (Number.isFinite(tMs) && prevMs !== undefined && uniquePunches.at(-1)?.type === p.type &&
                Math.abs(tMs - prevMs) < PUNCH_DEDUPE_WINDOW_MS) {
              // Keep higher-priority source or newer metadata inside window
              const lastIdx = uniquePunches.findLastIndex ? uniquePunches.findLastIndex(x => (x.type || 'in') === (p.type || 'in') && (!record.workAssignments?.length || x.source === p.source)) : -1;
              if (lastIdx >= 0) {
                const prev = uniquePunches[lastIdx];
                const prevPri = SOURCE_PRIORITY[prev.source] || 0;
                const nextPri = SOURCE_PRIORITY[p.source] || 0;
                if (nextPri > prevPri) uniquePunches[lastIdx] = p;
              }
              continue;
            }
            if (Number.isFinite(tMs)) lastMsByType[pType] = tMs;
            uniquePunches.push(p);
          }
          
          record.punches = uniquePunches;

          // Set checkIn to the earliest punch
          // Set checkOut to the latest punch
          const ins = record.punches.filter(p => p.type === 'in');
          const outs = record.punches.filter(p => p.type === 'out');
          
          if (ins.length > 0) {
            record.checkIn = ins[0].time;
          }
          if (record.punches.length > 0) {
            const lastPunch = record.punches[record.punches.length - 1];
            if (lastPunch.type === 'in') {
              record.checkOut = null;
            } else {
              record.checkOut = lastPunch.time;
            }
          } else {
            record.checkOut = null;
          }

          // 3. Merge siteName
          const existingSites = existing.siteName ? existing.siteName.split('/').map(s => s.trim()).filter(s => s && s !== '—') : [];
          const incomingSites = record.siteName ? record.siteName.split('/').map(s => s.trim()).filter(s => s && s !== '—') : [];
          const combinedSites = [...new Set([...existingSites, ...incomingSites])];
          record.siteName = combinedSites.join(' / ') || '—';

          // 4. Merge messageText
          const existingMsgs = existing.messageText ? existing.messageText.split('|').map(m => m.trim()).filter(Boolean) : [];
          const incomingMsgs = record.messageText ? record.messageText.split('|').map(m => m.trim()).filter(Boolean) : [];
          const combinedMsgs = [...new Set([...existingMsgs, ...incomingMsgs])];
          record.messageText = combinedMsgs.join(' | ');

          // 5. Merge travelHours
          record.travelHours = Math.max(Number(existing.travelHours) || 0.0, Number(record.travelHours) || 0.0);

          // 6. Merge hospital cases
          if (existing.isHospitalCase || record.isHospitalCase) {
            record.isHospitalCase = true;
            record.hospitalHours = Math.max(Number(existing.hospitalHours) || 0.0, Number(record.hospitalHours) || 0.0);
          }

          // Use the existing ID so we overwrite/update the existing entry in db
          record.id = existing.id;
        }
      }
    }
    record.regularHours = Number(record.regularHours) || 0.0;
    record.otHours = Number(record.otHours) || 0.0;
    record.extraHours = Number(record.extraHours) || 0.0;
    record.isHalfDay = record.isHalfDay === true || record.isHalfDay === 'true';
    record.isFullDay = record.isFullDay === true || record.isFullDay === 'true';
    record.calculatedWage = Number(record.calculatedWage) || 0.0;
    record.travelHours = Number(record.travelHours) || 0.0;
    
    // Set scannedCheckIn automatically to true if there is any punch from CCTV or Selfie
    if (record.punches && record.punches.length > 0) {
      const hasPhysicalScan = record.punches.some(p => p.source === 'CCTV' || p.source === 'Selfie');
      if (hasPhysicalScan) {
        record.scannedCheckIn = true;
      }
    }

    // Unless it's a manual override or leave, ensure checkIn/checkOut are correctly computed from punches
    if (!record.isManualOverride && record.status !== 'leave' && record.punches && record.punches.length > 0) {
      // Keep punch types intact to preserve physical entry/exit directions (e.g. from CCTV)
      
      const ins = record.punches.filter(p => p.type === 'in');
      if (ins.length > 0) {
        record.checkIn = ins[0].time;
      }
      
      const lastPunch = record.punches[record.punches.length - 1];
      if (lastPunch.type === 'in') {
        record.checkOut = null;
      } else {
        record.checkOut = lastPunch.time;
      }
    }

    if (record.workAssignments?.length && !record.isManualOverride && record.status !== 'leave') {
      hybrid.applyWorkday(record, this.getEmployeeShiftForDate(employee,record.date));
    }
    // Strict Late Check-in Check against registry shift start time
    const { shiftStart } = this.getEmployeeShiftForDate(employee, record.date);
    if (record.checkIn && shiftStart && shiftStart.includes(':')) {
      try {
        const checkInDate = new Date(record.checkIn);
        const checkInH = checkInDate.getHours();
        const checkInM = checkInDate.getMinutes();
        const [startH, startM] = shiftStart.split(':').map(Number);
        const checkInMinutes = checkInH * 60 + checkInM;
        const shiftStartMinutes = startH * 60 + startM;
        
        if (checkInMinutes > shiftStartMinutes) { // sharp time (no grace period)
          record.isLate = true;
        } else {
          record.isLate = false;
          if (record.status === 'late' || record.status === 'Late Check-in') {
            record.status = ''; // Force fallback to default active/completed status
          }
        }
      } catch (err) {
        console.warn(`[saveAttendance] Failed to evaluate check-in time comparison:`, err.message);
      }
    }

    if (record.status === 'Early Check-out') {
      record.isEarlyCheckout = true;
    }

    // Calculate hospital exemption status
    const monthStr = record.date.substring(0, 7);
    if (record.isHospitalCase) {
      const usage = this.getHospitalUsageForMonth(record.employeeId, monthStr, record.date, db);
      const claimedHours = Number(record.hospitalHours || 0);
      if (usage.days < 2 && (usage.hours + claimedHours) <= 2) {
        record.isHospitalExempt = true;
      } else {
        record.isHospitalExempt = false;
      }
    } else {
      record.isHospitalExempt = false;
    }

    // Respect explicit manual overrides (never auto-clear a 0h manual override!)
    if (record.checkIn && record.checkOut && !record.isManualOverride) {
      const shiftMath = this.calculateShift(employee, record.checkIn, record.checkOut, record);
      record.duration = shiftMath.durationMinutes;
      record.regularHours = shiftMath.regularHours;
      record.otHours = shiftMath.otHours;
      record.extraHours = shiftMath.extraHours;
      record.isHalfDay = shiftMath.isHalfDay;
      record.isFullDay = shiftMath.isFullDay;
      record.calculatedWage = shiftMath.calculatedWage;
      
      // Detect early check-out
      let isEarlyOut = false;
      const { shiftEnd } = this.getEmployeeShiftForDate(employee, record.date);
      if (shiftEnd && shiftEnd.includes(':')) {
        try {
          const checkOutDate = new Date(record.checkOut);
          const coHour = checkOutDate.getHours();
          const coMinute = checkOutDate.getMinutes();
          const checkOutMinutes = coHour * 60 + coMinute;

          const [shEndHour, shEndMin] = shiftEnd.split(':').map(Number);
          const shiftEndMinutes = shEndHour * 60 + shEndMin;
          if (checkOutMinutes < shiftEndMinutes - 5) {
            isEarlyOut = true;
          }
        } catch (e) {
          console.error("Failed to calculate early checkout:", e);
        }
      }
      record.isEarlyCheckout = isEarlyOut;

      if (record.isHalfDay) {
        record.status = "half-day leave";
      } else if (record.isEarlyCheckout) {
        record.status = "Early Check-out";
      } else if (record.status === 'Late Check-in' || record.status === 'late' || record.isLate) {
        record.isLate = true;
        if (record.scannedCheckIn || record.checkOut) {
          record.status = "Late Check-in";
        } else {
          record.status = "late";
        }
      } else {
        record.status = "completed";
      }
    } else if (record.checkIn && !record.checkOut) {
      // Active check-in
      record.duration = 0;
      record.regularHours = 0.0;
      record.otHours = 0.0;
      record.extraHours = 0.0;
      record.isHalfDay = false;
      record.isFullDay = false;
      record.calculatedWage = 0.0;
      record.isEarlyCheckout = false;
      if (record.status === 'out-for-lunch') {
        // Preserve lunch break state without closing the shift
      } else if (record.status === 'Late Check-in' || record.status === 'late' || record.isLate) {
        record.isLate = true;
        if (record.scannedCheckIn) {
          record.status = "Late Check-in";
        } else {
          record.status = "late";
        }
      } else {
        record.status = "checked-in";
      }
    } else if (!record.checkIn && record.checkOut) {
      // Incomplete check-out (missing check-in punch)
      record.duration = 0;
      record.regularHours = 0.0;
      record.otHours = 0.0;
      record.extraHours = 0.0;
      record.isHalfDay = false;
      record.isFullDay = false;
      record.calculatedWage = 0.0;
      if (!record.status || record.status === 'completed' || record.status === 'checked-in') {
        record.status = "Missing Check-in";
      }
    }

    // Insert or update
    const index = existingIndex;
    if (index >= 0) {
      if (db.attendance[index].isManualOverride && !record.isManualOverride && record.source !== 'MANUAL' && record.source !== 'Manual') {
        console.log(`[Database] Skipping update for employee ${record.employeeName} on ${record.date} because a manual override is active.`);
        return db.attendance[index];
      }
      const prevRec = db.attendance[index];
      const prevPri = SOURCE_PRIORITY[prevRec.source] || 0;
      const nextPri = SOURCE_PRIORITY[record.source] || 0;
      const mergedSource = nextPri >= prevPri ? (record.source || prevRec.source) : prevRec.source;
      db.attendance[index] = {
        ...prevRec,
        ...record,
        source: mergedSource,
        verifiedBy: record.verifiedBy || prevRec.verifiedBy
      };
    } else {
      db.attendance.push(record);
    }

    this.writeAtomic(db);
    this.syncToExcelAsync();
    return record;
  }

  // Check-in or Check-out directly by employee name & site name (from parser)
  // Handles linking or flags it
  recordSingleFromWhatsApp(parsedData, rawText, messageTimestamp = null) {
    let db = this.read();
    const leave = ['leave','half-day-leave'].includes(parsedData.extractedAction);
    if (parsedData.reason === 'Work site not specified/recognized' &&
        /^\s*\d{1,2}[:.]\d{2}\s*(?:am|pm)?\s*$/i.test(rawText) &&
        phones.unique(parsedData.rawSender,db.employees,parsedData.senderJid)?.id === parsedData.matchedEmployeeId &&
        parsedData.matchedEmployeeId && (parsedData.checkInTime || parsedData.checkOutTime)) {
      parsedData.extractedSite = 'Site not specified';
      parsedData.reason = '';
      parsedData.isSuccess = true;
    }
    if (parsedData.isSuccess && !leave && messageTimestamp &&
        [parsedData.checkInTime,parsedData.checkOutTime].some(t=>Date.parse(t)>Date.parse(parsedData.sentAt || messageTimestamp)+60000)) {
      parsedData.isSuccess = false;
      parsedData.reason = 'Punch is later than the message. Confirm work date and AM/PM.';
    }
    if (leave && parsedData.isSuccess) {
      const date = parsedData.leaveDate || getLocalDateString(messageTimestamp || new Date());
      const previous = db.attendance.find(a=>a.employeeId===parsedData.matchedEmployeeId && a.date===date);
      if (previous) {
        const status = parsedData.extractedAction==='leave' ? 'leave' : 'half-day leave';
        const physical = previous.punches?.some(p=>['CCTV','Biometric','Punching Machine'].includes(p.source));
        if (!physical && previous.status===status && (status==='leave' ||
            previous.halfDayPeriod===(parsedData.halfDayPeriod || 'second'))) return previous;
        parsedData.isSuccess = false;
        parsedData.reason = physical ? 'CCTV or biometric attendance conflicts with leave' : 'Existing attendance or leave requires review';
      }
    }
    
    // Auto-registration from text messages is disabled to prevent message text/phrases (e.g., "Good morning") from creating garbage employee profiles.
    // Any unrecognized names will go to the Exception Resolution Board for manual review and mapping.

    if (!parsedData.isSuccess) {
      // Flag message for manual admin review
      return this.savePendingMessage({
        id: `msg_${Date.now()}_${Math.floor(Math.random() * 1000000)}`,
        timestamp: messageTimestamp || new Date().toISOString(),
        sender: parsedData.rawSender || "Unknown",
        senderJid: parsedData.senderJid || "",
        senderNameHint: parsedData.senderNameHint || "",
        messageText: rawText,
        reason: leave ? [parsedData.extractedName,parsedData.leaveDate,parsedData.reason].filter(Boolean).join(' · ') :
          parsedData.reason || "Unable to extract details",
        ...(leave ? {reportKey:parsedData.reportKey,leaveDate:parsedData.leaveDate,halfDayPeriod:parsedData.halfDayPeriod} : {}),
        extractedName: parsedData.extractedName,
        extractedSite: parsedData.extractedSite,
        extractedAction: parsedData.extractedAction,
        extractedTime: parsedData.extractedTime
      });
    }

    const employee = (db.employees || []).find(e => e && e.id === parsedData.matchedEmployeeId);
    const site = (db.sites || []).find(s => s && s.id === parsedData.matchedSiteId) || { name: parsedData.extractedSite || "Main Site" };
    
    if (!employee) {
      return this.savePendingMessage({
        id: `msg_${Date.now()}_${Math.floor(Math.random() * 1000000)}`,
        timestamp: messageTimestamp || new Date().toISOString(),
        sender: parsedData.rawSender || "Unknown",
        senderJid: parsedData.senderJid || "",
        senderNameHint: parsedData.senderNameHint || "",
        messageText: rawText,
        reason: "Worker name unrecognized in directory",
        extractedName: parsedData.extractedName,
        extractedSite: site.name,
        extractedAction: parsedData.extractedAction,
        extractedTime: parsedData.extractedTime
      });
    }

    const todayStr = messageTimestamp
      ? getLocalDateString(messageTimestamp)
      : getLocalDateString();
    
    // Determine target attendance log date from the parsed timestamps (or fallback to today)
    let targetDateStr = todayStr;
    if (parsedData.checkInTime) {
      targetDateStr = getLocalDateString(parsedData.checkInTime);
    } else if (parsedData.checkOutTime) {
      targetDateStr = getLocalDateString(parsedData.checkOutTime);
    }

    if (leave && parsedData.leaveDate) targetDateStr = parsedData.leaveDate;
    const existingLogIndex = db.attendance.findIndex(a => a.employeeId === employee.id && a.date === targetDateStr);

    // Dynamic timestamp helpers to align defaults with the target date
    const getFallbackTimestamp = () => {
      const fallbackBase = messageTimestamp ? new Date(messageTimestamp) : new Date();
      const timePart = fallbackBase.toTimeString().split(' ')[0]; // HH:MM:SS
      try {
        return new Date(`${targetDateStr}T${timePart}`).toISOString();
      } catch (e) {
        return fallbackBase.toISOString();
      }
    };

    // Robust Out-of-Order and Split-Message Merging logic
    const isStandardPunch = parsedData.extractedAction === 'in' || parsedData.extractedAction === 'out' || parsedData.extractedAction === 'completed';
    if (existingLogIndex >= 0 && parsedData.extractedAction === 'completed') {
      const existing = db.attendance[existingLogIndex];
      if ([['in',parsedData.checkInTime],['out',parsedData.checkOutTime]].every(([type,time])=>
          existing.punches?.some(p=>p.source==='WhatsApp' && p.type===type && p.time===time && p.messageText===rawText)))
        return existing;
    }
    if (existingLogIndex >= 0 && isStandardPunch && parsedData.extractedAction !== 'completed') {
      const existing = db.attendance[existingLogIndex];
      const incomingTimeStr = parsedData.checkInTime || parsedData.checkOutTime || getFallbackTimestamp();
      if (existing.punches?.some(p=>p.source==='WhatsApp' && p.time===incomingTimeStr &&
          p.messageText===rawText)) return existing;
      
      if (existing && existing.checkIn) {
        const existingCheckInTime = new Date(existing.checkIn).getTime();
        const incomingTime = new Date(incomingTimeStr).getTime();
        // Late delivery can follow the nightly synthetic checkout. Merge the real OUT
        // as a new punch so saveAttendance removes Auto and retains the CCTV history.
        if (existing.autoCheckedOut && existing.punches?.some(p=>p.source==='Auto') &&
            incomingTime-existingCheckInTime>=3*3600000 &&
            (parsedData.extractedAction==='out' || /^\s*\d{1,2}[:.]\d{2}\s*(?:am|pm)?\s*$/i.test(rawText))) {
          return this.saveAttendance({employeeId:employee.id,date:targetDateStr,siteName:site.name,
            messageText:rawText,checkOut:incomingTimeStr,source:'WhatsApp',status:'completed',
            punches:[{type:'out',time:incomingTimeStr,siteName:site.name,source:'WhatsApp',messageText:rawText}]});
        }
        
        if (!existing.checkOut) {
          // Case 1: Existing check-in exists, check-out is null
          if (incomingTime - existingCheckInTime >= 3 * 60 * 60 * 1000) {
            // New time is >= 3 hours after existing check-in -> treat as check-out
            console.log(`[Database] Employee ${employee.name} already checked in at ${existing.checkIn}. Converting subsequent message to check-out.`);
            parsedData.extractedAction = 'out';
            parsedData.checkOutTime = incomingTimeStr;
            parsedData.checkInTime = null;
          } else if (existingCheckInTime - incomingTime >= 3 * 60 * 60 * 1000) {
            // New time is >= 3 hours BEFORE existing check-in -> treat new time as check-in, existing as check-out
            console.log(`[Database] Employee ${employee.name} has check-in at ${existing.checkIn}. Incoming time ${incomingTimeStr} is earlier. Shifting check-in to check-out.`);
            parsedData.extractedAction = 'out';
            parsedData.checkOutTime = existing.checkIn;
            parsedData.checkInTime = incomingTimeStr;
            existing.checkIn = incomingTimeStr;
          }
        } else {
          // Case 2: Existing check-in and check-out are both set
          const existingCheckOutTime = new Date(existing.checkOut).getTime();
          // New time is earlier than check-in -> update check-in
          // Merge a separate IN below so existing camera punches keep their source.
          if (incomingTime > existingCheckOutTime) {
            // New time is later than check-out -> update check-out
            console.log(`[Database] Employee ${employee.name} already has full shift. Incoming time ${incomingTimeStr} is later than check-out. Updating check-out.`);
            existing.checkOut = incomingTimeStr;
            parsedData.extractedAction = 'out';
            parsedData.checkOutTime = incomingTimeStr;
            parsedData.checkInTime = existing.checkIn;
          }
        }
      }
    }

    if (parsedData.extractedAction === 'completed') {
      // Option 1 Completed Range (Both times supplied in single text)
      const record = {
        employeeId: employee.id,
        employeeName: employee.name,
        siteName: site.name,
        date: targetDateStr,
        checkIn: parsedData.checkInTime,
        checkOut: parsedData.checkOutTime,
        messageText: rawText,
        source: parsedData.source || 'WhatsApp',
        status: "completed",
        travelHours: parsedData.travelHours || 0.0,
        punches: []
      };
      if (record.checkIn) {
        record.punches.push({
          time: record.checkIn,
          type: 'in',
          siteName: site.name,
          messageText: rawText,
          source: parsedData.source || 'WhatsApp'
        });
      }
      if (record.checkOut) {
        record.punches.push({
          time: record.checkOut,
          type: 'out',
          siteName: site.name,
          messageText: rawText,
          source: parsedData.source || 'WhatsApp'
        });
      }
      return this.saveAttendance(record);
    } else if (parsedData.extractedAction === 'half-day-leave') {
      const targetDate = parsedData.leaveDate || targetDateStr;
      let halfDayHours = this.getSettings().standardHalfDayHours || 4.0;
      let checkInISO = null;
      let checkOutISO = null;

      const { shiftStart, shiftEnd } = this.getEmployeeShiftForDate(employee, targetDate);

      if (shiftStart && shiftEnd) {
        try {
          const [startH, startM] = shiftStart.split(':').map(Number);
          const [endH, endM] = shiftEnd.split(':').map(Number);
          let shiftMinutes = (endH * 60 + endM) - (startH * 60 + startM);
          if (shiftMinutes < 0) shiftMinutes += 24 * 60;
          const shiftHours = shiftMinutes / 60;
          const fullDayHours = shiftHours >= 9.0 ? shiftHours - 1.0 : shiftHours;
          halfDayHours = fullDayHours / 2.0;

          // Compute check-in/out based on which half of the day
          const period = parsedData.halfDayPeriod || 'second'; // default: afternoon leave
          const makeISO = (datePart, h, m) => {
            const d = new Date(`${datePart}T${String(h).padStart(2,'0')}:${String(m).padStart(2,'0')}:00`);
            return d.toISOString();
          };

          if (period === 'first') {
            // Morning leave: worked 0 hours in morning, present in afternoon
            // Check-in = after lunch (14:00), Check-out = shiftEnd
            checkInISO = makeISO(targetDate, 14, 0);
            checkOutISO = makeISO(targetDate, endH, endM);
          } else {
            // Afternoon/evening leave: present in morning, leaves at noon
            // Check-in = shiftStart, Check-out = noon (13:00)
            checkInISO = makeISO(targetDate, startH, startM);
            checkOutISO = makeISO(targetDate, 13, 0);
          }

          // Recalculate half-day hours from the resolved check-in/out window
          const actualMinutes = (new Date(checkOutISO) - new Date(checkInISO)) / 60000;
          if (actualMinutes > 0) halfDayHours = actualMinutes / 60;

        } catch (err) {
          console.warn(`[half-day-leave] Failed to parse custom shift times for ${employee.name}:`, err.message);
        }
      }

      const halfWage = Number(((employee.dailyRate || 0) * 0.5).toFixed(2));
      const record = {
        employeeId: employee.id,
        employeeName: employee.name,
        siteName: site.name || "—",
        date: targetDate,
        checkIn: checkInISO,
        checkOut: checkOutISO,
        duration: Math.round(halfDayHours * 60),
        regularHours: Number(halfDayHours.toFixed(2)),
        otHours: 0.0,
        extraHours: 0.0,
        isHalfDay: true,
        isFullDay: false,
        calculatedWage: halfWage,
        halfDayPeriod: parsedData.halfDayPeriod || 'second',
        messageText: rawText,
        status: "half-day leave",
        travelHours: 0.0
      };
      if (existingLogIndex >= 0) {
        record.id = db.attendance[existingLogIndex].id;
      }
      return this.saveAttendance(record);
    } else if (parsedData.extractedAction === 'leave') {
      // Record clean Leave log
      const targetDate = parsedData.leaveDate || targetDateStr;
      const record = {
        employeeId: employee.id,
        employeeName: employee.name,
        siteName: site.name || "—",
        date: targetDate,
        checkIn: null,
        checkOut: null,
        duration: 0,
        regularHours: 0.0,
        otHours: 0.0,
        extraHours: 0.0,
        isHalfDay: false,
        isFullDay: false,
        calculatedWage: 0.0,
        messageText: rawText,
        status: "leave",
        travelHours: 0.0
      };
      return this.saveAttendance(record);
    } else if (parsedData.extractedAction === 'out-for-lunch') {
      if (existingLogIndex >= 0) {
        const existing = db.attendance[existingLogIndex];
        if (existing.messageText) {
          const parts = existing.messageText.split(' | ').map(p => p.trim());
          if (!parts.includes(rawText.trim())) {
            existing.messageText = [...parts, rawText.trim()].join(' | ');
          }
        } else {
          existing.messageText = rawText;
        }
        existing.status = 'out-for-lunch';
        if (parsedData.breakStart) existing.breakStart = parsedData.breakStart;
        if (parsedData.breakEnd) existing.breakEnd = parsedData.breakEnd;
        return this.saveAttendance(existing);
      }
      return this.savePendingMessage({
        id: `msg_${Date.now()}_${Math.floor(Math.random() * 1000000)}`,
        timestamp: messageTimestamp || new Date().toISOString(),
        sender: parsedData.rawSender || "Unknown",
        messageText: rawText,
        reason: "Out for lunch message without an active check-in",
        extractedName: employee.name,
        extractedSite: site.name,
        extractedAction: "out-for-lunch",
        extractedTime: parsedData.extractedTime,
        extractedDate: targetDateStr
      });
    } else if (parsedData.extractedAction === 'late') {
      if (existingLogIndex >= 0) {
        const existing = db.attendance[existingLogIndex];
        existing.isLate = true;
        if (parsedData.hospitalHours) {
          existing.isHospitalCase = true;
          existing.hospitalHours = parsedData.hospitalHours;
        }
        if (existing.messageText) {
          const parts = existing.messageText.split(' | ').map(p => p.trim());
          if (!parts.includes(rawText.trim())) {
            existing.messageText = [...parts, rawText.trim()].join(' | ');
          }
        } else {
          existing.messageText = rawText;
        }
        return this.saveAttendance(existing);
      }
      
      const record = {
        employeeId: employee.id,
        employeeName: employee.name,
        siteName: site.name,
        date: targetDateStr,
        checkIn: null,
        checkOut: null,
        messageText: rawText,
        status: "late",
        isLate: true,
        isHospitalCase: !!parsedData.isHospitalCase,
        hospitalHours: parsedData.hospitalHours || 0.0,
        scannedCheckIn: false,
        travelHours: parsedData.travelHours || 0.0,
        punches: []
      };
      return this.saveAttendance(record);
    } else if (parsedData.extractedAction === 'in') {
      // Create new check-in
      const record = {
        employeeId: employee.id,
        employeeName: employee.name,
        siteName: site.name,
        date: targetDateStr,
        checkIn: parsedData.checkInTime || getFallbackTimestamp(),
        checkOut: null,
        messageText: rawText,
        status: parsedData.isLate ? "late" : "checked-in",
        isLate: !!parsedData.isLate,
        isHospitalCase: !!parsedData.isHospitalCase,
        hospitalHours: parsedData.hospitalHours || 0.0,
        scannedCheckIn: false,
        travelHours: parsedData.travelHours || 0.0
      };
      record.punches = [
        {
          time: record.checkIn,
          type: 'in',
          siteName: site.name,
          messageText: rawText,
          source: parsedData.source || 'WhatsApp'
        }
      ];
      return this.saveAttendance(record);
    } else if (parsedData.extractedAction === 'out') {
      const timestamp = parsedData.checkOutTime || getFallbackTimestamp();
      if (existingLogIndex >= 0) {
        const existing = db.attendance[existingLogIndex];
        // Apply check-out
        existing.checkOut = timestamp;
        if (!existing.punches) existing.punches = [];
        const punchExists = existing.punches.some(p => p.time === timestamp && p.type === 'out');
        if (!punchExists) {
          existing.punches.push({
            time: timestamp,
            type: 'out',
            siteName: site.name,
            messageText: rawText,
            source: parsedData.source || 'WhatsApp'
          });
        }
        
        let isNewMessageText = true;
        if (existing.messageText) {
          const parts = existing.messageText.split(' | ').map(p => p.trim());
          if (parts.includes(rawText.trim())) {
            isNewMessageText = false;
          } else {
            existing.messageText = [...parts, rawText.trim()].join(' | ');
          }
        } else {
          existing.messageText = rawText;
        }

        if (isNewMessageText) {
          if (parsedData.travelHours) {
            existing.travelHours = Math.max(existing.travelHours || 0.0, parsedData.travelHours);
          }
          if (parsedData.isHospitalCase) {
            existing.isHospitalCase = true;
            existing.hospitalHours = Math.max(existing.hospitalHours || 0.0, parsedData.hospitalHours);
          }
        }
        return this.saveAttendance(existing);
      } else {
        // Checked out without checking in! Mark as flagged/pending review
        return this.savePendingMessage({
          id: `msg_${Date.now()}_${Math.floor(Math.random() * 1000000)}`,
          timestamp: messageTimestamp || new Date().toISOString(),
          sender: parsedData.rawSender || "Unknown",
          messageText: rawText,
          reason: "Checked out without matching check-in",
          extractedName: employee.name,
          extractedSite: site.name,
          extractedAction: "out",
          extractedTime: parsedData.extractedTime,
          extractedDate: targetDateStr
        });
      }
    }
  }

  // Handles both single items and supervisor list items
  recordFromWhatsApp(parsedData, rawText, messageTimestamp = null) {
    if (parsedData.siteReport) {
      const ownBatch = !this.isBatching;
      if (ownBatch) this.startTransaction();
      try {
        const result = hybrid.postReport(this,parsedData,rawText,messageTimestamp || new Date().toISOString());
        if (ownBatch) this.commitTransaction();
        return result;
      } catch (err) {
        if (ownBatch && this.isBatching) this.rollbackTransaction();
        throw err;
      }
    }
    if (parsedData.isList) {
      // Option 2: Supervisor Consolidated Line List
      const logs = [];
      parsedData.items.forEach(item => {
        try {
          const logged = this.recordSingleFromWhatsApp(item, item.originalLineText || rawText, messageTimestamp);
          if (logged) logs.push(logged);
        } catch (e) {
          console.error("Failed to log worker line from list:", e);
        }
      });
      if (parsedData.items.every(i=>['leave','half-day-leave'].includes(i.extractedAction))) {
        parsedData.isSuccess = parsedData.items.every(i=>i.isSuccess);
        return logs;
      }
      // Auto-attendance for supervisor/sender
      const senderPhone = parsedData.items.find(i => i.rawSender)?.rawSender;
      if (senderPhone) {
        const db = this.read();
        const supervisor = hybrid.supervisorFor(parsedData, db.employees);
        if (supervisor) {
          // Check if supervisor is already in the parsed list with a valid shift (e.g. checkIn and checkOut both set)
          const supervisorItems = parsedData.items.filter(item => item.matchedEmployeeId === supervisor.id);
          const hasFullShift = supervisorItems.some(i => i.checkInTime && i.checkOutTime);
          
          if (!hasFullShift) {
            // Find target date (from items or message timestamp)
            const targetDateStr = parsedData.items.find(i => i.checkInTime)?.checkInTime?.split('T')[0] || getLocalDateString(messageTimestamp || Date.now());
            
            // Gather all check-in/out times from OTHER workers' parsed items for this date
            const otherItems = parsedData.items.filter(item => item.matchedEmployeeId !== supervisor.id);
            
            const validCheckIns = otherItems
              .filter(i => i.checkInTime && i.checkInTime.startsWith(targetDateStr))
              .map(i => new Date(i.checkInTime).getTime());
            
            const validCheckOuts = otherItems
              .filter(i => i.checkOutTime && i.checkOutTime.startsWith(targetDateStr))
              .map(i => new Date(i.checkOutTime).getTime());
              
            if (validCheckIns.length > 0) {
              const minCheckIn = new Date(Math.min(...validCheckIns)).toISOString();
              const maxCheckOut = validCheckOuts.length > 0 ? new Date(Math.max(...validCheckOuts)).toISOString() : null;
              
              // Gather combined site names from other items
              const siteNames = otherItems
                .filter(i => i.extractedSite && i.extractedSite !== '—')
                .map(i => i.extractedSite);
              const combinedSiteName = [...new Set(siteNames)].join(' / ') || '—';
              
              console.log(`[Database] Auto-marking supervisor ${supervisor.name} attendance: check-in=${minCheckIn}, check-out=${maxCheckOut}, site=${combinedSiteName}`);
              
              const supervisorParsedItem = {
                isSuccess: true,
                reason: "",
                matchedEmployeeId: supervisor.id,
                matchedSiteId: null,
                extractedName: supervisor.name,
                extractedSite: combinedSiteName,
                extractedAction: maxCheckOut ? 'completed' : 'in',
                checkInTime: minCheckIn,
                checkOutTime: maxCheckOut,
                confidence: 1.0,
                rawSender: senderPhone,
                originalLineText: `[Auto-Generated Supervisor Shift: ${combinedSiteName}]`
              };
              
              try {
                const logged = this.recordSingleFromWhatsApp(supervisorParsedItem, rawText, messageTimestamp);
                if (logged) logs.push(logged);
              } catch (e) {
                console.error("Failed to log supervisor auto-attendance:", e);
              }
            }
          }
        }
      }
      return logs;
    } else {
      // Standard Single check-in/out range text
      return this.recordSingleFromWhatsApp(parsedData, rawText, messageTimestamp);
    }
  }

  // Auto-close active check-ins at 10:30 PM local time and catch up any missed previous days
  autoCloseOutstandingShifts(options = {}) {
    // The next sweep retries after imports and pending file writes finish.
    if (this.isBatching || this.isSaving) return 0;
    const db = this.read();
    const todayStr = getLocalDateString();
    const includeDate = options && options.includeDate ? String(options.includeDate) : null;

    const isStillCheckedIn = (log) => {
      if (!log || !log.date) return false;
      const inWindow = includeDate ? (log.date < todayStr || log.date <= includeDate) : (log.date < todayStr);
      if (!inWindow) return false;
      if (log.isManualOverride || log.status === 'absent' || log.status === 'leave') return false;
      if (!Number.isFinite(Date.parse(log.checkIn)) || log.checkOut) return false;

      const punches = Array.isArray(log.punches)
        ? [...log.punches].sort((a, b) => new Date(a.time) - new Date(b.time))
        : [];
      const last = punches.at(-1) || { type: 'in', time: log.checkIn };
      if (last.type !== 'in' || getLocalDateString(last.time) !== log.date) return false;
      // A shift started after today's cutoff is still in progress.
      return log.date < todayStr || Date.parse(last.time) <= Date.parse(`${log.date}T22:30:00`);
    };

    const pendingLogs = (db.attendance || []).filter(isStillCheckedIn);
    if (pendingLogs.length === 0) return 0;

    let closedCount = 0;
    pendingLogs.forEach(log => {
      const employee = (db.employees || []).find(e => e.id === log.employeeId);
      if (!employee) return;

      // Record auto-checkout at 10:30 PM local time on that record's date
      const eodLocal = new Date(`${log.date}T22:30:00`);
      let checkoutMs = !isNaN(eodLocal.getTime()) ? eodLocal.getTime() : Date.now();
      if (log.checkIn) {
        const checkInMs = new Date(log.checkIn).getTime();
        if (!isNaN(checkInMs) && checkoutMs < checkInMs) {
          checkoutMs = checkInMs;
        }
      }
      for (const punch of log.punches || []) {
        if (punch.type === 'in' && Date.parse(punch.time) > checkoutMs) checkoutMs = Date.parse(punch.time);
      }
      const autoCheckoutTimestamp = new Date(checkoutMs).toISOString();

      const index = db.attendance.indexOf(log);
      if (index < 0) return;

      try {
        const existingRecord = db.attendance[index];
        const punches = (existingRecord.punches || []).filter(p => p.source !== 'Auto');
        if (punches.length === 0 && existingRecord.checkIn) {
          punches.push({
            time: existingRecord.checkIn,
            type: 'in',
            siteName: existingRecord.siteName || '—',
            messageText: existingRecord.messageText || 'Check-In',
            source: existingRecord.scannedCheckIn ? 'Selfie' : 'WhatsApp'
          });
        }
        punches.push({
          time: autoCheckoutTimestamp,
          type: 'out',
          siteName: existingRecord.siteName || 'System',
          messageText: 'Auto Check-Out (10:30 PM)',
          source: 'Auto'
        });
        punches.sort((a, b) => new Date(a.time) - new Date(b.time));

        const updatedNote = existingRecord.messageText
          ? (existingRecord.messageText.includes('Auto Check-Out') ? existingRecord.messageText : `${existingRecord.messageText} | [Auto Check-Out: 10:30 PM]`)
          : '[Auto Check-Out: 10:30 PM]';

        const updatedDraft = {
          ...existingRecord,
          checkOut: autoCheckoutTimestamp,
          punches,
          autoCheckedOut: true,
          messageText: updatedNote
        };

        const shiftMath = this.calculateShift(employee, updatedDraft.checkIn, updatedDraft.checkOut, updatedDraft);
        const preservedStatus = (existingRecord.isLate || existingRecord.status === 'Late Check-in' || existingRecord.status === 'late')
          ? 'Late Check-in'
          : (shiftMath.isHalfDay ? 'half-day leave' : 'completed');

        db.attendance[index] = {
          ...updatedDraft,
          duration: shiftMath.durationMinutes,
          regularHours: shiftMath.regularHours,
          otHours: shiftMath.otHours,
          extraHours: shiftMath.extraHours,
          isHalfDay: shiftMath.isHalfDay,
          isFullDay: shiftMath.isFullDay,
          calculatedWage: shiftMath.calculatedWage,
          isEarlyCheckout: false,
          status: preservedStatus
        };
        closedCount++;
      } catch (e) {
        console.error(`Failed to auto-close shift for ${employee.name}:`, e);
      }
    });

    if (closedCount > 0) {
      this.writeAtomic(db, true);
      this.syncToExcelAsync();
      console.log(`[Auto-Closeout] Finalized ${closedCount} open check-in(s) at 10:30 PM cutoff.`);
    }
    return closedCount;
  }

  // --- Asynchronous Background Excel Sync Queue ---
  syncToExcelAsync() {
    if (this.skipExcelSync) {
      this.pendingExcelSync = true;
      return;
    }
    
    if (this.isSyncingExcel) {
      this.pendingExcelSync = true;
      return;
    }
    
    this.isSyncingExcel = true;
    
    setTimeout(() => {
      if (this.skipExcelSync) {
        this.isSyncingExcel = false;
        this.pendingExcelSync = true;
        return;
      }
      // All changes made while waiting are included in the new snapshot.
      this.pendingExcelSync = false;
      const finish = () => {
        this.isSyncingExcel = false;
        if (this.pendingExcelSync) {
          this.pendingExcelSync = false;
          this.syncToExcelAsync();
        }
      };
      try {
        const worker = new Worker(__filename, {
          workerData: { attendanceExcelSnapshot: this.read() }
        });
        worker.once('error', err => console.error("[Excel Sync Async] Background compilation failed:", err));
        worker.once('exit', code => {
          if (code !== 0) console.error("[Excel Sync Async] Worker exited with code", code);
          finish();
        });
      } catch (err) {
        console.error("[Excel Sync Async] Background compilation failed:", err);
        finish();
      }
    }, 60000); // Batch Excel rebuilds to at most once per minute (avoids 20MB cloning every 5s)
  }

  // --- Live Excel Compile Engine ---
  syncToExcel(excelPath = EXCEL_PATH) {
    console.log("[Excel Sync] Recompiling Attendance_Payroll.xlsx...");
    try {
      const db = this.read();
      
      // Find all unique dates logged in attendance (ascending order chronologically)
      const uniqueDates = Array.from(new Set(db.attendance.map(a => a.date)))
        .sort((a, b) => a.localeCompare(b));
      
      // If no unique dates logged but employees exist, log at least today's absent list
      if (uniqueDates.length === 0) {
        uniqueDates.push(getLocalDateString());
      }

      const excelRows = [];

      uniqueDates.forEach(dateStr => {
        // Fetch completed dynamic attendance sheet for that date (includes Absent/Excused)
        const dailySheet = this.getAttendanceForDate(dateStr, db);
        
        // Sort alphabetically by worker name
        dailySheet.sort((a, b) => a.employeeName.localeCompare(b.employeeName));

        dailySheet.forEach(row => {
          let dayName = "—";
          try {
            // Compute Weekday Name
            dayName = new Date(row.date).toLocaleDateString('en-US', { weekday: 'long' });
          } catch(e) {}

          const inStr = row.checkIn ? new Date(row.checkIn).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' }) : "—";
          let outStr = "—";
          if (row.checkOut) {
            outStr = new Date(row.checkOut).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
          } else if (row.status === 'checked-in') {
            outStr = "Currently Checked-In";
          }

          const hoursDecimal = row.status === 'absent' || row.status === 'leave' ? 0.0 : Number((row.duration / 60).toFixed(2));

          excelRows.push({
            "Date": row.date,
            "Day of Week": dayName,
            "Worker Name": row.employeeName,
            "Duty Status": row.status.toUpperCase(),
            "Work Site Location": row.siteName,
            "Check-In Time": inStr,
            "Check-Out Time": outStr,
            "Total Hours Worked": hoursDecimal,
            "Full-Day Payout Credits": row.isFullDay ? 1 : 0,
            "Half-Day Payout Credits": row.isHalfDay ? 1 : 0,
            "Extra Hours (Post Half-Day)": row.extraHours || 0.0,
            "Overtime Hours (Post Full-Day)": row.otHours || 0.0,
            "Travel Hours Paid": row.travelHours || 0.0,
            "Calculated Wages (₹)": row.calculatedWage || 0.0,
            "WhatsApp Text Source": row.messageText || "—",
            "Detailed Punches Log": row.punches && row.punches.length > 0
              ? row.punches.map(p => {
                  let timeStr = "—";
                  try {
                    timeStr = new Date(p.time).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
                  } catch(e) {}
                  return `${p.type.toUpperCase()}: ${timeStr} (${p.siteName})`;
                }).join(' | ')
              : "—",
            "Administrative Notes": row.notes || (row.status === 'absent' ? "Auto-Marked Absent (Missing text)" : "")
          });
        });
      });

      // Write compiled data using SheetJS
      const wb = XLSX.utils.book_new();
      const ws = XLSX.utils.json_to_sheet(excelRows);
      
      // Auto-fit column widths for premium feel!
      if (excelRows.length > 0) {
        const columns = Object.keys(excelRows[0]);
        ws['!cols'] = columns.map(col => {
          const maxCharLen = Math.max(
            col.length,
            ...excelRows.map(row => String(row[col] || '').length)
          );
          return { wch: Math.max(12, maxCharLen + 2) };
        });
      }

      XLSX.utils.book_append_sheet(wb, ws, "Attendance & Wages");

      // Compile and append Welders Weekly Report sheet
      try {
        const weeklyRows = this.compileWeldersWeeklyReport(db);
        if (weeklyRows && weeklyRows.length > 0) {
          const wsWeekly = XLSX.utils.json_to_sheet(weeklyRows);
          
          // Auto-fit column widths for a professional finish!
          const colsWeekly = Object.keys(weeklyRows[0]);
          wsWeekly['!cols'] = colsWeekly.map(col => {
            const maxCharLen = Math.max(
              col.length,
              ...weeklyRows.map(row => String(row[col] || '').length)
            );
            return { wch: Math.max(12, maxCharLen + 2) };
          });
          
          XLSX.utils.book_append_sheet(wb, wsWeekly, "Welders Weekly Report");
        }
      } catch (errWeekly) {
        console.error("[Excel Sync] Failed to compile Welders Weekly sheet:", errWeekly);
      }
      
      // Atomic Excel file update
      const tempExcelPath = `${excelPath}.tmp`;
      XLSX.writeFile(wb, tempExcelPath, { bookType: 'xlsx' });

      fs.renameSync(tempExcelPath, excelPath);
      console.log(`[Excel Sync] Spreadsheet updated successfully at: ${excelPath}`);
      return true;
    } catch (err) {
      console.error("[Excel Sync] Sync failed:", err);
      return false;
    }
  }

  // --- Monthly Payroll summary and persistence ---
  getPayrollAdjustments(monthStr) {
    const db = this.read();
    if (!db.payroll) return [];
    return db.payroll.filter(p => p && p.month === monthStr);
  }

  savePayrollAdjustment(adj) {
    const db = this.read();
    if (!db.payroll) db.payroll = [];
    
    // Ensure unique ID by combining employeeId and month
    const id = `pay_${adj.employeeId}_${adj.month}`;
    adj.id = id;
    
    const index = db.payroll.findIndex(p => p.id === id);
    if (index >= 0) {
      db.payroll[index] = { ...db.payroll[index], ...adj };
    } else {
      db.payroll.push(adj);
    }
    
    this.writeAtomic(db);
    return adj;
  }

  getMonthlySalarySheet(startDate, endDate = null) {
    if (!endDate) {
      // It's a monthStr (e.g. "2026-03")
      const monthStr = startDate;
      const parts = monthStr.split('-');
      const year = parseInt(parts[0]);
      const month = parseInt(parts[1]);
      const numDays = new Date(year, month, 0).getDate();
      startDate = `${monthStr}-01`;
      endDate = `${monthStr}-${String(numDays).padStart(2, '0')}`;
    }
    const monthStr = startDate.substring(0, 7);
    const db = this.read();
    const employees = (db.employees || []).filter(e => e && e.status === 'active');
    const adjs = this.getPayrollAdjustments(monthStr);
    const settings = this.getSettings();

    // Default configuration factors
    const basicRatio = settings.basicRatio !== undefined ? Number(settings.basicRatio) : 0.50;
    const daRatio = settings.daRatio !== undefined ? Number(settings.daRatio) : 0.25;
    const allowancesRatio = settings.allowancesRatio !== undefined ? Number(settings.allowancesRatio) : 0.25;
    const overtimeRateMultiplier = settings.overtimeRateMultiplier !== undefined ? Number(settings.overtimeRateMultiplier) : 1.00;
    const lopDeductionRate = settings.lopDeductionRate !== undefined ? Number(settings.lopDeductionRate) : 1.00;
    const pfContributionRate = settings.pfContributionRate !== undefined ? Number(settings.pfContributionRate) : 12.00;
    const esicContributionRate = settings.esicContributionRate !== undefined ? Number(settings.esicContributionRate) : 0.75;
    const ptDeductionStandard = settings.ptDeductionStandard !== undefined ? Number(settings.ptDeductionStandard) : 200.00;
    
    const attendanceLogs = this.getAttendanceForRange(startDate, endDate);
    
    return employees.map(emp => {
      // Find saved adjustments
      const adj = adjs.find(a => a.employeeId === emp.id) || {};
      
      const isOfficeStaff = emp.modeOfWork && emp.modeOfWork.toLowerCase().trim() === 'office staff';
      const isDailyWageWorker = !isOfficeStaff;
      
      const defaultStdDays = isOfficeStaff ? 30 : 26;
      
      // Count present days from logs (include late check-in days)
      const empLogs = attendanceLogs.filter(log => log.employeeId === emp.id);
      const presentCount = empLogs.filter(log => log.status === 'completed' || log.status === 'checked-in' || (log.status === 'late' && log.checkIn) || log.status === 'Late Check-in' || log.status === 'Early Check-out').length;
      
      // Calculate hospital case exemptions and standard late counts chronologically
      const sortedEmpLogs = [...empLogs].sort((a, b) => a.date.localeCompare(b.date));
      let hospitalDaysCount = 0;
      let hospitalHoursCount = 0;
      let standardLateCount = 0;

      sortedEmpLogs.forEach(log => {
        if (log.isHospitalCase) {
          const claimedHours = Number(log.hospitalHours || 0);
          if (hospitalDaysCount < 2 && (hospitalHoursCount + claimedHours) <= 2) {
            hospitalDaysCount += 1;
            hospitalHoursCount += claimedHours;
            log.isHospitalExempt = true;
          } else {
            log.isHospitalExempt = false;
          }
        } else {
          log.isHospitalExempt = false;
        }

        if ((log.status === 'late' || log.status === 'Late Check-in' || log.isLate) && !log.isHospitalExempt) {
          standardLateCount += 1;
        }
      });

      const lateLopDays = Math.max(0, standardLateCount - 2) * 0.5;

      // Default std working days (30 for office staff, 26 for all others)
      const stdWorkingDays = adj.stdWorkingDays !== undefined ? Number(adj.stdWorkingDays) : defaultStdDays;
      
      let actualSalary = 0.0;
      let basic = 0.0;
      let da = 0.0;
      let allowances = 0.0;
      let dailyRate = 0.0;
      let dailyBasic = 0.0;
      let dailyDa = 0.0;
      let dailyAllowances = 0.0;
      let lopDays = 0;
      let lopAmount = 0.0;
      let workingDays = 0;
      let amount = 0.0;

      if (isDailyWageWorker) {
        dailyRate = Number(emp.dailyRate) || 0.0;
        const defaultLopDays = Math.max(0, stdWorkingDays - presentCount);
        lopDays = adj.lopDays !== undefined ? Number(adj.lopDays) : (defaultLopDays + lateLopDays);
        if (emp.fixedSalary === true || emp.fixedSalary === 'true' || emp.salaryLocked === true) {
          lopDays = adj.lopDays !== undefined ? Number(adj.lopDays) : 0;
        }
        workingDays = Number((stdWorkingDays - lopDays).toFixed(2));
        amount = Number((dailyRate * workingDays).toFixed(2));
      } else {
        actualSalary = Number(emp.monthlyWage) || (Number(emp.dailyRate) * stdWorkingDays) || 0.0;
        basic = Number((actualSalary * basicRatio).toFixed(2));
        da = Number((actualSalary * daRatio).toFixed(2));
        allowances = Number((actualSalary * allowancesRatio).toFixed(2));
        
        dailyRate = Number((actualSalary / stdWorkingDays).toFixed(2));
        dailyBasic = Number((basic / stdWorkingDays).toFixed(2));
        dailyDa = Number((da / stdWorkingDays).toFixed(2));
        dailyAllowances = Number((allowances / stdWorkingDays).toFixed(2));
        
        const absentCount = empLogs.filter(log => log.status === 'absent').length;
        lopDays = adj.lopDays !== undefined ? Number(adj.lopDays) : (absentCount + lateLopDays);
        if (emp.fixedSalary === true || emp.fixedSalary === 'true' || emp.salaryLocked === true) {
          lopDays = adj.lopDays !== undefined ? Number(adj.lopDays) : 0;
        }
        lopAmount = Number((lopDays * dailyRate * lopDeductionRate).toFixed(2));
        workingDays = Number((stdWorkingDays - lopDays).toFixed(2));
        amount = Number((actualSalary * (workingDays / stdWorkingDays)).toFixed(2));
      }
      
      const isEmpOtEligible = emp.otEligible !== undefined ? (emp.otEligible === true || emp.otEligible === 'true') : !isOfficeStaff;
      const travelRatio = settings.travelTimePaidRatio !== undefined ? Number(settings.travelTimePaidRatio) : 0.50;

      let F = 8.0;
      const { shiftStart, shiftEnd } = this.getEmployeeShiftForDate(emp, null);
      if (shiftStart && shiftEnd) {
        try {
          const [startH, startM] = shiftStart.split(':').map(Number);
          const [endH, endM] = shiftEnd.split(':').map(Number);
          let shiftMinutes = (endH * 60 + endM) - (startH * 60 + startM);
          if (shiftMinutes < 0) shiftMinutes += 24 * 60;
          const shiftHours = shiftMinutes / 60;
          F = shiftHours >= 9.0 ? shiftHours - 1.0 : shiftHours;
        } catch (err) {
          console.warn(`Failed to parse shift times for ${emp.name} in database payroll calculation:`, err.message);
        }
      }
      const hourlyRate = Number(emp.hourlyRate) || Number((dailyRate / F).toFixed(2)) || 0.0;

      // OT Hours: Sum of otHours from logs (unless overridden)
      let defaultOtHours = 0.0;
      if (isEmpOtEligible) {
        empLogs.forEach(log => {
          if ((log.status === 'completed' || log.workAssignments?.length && log.checkOut) && log.otHours > 0) {
            defaultOtHours += Number(log.otHours);
          }
        });
      }
      
      const otHours = adj.otHours !== undefined ? Number(adj.otHours) : Number(defaultOtHours.toFixed(2));
      const otPayout = isDailyWageWorker
        ? Number((otHours * hourlyRate).toFixed(2))
        : Number((otHours * hourlyRate * overtimeRateMultiplier).toFixed(2));

      // Align non-fixed daily wage workers' earned work pay with hourlyRate * totalHours
      const isSalaryFixed = (emp.fixedSalary === true || emp.fixedSalary === 'true' || emp.salaryLocked === true);
      if (isDailyWageWorker && !isSalaryFixed && adj.lopDays === undefined) {
        let totalWorkPaySum = 0.0;
        empLogs.forEach(log => {
          const isPresentLog = log.status === 'completed' || (log.status === 'checked-in' && log.checkOut) || (log.status === 'late' && log.checkIn && log.checkOut) || log.status === 'Late Check-in' || log.status === 'Early Check-out' || log.status === 'half-day leave';
          if (!isPresentLog) return;
          const hrsWorked = log.status === 'absent' || log.status === 'leave' ? 0.0 : Number(((log.duration || 0) / 60).toFixed(2));
          const logTravelPay = Number(((Number(log.travelHours) || 0) * travelRatio * hourlyRate).toFixed(2));
          if (log.isManualOverride) {
            totalWorkPaySum += Math.max(0, Number(log.calculatedWage || 0) - logTravelPay);
          } else {
            totalWorkPaySum += Number((hrsWorked * hourlyRate).toFixed(2));
          }
        });
        const baseOtPayout = Number((defaultOtHours * hourlyRate).toFixed(2));
        amount = Number(Math.max(0, totalWorkPaySum - baseOtPayout).toFixed(2));
      }
      
      // Travel Time Hours
      let defaultTravelHours = 0.0;
      empLogs.forEach(log => {
        if (log.travelHours) {
          defaultTravelHours += Number(log.travelHours);
        }
      });
      const travelTimeHours = adj.travelTimeHours !== undefined ? Number(adj.travelTimeHours) : Number(defaultTravelHours.toFixed(2));
      const travelTimePayout = Number((travelTimeHours * travelRatio * hourlyRate).toFixed(2));
      
      // Extra Days
      const extraDays = adj.extraDays !== undefined ? Number(adj.extraDays) : 0.0;
      const extraDaysAmount = Number((extraDays * dailyRate).toFixed(2));
      
      // Missing Days
      const missingDays = adj.missingDays !== undefined ? Number(adj.missingDays) : 0.0;
      const missingDaysAmount = Number((missingDays * dailyRate).toFixed(2));
      
      // Holiday Days Worked
      let defaultHolidayDaysWorked = 0;
      if (isOfficeStaff) {
        empLogs.forEach(log => {
          if (log.status === 'completed' || log.status === 'checked-in') {
            const dateStr = log.date;
            try {
              const isSunday = new Date(dateStr).getDay() === 0;
              const isHoliday = (db.holidays || []).some(h => h.date === dateStr);
              if (isHoliday && !isSunday) {
                defaultHolidayDaysWorked++;
              }
            } catch(e) {}
          }
        });
      }
      
      const holidayDaysWorked = isDailyWageWorker ? 0 : (adj.holidayDaysWorked !== undefined ? Number(adj.holidayDaysWorked) : defaultHolidayDaysWorked);
      const holidayBonus = isDailyWageWorker ? 0.00 : Number((holidayDaysWorked * dailyRate).toFixed(2));
      
      // Earned Salary = amount + OT(Amount) + Travel Time( Amount) + Extra days Amount + Missing days(Amount) + Holiday Bonus
      const earnedSalary = Number((amount + otPayout + travelTimePayout + extraDaysAmount + missingDaysAmount + holidayBonus).toFixed(2));
      
      // Deductions (Advance Paid)
      const salaryAdvance = adj.salaryAdvance !== undefined ? Number(adj.salaryAdvance) : 0.0;
      
      // Net Salary = Earned Salary (Gross Payable) - Advance Paid
      const netSalary = Number((earnedSalary - salaryAdvance).toFixed(2));
      
      return {
        employeeId: emp.id,
        employeeName: emp.name,
        userId: emp.userId || "—",
        modeOfWork: emp.modeOfWork || "—",
        actualSalary,
        basic,
        dailyBasic,
        da,
        dailyDa,
        allowances,
        dailyAllowances,
        stdWorkingDays,
        lopDays,
        lopAmount,
        workingDays,
        amount,
        otHours,
        otPayout,
        travelTimeHours,
        travelTimePayout,
        extraDays,
        extraDaysAmount,
        missingDays,
        missingDaysAmount,
        earnedSalary,
        holidayDaysWorked,
        holidayBonus,
        salaryAdvance,
        netSalary,
        company: emp.paymentMode || "—",
        notes: adj.notes || "",
        dailyRate,
        lateDays: standardLateCount,
        lateLopDays: lateLopDays
      };
    });
  }

  // --- Welders Weekly Reports and Payroll Calculations ---
  getPayrollWeekEndDate(dateStr) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dateStr || ''))) return null;
    const d = new Date(`${dateStr}T00:00:00Z`);
    if (isNaN(d.getTime())) return null;
    const holidays = this.read().holidays || [];
    // Walk forward up to 7 days to find the payroll ending day:
    // 1st/3rd/5th Saturday, or Friday immediately before a 2nd/4th Saturday.
    for (let offset = 0; offset <= 7; offset++) {
      const candidate = new Date(d.getTime());
      candidate.setUTCDate(candidate.getUTCDate() + offset);
      const dow = candidate.getUTCDay();
      if (dow === 6) {
        const satIndex = Math.ceil(candidate.getUTCDate() / 7);
        if (satIndex % 2 || holidays.some(h => h.date === new Date(candidate.getTime()-86400000).toISOString().slice(0,10))) {
          return candidate.toISOString().slice(0, 10);
        }
      } else if (dow === 5) {
        const nextSat = new Date(candidate.getTime());
        nextSat.setUTCDate(nextSat.getUTCDate() + 1);
        const satIndex = Math.ceil(nextSat.getUTCDate() / 7);
        if (!(satIndex % 2) && !holidays.some(h => h.date === candidate.toISOString().slice(0,10))) {
          return candidate.toISOString().slice(0, 10);
        }
      }
    }
    return null;
  }

  getWeldersWeekEndDates(db = null) {
    if (!db) db = this.read();
    const todayStr = getLocalDateString();
    const welderIds = new Set(
      (db.employees || [])
        .filter(e => e && e.status === 'active' && /welder/i.test([e.modeOfWork, e.designation].join(' ')))
        .map(e => e.id)
    );
    const weekEnds = new Set();
    (db.attendance || []).forEach(a => {
      if (!a || !a.date || !/^\d{4}-\d{2}-\d{2}$/.test(a.date)) return;
      // Ignore typoed future dates and ancient typo dates (< 2025-01-01)
      if (a.date > todayStr || a.date < '2025-01-01') return;
      // Only create weeks where at least one welder has a log, or any log exists in that week
      if (welderIds.size > 0 && !welderIds.has(a.employeeId)) return;
      const weekEnd = this.getPayrollWeekEndDate(a.date);
      if (weekEnd) {
        // Clamp only absurd far-future weekEnds (> today + 7 days)
        const maxDate = new Date(`${todayStr}T00:00:00Z`);
        maxDate.setUTCDate(maxDate.getUTCDate() + 7);
        if (weekEnd <= maxDate.toISOString().slice(0, 10)) {
          weekEnds.add(weekEnd);
        }
      }
    });
    return Array.from(weekEnds).sort((a, b) => b.localeCompare(a));
  }

  getWeldersWeeklyReportData(fridayDateStr, db = null, options = {}) {
    if (!db) db = this.read();
    const settings = this.getSettings();
    const includeOfficeWelders = options.includeOffice !== false;
    
    const fridayDate = new Date(`${fridayDateStr}T00:00:00Z`);
    const isSat = fridayDate.getUTCDay() === 6;
    const dayNames = isSat
      ? ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]
      : ["Saturday", "Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday"];
    const datesOfWeek = [];
    for (let i = -6; i <= 0; i++) {
      const d = new Date(fridayDate.getTime());
      d.setUTCDate(d.getUTCDate() + i);
      datesOfWeek.push(d.toISOString().split('T')[0]);
    }
    
    const welders = (db.employees || []).filter(e => {
      if (!e || e.status !== 'active') return false;
      const mode = String(e.modeOfWork || '').toLowerCase();
      if (mode.includes('welder')) return true;
      if (includeOfficeWelders && String(e.designation || '').toLowerCase().includes('welder')) return true;
      return false;
    });
    const attendanceLogs = hybrid.payrollDays(db.attendance || []);
    
    return welders.map(welder => {
      const dailyDetails = [];
      let totalHours = 0;
      let totalPresentDays = 0;
      let weeklyOtPay = 0;
      let weeklyTravelPay = 0;
      let totalOtHours = 0;
      let totalTravelHours = 0;
      
      datesOfWeek.forEach((dateStr, index) => {
        const dayName = dayNames[index];
        const logs = attendanceLogs.filter(a => a && a.employeeId === welder.id && a.date === dateStr);
        
        let status = "ABSENT";
        let hours = 0;
        let wage = 0;
        let otHours = 0;
        let travelHours = 0;
        let checkIn = "—";
        let checkOut = "—";
        
        if (logs.length > 0) {
          const presentStatuses = new Set(['completed', 'checked-in', 'Late Check-in', 'Early Check-out', 'half-day leave']);
          let countedPresent = false;
          let bestStatus = (logs[0].status || 'ABSENT').toUpperCase();
          let earliestIn = null;
          let latestOut = null;
          let hasCheckedInOnly = false;

          const isWeekEndingDay = isSat ? (dayName === "Saturday") : (dayName === "Friday");
          const dailyRate = Number(welder.dailyRate) || 0.0;
          let F = 8.0;
          const { shiftStart, shiftEnd } = this.getEmployeeShiftForDate(welder, dateStr);
          if (shiftStart && shiftEnd) {
            try {
              const [startH, startM] = shiftStart.split(':').map(Number);
              const [endH, endM] = shiftEnd.split(':').map(Number);
              let shiftMinutes = (endH * 60 + endM) - (startH * 60 + startM);
              if (shiftMinutes < 0) shiftMinutes += 24 * 60;
              const shiftHours = shiftMinutes / 60;
              F = shiftHours >= 9.0 ? shiftHours - 1.0 : shiftHours;
            } catch (e) {}
          }
          const hourlyRate = Number(welder.hourlyRate) || (F > 0 && dailyRate > 0 ? Number((dailyRate / F).toFixed(2)) : 0.0);
          const travelRatio = settings.travelTimePaidRatio !== undefined ? Number(settings.travelTimePaidRatio) : 0.50;

          logs.forEach(log => {
            const logStatus = String(log.status || '');
            const isPresent = presentStatuses.has(logStatus) || (logStatus === 'late' && Boolean(log.checkIn));
            if (!isPresent) {
              if (!countedPresent && logStatus) bestStatus = logStatus.toUpperCase();
              return;
            }
            if (!countedPresent) {
              countedPresent = true;
              bestStatus = logStatus.toUpperCase();
            }
            const durationMins = Number(log.duration);
            const dayHours = (logStatus === 'absent' || logStatus === 'leave' || !Number.isFinite(durationMins))
              ? 0.0
              : Number((durationMins / 60).toFixed(2));
            hours += dayHours;
            totalHours += dayHours;

            const actualOtHours = isWeekEndingDay ? 0.0 : (Number(log.otHours) || 0.0);
            otHours += actualOtHours;
            totalOtHours += actualOtHours;

            const dayTravelHours = Number(log.travelHours) || 0.0;
            travelHours += dayTravelHours;
            totalTravelHours += dayTravelHours;
            const dayTravelPay = Number((dayTravelHours * travelRatio * hourlyRate).toFixed(2));
            weeklyTravelPay += dayTravelPay;

            let dailyWage = 0.0;
            if (log.isManualOverride) {
              const manualWage = Number(log.calculatedWage) || 0.0;
              dailyWage = Math.max(0, Number((manualWage - dayTravelPay).toFixed(2)));
              if (!isWeekEndingDay && actualOtHours > 0) {
                weeklyOtPay += Number((actualOtHours * hourlyRate).toFixed(2));
              }
            } else {
              dailyWage = Number((dayHours * hourlyRate).toFixed(2));
              if (!isWeekEndingDay && actualOtHours > 0) {
                weeklyOtPay += Number((actualOtHours * hourlyRate).toFixed(2));
              }
            }
            wage += dailyWage;

            if (log.checkIn) {
              const inDt = new Date(log.checkIn);
              if (!isNaN(inDt.getTime()) && (!earliestIn || inDt < earliestIn)) earliestIn = inDt;
            }
            if (log.checkOut) {
              const outDt = new Date(log.checkOut);
              if (!isNaN(outDt.getTime()) && (!latestOut || outDt > latestOut)) latestOut = outDt;
            } else if (logStatus === 'checked-in') {
              hasCheckedInOnly = true;
            }
          });

          status = bestStatus;
          if (countedPresent) {
            totalPresentDays += 1;
            hours = Number(hours.toFixed(2));
            otHours = Number(otHours.toFixed(2));
            travelHours = Number(travelHours.toFixed(2));
            wage = Number(wage.toFixed(2));
            checkIn = earliestIn ? earliestIn.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' }) : "—";
            checkOut = latestOut ? latestOut.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' }) : (hasCheckedInOnly ? "Checked-In" : "—");
          }
        }
        
        dailyDetails.push({
          date: dateStr,
          dayName,
          status,
          hours,
          otHours,
          wage,
          travelHours,
          checkIn,
          checkOut
        });
      });
      
      const totalWage = dailyDetails.reduce((sum, d) => sum + (Number(d.wage) || 0), 0);
      const totalWeeklyEarnings = Number((totalWage + weeklyTravelPay).toFixed(2));
      // Charge each monthly advance once, in the week containing month end.
      const advancePaid = (db.payroll || []).reduce((sum, row) => {
        if (row.employeeId !== welder.id || !row.salaryAdvance) return sum;
        const [year, month] = row.month.split('-').map(Number);
        const end = new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
        return sum + (this.getPayrollWeekEndDate(end) === fridayDateStr ? Number(row.salaryAdvance) : 0);
      }, 0);
      const weeklyRegularWage = Number((totalWage - weeklyOtPay).toFixed(2));
      
      return {
        advancePaid,
        netPayable: Number((totalWeeklyEarnings - advancePaid).toFixed(2)),
        welderId: welder.userId,
        welderName: welder.name,
        dailyRate: welder.dailyRate,
        dailyDetails,
        totalHours: Number(totalHours.toFixed(2)),
        totalPresentDays,
        weeklyRegularWage: Number.isFinite(weeklyRegularWage) ? weeklyRegularWage : 0,
        weeklyOtPay: Number(weeklyOtPay.toFixed(2)),
        weeklyTravelPay: Number(weeklyTravelPay.toFixed(2)),
        totalWeeklyEarnings: Number.isFinite(totalWeeklyEarnings) ? totalWeeklyEarnings : 0,
        modeOfWork: welder.modeOfWork || "—",
        company: welder.paymentMode || "—",
        totalOtHours: Number(totalOtHours.toFixed(2)),
        totalTravelHours: Number(totalTravelHours.toFixed(2))
      };
    });
  }

  compileWeldersWeeklyReport(db) {
    const uniqueReportDates = this.getWeldersWeekEndDates(db).sort((a, b) => a.localeCompare(b));
    
    const rows = [];
    uniqueReportDates.forEach(fridayStr => {
      const data = this.getWeldersWeeklyReportData(fridayStr, db);
      data.forEach(w => {
        const sat = w.dailyDetails.find(d => d.dayName === "Saturday") || { hours: 0 };
        const sun = w.dailyDetails.find(d => d.dayName === "Sunday") || { hours: 0 };
        const mon = w.dailyDetails.find(d => d.dayName === "Monday") || { hours: 0 };
        const tue = w.dailyDetails.find(d => d.dayName === "Tuesday") || { hours: 0 };
        const wed = w.dailyDetails.find(d => d.dayName === "Wednesday") || { hours: 0 };
        const thu = w.dailyDetails.find(d => d.dayName === "Thursday") || { hours: 0 };
        const fri = w.dailyDetails.find(d => d.dayName === "Friday") || { hours: 0 };
        
        rows.push({
          "Week Ending": fridayStr,
          "Welder ID": w.welderId,
          "Welder Name": w.welderName,
          "Daily Rate (₹)": w.dailyRate,
          "Sat Hours": sat.hours || 0,
          "Sun Hours": sun.hours || 0,
          "Mon Hours": mon.hours || 0,
          "Tue Hours": tue.hours || 0,
          "Wed Hours": wed.hours || 0,
          "Thu Hours": thu.hours || 0,
          "Fri Hours": fri.hours || 0,
          "Total Weekly Hours": w.totalHours,
          "Total Present Days": w.totalPresentDays,
          "Weekly Regular Wage (₹)": w.weeklyRegularWage,
          "Weekly Overtime Pay (₹)": w.weeklyOtPay,
          "Weekly Travel Pay (₹)": w.weeklyTravelPay,
          "Total Weekly Earnings (₹)": w.totalWeeklyEarnings,
          "Advance Paid (₹)": w.advancePaid,
          "Net Payable (₹)": w.netPayable
        });
      });
    });
    
    return rows;
  }

  // --- Holidays Collection CRUD ---
  getHolidays() {
    const db = this.read();
    if (!db.holidays) {
      db.holidays = [];
      this.writeAtomic(db);
    }
    return db.holidays;
  }

  saveHoliday(holiday) {
    const db = this.read();
    if (!db.holidays) db.holidays = [];
    
    // De-duplicate / update by date
    const index = db.holidays.findIndex(h => h.date === holiday.date);
    if (index >= 0) {
      db.holidays[index] = { ...db.holidays[index], ...holiday };
    } else {
      db.holidays.push(holiday);
    }
    
    // Sort chronologically
    db.holidays.sort((a, b) => a.date.localeCompare(b.date));
    
    this.writeAtomic(db);
    this.syncToExcelAsync();
    return holiday;
  }

  saveHolidaysBatch(holidays, { overwrite = false } = {}) {
    if (!Array.isArray(holidays)) {
      throw new Error('holidays must be an array');
    }

    const db = this.read();
    if (!db.holidays) db.holidays = [];

    const added = [];
    let updated = 0;
    let skipped = 0;

    for (const item of holidays) {
      const date = item && typeof item.date === 'string' ? item.date.trim() : '';
      const name = item && typeof item.name === 'string' ? item.name.trim() : '';
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !name) {
        skipped++;
        continue;
      }

      const index = db.holidays.findIndex(h => h.date === date);
      if (index >= 0) {
        if (overwrite) {
          db.holidays[index] = { ...db.holidays[index], date, name };
          updated++;
        } else {
          skipped++;
        }
      } else {
        const entry = { date, name };
        db.holidays.push(entry);
        added.push(entry);
      }
    }

    db.holidays.sort((a, b) => a.date.localeCompare(b.date));
    this.writeAtomic(db);
    this.syncToExcelAsync();
    return { added, updated, skipped, holidays: db.holidays };
  }

  deleteHoliday(date) {
    const db = this.read();
    if (!db.holidays) return;
    
    db.holidays = db.holidays.filter(h => h.date !== date);
    this.writeAtomic(db);
    this.syncToExcelAsync();
  }

  // --- Selfie Verification Array ---
  getSelfies() {
    const db = this.read();
    if (!db.selfies) {
      db.selfies = [];
      this.writeAtomic(db);
    }
    return db.selfies;
  }

  saveSelfie(selfie) {
    const db = this.read();
    if (!db.selfies) db.selfies = [];
    
    const index = db.selfies.findIndex(s => s.id === selfie.id);
    if (index >= 0) {
      db.selfies[index] = { ...db.selfies[index], ...selfie };
    } else {
      selfie.id = selfie.id || `selfie_${Date.now()}_${Math.floor(Math.random() * 1000000)}`;
      selfie.createdAt = new Date().toISOString();
      db.selfies.push(selfie);
    }
    this.writeAtomic(db);
    return selfie;
  }

  async verifyAndSaveSelfie(messageId, senderPhone, caption, base64Data, mimetype, msgTimestamp) {
    const db = this.read();
    if (!db.selfies) db.selfies = [];

    let buffer = Buffer.from(base64Data, 'base64');
    let ext = mimetype.split('/')[1] || 'jpg';
    let activeMime = mimetype;
    
    if (mimetype.toLowerCase().includes('heic') || mimetype.toLowerCase().includes('heif') || ext.toLowerCase() === 'heic' || ext.toLowerCase() === 'heif') {
      try {
        console.log(`[Selfie Verifier] HEIC image detected. Converting to JPEG on-the-fly...`);
        const heicConvert = require('heic-convert');
        const jpegBuffer = await heicConvert({
          buffer: buffer,
          format: 'JPEG',
          quality: 0.8
        });
        buffer = jpegBuffer;
        ext = 'jpeg';
        activeMime = 'image/jpeg';
        console.log(`[Selfie Verifier] HEIC image successfully converted to JPEG.`);
      } catch (convErr) {
        console.error(`[Selfie Verifier] Failed to convert HEIC to JPEG:`, convErr.message);
      }
    }
    
    // 1. Save the selfie file to static folder
    const selfieDir = path.join(__dirname, 'public', 'uploads', 'selfies');
    if (!fs.existsSync(selfieDir)) {
      fs.mkdirSync(selfieDir, { recursive: true });
    }
    
    // Clean messageId for filename
    const cleanMsgId = messageId.replace(/[^a-zA-Z0-9]/g, '_');
    const filename = `${cleanMsgId}.${ext}`;
    const filepath = path.join(selfieDir, filename);
    fs.writeFileSync(filepath, buffer);
    const imageUrl = `/uploads/selfies/${filename}`;

    // 2. Parse EXIF data using exif-parser
    let exifGPS = null;
    let exifDateTime = null;
    let status = "warning_no_exif";
    let distance = null;
    let timeDiffMinutes = null;
    
    try {
      const ExifParser = require('exif-parser');
      const parser = ExifParser.create(buffer);
      const result = parser.parse();
      const tags = result.tags;
      
      if (tags) {
        // Extract GPS coordinates
        if (tags.GPSLatitude !== undefined && tags.GPSLongitude !== undefined) {
          exifGPS = {
            latitude: Number(tags.GPSLatitude),
            longitude: Number(tags.GPSLongitude)
          };
        }
        
        // Extract original datetime taken (timezone-correct local conversion)
        let dateSecs = tags.DateTimeOriginal || tags.ModifyDate || tags.CreateDate;
        if (dateSecs) {
          const utcDate = new Date(dateSecs * 1000);
          const year = utcDate.getUTCFullYear();
          const month = utcDate.getUTCMonth();
          const date = utcDate.getUTCDate();
          const hours = utcDate.getUTCHours();
          const minutes = utcDate.getUTCMinutes();
          const seconds = utcDate.getUTCSeconds();
          
          const localDate = new Date(year, month, date, hours, minutes, seconds);
          exifDateTime = localDate.toISOString();
        }
      }
    } catch (e) {
      console.warn("[Selfie Verifier] EXIF metadata extraction failed:", e.message);
    }

    // 3. Match Employee
    let emp = phones.unique(senderPhone, db.employees);
    
    // If not found by phone, try to match by parsed caption name
    if (caption) {
      const parser = require('./parser');
      const parseResult = parser.parse(caption, senderPhone);
      if (parseResult && parseResult.matchedEmployee) {
        emp = parseResult.matchedEmployee;
      }
    }

    const employeeId = emp ? emp.id : `unknown_${senderPhone}`;
    const employeeName = emp ? emp.name : `Phone: +${senderPhone}`;

    // 4. Match closest Work Site
    let siteName = "—";
    let siteId = "";
    let closestSite = null;
    
    // Parse site from caption if possible
    let parsedSiteName = "";
    if (caption) {
      const parser = require('./parser');
      const parseResult = parser.parse(caption, senderPhone);
      if (parseResult && parseResult.items && parseResult.items[0]) {
        parsedSiteName = parseResult.items[0].extractedSite;
      } else if (parseResult && parseResult.extractedSite) {
        parsedSiteName = parseResult.extractedSite;
      }
    }

    // Match registered sites in DB
    if (exifGPS) {
      let minDistance = Infinity;
      db.sites.forEach(s => {
        if (s.latitude !== undefined && s.longitude !== undefined && s.latitude !== null && s.longitude !== null) {
          const dist = this.getHaversineDistance(exifGPS.latitude, exifGPS.longitude, s.latitude, s.longitude);
          if (dist < minDistance) {
            minDistance = dist;
            closestSite = s;
          }
        }
      });
      
      if (closestSite) {
        distance = Number(minDistance.toFixed(1)); // round to 1 decimal place (meters)
        if (minDistance <= 200) {
          siteId = closestSite.id;
          siteName = closestSite.name;
        }
      }
    }
    
    // Fall back to caption matched site if no coordinates matched or no GPS coordinates present
    if (!closestSite && parsedSiteName) {
      const site = db.sites.find(s => s.name.toLowerCase().trim() === parsedSiteName.toLowerCase().trim());
      if (site) {
        siteId = site.id;
        siteName = site.name;
      } else {
        siteName = parsedSiteName;
      }
    } else if (!closestSite && emp && emp.siteId) {
      const site = db.sites.find(s => s.name.toLowerCase().trim() === emp.siteId.toLowerCase().trim());
      if (site) {
        siteId = site.id;
        siteName = site.name;
      }
    }

    // 5. Run Geo and Time validation algorithms
    const receivedTime = new Date(msgTimestamp || Date.now());
    
    if (exifDateTime) {
      const photoTime = new Date(exifDateTime);
      timeDiffMinutes = Number((Math.abs(receivedTime - photoTime) / 60000).toFixed(1));
    }

    if (exifGPS && closestSite) {
      // Geo check (limit: 200 meters)
      const isWithinBounds = distance <= 200;
      
      // Time check (limit: 15 minutes between click and send)
      const isRealTime = exifDateTime ? timeDiffMinutes <= 15 : true;
      
      if (!isWithinBounds) {
        status = "flagged_location";
      } else if (!isRealTime) {
        status = "flagged_time";
      } else {
        status = "verified";
      }
    } else if (exifGPS) {
      // Coordinates extracted but no registered sites have coordinates to match
      status = "verified";
    }

    // 6. Assemble Selfie record
    let adminNotes = "";
    if (exifGPS && closestSite) {
      if (distance > 200) {
        adminNotes = `[FLAGGED LOCATION] Off-Site Check-In! Closest registered site is ${closestSite.name} (${Math.round(distance)}m away).`;
      } else if (exifDateTime && timeDiffMinutes > 15) {
        adminNotes = `[FLAGGED TIME] Photo was clicked earlier (Gap: ${timeDiffMinutes} mins).`;
      } else {
        adminNotes = `Checked in via WhatsApp. GPS verified (${Math.round(distance)}m distance).`;
      }
    } else if (exifGPS) {
      adminNotes = `Checked in via WhatsApp. GPS coordinates extracted (${exifGPS.latitude.toFixed(5)}, ${exifGPS.longitude.toFixed(5)}).`;
    } else {
      adminNotes = `[WARNING] Selfie check-in: Missing EXIF metadata.`;
    }

    const selfieRecord = {
      id: `selfie_${Date.now()}_${Math.floor(Math.random() * 1000)}`,
      employeeId,
      employeeName,
      messageId,
      imageUrl,
      timestamp: receivedTime.toISOString(),
      exifDateTime,
      exifGPS,
      siteId,
      siteName,
      distance,
      timeDiffMinutes,
      status,
      adminNotes
    };

    db.selfies.push(selfieRecord);
    this.writeAtomic(db);

    // 7. Auto-check-in to attendance database if VERIFIED!
    if (status === "verified" && emp) {
      const parserObj = require('./parser');
      const mockResult = {
        isSuccess: true,
        isList: false,
        extractedName: emp.name,
        extractedSite: siteName || emp.siteId || "Main Site",
        extractedAction: "in",
        matchedEmployee: emp
      };
      
      this.recordFromWhatsApp(mockResult, caption || `Selfie check-in at ${siteName}`, msgTimestamp);
    } else if (emp) {
      // If flagged, still record attendance but mark with a warning in notes!
      const parserObj = require('./parser');
      const warningNote = status === "flagged_location" 
        ? `[FLAGGED SELFIE] Mismatch Location (Distance: ${distance}m)`
        : (status === "flagged_time" ? `[FLAGGED SELFIE] Photo Clicked Earlier (Gap: ${timeDiffMinutes} mins)` : `[WARNING] Selfie check-in: Missing EXIF Data`);
      
      const mockResult = {
        isSuccess: true,
        isList: false,
        extractedName: emp.name,
        extractedSite: siteName || emp.siteId || "Main Site",
        extractedAction: "in",
        matchedEmployee: emp
      };
      
      const record = this.recordFromWhatsApp(mockResult, caption || `Selfie check-in at ${siteName}`, msgTimestamp);
      
      // Update the record's notes specifically to highlight the flag
      const dbRead = this.read();
      const recIndex = dbRead.attendance.findIndex(a => a.id === record.id);
      if (recIndex >= 0) {
        dbRead.attendance[recIndex].notes = warningNote;
        dbRead.attendance[recIndex].isManualOverride = false; // still alert admin
        this.writeAtomic(dbRead);
        this.syncToExcelAsync();
      }
    }

    return selfieRecord;
  }

  async applyLocationPinToRecentSelfie(senderPhone, latitude, longitude, msgTimestamp = null) {
    const db = this.read();
    if (!db.selfies) return null;
    
    // Find closest employee
    let emp = phones.unique(senderPhone, db.employees);
    const employeeId = emp ? emp.id : `unknown_${senderPhone}`;
    
    // Search selfies within last 5 minutes or next 5 minutes
    const locationTime = msgTimestamp ? new Date(msgTimestamp) : new Date();
    const matchingSelfies = db.selfies.filter(s => {
      if (s.employeeId !== employeeId) return false;
      const selfieTime = new Date(s.timestamp);
      const diffMs = Math.abs(selfieTime.getTime() - locationTime.getTime());
      return diffMs <= 5 * 60 * 1000; // 5 minutes window
    }).sort((a, b) => b.timestamp.localeCompare(a.timestamp));
    
    if (matchingSelfies.length === 0) {
      console.log(`[Location Pin Matcher] No recent selfie found for +${senderPhone} in a 5-minute window to attach location pin.`);
      return null;
    }
    
    const selfie = matchingSelfies[0];
    
    // Update the selfie with the GPS coordinates from the location message
    selfie.exifGPS = {
      latitude: Number(latitude),
      longitude: Number(longitude)
    };
    
    // Re-evaluate matched site, distance, and status
    let siteName = selfie.siteName || "-";
    let siteId = selfie.siteId || "";
    let distance = null;
    
    // If we have registered sites with GPS, let's find the matched one
    if (db.sites && db.sites.length > 0) {
      let closestSite = null;
      let minDistance = Infinity;
      
      db.sites.forEach(site => {
        if (site.latitude && site.longitude) {
          const dist = this.getHaversineDistance(latitude, longitude, site.latitude, site.longitude);
          if (dist < minDistance) {
            minDistance = dist;
            closestSite = site;
          }
        }
      });
      
      if (closestSite) {
        siteId = closestSite.id;
        siteName = closestSite.name;
        distance = minDistance;
      }
    }
    
    selfie.siteId = siteId;
    selfie.siteName = siteName;
    selfie.distance = distance;
    
    // Set status based on 200m geofence
    if (distance !== null && distance <= 200) {
      selfie.status = "verified";
    } else {
      selfie.status = "flagged_location";
    }
    
    // Update administrative notes
    selfie.adminNotes = `GPS attached via WhatsApp location pin. Matched ${siteName} (${Math.round(distance || 0)}m).`;
    
    // Write back to DB
    const idx = db.selfies.findIndex(s => s.id === selfie.id);
    if (idx >= 0) {
      db.selfies[idx] = selfie;
    }
    this.writeAtomic(db);
    
    // Auto check-in to attendance database if VERIFIED!
    if (selfie.status === "verified" && emp) {
      const parserObj = require('./parser');
      const mockResult = {
        isSuccess: true,
        isList: false,
        extractedName: emp.name,
        extractedSite: siteName || emp.siteId || "Main Site",
        extractedAction: "in",
        matchedEmployee: emp
      };
      
      const record = this.recordFromWhatsApp(mockResult, `Selfie GPS verified via WhatsApp Location Pin`);
      
      // Update matching attendance notes
      const dbRead = this.read();
      const recIndex = dbRead.attendance.findIndex(a => a.id === record.id);
      if (recIndex >= 0) {
        dbRead.attendance[recIndex].notes = `[SELFIE VERIFIED] GPS match via location pin (Distance: ${Math.round(distance)}m)`;
        dbRead.attendance[recIndex].isManualOverride = true; // verified
        this.writeAtomic(dbRead);
        this.syncToExcelAsync();
      }
    } else if (emp) {
      // If flagged, update matching attendance notes
      const targetDate = selfie.timestamp.split('T')[0];
      const recIndex = db.attendance.findIndex(a => a.employeeId === emp.id && a.date === targetDate);
      if (recIndex >= 0) {
        db.attendance[recIndex].notes = `[FLAGGED SELFIE] Location Mismatch via Location Pin (${Math.round(distance)}m)`;
        db.attendance[recIndex].isManualOverride = false;
        this.writeAtomic(db);
        this.syncToExcelAsync();
      }
    }
    
    return selfie;
  }

  getHaversineDistance(lat1, lon1, lat2, lon2) {
    const R = 6371e3; // Earth's radius in meters
    const φ1 = lat1 * Math.PI / 180;
    const φ2 = lat2 * Math.PI / 180;
    const Δφ = (lat2 - lat1) * Math.PI / 180;
    const Δλ = (lon2 - lon1) * Math.PI / 180;

    const a = Math.sin(Δφ / 2) * Math.sin(Δφ / 2) +
              Math.cos(φ1) * Math.cos(φ2) *
              Math.sin(Δλ / 2) * Math.sin(Δλ / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));

    return R * c; // in meters
  }
}

if (!isMainThread && workerData?.attendanceExcelSnapshot) {
  // Compile from an isolated snapshot. Never initialize or write the live database here.
  const snapshotDatabase = Object.create(Database.prototype);
  snapshotDatabase.dbCache = workerData.attendanceExcelSnapshot;
  if (!snapshotDatabase.syncToExcel(workerData.excelPath)) process.exitCode = 1;
} else {
  module.exports = new Database();
}
