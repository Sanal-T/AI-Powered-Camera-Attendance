'use strict';
// Resolve face ID (folder name) to employee database record
function resolveEmployeeFromFaceId(faceId, employees) {
  if (!faceId || !employees) return null;
  faceId = String(faceId).replace(/(__cctv(?:_\d+)?|__proto_\d+)$/i, '');

  // 1. Direct ID match
  let employee = employees.find(e => e.id === faceId);
  if (employee) return employee;

  // 2. Custom mapping overrides for known anomalies
  const customFaceMappings = {
    "akash_rana": "emp_2058",       // Akash Rana
    "anandhu_sunil": "emp_2029",   // Anandhu Sunil
    "anish_kumar_mk": "emp_1796116985275", // Anish Kumar Mk
    "prasanth_em": "emp_2025",      // Prasanth E.M
    "ramees": "emp_1795696925228",  // Ramees A
    "ramees_a": "emp_1795696925228", // Ramees A
    "remees": "emp_1795696925228",  // Ramees A (legacy embedding typo)
    "ratheesh_ks": "emp_2048",      // Ratheesh K S
    "pratheesh_ks": "emp_1002",     // Pratheesh K S
    "pratheesh_k_s": "emp_1002",    // Pratheesh K S
    "rebeesh_ks": "emp_1004",       // Rebeesh K S
    "shinod_n_t": "emp_2001"        // Shinodh N T
  };

  const mappedId = customFaceMappings[faceId];
  if (mappedId) {
    employee = employees.find(e => e.id === mappedId);
    if (employee) return employee;
  }

  // 3. Robust clean name matching
  employee = employees.find(e => {
    if (!e.name) return false;
    const cleanDbName = e.name.toLowerCase().replace(/[^a-z0-9]/g, '_').replace(/_+/g, '_').trim();
    const cleanInputName = faceId.toLowerCase().replace(/[^a-z0-9]/g, '_').replace(/_+/g, '_').trim();

    // Check exact matches first
    if (cleanDbName === cleanInputName || cleanDbName.replace(/_/g, '') === cleanInputName.replace(/_/g, '')) {
      return true;
    }

    // Check if input name is a complete word segment of the DB name (e.g. "anandhu" matches "anandhu_sunil")
    const dbWords = cleanDbName.split('_');
    const inputWords = cleanInputName.split('_');

    // If input name is just one word, check if it's one of the DB words
    if (inputWords.length === 1 && dbWords.includes(inputWords[0])) {
      return true;
    }

    return false;
  });

  return employee;
}

function validateCamera(camera) {
  const p=camera.punchZone;
  if (p==null || (Array.isArray(p) && !p.length)) return null;
  if (!Array.isArray(p) || p.length!==4 || !p.every(point=>Array.isArray(point) && point.length===2 &&
      point.every(v=>Number.isFinite(v) && v>=0 && v<=1))) return 'Place four corners inside the snapshot.';
  const turns=p.map(([x,y],i)=>{
    const [u,v]=p[(i+1)%4], [a,b]=p[(i+2)%4];
    return (u-x)*(b-y)-(v-y)*(a-x);
  });
  if (!turns.every(v=>v>0.0001) && !turns.every(v=>v<-.0001))
    return 'Draw a convex box in order around the floor marking. Corners cannot cross or overlap.';
  if (!['entry','exit'].includes(camera.eventType)) return 'Choose Entry Only or Exit Only for a marked box.';
  const role = /exit/i.test(camera.name) ? 'exit' : /entry|entrance/i.test(camera.name) ? 'entry' : null;
  if (role && role !== camera.eventType) return 'Direction must match the camera name.';
  const dwell=camera.dwellSeconds ?? 1;
  if (!Number.isFinite(dwell) || dwell<.2 || dwell>5) return 'Choose a dwell time between 0.2 and 5 seconds.';
  if (camera.requireFaceFacing!==undefined && typeof camera.requireFaceFacing!=='boolean')
    return 'Invalid face direction setting.';
  return null;
}

function enrollmentCsv(employees,gallery,events) {
  const counts=new Map();
  for (const [key,vector] of Object.entries(gallery)) {
    const employee=resolveEmployeeFromFaceId(key,employees);
    if (employee && Array.isArray(vector) && vector.length===512 && vector.every(Number.isFinite) && vector.some(v=>v!==0))
      counts.set(employee.id,1+(counts.get(employee.id)||0));
  }
  const rows=employees.filter(e=>e.status==='active').map(e=>{
    const scores=events.filter(a=>a.employeeId===e.id && a.status!=='manually_resolved')
      .map(a=>Number(a.confidence)).filter(n=>n>0 && n<=1).sort((a,b)=>a-b);
    const median=scores.length ? (scores[Math.floor((scores.length-1)/2)]+scores[Math.floor(scores.length/2)])/2 : null;
    const vectors=counts.get(e.id)||0;
    const status=!vectors?'Missing usable match':scores.length<3?'Insufficient samples':
      median<.52?'Low recent confidence':'No issue detected';
    const action=!vectors?'Check mapping or enroll':scores.length<3?'Verify at box distance':
      median<.52?'Review crops and re-enroll if needed':'';
    return [e.userId||e.id,e.name,vectors,scores.length,median?.toFixed(3)||'',status,action];
  });
  const quote=v=>'"'+String(v).replace(/^[=+@-]/,"'$&").replace(/"/g,'""')+'"';
  return [['Employee ID','Worker','Usable vectors','Recent camera scores','Median score','Review','Action'],...rows]
    .map(row=>row.map(quote).join(',')).join('\r\n')+'\r\n';
}

module.exports={resolveEmployeeFromFaceId,validateCamera,enrollmentCsv};

