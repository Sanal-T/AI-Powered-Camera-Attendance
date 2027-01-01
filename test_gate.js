const test = require('node:test');
const assert = require('node:assert/strict');
const { enrollmentCsv, validateCamera } = require('./gate');

test('entry and exit boxes require four ordered normalized corners', () => {
  const punchZone = [[0,0],[1,0],[1,1],[0,1]];
  const validate = extra => validateCamera({punchZone, eventType:'entry', ...extra});
  assert.equal(validateCamera({}), null);
  assert.equal(validate({}), null);
  assert.equal(validate({eventType:'exit', punchZone:[...punchZone].reverse()}), null);
  for (const invalid of [{dwellSeconds:0}, {dwellSeconds:'1'}, {eventType:'both'},
    {punchZone:punchZone.slice(1)}, {punchZone:[punchZone[0],punchZone[2],punchZone[1],punchZone[3]]},
    {punchZone:[[-1,0], ...punchZone.slice(1)]}, {requireFaceFacing:'false'}]) {
    assert.ok(validate(invalid));
  }
});

test('enrollment audit counts usable vectors and ignores manual reviews', () => {
  const employees = ['a','b','c','d'].map(id=>({id,name:id,status:id==='d'?'inactive':'active'}));
  const gallery = {a:Array(512).fill(1), b:Array(512).fill(0), c__proto_2:Array(512).fill(.02)};
  const events = [.45,.51,.97].map(confidence=>({employeeId:'a',confidence}));
  events.push({employeeId:'a',confidence:1,status:'manually_resolved'});
  const csv = enrollmentCsv(employees,gallery,events);
  assert.match(csv,/"0.510","Low recent confidence"/);
  assert.match(csv,/"b","b","0","0","","Missing usable match"/);
  assert.match(csv,/"c","c","1","0","","Insufficient samples"/);
  assert.doesNotMatch(csv,/"d"/);
});
