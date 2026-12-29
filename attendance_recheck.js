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

function runWorker(jobs, aliases, archive) {
  return new Promise((resolve, reject) => {
    const python = process.env.ATTENDANCE_PYTHON || 'python';
    const args = [path.join(root, 'scripts', archive ? 'recheck_morning.py' : 'recheck_unknown_attendance.py')];
    const timeout = archive ? (archive.direction === 'exit' ? 10 : 6) * 60 * MINUTE : 10 * MINUTE;
    const child = execFile(python, args, { cwd: root, windowsHide: true, timeout }, (err, stdout, stderr) => {
      if (err && archive) console.error('[Archive review]', stderr.slice(-1000));
      if (err) return reject(new Error(`CPU worker failed (${err.code || err.signal || 'unknown'})`));
      try {
        resolve(JSON.parse(stdout));
      } catch (parseError) {
        reject(parseError);
      }
    });
    child.stdin.on('error', reject);
    child.stdin.end(JSON.stringify({ jobs, aliases, ...archive }));
  });
}

function entryDeadline(record, employee, date) {
  if (!candidate(record, employee, date, 'entry') || record?.source === 'MANUAL') return 0;
  const ins = (record?.punches || []).filter(p => p.type === 'in');
  if (ins.some(p => /^manual$/i.test(p.source))) return 0;
  const first = Math.min(record?.checkIn ? Date.parse(record.checkIn) : Infinity,
    ...ins.map(p => Date.parse(p.time)));
  return Math.min(clock(date, 9 * 60 + 10), first - 45000);
}

function exitEarliest(record, employee, date) {
  const end = clock(date, 18 * 60 + 30);
  if (!candidate(record, employee, date, 'exit', end - 1) || /^manual$/i.test(record?.source || '')) return end;
  const punches = (record.punches || []).filter(p => !isAutoCheckout(p));
  return Math.max(clock(date, 17 * 60), Date.parse(record.checkIn) + 1,
    ...punches.map(p => Date.parse(p.time) + (p.type === 'out' ? 45000 : 1)),
    !record.autoCheckedOut && record.checkOut ? Date.parse(record.checkOut) + 45000 : 0);
}

function runEveningRecorder(done) {
  const python = process.env.ATTENDANCE_PYTHON || 'python';
  execFile(python, [path.join(root, 'scripts', 'morning_recorder.py'), '--evening'],
    { cwd: root, windowsHide: true, timeout: 95 * MINUTE }, error => {
      if (error) console.error('[Evening recorder]', error.message);
      done();
    });
}

function startAttendanceRecheck({ database, resolveEmployeeFromFaceId, onResolved, worker = runWorker,
  eveningRecorder = runEveningRecorder,
  archiveAvailable = (date, direction) => fs.existsSync(path.join(root, direction === 'exit' ? 'evening-recordings' : 'morning-recordings', date)),
  reportFolder = path.join(root, 'morning-recordings', 'reports') }) {
  const scanned = new Set();
  let currentDate;
  let running = false;
  let recordingEvening = false;

  function findRecord(db, employeeId, date) {
    return db.attendance.find(record => record.employeeId === employeeId && record.date === date);
  }

  function recordMatch(detectionId, result, date, archive) {
    const db = database.read();
    const employee = db.employees.find(person => person.id === result[0]);
    const detection = archive || db.unknownDetections?.find(item => item.id === detectionId);
    if (!employee || !detection || !Number.isFinite(result[1]) || result[1] < 0.40) return;
    const id = 'cctv_recheck_' + detection.id;
    const event = {
      id, employeeId: employee.id, employeeName: employee.name,
      eventType: detection.eventType, siteName: detection.siteName || 'Office',
      timestamp: detection.timestamp, date, imageUrl: detection.imageUrl || '',
      imageFilename: 'cctv_frame.jpg', status: 'recognized', confidence: result[1],
      videoUrl: detection.videoUrl, resolution: archive ? (detection.eventType === 'exit' ? 'evening_recording' : 'morning_recording') : 'background_recheck',
      cameraName: detection.cameraName
    };
    const record = findRecord(db, employee.id, date);
    const existingPunch = record?.punches?.some(punch => punch.cameraEventId === id);
    if (!existingPunch) {
      const at = Date.parse(detection.timestamp);
      if (archive && detection.eventType === 'entry' && !(at >= clock(date, 520) && at < entryDeadline(record, employee, date))) return;
      if (archive && detection.eventType === 'exit' && !(at >= exitEarliest(record, employee, date) && at < clock(date, 1110))) return;
      if (!candidate(record, employee, date, detection.eventType, at)) return;
      const updated = { ...record, punches: [...(record?.punches || [])], employeeId: employee.id, date, siteName: record?.siteName || event.siteName,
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
        if (archive) updated.checkIn = event.timestamp;
        // Replace a near-duplicate later check-in with the original gate crossing.
        punches = punches.filter(punch => punch.type !== 'in' ||
          Date.parse(punch.time) <= at || Date.parse(punch.time) - at >= 45_000);
      }
      punches.push({ type, time: event.timestamp, source: 'CCTV', siteName: event.siteName,
        messageText: archive ? `CCTV ${type === 'out' ? 'evening' : 'morning'} recording (estimated crossing time)` : 'CCTV background recheck',
        videoUrl: event.videoUrl, cameraEventId: id });
      updated.punches = punches;
      const saved = database.saveAttendance(updated);
      if (!saved?.punches?.some(punch => punch.cameraEventId === id)) return;
    }
    const savedEvent = database.saveCameraEvent(event);
    if (!archive) database.deleteUnknownDetection(detectionId);
    onResolved(savedEvent, detectionId);
    return savedEvent;
  }

  const retryAfter = new Map();
  const reportPath = (date, direction) => path.join(reportFolder, date + (direction === 'exit' ? '-evening' : '') + '.json');
  async function reviewArchive(date, aliases, direction) {
    const evening = direction === 'exit';
    const period = evening ? 'Evening' : 'Morning';
    const report = reportPath(date, direction);
    if (Date.now() < (retryAfter.get(report) || 0) || fs.existsSync(report)) return;
    retryAfter.set(report, Date.now() + 15 * MINUTE);
    fs.mkdirSync(reportFolder, { recursive: true });
    const db = database.read();
    const eligible = {};
    for (const employee of db.employees) {
      const record = findRecord(db, employee.id, date);
      const boundary = evening ? exitEarliest(record, employee, date) : entryDeadline(record, employee, date);
      if (evening ? boundary < clock(date, 1110) : boundary > clock(date, 520)) eligible[employee.id] = boundary;
    }
    console.log(`[${period} review] Starting CPU review for`, date);
    const gates = await worker([], aliases, { date, eligible, direction });
    const cameras = Object.values(JSON.parse(fs.readFileSync(path.join(root, 'data/camera_configs.json'), 'utf8')));
    for (const gate of gates) {
      const camera = cameras.find(c => c.name === gate.gate && c.event_type === direction);
      for (const event of gate.events) {
        if (!event.employeeId) continue;
        event.employeeName = db.employees.find(e => e.id === event.employeeId)?.name;
        event.outcome = 'already recorded or protected';
        if (!event.videoUrl) continue;
        if (!camera || !mediaFile(event.videoUrl, '/uploads/camera_videos/', '.mp4')) {
          event.outcome = 'missing clip or camera';
          continue;
        }
        const timestamp = new Date(event.timestamp).toISOString();
        const detection = { id: period.toLowerCase() + '_' + date + '_' + event.employeeId, timestamp,
          cameraName: camera.name, eventType: direction, siteName: camera.site_name, videoUrl: event.videoUrl };
        const saved = recordMatch(null, [event.employeeId, event.confidence], date, detection);
        if (saved) event.outcome = 'recovered';
      }
    }
    const partial = gates.some(g => g.errors.length);
    fs.writeFileSync(report + '.tmp', JSON.stringify({ date, direction, partial, gates }, null, 2));
    fs.renameSync(report + '.tmp', report);
    console.log(`[${period} review]`, partial ? 'Coverage gaps' : 'Completed', report);
  }

  async function sweep() {
    const now = Date.now();
    const today = new Date(now + IST_OFFSET).toISOString().slice(0, 10);
    if (!recordingEvening && now >= clock(today, 1020) && now < clock(today, 1110)) {
      recordingEvening = true;
      eveningRecorder(() => { recordingEvening = false; });
    }
    if (running) return;
    running = true;
    try {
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
      const retainedDates = [today, new Date(now + IST_OFFSET - 2 * DAY).toISOString().slice(0, 10), yesterday];
      const due = retainedDates.flatMap(date => ['entry', 'exit'].filter(direction =>
        (date === today || archiveAvailable(date, direction)) &&
        now >= clock(date, direction === 'entry' ? 570 : 1110) + (direction === 'exit' ? 5000 : 0) &&
        (date !== today || direction !== 'exit' || !recordingEvening) &&
        now >= (retryAfter.get(reportPath(date, direction)) || 0) && !fs.existsSync(reportPath(date, direction))
      ).map(direction => ({ date, direction })));
      if (!jobs.length && !due.length) return;
      const gallery = JSON.parse(fs.readFileSync(path.join(root, 'data', 'employee_embeddings.json'), 'utf8'));
      const aliases = Object.fromEntries(Object.keys(gallery).flatMap(key => {
        const employee = resolveEmployeeFromFaceId(key, db.employees);
        return employee ? [[key, employee.id]] : [];
      }));
      // Serialize expensive CPU passes. An unreadable visitor clip must not block the archive.
      try {
        for (const result of jobs.length ? await worker(jobs, aliases) : []) {
          if (!dates.has(result.id)) continue;
          if (result.match) recordMatch(result.id, result.match, dates.get(result.id));
          scanned.add(result.id);
        }
      } finally {
        for (const job of due) await reviewArchive(job.date, aliases, job.direction);
      }
    } catch (error) {
      console.error('[Attendance Recheck]', error.message);
    } finally {
      running = false;
    }
  }

  console.log("[Attendance Recheck] Scheduled archive reviews for 09:30 and 18:30 IST, visitor rechecks for 09:30 and 22:30 IST on CPU.");
  void sweep();
  setInterval(sweep, MINUTE).unref();
  return sweep;
}

module.exports = { startAttendanceRecheck, candidate, runWorker, canRecordLaterExit, isAutoCheckout, entryDeadline, exitEarliest };
