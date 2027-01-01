const assert = require('node:assert/strict');
require('dotenv').config();
(async()=>{
const client = new (require('pg').Client)({connectionString:process.env.ATTENDANCE_DATABASE_URL});
await client.connect();
const schema = 'verify_'+Date.now();
await client.query('CREATE SCHEMA '+schema);
try {
process.env.PGOPTIONS='-c search_path='+schema;
const fs = require('node:fs');
const path = require('node:path');
const root = fs.mkdtempSync(path.join(__dirname,'backups','rehearsal-'));
fs.mkdirSync(path.join(root,'data'));
fs.mkdirSync(path.join(root,'backups','pre_overhaul_2026-12-31'),{recursive:true});
fs.mkdirSync(path.join(root,'public'));
for(const file of ['public/phone-match.js','database.js','postgres_store.js','hybrid.js','parser.js','data.json','backups/pre_overhaul_2026-12-31/data.json','backups/salary-review-20261231.json']){
  if(fs.existsSync(file)) fs.copyFileSync(file,path.join(root,file));
}
// Refuse to run test writes outside the fresh schema. The live writer owns the public schema lock.
const storeFile = path.join(root,'postgres_store.js');
const isolated = fs.readFileSync(storeFile,'utf8').replace('SELECT pg_try_advisory_lock(731243) AS ok',
  "SELECT current_schema() = $q$" + schema + "$q$ AND pg_try_advisory_lock(hashtext(current_schema())) AS ok");
assert(isolated.includes(schema));
fs.writeFileSync(storeFile,isolated);
const db = require(path.join(root,'database.js'));
const d = db.read();
assert.equal(d.quarantinedAttendance.length,20);
assert.deepEqual(d.payroll,require(path.join(root,'data.json')).payroll);
assert(db.getWeldersWeekEndDates().includes('2026-12-26'));
const rows = db.getWeldersWeeklyReportData('2026-12-26');
console.log('weekly',rows.length,rows.reduce((n,r)=>n+r.totalHours,0));
assert(rows.every(w=>Number.isFinite(w.netPayable)));
const original = structuredClone(d);
try {
  db.skipExcelSync = true;
  require('./test_hybrid')(db,require(path.join(root,'parser.js')));
} finally {
  Object.assign(d, original);
}
d.settings.test = true;
const delivery = 'b'.repeat(32);
// Reproduce a retention rollover with IDs that move between array slots.
const cameras = d.cameraEvents;
d.cameraEvents = ['1','2','3','4'].map(ch=>({id:'cctv_log_'+ch.repeat(32)}));
db.writeAtomic(d);
d.cameraEvents = d.cameraEvents.slice(1);
db.writeAtomic(d);
assert.deepEqual(db.pg.request('reload').cameraEvents,d.cameraEvents);
assert.throws(()=>db.pg.request('save',{...d,cameraEvents:[...d.cameraEvents,d.cameraEvents[0]]}),/camera_delivery/);
assert.deepEqual(db.pg.request('reload').cameraEvents,d.cameraEvents);
d.cameraEvents = cameras;
console.log('Camera rollover and duplicate rollback passed');
db.writeAtomic(d,false,delivery);
assert(db.pg.request('received',delivery));
assert(db.pg.request('reload').settings.test);
console.log('verified',d.attendance.length,d.payroll.length);
const week = db.getWeldersWeeklyReportData('2026-12-19');
console.log('Dec 19 hours',week.reduce((n,w)=>n+w.totalHours,0));
const worker = db.pg.worker;
await worker.terminate();
const Store = require(storeFile);
const restored = new Store();
const reloaded = restored.request('open');
assert.deepEqual(reloaded.payroll,d.payroll);
assert.equal(reloaded.settings.test,true);
assert(restored.request('received',delivery));
console.log('Reconnect and delivery replay check passed');
await restored.worker.terminate();
} finally {
await client.query('DROP SCHEMA '+schema+' CASCADE');
await client.end();
}
process.exit(0);
})().catch(e=>{console.error(e.stack);process.exit(1)});
