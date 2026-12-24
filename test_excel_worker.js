'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Worker } = require('node:worker_threads');
const XLSX = require('xlsx');

test('Excel worker compiles a snapshot and atomically replaces an existing workbook', async t => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'attendance-excel-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const excelPath = path.join(folder, 'attendance.xlsx');
  fs.writeFileSync(excelPath, 'old workbook');
  const snapshot = {
    employees: [{ id: 'employee1', name: 'Test Employee', status: 'active' }],
    attendance: [{
      employeeId: 'employee1', employeeName: 'Test Employee', date: '2026-12-21',
      status: 'completed', duration: 480, calculatedWage: 500,
      checkIn: '2026-12-21T03:30:00Z', checkOut: '2026-12-21T12:30:00Z'
    }],
    settings: {}, holidays: []
  };
  const worker = new Worker(path.join(__dirname, 'database.js'), {
    workerData: { attendanceExcelSnapshot: snapshot, excelPath }
  });
  const code = await new Promise((resolve, reject) => {
    worker.once('error', reject);
    worker.once('exit', resolve);
  });
  assert.equal(code, 0);
  const workbook = XLSX.readFile(excelPath);
  const rows = XLSX.utils.sheet_to_json(workbook.Sheets['Attendance & Wages']);
  assert.equal(rows[0]['Worker Name'], 'Test Employee');
  assert.equal(rows[0]['Calculated Wages (₹)'], 500);
  assert.equal(fs.existsSync(excelPath + '.tmp'), false);
});
