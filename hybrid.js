'use strict';
const phones = require('./public/phone-match');


const key = text => String(text || '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{M}\d]/gu, '');
const localDay = date => new Date(date.getTime() - date.getTimezoneOffset()*60000).toISOString().slice(0,10);
const stamp = (date, time) => new Date(date + 'T' + time).getTime();
const iso = ms => new Date(ms).toISOString();

function candidates(name, employees) {
  const id = name.toLowerCase().match(/^#([\w-]+)$/);
  if (id) return employees.filter(e => [e.id, e.userId, e.id.replace(/^emp_/, '')].some(v => String(v || '').toLowerCase() === id[1]));
  const token = key(name);
  if (!token) return [];
  const full = employees.filter(e => [e.name, ...(e.aliases || [])].some(n => key(n) === token));
  if (full.length) return full;
  if (token.length < 3) return [];
  // Accept spelling variants only for full names, never by nearest edit distance.
  const spelling = n => key(n).replace(/^mohammad/, 'mohammed').replace(/dhsh/g, 'dsh');
  return employees.filter(e => spelling(e.name) === spelling(name) ||
    e.name.split(/[^\p{L}\p{M}\d]+/u).some(word => key(word) === token));
}

function clock(hour, minute, suffix) {
  let h = Number(hour);
  const m = Number(minute || 0);
  if (m > 59 || h > 23 || (suffix && (h < 1 || h > 12))) return NaN;
  if (suffix) h = h % 12 + (suffix.toLowerCase() === 'pm' ? 12 : 0);
  return h * 60 + m;
}

// Parse the shift and job once, before looking up any names in the block.
function parseGroups(text, sender, timestamp, db) {
  if (typeof text !== 'string') return null;
  const lines = text.split(/\r?\n/).map(s => s.replace(/[*\\]/g,'').trim()).filter(Boolean);
  const today = localDay(timestamp ? new Date(timestamp) : new Date());
  let date = today;
  const header = lines[0]?.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{4}|\d{2})$/);
  if (header) {
    lines.shift();
    date = [header[3].padStart(4,'20'),header[2].padStart(2,'0'),header[1].padStart(2,'0')].join('-');
  }
  const range = /^\(?\s*(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm)?\s*(?:to|[-–—])\s*(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm)?\b(.*)$/i;
  if (!lines.length || !lines.some((s,i) => i > 0 && range.test(s))) return null;
  const reject = reason => ({isSuccess:false, isList:false, reason, rawSender:sender});
  const employees = db.getEmployees().filter(e => e.status === 'active');
  const sites = db.getSites();
  const items = [];
  const names = [];
  for (let i=0; i<lines.length; i++) {
    const match = lines[i].match(range);
    if (!match) {
      names.push(lines[i].replace(/^\d+[.)]\s*/, ''));
      continue;
    }
    if (!names.length) return items.length ? reject('Missing worker list for site shift') : null;
    let siteName = match[7].replace(/[()]/g,' ').trim();
    if (!siteName && lines[i+1] && !range.test(lines[i+1])) siteName = lines[++i];
    if (!siteName && !items.length && names.length === 1) return null;
    if (!siteName) return reject('Missing work site for the team');
    const travel = siteName.match(/\b(\d+(?:\.\d+)?)\s*(?:hours?|hrs?|h)\s*travel\b/i);
    const travelHours = travel ? Number(travel[1]) : 0;
    if (travel) siteName = siteName.replace(travel[0],'');
    siteName = siteName.replace(/^[,:\s-]+|[.,:\s-]+$/g,'').replace(/\s+/g,' ');
    if (!siteName || !key(siteName) || siteName.length > 160 || /[<>{}|]|\btravel\b/i.test(siteName) || travelHours > 24)
      return reject('Review site or travel details');
    const start = clock(match[1],match[2],match[3]);
    let end = clock(match[4],match[5],match[6]);
    if (!match[6] && end <= start && end < 720) end += 720;
    const midnight = stamp(date,'00:00');
    if (!Number.isFinite(midnight) || localDay(new Date(midnight)) !== date || date > today ||
        !Number.isFinite(start+end) || end <= start || end-start > 960) return reject('Review shift date or time range');
    siteName = siteName[0].toUpperCase() + siteName.slice(1);
    const site = sites.find(s => key(s.name) === key(siteName));
    for (const name of names.splice(0)) {
      const options = candidates(name,employees);
      const emp = options.length === 1 ? options[0] : null;
      items.push({
        extractedName:name, matchedEmployeeId:emp?.id || null,
        extractedSite:site?.name || siteName, matchedSiteId:site?.id || null,
        workDate:date, checkInTime:iso(midnight + start*60000), checkOutTime:iso(midnight + end*60000),
        travelHours, extractedAction:'completed', isSuccess:!!emp, rawSender:sender,
        reason:emp ? '' : options.length ? 'Ambiguous worker: ' + options.map(e=>e.name).join(', ') : 'Worker name unrecognized',
        originalLineText:[name,lines[i],siteName].join(' · ')
      });
    }
  }
  if (names.length) return reject('Missing shift or site for the final group');
  return {isList:true, siteReport:true, items, rawSender:sender, isSuccess:items.every(i=>i.isSuccess)};
}

function union(intervals) {
  const result = [];
  for (const [start,end] of intervals.filter(([a,b])=>b>a).sort((a,b)=>a[0]-b[0])) {
    const prev = result.at(-1);
    if (prev && start <= prev[1]) prev[1] = Math.max(prev[1],end);
    else result.push([start,end]);
  }
  return result;
}

function applyWorkday(row, shift) {
  const jobs = row.workAssignments;
  const shiftStart = stamp(row.date,shift.shiftStart);
  const shiftEnd = stamp(row.date,shift.shiftEnd);
  if (!(shiftEnd > shiftStart)) throw Error('Review assigned shift before posting site attendance');
  const intervals = jobs.map(j=>[Date.parse(j.start),Date.parse(j.end)]);
  const gates = row.punches.filter(p=>['CCTV','Biometric','Punching Machine'].includes(p.source))
    .sort((a,b)=>Date.parse(a.time)-Date.parse(b.time));
  let entered;
  for (const p of gates) {
    const t = Date.parse(p.time);
    if (p.type === 'in') entered ??= t;
    if (p.type === 'out' && entered != null) {
      intervals.push([entered, Math.min(t,shiftEnd)]);
      entered = null;
    }
  }
  // A missing exit cannot establish an extra work period.
  const first = Math.min(...intervals.filter(([a,b])=>a<b).map(i=>i[0]));
  row.earlyMinutes = Math.floor(union(intervals.map(([a,b])=>[a,Math.min(b,shiftStart)]))
    .reduce((sum,[a,b])=>sum+b-a,0)/60000);
  row.firstWorkStart = iso(first);
  const approved = row.earlyApprovedFrom ? Date.parse(row.earlyApprovedFrom) : shiftStart;
  const paid = union(intervals.map(([a,b])=>[Math.max(a,Math.min(approved,shiftStart)),b]));
  if (!paid.length) throw Error('Reported work ends before shift start. Review early overtime.');
  row.unapprovedEarlyMinutes = Math.floor(union(intervals.map(([a,b])=>[a,Math.min(b,shiftStart,approved)]))
    .reduce((sum,[a,b])=>sum+b-a,0)/60000);
  row.paidIntervals = paid.map(([a,b])=>({start:iso(a),end:iso(b)}));
  row.checkIn = iso(paid[0][0]);
  row.checkOut = iso(paid.at(-1)[1]);
  row.autoCheckedOut = false;
  row.siteName = [...new Set([...gates.map(p=>p.siteName), ...jobs.map(j=>j.siteName)].filter(Boolean))].join(' / ');
  row.travelHours = Math.max(row.priorTravelHours || 0, jobs.reduce((n,j)=>n+j.travelHours,0));
  row.status = 'completed';
}

function supervisorFor(data, employees) {
  const sender = data.rawSender || data.items?.find(i=>i.rawSender)?.rawSender;
  const supervisor = phones.unique(sender, employees, data.senderJid);
  return supervisor?.includeInTeamReports === true ? supervisor : null;

}

function postAssignment(db, item, text, timestamp, resolving = false) {
  const data = db.read();
  const emp = data.employees.find(e => e.id === item.matchedEmployeeId && e.status === 'active');
  const date = item.workDate;
  const reportKey = JSON.stringify([date,key(item.extractedName),key(item.extractedSite),item.checkInTime,item.checkOutTime,item.travelHours]);
  if (!resolving) {
    const posted = data.attendance.find(r => r.date === date && r.workAssignments?.some(a=>a.reportKey === reportKey &&
      (emp ? r.employeeId === emp.id : phones.same(a.sender, item.rawSender))));
    if (posted) return posted;
  }
  function pending(reason) {
    if (resolving) throw Error(reason);
    item.isSuccess = false;
    item.reason = reason;
    return db.savePendingMessage({
      type:'site_shift', reportKey, sender:item.rawSender || 'Unknown', senderJid:item.senderJid,
      senderNameHint:item.senderNameHint, timestamp, messageText:text, reason,
      extractedName:item.extractedName, extractedSite:item.extractedSite, assignment:{...item}
    });
  }
  if (!emp) return pending(item.reason || 'Select an active employee');
  const records = data.attendance.filter(a=>a.employeeId === emp.id && a.date === date);
  if (records.length > 1) return pending('Multiple attendance records exist for this date. Review before posting.');
  const existing = records[0];
  if (existing?.isManualOverride || /^manual$/i.test(existing?.source || '') || existing?.status === 'leave' || existing?.status === 'half-day leave' && !existing.workAssignments)
    return pending('Existing manual attendance or leave requires review');
  const jobs = existing?.workAssignments || [];
  const same = jobs.find(j=>j.start === item.checkInTime && j.end === item.checkOutTime &&
    key(j.reportedSite) === key(item.extractedSite));
  if (same && same.travelHours === item.travelHours) return existing;
  if (jobs.some(j=>j.start < item.checkOutTime && item.checkInTime < j.end))
    return pending('Overlapping assignment or changed travel time. Check the existing report.');
  const shift = db.getEmployeeShiftForDate(emp,date);
  if (!(stamp(date,shift.shiftEnd) > stamp(date,shift.shiftStart)) || Date.parse(item.checkOutTime) <= stamp(date,shift.shiftStart))
    return pending('Shift times require manual review');
  const site = data.sites.find(s=>s.id === item.matchedSiteId);
  const assignment = {
    reportKey, sender:item.rawSender, reportedName:item.extractedName, reportedSite:item.extractedSite,
    siteName:site?.name || item.extractedSite, siteId:site?.id || null,
    start:item.checkInTime, end:item.checkOutTime, travelHours:item.travelHours,
    source:'WhatsApp', reportedAt:timestamp
  };
  const row = {...existing, employeeId:emp.id, date, source:'WhatsApp', status:'completed',
    priorTravelHours:existing?.priorTravelHours ?? (Number(existing?.travelHours) || 0),
    workAssignments:[...jobs,assignment], punches:structuredClone(existing?.punches || [])};
  if (existing && !jobs.length) db.ensurePunches(row);
  row.punches = row.punches.filter(p=>p.source !== 'Auto');
  for (const [type,time] of [['in',assignment.start],['out',assignment.end]]) {
    const punch = {type,time,siteName:assignment.siteName,source:'WhatsApp',messageText:text};
    const old = row.punches.find(p=>p.type===type && p.source==='WhatsApp' && Date.parse(p.time)===Date.parse(time));
    if (old) Object.assign(old,punch);
    else row.punches.push(punch);
  }
  row.punches.sort((a,b)=>Date.parse(a.time)-Date.parse(b.time));
  row.messageText = existing?.messageText?.includes(text) ? existing.messageText :
    [existing?.messageText,text].filter(Boolean).join(' | ');
  return db.saveAttendance(row);
}

function postReport(db, parsed, text, timestamp) {
  const items = [...parsed.items];
  const supervisor = supervisorFor(parsed, db.getEmployees());
  if (supervisor && !items.some(i=>i.matchedEmployeeId===supervisor.id)) {
    const first = items[0];
    const oneGroup = items.every(i=>i.checkInTime===first.checkInTime && i.checkOutTime===first.checkOutTime &&
      i.extractedSite===first.extractedSite);
    if (oneGroup) items.push({...first,matchedEmployeeId:supervisor.id,extractedName:supervisor.name,isSuccess:true,reason:''});
    else db.savePendingMessage({timestamp, sender:parsed.rawSender, messageText:text,
      reason:'Multiple work sites. Confirm supervisor attendance separately for ' + supervisor.name});
  }
  const result = items.map(item=>postAssignment(db,item,text,timestamp));
  parsed.isSuccess = items.every(item=>item.isSuccess);
  return result;
}

// A payroll day can contain overlapping historical rows. Preserve the raw rows for review.
function payrollDays(rows) {
  const byDay = new Map();
  for (const row of rows) {
    const id = row.employeeId + ':' + row.date;
    const prior = byDay.get(id);
    if (!prior || row.isManualOverride) { byDay.set(id,row); continue; }
    if (prior.isManualOverride) continue;
    const primary = Number(row.duration || 0) > Number(prior.duration || 0) ? row : prior;
    const disjoint = prior.checkOut && row.checkOut && prior.checkIn && row.checkIn &&
      (prior.checkOut <= row.checkIn || row.checkOut <= prior.checkIn);
    const combine = field => {
      const a = Number(prior[field]) || 0, b = Number(row[field]) || 0;
      return disjoint ? a+b : Math.max(a,b);
    };
    byDay.set(id,{...primary, duration:combine('duration'), travelHours:combine('travelHours'),
      otHours:combine('otHours'), calculatedWage:combine('calculatedWage'), needsReview:true});
  }
  return [...byDay.values()];
}

module.exports = {parseGroups, candidates, applyWorkday, postReport, postAssignment, supervisorFor, payrollDays};
