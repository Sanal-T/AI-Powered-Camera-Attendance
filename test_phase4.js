const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');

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
