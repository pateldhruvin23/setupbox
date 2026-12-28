'use strict';
/** v10.7 desktop web UI fix regression checks (static, no browser). */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..', '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

test('desktop CSS is scoped to >=1024px so mobile is untouched', () => {
  const css = read('client/src/ui-v107.css');
  assert.match(css, /@media \(min-width:1024px\)/);
  assert.doesNotMatch(css, /@media \(max-width:(320|375|390|414|480|560|640|720|760|768|820|860|900)px\)/);
  assert.match(read('client/src/main.jsx'), /ui-v107\.css/);
});

test('desktop wide layout, compact hero, EPG guide, remote side panel', () => {
  const css = read('client/src/ui-v107.css');
  assert.match(css, /--sb-wide:1560px/);
  assert.match(css, /\.hero--cinema\{[^}]*height:clamp\(340px,44vh,420px\)/);
  assert.match(css, /\.channel-card-v106\{flex:0 0 calc\(\(100% - 4\*18px\)\/5\)\}/);
  assert.match(css, /\.guide-strip-card\{flex:0 0 calc\(\(100% - 4\*12px\)\/5\)/);
  assert.match(css, /\.page\.remote-page\{[^}]*grid-template-columns:400px/);
  assert.match(css, /\.adm-main\{max-width:1500px/);
  assert.match(css, /@media \(min-width:1920px\)/);
});

test('version 10.11.2 + SW v16, WhatsApp OTP still removed', () => {
  for (const rel of ['package.json', 'client/package.json', 'server/package.json']) {
    assert.equal(JSON.parse(read(rel)).version, '10.11.2', rel);
  }
  assert.match(read('server/src/index.js'), /VERSION = '10\.11\.2'/);
  assert.match(read('client/public/sw.js'), /telnexa-shell-v20/);
  assert.equal(fs.existsSync(path.join(root, 'client/src/WhatsAppOtp.jsx')), false);
});
