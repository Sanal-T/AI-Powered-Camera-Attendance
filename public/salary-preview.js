function clockMinutes(value) {
  if (value instanceof Date) return value.getUTCHours() * 60 + value.getUTCMinutes();
  if (Number.isFinite(value) && value >= 0 && value < 1) return Math.round(value * 1440);
  const match = String(value).trim().match(/^([01]?\d|2[0-3]):([0-5]\d)(?:\s*(am|pm))?$/i);
  if (!match) return NaN;
  let hour = Number(match[1]);
  if (match[3]) {
    if (hour < 1 || hour > 12) return NaN;
    hour = hour % 12 + (/pm/i.test(match[3]) ? 12 : 0);
  }
  return hour * 60 + Number(match[2]);
}

function readAttendance(workbook) {
  const sheet = workbook.getWorksheet('Attendance Master');
  const columns = ['Date', 'Mode of Work', 'User ID', 'Employees Name', 'Status', 'Monthly Wage',
    'Over Time', 'Travel Time', 'OT Applicable'];
  if (!sheet || sheet.rowCount > 50000 || sheet.columnCount > 256) {
    throw Error('Expected an Attendance Master sheet with up to 50,000 rows and 256 columns.');
  }
  const headers = sheet.getRow(1).values.map(v => String(v).trim());
  // The second Payment Mode column contains weekly scheduling notes.
  const paymentColumn = headers.indexOf('Payment Mode');
  const indices = columns.map(label => {
    const index = headers.indexOf(label);
    if (index < 1 || headers.lastIndexOf(label) !== index) throw Error('Missing or repeated column — ' + label);
    return index;
  });
  const clocks = ['Start Time', 'End Time'].map(label => headers.indexOf(label) === headers.lastIndexOf(label)
    ? headers.indexOf(label) : -1);
  let month;
  const people = new Map();
  const ids = new Map();
  sheet.eachRow((row, n) => {
    if (n === 1) return;
    const valueAt = i => {
      const cell = row.getCell(i);
      return cell.formula ? cell.result : cell.value;
    };
    const [date, mode, id, name, rawStatus, monthly, hours, trip, applicable] = indices.map(valueAt);
    let status = String(rawStatus ?? '').trim().toUpperCase();
    if (!status && clocks.every(i => i > 0)) {
      const times = clocks.map(valueAt);
      if (times.every(v => v == null || String(v).trim() === '')) status = 'A';
      else if (clockMinutes(times[1]) > clockMinutes(times[0])) status = 'P';
      else status = 'Check start/end times';
    }
    if (!(date instanceof Date) || !Number.isFinite(+date) || typeof name !== 'string' || !name.trim()) {
      throw Error('Check date and employee name on row ' + n);
    }
    const period = date.toISOString().slice(0, 7);
    if (month && month !== period) throw Error('Use one calendar month per file.');
    month = period;
    const key = name.trim().toLowerCase();
    if (!people.has(key)) {
      people.set(key, { name, mode, id, days: new Map(), warnings: new Set() });
    }
    const p = people.get(key);
    const day = date.getUTCDate();
    const warn = message => p.warnings.add(message);
    if (p.days.has(day)) warn('Duplicate day ' + day);
    const eligible = String(applicable ?? '').trim().toLowerCase() === 'yes';
    const paymentMode = paymentColumn > 0 ? String(valueAt(paymentColumn) ?? '').trim() : '';
    p.days.set(day, { day, status, eligible, hours, trip, monthly, paymentMode, sunday: date.getUTCDay() === 0 });
    if (id == null || !String(id).trim() || p.id !== id) warn('Check ID');
    const other = ids.get(String(id));
    if (other && other !== p) {
      other.warnings.add('Shared ID');
      warn('Shared ID');
    }
    ids.set(String(id), p);
    if (mode !== p.mode) warn('Check worker category');
  });
  if (!month) throw Error('No attendance rows found.');
  const [year, number] = month.split('-').map(Number);
  const last = new Date(Date.UTC(year, number, 0)).getUTCDate();
  for (const p of people.values()) {
    for (let day = 1; day <= last; day++) {
      const row = p.days.get(day);
      if (!row) p.warnings.add('Missing day ' + day);
      // Calendar order makes the latest nonblank wage apply even when rows are unsorted.
      else if (row.monthly != null && String(row.monthly).trim()) p.monthly = row.monthly;
      if (row?.paymentMode) p.paymentMode = row.paymentMode;
    }
  }
  return { month, people: [...people.values()] };
}

function salaryDraft(p) {
  const warnings = [...p.warnings];
  const office = p.mode === 'Office Staff';
  if (!office && p.mode !== 'Daily Wages Staff') warnings.push('Unknown pay basis');
  const divisor = office ? 30 : 26;
  const rate = Number.isFinite(p.monthly) && p.monthly > 0 ? p.monthly / divisor : undefined;
  if (!rate) warnings.push('Check monthly salary');
  let leaves = 0, sunday = 0, hours = 0, trip = 0, eligibleDays = 0;
  let worked = 0;
  for (const row of p.days.values()) {
    const { day, status } = row;
    if (status === 'P' || status === 'H') {
      const units = status === 'P' ? 1 : 0.5;
      worked += units;
      if (row.sunday) {
        sunday += units;
        // Sunday pay is confirmed for Sukanto Mishal only among office staff.
        if (office && !(String(p.id) === '2042' && row.eligible)) {
          warnings.push('Office Sunday worked ' + day);
        }
      } else leaves += 1 - units;
    } else if (status === 'A') {
      // Daily staff's monthly base covers non-Sundays only.
      if (!row.sunday) leaves++;
    }
    else if (!['HL', 'N/A'].includes(status) && !(row.sunday && status === 'S')) {
      warnings.push((status || 'Blank') + ' on ' + day);
    }
    if (row.eligible) {
      eligibleDays++;
      if (row.hours == null || Number.isFinite(row.hours)) hours += row.hours || 0;
      else warnings.push('Check OT hours on ' + day);
    }
    if (row.trip == null || (Number.isFinite(row.trip) && row.trip >= 0)) trip += row.trip || 0;
    else warnings.push('Check travel hours on ' + day);
  }
  const unpaid = Math.max(0, leaves - (office ? 1 : 0));
  if (unpaid > divisor) warnings.push('Check unpaid days');
  const applicable = eligibleDays === 0 ? 'No' : eligibleDays === p.days.size ? 'Yes' : 'Mixed';
  const result = { warnings, worked, sunday, leaves, unpaid, hours, trip, rate, applicable };
  if (warnings.length) return result;
  const ot = hours * rate / 10;
  const travel = trip * rate / 10;
  const deduction = unpaid * rate;
  const extra = sunday * rate;
  const beforeExtras = p.monthly - deduction + extra;
  const gross = beforeExtras + ot + travel;
  return { ...result, deduction, extra, ot, travel, beforeExtras, gross };
}

if (typeof module !== 'undefined') module.exports = { readAttendance, salaryDraft };
else {
  const file = document.querySelector('#book');
  const summary = document.querySelector('#summary');
  const results = document.querySelector('#results');
  const monthly = document.querySelector('#monthly');
  const currency = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const excel = document.querySelector('#excel');
  const exportStatus = document.querySelector('#export-status');
  const headers = Array.from(monthly.closest('table').tHead.rows[0].cells, cell => cell.textContent);
  const rows = [];
  let report;

  function render() {
    if (!report) return;
    monthly.replaceChildren();
    rows.length = 0;
    let held = 0;
    for (const p of report.people) {
      const d = salaryDraft(p);
      if (d.warnings.length) held++;
      const row = monthly.insertRow();
      const cells = [p.name, p.monthly, d.worked, d.hours, d.trip, d.beforeExtras, d.ot, d.travel, d.gross, p.paymentMode];
      rows.push(cells.map((value, i) => {
        const money = headers[i].includes('₹');
        const number = Number.isFinite(value);
        const raw = number ? value : money || value == null ? null : String(value);
        const cell = row.insertCell();
        if (i === 0) {
          const details = document.createElement('details');
          const name = document.createElement('summary');
          name.textContent = p.name;
          const reference = document.createElement('span');
          reference.textContent = [p.mode, p.paymentMode, 'OT ' + d.applicable, d.unpaid + ' unpaid days',
            d.sunday + ' Sundays worked', ...d.warnings].filter(Boolean).join(' · ');
          details.append(name, reference);
          cell.append(details);
        } else if (headers[i] === 'Total ₹' && d.warnings.length) {
          cell.textContent = 'Review';
          return 'Review';
        } else {
          cell.textContent = money && number ? currency.format(value) : raw ?? '—';
        }
        return raw;
      }));
    }
    summary.textContent = report.month + ' · ' + (monthly.rows.length - held) + ' calculated · ' + held +
      ' held for review';
    results.hidden = false;
    document.title = 'Salary preview ' + report.month;
  }
  document.querySelector('#pdf').onclick = () => window.print();
  excel.onclick = async () => {
    excel.disabled = true;
    exportStatus.textContent = '';
    try {
      const workbook = new ExcelJS.Workbook();
      const filename = 'Salary-preview-' + report.month + '.xlsx';
      const sheet = workbook.addWorksheet('Monthly ' + report.month, {
        views: [{ state: 'frozen', xSplit: 1, ySplit: 1 }],
        pageSetup: { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0, printTitlesRow: '1:1' }
      });
      sheet.addRow(headers);
      sheet.addRows(rows);
      headers.forEach((label, i) => {
        const col = sheet.getColumn(i + 1);
        col.width = i === 0 ? 30 : i === 5 ? 26 : Math.max(15, label.length + 5);
        if (label.includes('₹')) col.numFmt = '#,##0.00';
        if (i === 0) col.alignment = { wrapText: true };
      });
      sheet.autoFilter = 'A1:' + sheet.getCell(rows.length + 1, headers.length).address;
      const header = sheet.getRow(1);
      header.height = 36;
      header.alignment = { wrapText: true, vertical: 'middle' };
      header.font = { bold: true, color: { argb: 'FFFFFFFF' } };
      header.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF23354A' } };
      const bytes = await workbook.xlsx.writeBuffer();
      const link = document.createElement('a');
      link.href = URL.createObjectURL(new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
      link.download = filename;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 30000);
    } catch (error) {
      exportStatus.textContent = 'Excel export failed. ' + error.message;
    } finally {
      excel.disabled = false;
    }
  };
  if (!window.ExcelJS?.Workbook) {
    file.disabled = true;
    summary.textContent = 'The Excel reader failed to load. Refresh the page and sign in again if prompted.';
  }
  file.onchange = async () => {
    exportStatus.textContent = '';
    report = null;
    results.hidden = true;
    summary.textContent = '';
    const book = file.files[0];
    if (!book) return;
    file.disabled = true;
    try {
      summary.textContent = 'Reading attendance…';
      if (!/\.xlsx$/i.test(book.name) || book.size > 10 * 1024 * 1024) throw Error('Choose an .xlsx file up to 10 MB.');
      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.load(await book.arrayBuffer());
      report = readAttendance(workbook);
      render();
    } catch (error) {
      summary.textContent = 'Could not preview. ' + error.message;
    } finally {
      file.disabled = false;
    }
  };
}
