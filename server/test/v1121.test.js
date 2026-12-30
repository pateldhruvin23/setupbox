/* Telnexa v11.3.0 — pixel polish layer present + floating hides. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..', '..');
const read = (r) => fs.readFileSync(path.join(root, r), 'utf8');
test('version 11.3.0 + SW v26 + v1121 css last', () => {
  for (const r of ['package.json', 'client/package.json', 'server/package.json']) {
    assert.equal(JSON.parse(read(r)).version, '11.4.3', r);
  }
  assert.match(read('client/public/sw.js'), /telnexa-shell-v33/);
  assert.match(read('server/src/index.js'), /const VERSION = '11\.4\.3'/);
  const main = read('client/src/main.jsx');
  assert.ok(main.indexOf('v1121.css') > main.indexOf('v112.css'));
  const css = read('client/src/v1121.css');
  for (const sel of ['.tv-idle', '.epg-grid-chan', '.adm-nav', '.wtw-fab', '.v111-search-pill']) {
    assert.ok(css.includes(sel), sel);
  }
  assert.match(read('client/src/V111.jsx'), /'\/login', '\/watch'/);
  assert.match(read('client/src/AiV101.jsx'), /'\/remote'/);
});
