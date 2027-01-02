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
  data.attendance=[];
  data.pending_messages=[];
  supervisor.phone=sender.slice(-10);
  supervisor.includeInTeamReports=true;
  const prasanth=data.employees.find(e=>e.name==='Prasanth E M');
  const named='Prasanth is on leave Tomorrow';
  assert.equal(parse(named).matchedEmployeeId,prasanth.id);
  assert.equal(parse('I am on leave tomorrow').matchedEmployeeId,supervisor.id);
  assert.equal(parse('Leave tomorrow').matchedEmployeeId,supervisor.id);
  assert.equal(parse('Subaid is on leave tomorrow').isSuccess,false);
  assert.equal(parse('Akhil is on leave tomorrow').isSuccess,false);
  const mixed=parse('Prasanth and Ajith are on leave tomorrow');
  assert.equal(mixed.items[0].matchedEmployeeId,prasanth.id);
  assert.equal(mixed.items[1].isSuccess,false);
  assert.equal(parse('I am on leave tomorrow due to fever').matchedEmployeeId,supervisor.id);
  assert.equal(parse('Prasanth leave today and Arun leave tomorrow').isSuccess,false);
  post(named);
  assert.equal(data.attendance[0].date,'2027-01-01');
  assert.equal(data.attendance[0].status,'leave');
  const once=JSON.stringify(data.attendance);
  post(named);
  assert.equal(JSON.stringify(data.attendance),once);
  post('Prasanth and Arun George are on leave tomorrow');
  assert.deepEqual(data.attendance.map(a=>a.employeeId),[prasanth.id,arun.id]);
  post('Prasanth is on half-day leave');
  post('Prasanth is on half-day leave');
  assert.equal(data.attendance.length,3);
  assert.equal(data.attendance.at(-1).status,'half-day leave');
  assert.equal(data.attendance.at(-1).date,'2026-12-31');
  data.attendance.push({employeeId:supervisor.id,date:'2027-01-01',punches:[{source:'CCTV',type:'in',time:timestamp}]});
  const protectedDay=JSON.stringify(data.attendance);
  post('I am on leave tomorrow');
  post('I am on leave tomorrow');
  assert.equal(JSON.stringify(data.attendance),protectedDay);
  assert.equal(data.pending_messages.length,1);
  assert.match(data.pending_messages[0].reason,/CCTV/);
  const team=parse('Mariam villa\n30/12/26\nTravel time 6.am to 9.am\nWork time 9.am to 7.pm\nTravel time 7.pm to 9.pm\nAkash,\nDinesh,\nRathish welder,\nThomas driver,');
  assert.deepEqual(team.items.map(item=>data.employees.find(e=>e.id===item.matchedEmployeeId)?.name),
    ['Akash','Dinesh Rana','Ratheesh P R','Thomas Sojan']);
  assert(team.items.every(item=>item.travelHours===5 && item.workDate==='2026-12-30'));
  assert.equal(phones.messageId({_serialized:{$1:'group_message'}}),'group_message');
  assert.equal(phones.messageId({$1:'group_message'}),'group_message');
  assert.equal(phones.messageId('group_message'),'group_message');
  data.attendance=[];
  data.pending_messages=[];
  supervisor.siteId='';
  supervisor.includeInTeamReports=false;
  const morning = new Date('2026-12-31T09:24:00').toISOString();
  const report = text=>db.recordFromWhatsApp(parser.parse(text,sender,morning),text,morning);
  report('11.45 pm');
  assert.equal(data.attendance.length,0);
  assert.match(data.pending_messages[0].reason,/AM\/PM/);
  report('8:37am');
  report('8:37am');
  assert.equal(data.attendance[0].punches.length,1);
  assert.equal(data.attendance[0].siteName,'Site not specified');
  const auto = new Date('2026-12-31T22:30:00').toISOString();
  data.attendance[0].punches.push({type:'out',time:auto,source:'Auto'});
  Object.assign(data.attendance[0],{autoCheckedOut:true,checkOut:auto});
  const evening=new Date('2026-12-31T19:15:00').toISOString();
  db.recordFromWhatsApp(parser.parse('7:00 pm',sender,evening),'7:00 pm',evening);
  assert.deepEqual(data.attendance[0].punches.map(p=>p.type),['in','out']);
  assert.equal(new Date(data.attendance[0].checkOut).getHours(),19);
  assert.equal(hybrid.candidates('Amal Khan',[{name:'Amal Khan KJ'},{name:'Amal Khan T'}]).length,2);
  const longDay = ['2026-12-31T08:30:00','2026-12-31T20:30:00'];
  assert.equal(db.calculateShift(supervisor,...longDay,{status:'half-day leave'}).isFullDay,true);
  assert.equal(db.calculateShift(supervisor,...longDay,{status:'half-day leave',halfDayPeriod:'first'}).isHalfDay,true);
  console.log('Leave routing, conflicts and replay passed');
  console.log('Supervisor opt-in, multiple sites, conflict review, manual protection, approvals and pending resolution passed');
};
