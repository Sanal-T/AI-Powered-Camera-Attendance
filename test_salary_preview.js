const assert = require('node:assert/strict');
const ExcelJS = require('exceljs');
const { readAttendance, salaryDraft } = require('./public/salary-preview');

{
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet('Attendance Master');
  sheet.addRow(['Date', 'Mode of Work', 'User ID', 'Employees Name', 'Status', 'Monthly Wage',
    'Over Time', 'Travel Time', 'OT Applicable', 'Start Time', 'End Time']);
  for (let day = 1; day <= 31; day++) {
    const date = new Date(Date.UTC(2026, 11, day));
    sheet.addRow([date, 'Office Staff', 1, 'Test', date.getUTCDay() ? 'P' : 'A', 30000]);
  }
  sheet.getCell('E7').fill = {type:'pattern', pattern:'solid', fgColor:{argb:'FFFF9900'}};
  sheet.getCell('E2').value = ' ';
  sheet.getCell('E3').value = null;
  sheet.getCell('J3').value = new Date(Date.UTC(1899, 11, 30, 9, 58));
  sheet.getCell('K3').value = 17 / 24;
  const read = () => readAttendance(book).people[0];
  assert.equal(read().paymentMode, undefined);
  sheet.getCell('L1').value = 'Payment Mode';
  sheet.getCell('M1').value = 'Payment Mode';
  sheet.getCell('L2').value = 'Interext';
  sheet.getCell('L4').value = 'City Advertisers';
  sheet.getCell('M5').value = 'Weekly payment';
  assert.equal(read().paymentMode, 'City Advertisers');
  assert.equal(read().days.get(1).status, 'A');
  assert.equal(read().days.get(2).status, 'P');
  assert.equal(salaryDraft(read()).gross, 30000);
  for (const [start, end] of [[null, 0.7], [0, null], ['bad', '17:00'], ['17:00', '09:00']]) {
    sheet.getCell('J3').value = start;
    sheet.getCell('K3').value = end;
    assert.equal(salaryDraft(read()).gross, undefined);
  }
  sheet.getCell('E3').value = 'A';
  assert.equal(salaryDraft(read()).gross, 29000);
  sheet.getCell('E3').value = 'P';
  for (let day = 1; day <= 31; day++) sheet.getCell(day + 1, 6).value = null;
  assert.equal(salaryDraft(read()).gross, undefined);
  sheet.getCell('F2').value = 20000;
  sheet.getCell('F11').value = 22000;
  assert.equal(salaryDraft(read()).gross, 22000);
  sheet.getCell('A2').value = new Date(Date.UTC(2026, 11, 10));
  sheet.getCell('A11').value = new Date(Date.UTC(2026, 11, 1));
  sheet.getCell('F2').value = 18000;
  assert.equal(salaryDraft(read()).gross, 18000);
}

for (const [year, month] of [[2026, 2], [2028, 2], [2026, 4], [2026, 12]]) {
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet('Attendance Master');
  sheet.addRow(['Date', 'Mode of Work', 'User ID', 'Employees Name', 'Status', 'Monthly Wage',
    'Daily Wage', 'Designation', 'Over Time', 'Travel Time', 'OT Applicable']);
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  let leaves = 2;
  for (let day = 1; day <= last; day++) {
    const date = new Date(Date.UTC(year, month - 1, day));
    const status = date.getUTCDay() === 0 ? 'S' : leaves-- > 0 ? 'A' : 'P';
    sheet.addRow([date, 'Office Staff', 1, 'Test', status, 30000, 999, day === 1 ? 'Welder' : 'Senior Welder', 0, 0, ' yEs ']);
  }
  const [p] = readAttendance(book).people;
  assert.equal(salaryDraft(p).gross, 29000);
  sheet.addRow(sheet.getRow(2).values);
  assert.equal(salaryDraft(readAttendance(book).people[0]).gross, undefined);
  const worker = { ...p, mode: 'Daily Wages Staff', monthly: 26000, days: new Map() };
  for (const [day, row] of p.days) worker.days.set(day, { ...row, monthly: 26000 });
  assert.equal(salaryDraft(worker).gross, 24000);
  const rows = [...worker.days.values()];
  const sunday = rows.find(row => row.sunday);
  for (const row of rows) {
    if (row.sunday) row.status = 'A';
    else if (row.status === 'A') row.status = 'P';
  }
  assert.equal(salaryDraft(worker).gross, 26000);
  const regularDays = rows.filter(row => !row.sunday).length;
  assert.equal(salaryDraft(worker).worked, regularDays);
  sunday.status = 'P';
  assert.equal(salaryDraft(worker).gross, 27000);
  sunday.status = 'H';
  assert.equal(salaryDraft(worker).gross, 26500);
  assert.equal(salaryDraft(worker).worked, regularDays + 0.5);
  for (const row of rows.filter(row => !row.sunday).slice(0, 2)) row.status = 'A';
  sunday.status = 'P';
  sunday.hours = 2.5;
  sunday.trip = 1.25;
  assert.equal(salaryDraft(worker).gross, 25375);
  assert.equal(salaryDraft(worker).beforeExtras, 25000);
  sunday.eligible = false;
  assert.equal(salaryDraft(worker).gross, 25125);
  assert.equal(salaryDraft(worker).applicable, 'Mixed');
  sunday.eligible = true;
  rows.find(row => !row.sunday && row.status === 'A').status = 'N/A';
  assert.equal(salaryDraft(worker).gross, 26375);
  rows.find(row => !row.sunday && row.status === 'A').status = 'H';
  assert.equal(salaryDraft(worker).gross, 26875);
  sunday.hours = -2.5;
  assert.equal(salaryDraft(worker).ot, -250);
  assert.equal(salaryDraft(worker).gross, 26375);
  sunday.trip = -1;
  assert.equal(salaryDraft(worker).gross, undefined);
  const absences = [...p.days.values()].filter(row => row.status === 'A');
  absences[0].status = 'N/A';
  assert.equal(salaryDraft(p).gross, 30000);
  absences[1].hours = 1.5;
  absences[1].trip = 2;
  assert.equal(salaryDraft(p).gross, 30350);
  const workday = [...p.days.values()].find(row => row.status === 'P' && !row.sunday);
  workday.hours = -2.5;
  assert.equal(salaryDraft(p).gross, 30100);
  workday.hours = 0;
  const officeSunday = [...p.days.values()].find(row => row.sunday);
  officeSunday.status = 'P';
  const sukanto = { ...p, id: 2042 };
  assert.equal(salaryDraft(sukanto).extra, 1000);
  assert.equal(salaryDraft(sukanto).beforeExtras, 31000);
  assert.equal(salaryDraft(sukanto).gross, 31350);
  assert.equal(salaryDraft(p).gross, undefined);
  officeSunday.eligible = false;
  assert.equal(salaryDraft(sukanto).gross, undefined);
  officeSunday.status = 'S';
  for (const row of p.days.values()) row.eligible = false;
  assert.equal(salaryDraft({ ...p, designation: 'Supervisor' }).gross, 30200);
  assert.equal(salaryDraft(p).ot, 0);
  assert.equal(salaryDraft(p).applicable, 'No');
}
