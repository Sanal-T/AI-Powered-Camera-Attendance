'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { startAttendanceRecheck, entryDeadline, exitEarliest } = require('./attendance_recheck');

test('09:30 IST archive sweep preserves subsequent punches and runs once', async t => {
  const date = '2026-12-18';
  const at = hhmm => date + 'T' + hhmm + ':00+05:30';
  const employee = { id: 'emp_test', name: 'Test', status: 'active' };
  const record = { id: 'a', date, employeeId: employee.id, checkIn: at('09:09'),
    punches: [{ type: 'out', time: at('09:04') }, { type: 'in', time: at('09:09') }] };
  for (const extra of [{isManualOverride:true}, {status:'leave'}, {checkIn:at('08:50')}]) {
    assert.equal(entryDeadline({...record,...extra}, employee, date), 0);
  }
  assert.equal(entryDeadline(null, employee, date), Date.parse(at('09:10')));
  const reportFolder = fs.mkdtempSync(path.join(os.tmpdir(), 'attendance-test-'));
  const videoUrl = '/uploads/camera_videos/morning-test-' + process.pid + '.mp4';
  const clip = path.join(__dirname, 'public', videoUrl);
  fs.mkdirSync(path.dirname(clip), { recursive: true });
  fs.writeFileSync(clip, 'test', {flag:'wx'});
  t.after(() => {
    fs.unlinkSync(clip);
    fs.rmSync(reportFolder, {recursive:true});
  });
  let calls = 0, saved;
  const db = { employees:[employee], attendance:[record], unknownDetections:[] };
  const database = {read:()=>db, ensurePunches:()=>{}, saveAttendance:r=>saved=r, saveCameraEvent:e=>e};
  const worker = async (_, aliases, request) => {
    calls++;
    assert.ok(request.eligible.emp_test > Date.parse(at('08:59')));
    return [{gate:'Gate 1 Entry', errors:[], events:[{employeeId:employee.id, timestamp:at('08:59'),
      confidence:0.45, videoUrl}]}, {gate:'Gate 2 Entry', errors:['missing segment'], events:[]}];
  };
  t.mock.method(Date, 'now', () => Date.parse(at('09:29')));
  const sweep = startAttendanceRecheck({database, worker, reportFolder,
    archiveAvailable:()=>false,
    resolveEmployeeFromFaceId:()=>employee, onResolved:()=>{}});
  assert.equal(calls, 0);
  Date.now.mock.mockImplementation(() => Date.parse(at('09:30')));
  await Promise.all([sweep(), sweep()]);
  Date.now.mock.mockImplementation(() => Date.parse(at('10:30')));
  await sweep();
  assert.equal(calls, 1);
  assert.equal(saved.checkIn, new Date(at('08:59')).toISOString());
  assert.deepEqual(saved.punches.slice(0,2), record.punches);
  assert.equal(saved.punches.length, 3);
  const report = JSON.parse(fs.readFileSync(path.join(reportFolder, date+'.json')));
  assert.ok(report.partial);
  assert.equal(report.gates[0].events[0].outcome, 'recovered');
});

test('evening records both exit cameras and restores a later checkout once', async t => {
  const date = '2026-12-18';
  const at = hhmm => date + 'T' + hhmm + ':00+05:30';
  const employee = { id: 'emp_exit_test', name: 'Test', status: 'active' };
  const record = { id: 'b', date, employeeId: employee.id, checkIn: at('08:50'),
    checkOut: at('15:00'), punches: [{type:'in', time:at('08:50')},
      {type:'out', time:at('15:00'), source:'CCTV'}] };
  assert.equal(exitEarliest(record, employee, date), Date.parse(at('17:00')));
  assert.equal(exitEarliest({...record, checkOut:at('18:29')}, employee, date), Date.parse(at('18:29'))+45000);
  assert.equal(exitEarliest({...record, isManualOverride:true}, employee, date), Date.parse(at('18:30')));
  assert.equal(exitEarliest(null, employee, date), Date.parse(at('18:30')));
  const reportFolder = fs.mkdtempSync(path.join(os.tmpdir(), 'attendance-evening-'));
  const videoUrl = '/uploads/camera_videos/evening-test-' + process.pid + '.mp4';
  const clip = path.join(__dirname, 'public', videoUrl);
  fs.mkdirSync(path.dirname(clip), {recursive:true});
  fs.writeFileSync(clip, 'test', {flag:'wx'});
  fs.writeFileSync(path.join(reportFolder, date+'.json'), '{}');
  t.after(() => { fs.unlinkSync(clip); fs.rmSync(reportFolder, {recursive:true}); });
  const db = { employees:[employee], attendance:[record], unknownDetections:[] };
  let starts = 0, finishRecording, calls = 0, saved;
  const database = {read:()=>db, ensurePunches:()=>{}, saveAttendance:r=>{saved=r; db.attendance=[r]; return r;}, saveCameraEvent:e=>e};
  const worker = async (_, aliases, request) => {
    calls++;
    assert.equal(request.direction, 'exit');
    assert.equal(request.eligible[employee.id], Date.parse(at('17:00')));
    return [{gate:'Gate 1 Exit', errors:[], events:[]}, {gate:'Gate 2 Exit', errors:[], events:[
      {employeeId:employee.id, timestamp:at('18:14'), confidence:.45, videoUrl}]}];
  };
  t.mock.method(Date, 'now', () => Date.parse(at('17:00')));
  const sweep = startAttendanceRecheck({database, worker, reportFolder,
    archiveAvailable:()=>false,
    eveningRecorder: done => {starts++; finishRecording=done;},
    resolveEmployeeFromFaceId:()=>employee, onResolved:()=>{}});
  assert.equal(starts, 1);
  await sweep();
  assert.equal(starts, 1);
  Date.now.mock.mockImplementation(() => Date.parse(at('18:30'))+5000);
  await sweep();
  assert.equal(calls, 0);
  finishRecording();
  await sweep();
  await sweep();
  assert.equal(calls, 1);
  assert.equal(saved.checkOut, new Date(at('18:14')).toISOString());
  assert.deepEqual(saved.punches.slice(0,2), record.punches);
  assert.equal(saved.punches[2].type, 'out');
  assert.equal(JSON.parse(fs.readFileSync(path.join(reportFolder, date+'-evening.json'))).gates[1].events[0].outcome, 'recovered');
});

test('unfinished retained evening archive is reviewed the following morning', async t => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'attendance-catchup-'));
  t.after(() => fs.rmSync(folder, {recursive:true}));
  const today = '2026-12-23';
  const previous = '2026-12-22';
  fs.writeFileSync(path.join(folder, today+'.json'), '{}');
  const db = {employees:[], attendance:[], unknownDetections:[]};
  const calls = [];
  t.mock.method(Date, 'now', () => Date.parse(today+'T10:00:00+05:30'));
  const sweep = startAttendanceRecheck({
    database:{read:()=>db}, resolveEmployeeFromFaceId:()=>null, onResolved:()=>{},
    reportFolder:folder, archiveAvailable:(date,direction)=>date===previous && direction==='exit',
    worker:async (_, aliases, request) => {
      calls.push(request);
      return [{gate:'Gate 1 Exit', errors:[], events:[]},{gate:'Gate 2 Exit',errors:[],events:[]}];
    }
  });
  await new Promise(resolve => setImmediate(resolve));
  await sweep();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].date, previous);
  assert.equal(calls[0].direction, 'exit');
  assert.ok(fs.existsSync(path.join(folder, previous+'-evening.json')));
});
