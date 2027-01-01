const test = require('node:test');
const assert = require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {monitor,inspect}=require('./camera_health');
const date='2027-01-01';
const at=t=>Date.parse(date+'T'+t+':00+05:30');
const config=['entry','exit'].map(id=>({id,name:id,status:'active',eventType:id}));
const stream=t=>({running:true,last_frame_time:t/1000,last_tracking_time:t/1000});
function setup(t) {
  const dir=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'coverage-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  return path.join(dir,'test.json');
}
test('stale video and tracking are offline even on running threads',()=>{
  const now=at('07:00'), live=stream(now);
  assert.deepEqual(inspect(config,{entry:live,exit:live},now).offline,[]);
  assert.equal(inspect(config,{entry:live},now).entryDown,false);
  assert.equal(inspect(config,{entry:{...live,last_tracking_time:0}},now).entryDown,true);
  assert.equal(inspect(config,{entry:stream(now-31000)},now).entryDown,true);
  assert.equal(inspect(config,null,now).offline.length,2);
});
test('late boot and interrupted arrivals remain reviewable after recovery',t=>{
  const file=setup(t);
  let m=monitor(file);
  m.sample(config,{},at('07:30'));
  const live=stream(at('08:46'));
  m.sample(config,{entry:live,exit:live},at('08:46'));
  m=monitor(file);
  const row={date,employeeId:'emp_2090',checkIn:new Date(at('10:14')).toISOString()};
  assert.equal(m.review(row).window,'06:30–08:46');
  assert.ok(m.review({...row,checkIn:null,status:'absent'}));
  assert.equal(m.review({...row,status:'leave'}),null);
  assert.equal(m.review({...row,isManualOverride:true}),null);
  assert.equal(m.review({...row,checkIn:new Date(at('06:20')).toISOString()}),null);
  assert.equal(m.confirm(row,'outdated'),false);
  assert.ok(m.confirm(row,m.review(row).version));
  assert.equal(monitor(file).review(row),null);
  assert.ok(m.review({...row,checkIn:null}));
});
test('no arrival flags for exit-only interruptions or after the arrival window',t=>{
  const m=monitor(setup(t));
  const now=at('06:30');
  m.sample(config,{entry:stream(now)},now);
  m.sample(config,{entry:stream(now+15000)},now+15000);
  assert.equal(m.review({date}),null);
  m.sample(config,{},at('12:00'));
  assert.equal(m.review({date}).window,'06:30–09:10');
  const later=monitor(setup(t));
  later.sample(config,{entry:stream(at('09:11'))},at('09:11'));
  later.sample(config,{},at('09:12'));
  assert.equal(later.review({date,checkIn:new Date(at('06:30')).toISOString()}),null);
});
