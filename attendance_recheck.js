'use strict';

const { execFile } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const root = __dirname;
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const IST_OFFSET = 330 * MINUTE;
const clock = (date, minutes) => Date.parse(date + 'T00:00:00+05:30') + minutes * MINUTE;

function isAutoCheckout(punch) {
  return punch.type === 'out' && (punch.source === 'Auto' ||
    /Auto Check-Out|System Auto-Checkout/i.test(punch.messageText || ''));
}

function canRecordLaterExit(record, at) {
  if (!record?.checkIn || record.isManualOverride || !(Date.parse(record.checkIn) < at)) return false;
  const real = (record.punches || []).filter(punch => !isAutoCheckout(punch));
  const last = real.reduce((latest, p) => !latest || Date.parse(p.time) >= Date.parse(latest.time) ? p : latest, null);
  if (!record.autoCheckedOut && record.checkOut && !(at >= Date.parse(record.checkOut) + 45_000)) return false;
  if (!last) return !record.checkOut || !!record.autoCheckedOut;
  if (last.type === 'in') return Date.parse(last.time) < at;
  return last.type === 'out' && last.source === 'CCTV' && at >= Date.parse(last.time) + 45_000;
}

function candidate(record, employee, date, direction, at) {
  if (employee.status !== 'active' || record?.isManualOverride ||
      /^(leave|holiday|week off|weekly off)$/i.test(record?.status || '')) return false;
  if (employee.leaveApplications?.some(leave => leave.status === 'approved' &&
      leave.startDate <= date && date <= leave.endDate && !leave.isHalfDay)) return false;

  if (direction === 'entry') {
    return !record?.checkIn || Date.parse(record.checkIn) >= clock(date, 9 * 60);
  }

  return direction === 'exit' && canRecordLaterExit(record, at);
}

function mediaFile(url, folder, extension) {
  const base = path.basename(url || '');
  if (url !== folder + base || !base.toLowerCase().endsWith(extension)) return null;
  const file = path.join(root, 'public', folder, base);
  return fs.existsSync(file) ? file : null;
}

function runWorker(jobs, aliases) {
  return new Promise((resolve, reject) => {
    const python = process.env.ATTENDANCE_PYTHON || 'python';
    const args = [path.join(root, 'scripts', 'recheck_unknown_attendance.py')];
    const child = execFile(python, args, { cwd: root, windowsHide: true, timeout: 10 * MINUTE }, (err, stdout) => {
      if (err) return reject(new Error(`CPU worker failed (${err.code || err.signal || 'unknown'})`));
      try {
        resolve(JSON.parse(stdout));
      } catch (parseError) {
        reject(parseError);
      }
    });
    child.stdin.on('error', reject);
    child.stdin.end(JSON.stringify({ jobs, aliases }));
  });
}

function startAttendanceRecheck({ database, resolveEmployeeFromFaceId, onResolved }) {
  const scanned = new Set();
  let currentDate;
  let running = false;

  function findRecord(db, employeeId, date) {
    return db.attendance.find(record => record.employeeId === employeeId && record.date === date);
  }

  function recordMatch(detectionId, result, date) {
    const db = database.read();
    const employee = db.employees.find(person => person.id === result[0]);
    const detection = db.unknownDetections?.find(item => item.id === detectionId);
    if (!employee || !detection || !Number.isFinite(result[1]) || result[1] < 0.40) return;
    const id = 'cctv_recheck_' + detection.id;
    const event = {
      id, employeeId: employee.id, employeeName: employee.name,
      eventType: detection.eventType, siteName: detection.siteName || 'Office',
      timestamp: detection.timestamp, date, imageUrl: detection.imageUrl || '',
      imageFilename: 'cctv_frame.jpg', status: 'recognized', confidence: result[1],
      videoUrl: detection.videoUrl, resolution: 'background_recheck'
    };
    const record = findRecord(db, employee.id, date);
    const existingPunch = record?.punches?.some(punch => punch.cameraEventId === id);
    if (!existingPunch) {
      const at = Date.parse(detection.timestamp);
      if (!candidate(record, employee, date, detection.eventType, at)) return;
      const updated = { ...record, employeeId: employee.id, date, siteName: record?.siteName || event.siteName,
        facialRecognitionMatch: true, matchConfidence: result[1] };
      if (record) database.ensurePunches(updated);
      let punches = [...(updated.punches || [])];
      const type = event.eventType === 'entry' ? 'in' : 'out';
      if (type === 'out') {
        punches = punches.filter(punch => !isAutoCheckout(punch));
        // ensurePunches rebuilds a missing OUT from this field on save.
        updated.checkOut = event.timestamp;
        updated.autoCheckedOut = false;
        updated.messageText = (updated.messageText || '').replace(/\s*\|?\s*\[Auto Check-Out: 10:30 PM\]/g, '');
      } else {
        // Replace a near-duplicate later check-in with the original gate crossing.
        punches = punches.filter(punch => punch.type !== 'in' ||
          Date.parse(punch.time) <= at || Date.parse(punch.time) - at >= 45_000);
      }
      punches.push({ type, time: event.timestamp, source: 'CCTV', siteName: event.siteName,
        messageText: 'CCTV background recheck', videoUrl: event.videoUrl, cameraEventId: id });
      updated.punches = punches;
      const saved = database.saveAttendance(updated);
      if (!saved?.punches?.some(punch => punch.cameraEventId === id)) return;
    }
    const savedEvent = database.saveCameraEvent(event);
    database.deleteUnknownDetection(detectionId);
    onResolved(savedEvent, detectionId);
  }

  async function sweep() {
    if (running) return;
    running = true;
    try {
      const now = Date.now();
      const today = new Date(now + IST_OFFSET).toISOString().slice(0, 10);
      if (today !== currentDate) {
        scanned.clear();
        currentDate = today;
      }
      const db = database.read();
      const yesterday = new Date(now + IST_OFFSET - DAY).toISOString().slice(0, 10);
      const dates = new Map();
      const jobs = [];
      for (const entry of db.unknownDetections || []) {
        if (scanned.has(entry.id)) continue;
        const at = Date.parse(entry.timestamp);
        if (!Number.isFinite(at)) continue;
        const date = new Date(at + IST_OFFSET).toISOString().slice(0, 10);
        if (date !== today && date !== yesterday) continue;
        const direction = entry.eventType;
        const morning = direction === 'entry' && at < clock(date, 9 * 60) && now >= clock(date, 9 * 60 + 30);
        const evening = direction === 'exit' && at >= clock(date, 17 * 60) &&
          at < clock(date, 22 * 60 + 30) && now >= clock(date, 22 * 60 + 30);
        if (!morning && !evening) continue;
        if (db.cameraEvents?.some(event => event.id === 'cctv_recheck_' + entry.id)) {
          database.deleteUnknownDetection(entry.id);
          continue;
        }
        const recovered = db.attendance.find(record => record.date === date &&
          record.punches?.some(punch => punch.cameraEventId === 'cctv_recheck_' + entry.id));
        if (recovered) {
          recordMatch(entry.id, [recovered.employeeId, recovered.matchConfidence], date);
          continue;
        }
        if (!db.employees.some(employee => candidate(findRecord(db, employee.id, date), employee, date, direction, at))) continue;
        const face = mediaFile(entry.rawFaceUrl, '/uploads/face_training/raw_faces/', '.jpg');
        const video = mediaFile(entry.videoUrl, '/uploads/camera_videos/', '.mp4');
        if (!face || !video) continue;
        jobs.push({ id: entry.id, face, video });
        dates.set(entry.id, date);
        if (jobs.length === 12) break;
      }
      if (!jobs.length) return;
      const gallery = JSON.parse(fs.readFileSync(path.join(root, 'data', 'employee_embeddings.json'), 'utf8'));
      const aliases = Object.fromEntries(Object.keys(gallery).flatMap(key => {
        const employee = resolveEmployeeFromFaceId(key, db.employees);
        return employee ? [[key, employee.id]] : [];
      }));
      for (const result of await runWorker(jobs, aliases)) {
        if (!dates.has(result.id)) continue;
        if (result.match) recordMatch(result.id, result.match, dates.get(result.id));
        scanned.add(result.id);
      }
    } catch (error) {
      console.error('[Attendance Recheck]', error.message);
    } finally {
      running = false;
    }
  }

  console.log("[Attendance Recheck] Scheduled for 09:30 and 22:30 IST on CPU.");
  void sweep();
  setInterval(sweep, MINUTE).unref();
}

module.exports = { startAttendanceRecheck, candidate, runWorker, canRecordLaterExit, isAutoCheckout };
