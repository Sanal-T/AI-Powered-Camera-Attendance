'use strict';
const fs = require('node:fs');
const path = require('node:path');

const day = ms => new Date(ms + 330 * 60000).toISOString().slice(0,10);
const clock = ms => new Date(ms + 330 * 60000).toISOString().slice(11,16);
const at = (date,time) => Date.parse(date+'T'+time+':00+05:30');
const stale = 30000;

function healthy(stream,now=Date.now()) {
  const fresh = seconds => seconds > 0 && Math.abs(now-seconds*1000) <= stale;
  return !!stream?.running && fresh(stream.last_frame_time) && fresh(stream.last_tracking_time);
}
// The service thread can remain alive for hours while RTSP is disconnected.
function inspect(config, streams, now) {
  const active = config.filter(c=>c.status==='active');
  const offline = [];
  let entryDown = false;
  let entryConfigured = false;
  for (const camera of active) {
    const entry = camera.eventType !== 'exit';
    if (entry) entryConfigured = true;
    if (healthy(streams?.[camera.id],now)) continue;
    offline.push(camera.name);
    if (entry) entryDown = true;
  }
  if (!entryConfigured) offline.push('No active entry camera');
  return {offline,entryDown:entryDown || !entryConfigured};
}

function monitor(file = path.join(__dirname,'data','camera-coverage.json')) {
  let state = {last:0, days:{}, reviewed:{}};
  if (fs.existsSync(file)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(file,'utf8'));
      if (parsed && typeof parsed === 'object') {
        state = {
          last: Number(parsed.last) || 0,
          entryDown: Boolean(parsed.entryDown),
          days: parsed.days && typeof parsed.days === 'object' ? parsed.days : {},
          reviewed: parsed.reviewed && typeof parsed.reviewed === 'object' ? parsed.reviewed : {}
        };
      }
    } catch (err) {
      const backup = `${file}.corrupt-${Date.now()}`;
      try { fs.copyFileSync(file, backup); } catch (_) {}
      console.warn(`[Camera health] Corrupt ${file} (${err.message}); backed up to ${backup} and reset.`);
    }
  }
  let current = {offline:['Checking camera feeds']};
  let written = 0;
  function persist() {
    const tmp = file+'.tmp';
    const fd = fs.openSync(tmp,'w');
    try {
      fs.writeFileSync(fd,JSON.stringify(state),'utf8');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp,file);
    written = state.last;
  }
  function gap(start,end) {
    if (start>=end) return;
    const ranges = state.days[day(start)] ||= [];
    const last = ranges.at(-1);
    if (last && last[1]>=start) last[1]=Math.max(last[1],end);
    else ranges.push([start,end]);
  }
  function sample(config, streams, now=Date.now()) {
    const next = inspect(config,streams,now);
    const date = day(now);
    const start = at(date,'06:30'), end = at(date,'09:10');
    const last = state.last || start;
    const changed = next.entryDown !== state.entryDown;
    // A missing heartbeat also covers a powered-off PC and a late boot.
    if (state.entryDown || next.entryDown || now-last>60000) {
      if (last<start && state.last && day(last)!==date) {
        gap(Math.max(last,at(day(last),'06:30')),at(day(last),'09:10'));
      }
      gap(Math.max(start,last),Math.min(end,now));
    }
    current = next;
    state.last = now;
    state.entryDown = next.entryDown;
    if (changed || now-written>=30000) persist();
  }
  function review(row) {
    if (!row || row.isManualOverride || /^(leave|holiday|week off|weekly off)$/i.test(row.status) ||
        /^manual$/i.test(row.source || '')) return null;
    const first = row.checkIn ? Date.parse(row.checkIn) : Infinity;
    const gaps = state.days[row.date]?.filter(([start])=>start<first);
    if (!gaps?.length) return null;
    const key = row.date+'|'+row.employeeId;
    const version = [gaps.at(-1)[1],row.checkIn || 'missing'].join('|');
    if (state.reviewed[key]?.version===version) return null;
    return {key,version,window:gaps.map(([a,b])=>clock(a)+'–'+clock(b)).join(', ')};
  }
  function confirm(row,version) {
    const flag=review(row);
    if (!flag || version!==flag.version || (current.entryDown && Date.now()<at(row.date,'09:10'))) return false;
    state.reviewed[flag.key]={version,at:new Date().toISOString()};
    persist();
    return true;
  }
  function summary(rows) {
    const flagged=rows.map(review).filter(Boolean);
    return {...current,checkedAt:state.last,count:flagged.length,window:flagged[0]?.window};
  }
  function start(getConfig,base) {
    async function poll() {
      let streams;
      try {
        const r=await fetch(base+'/api/cctv/status',{signal:AbortSignal.timeout(5000)});
        if (r.ok) streams=(await r.json()).cameras;
      } catch { /* Missing status is a failed health check. */ }
      try { sample(getConfig(),streams); }
      catch (e) { console.error('[Camera health]',e.message); }
    }
    poll();
    setInterval(poll,15000).unref();
  }
  return {start,sample,review,confirm,summary,healthy};
}
module.exports={monitor,inspect};
