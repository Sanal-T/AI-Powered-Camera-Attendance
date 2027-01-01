const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');

test('filtering mixed punches preserves the original day and recalculates visible times', () => {
  const app = fs.readFileSync('public/app.js','utf8');
  const filter = app.slice(app.indexOf('function applyFiltersPunches()'),app.indexOf('function renderPunchesTable('));
  const day = {source:'CCTV',punches:[{type:'in',time:'09:00',source:'CCTV'},
    {type:'out',time:'17:00',source:'WhatsApp'}]};
  const document = {getElementById:id=>id==='punches-filter-source'?{value:'WhatsApp'}:null};
  let result;
  require('node:vm').runInNewContext(filter+';applyFiltersPunches()',{
    state:{attendance:[day]},document,renderPunchesTable:rows=>result=rows
  });
  assert.equal(result[0].punches.length,1);
  assert.equal(result[0].checkIn,undefined);
  assert.equal(result[0].checkOut,'17:00');
  assert.equal(day.punches.length,2);
});

test('all 14 navigation targets have a page and local assets', () => {
  const routes = fs.readFileSync('server.js','utf8').split('const mpaPages = [')[1].split('];')[0];
  const sidebar = fs.readFileSync('public/app.js','utf8').split('<nav class="sidebar-nav">')[1].split('</nav>')[0];
  const pages = [...sidebar.matchAll(/switchTab\('([a-z]+)'\)/g)].map(m=>m[1]);
  assert.equal(new Set(pages).size,14);
  for (const name of pages) {
    if (name !== 'dashboard') assert.ok(routes.includes("'" + name + "'"),name);
    const html = fs.readFileSync('public/'+(name==='dashboard'?'index':name)+'.html','utf8');
    assert.match(html,/data-navigation/);
    assert.match(html,/src="\/?app\.js/);
    for (const [,asset] of html.matchAll(/<(?:script|link|img)\b[^>]*?\b(?:href|src)="([^"?]+)"/g)) {
      if (/^(?:https?:|data:|\/socket\.io\/)/.test(asset)) continue;
      assert.ok(fs.existsSync('public/'+asset),name+' missing '+asset);
    }
  }
});
