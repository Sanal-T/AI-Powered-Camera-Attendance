const assert = require('node:assert/strict');
const messages = [
`30/12/26
Vijesh
Ajith
Mohammadgulfam
Joseph
9 to 6
St. Sebastian School tdp.`,
`30/12/26
Sunil aliyar
Subodsha
Subathe ali
Ashik ali

8am to 7pm
Jeejo karimannor`,
`30/12/26
Ginesh
Akhil
Gopal
(9-6 pm shinto Karimannoor)

Remanan
Sumesh
Dhanish
(9-6 pm Thomas sir coimbatore)

Arun george
Sunilrana
Saif Ali
(9-6 pm Sreekala ekm)3 hour travel`
];

module.exports = function testHybrid(db,parser) {
  const phones = require('./public/phone-match');
  const owner = {status:'active',phone:'+91 91234-56789',secondaryPhones:['80123 45678']};
  for (const input of ['9123456789','00919123456789','919123456789@c.us','918012345678']) {
    assert.equal(phones.unique(input,[owner]),owner);
  }
  for (const input of ['9123456789@lid','123456789','0000000000']) {
    assert.equal(phones.unique(input,[owner]),null);
  }
  assert.equal(phones.unique('9123456789',[owner,{...owner,phone:'9123456789'}]),null);
  assert.ok(phones.same('919123456789','9123456789'));
  const data = db.read();
  const timestamp = new Date('2026-12-31T16:00:00').toISOString();
  const sender = '919999999999';
  const parse = msg => parser.parse(msg,sender,timestamp);
  const post = msg => db.recordFromWhatsApp(parse(msg),msg,timestamp);
  const reports = messages.map(parse);
  assert.deepEqual(reports.map(r=>r.items.length),[4,4,9]);
  const sites = ['St. Sebastian School tdp','Jeejo karimannor','Shinto Karimannoor','Thomas sir coimbatore','Sreekala ekm'];
  const all = reports.flatMap(r=>r.items);
  for (const [i,item] of all.entries()) {
    const group = i<4 ? 0 : i<8 ? 1 : 2+Math.floor((i-8)/3);
    assert.equal(item.extractedSite,sites[group]);
    assert.equal(item.travelHours,group===4?3:0);
    assert.equal(item.workDate,'2026-12-30');
    assert.equal(new Date(item.checkInTime).getHours(),group===1?8:9);
    assert.equal(new Date(item.checkOutTime).getHours(),group===1?19:18);
  }
  assert.deepEqual(all.filter(i=>!i.isSuccess).map(i=>i.extractedName),
    ['Ajith','Subathe ali','Ashik ali','Ginesh','Akhil','Dhanish','Saif Ali']);
  const names = all.filter(i=>i.isSuccess).map(i=>data.employees.find(e=>e.id===i.matchedEmployeeId).name);
  assert.deepEqual(names,['Vijesh A V','Mohammed Gulfam','Sabu (Joseph Antony)','Sunil Aliyar','Subodh Sha','Gopal (Soma)','Remanan N N','Sumesh B','Arun George','Sunil Rana']);
  console.log('Verified 17 names, 5 sites, shifts and travel');
  const snapshot = () => JSON.stringify([data.attendance,data.pending_messages,db.getMonthlySalarySheet('2026-12'),db.getWeldersWeeklyReportData('2027-01-02')]);
  messages.forEach(post);
  const first = snapshot();
  messages.forEach(post);
  assert.ok(first===snapshot(),'Replaying the reports changed attendance, pending or payroll');
  const jobs = data.attendance.filter(a=>a.workAssignments?.length);
  assert.equal(jobs.length,10);
  assert.equal(data.pending_messages.filter(m=>m.type==='site_shift').length,7);
  assert.equal(jobs.reduce((n,r)=>n+r.travelHours,0),6);
  console.log('Existing records replayed twice, attendance and payroll unchanged on replay');
  const arun = data.employees.find(e=>e.name==='Arun George');
  Object.assign(arun,{dailyRate:800,hourlyRate:100,shiftStart:'09:00',shiftEnd:'18:00',customShifts:null,otEligible:true});
  Object.assign(data,{attendance:[],pending_messages:[],payroll:[]});
  const time = t => new Date('2026-12-30T'+t).toISOString();
  const gate = (type,t) => ({type,time:time(t),source:'CCTV',siteName:'INTEREXT OFFICE'});
  const office = {employeeId:arun.id,date:'2026-12-30',source:'CCTV',siteName:'INTEREXT OFFICE',
    punches:[gate('in','08:30'),gate('out','09:30'),gate('in','19:30'),gate('out','19:45')]};
  db.saveAttendance(structuredClone(office));
  post(messages[2]);
  const row = () => data.attendance.find(a=>a.employeeId===arun.id);
  assert.equal(row().duration,540);
  assert.equal(row().calculatedWage,1050);
  assert.equal(row().travelHours,3);
  assert.equal(row().earlyMinutes,30);
  assert.equal(row().punches.filter(p=>p.source==='CCTV').length,4);
  const monthly = () => db.getMonthlySalarySheet('2026-12').find(r=>r.employeeId===arun.id);
  assert.equal(monthly().travelTimePayout,150);
  assert.equal(monthly().earnedSalary,1050);
  const weekly = db.getWeldersWeeklyReportData('2027-01-02').find(r=>r.welderName===arun.name);
  assert.equal(weekly.totalWeeklyEarnings,1050);
  data.attendance=[];
  post(messages[2]);
  db.saveAttendance({...structuredClone(office),id:row().id,punches:[...row().punches,...office.punches]});
  assert.equal(row().duration,540);
  assert.equal(row().calculatedWage,1050);
  assert.equal(monthly().earnedSalary,1050);
  assert.equal(data.attendance.filter(r=>r.employeeId===arun.id).length,1);
  console.log('Both delivery orders, 9 hours + 3 travel hours at half rate, daily/weekly/monthly pay verified');
  const hybrid = require('./hybrid');
  const approve = action => db.approveWorkday({...row(),action,reportKey:row().workAssignments[0].reportKey});
  approve('site');
  assert(row().workAssignments[0].approvedAt);
  assert.equal(row().calculatedWage,1050);
  approve('early');
  assert.equal(row().duration,570);
  assert.equal(row().calculatedWage,1100);
  assert.equal(row().otHours,0.5);
  assert.throws(()=>approve('early'));
  post(messages[2]);
  assert.equal(monthly().earnedSalary,1100);
  const saif = data.pending_messages.find(m=>m.extractedName==='Saif Ali');
  const worker = {id:'test_saif',name:'Saif Ali',status:'active',shiftStart:'09:00',shiftEnd:'18:00',hourlyRate:100};
  data.employees.push(worker);
  const result = hybrid.postAssignment(db,{...saif.assignment,matchedEmployeeId:worker.id},saif.messageText,timestamp,true);
  db.deletePendingMessage(saif.id);
  post(messages[2]);
  assert.equal(result.travelHours,3);
  assert.equal(result.duration,540);
  assert.equal(data.attendance.filter(a=>a.employeeId===worker.id).length,1);
  assert(!data.pending_messages.some(m=>m.extractedName==='Saif Ali'));
  data.employees.pop();
  const supervisor = data.employees.find(e=>e.name==='Niji Manoj');
  const original = {...supervisor};
  supervisor.phone=sender.slice(-10);
  assert.equal(parse('7:25 pm').matchedEmployeeId,supervisor.id);
  assert.notEqual(parse('Saif Ali, Sreekala ekm, 9-6 pm').matchedEmployeeId,supervisor.id);
  assert.equal(phones.unique(sender,[supervisor],sender+'@lid'),null);
  assert.equal(phones.unique(sender+'@lid',[{...supervisor,whatsappLid:sender}]).id,supervisor.id);
  supervisor.includeInTeamReports=false;
  post(messages[0]);
  assert(!data.attendance.some(a=>a.employeeId===supervisor.id));
  supervisor.includeInTeamReports=true;
  post(messages[0]);
  post(messages[0]);
  assert.equal(data.attendance.filter(a=>a.employeeId===supervisor.id).length,1);
  Object.assign(supervisor,original);
  delete supervisor.includeInTeamReports;
  data.attendance=[];
  data.pending_messages=[];
  const block = '30/12/26\nArun George\n';
  post(block+'9am to 12pm Site A');
  post(block+'1pm to 6pm Site B 2 hours travel');
  post(block+'1pm to 6pm Site B 2 hours travel');
  assert.equal(row().duration,480);
  assert.equal(row().workAssignments.length,2);
  assert.equal(row().travelHours,2);
  assert.equal(row().calculatedWage,900);
  assert.equal(monthly().earnedSalary,900);
  post(block+'11am to 4pm Conflicting job');
  assert.equal(data.pending_messages.length,1);
  assert.equal(row().duration,480);
  row().isManualOverride=true;
  post(messages[2]);
  assert.equal(row().calculatedWage,900);
  assert.equal(row().duration,480);
  assert.equal(hybrid.payrollDays([row(),structuredClone(row())]).length,1);
  assert.equal(parse('30/12/26\nAjith\n9-6 pm Office').items[0].isSuccess,false);
  assert.equal(parse('31/02/26\nArun George\n9-6 pm Site').isSuccess,false);
  console.log('Supervisor opt-in, multiple sites, conflict review, manual protection, approvals and pending resolution passed');
};
