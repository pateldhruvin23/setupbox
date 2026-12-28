'use strict';
/** v10.8 Telnexa rebrand regression checks. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..', '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

test('version 10.11.2 + SW telnexa-shell-v20', () => {
  for (const rel of ['package.json', 'client/package.json', 'server/package.json']) {
    assert.equal(JSON.parse(read(rel)).version, '10.11.2', rel);
    assert.match(JSON.parse(read(rel)).description, /Telnexa/, rel);
  }
  assert.match(read('server/src/index.js'), /VERSION = '10\.11\.2'/);
  assert.match(read('client/public/sw.js'), /telnexa-shell-v20/);
});

test('manifest, title, meta, OG, boot skeleton say Telnexa with logo', () => {
  const m = JSON.parse(read('client/public/manifest.webmanifest'));
  assert.equal(m.name, 'Telnexa'); assert.equal(m.short_name, 'Telnexa');
  const html = read('client/index.html');
  assert.match(html, /<title>Telnexa/);
  assert.match(html, /og:site_name" content="Telnexa"/);
  assert.match(html, /og:image" content="\/og-image\.png"/);
  assert.match(html, /apple-mobile-web-app-title" content="Telnexa"/);
  assert.match(html, /boot-word">Telnexa</);
  assert.match(html, /\/telnexa-icon\.png/);
  assert.match(html, /favicon\.ico/);
});

test('brand assets exist at expected sizes', () => {
  const pngSize = (rel) => { const b = fs.readFileSync(path.join(root, rel));
    assert.equal(b.toString('ascii', 1, 4), 'PNG', rel);
    return [b.readUInt32BE(16), b.readUInt32BE(20)]; };
  assert.deepEqual(pngSize('client/public/telnexa-logo.png'), [2048, 1024]);
  assert.deepEqual(pngSize('client/public/telnexa-icon.png'), [1024, 1024]);
  assert.deepEqual(pngSize('client/public/icon-192.png'), [192, 192]);
  assert.deepEqual(pngSize('client/public/icon-512.png'), [512, 512]);
  assert.deepEqual(pngSize('client/public/icons/maskable-512.png'), [512, 512]);
  assert.deepEqual(pngSize('client/public/og-image.png'), [1200, 630]);
  assert.ok(fs.statSync(path.join(root, 'client/public/favicon.ico')).size > 0);
});

test('no user-facing SetupBox in client surfaces (migration literal only)', () => {
  const files = [];
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).forEach((e) => {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p); else if (/\.(jsx?|css|html|webmanifest)$/.test(e.name)) files.push(p);
  });
  walk(path.join(root, 'client/src'));
  files.push(path.join(root, 'client/index.html'), path.join(root, 'client/public/manifest.webmanifest'), path.join(root, 'client/public/sw.js'));
  for (const f of files) {
    const s = fs.readFileSync(f, 'utf8').replace(/=== 'SetupBox'/g, '');
    assert.doesNotMatch(s, /SetupBox|SETUPBOX/, path.relative(root, f));
  }
  // topbar/login/TV use the brand assets
  const app = read('client/src/App.jsx');
  assert.match(app, /telnexa-icon\.png/); assert.match(app, /telnexa-logo\.png/);
  assert.match(app, /remote-brand">TELNEXA</);
});

test('emails, push, share say Telnexa; internals kept', () => {
  for (const rel of ['server/src/email.js', 'server/src/push.js', 'server/src/share.js']) {
    assert.doesNotMatch(read(rel), /SetupBox/, rel);
    assert.match(read(rel), /Telnexa/, rel);
  }
  // deploy-breaking identifiers intentionally unchanged
  assert.match(read('.github/workflows/docker-image.yml'), /setupbox-server:latest/);
  assert.match(read('server/src/cors.js'), /setupbox-eight/);
  assert.match(read('client/src/api.js'), /stb_token/);
});

test('global settings: exact old default migrates, custom name respected', () => {
  const v81 = require('../src/v81');
  assert.equal(v81.defaultGlobalSettings().site.name, 'Telnexa');
  assert.equal(v81.normalizeGlobalSettings({ site: { name: 'SetupBox' } }).site.name, 'Telnexa');
  assert.equal(v81.normalizeGlobalSettings({ site: { name: 'My TV' } }).site.name, 'My TV');
  assert.match(v81.normalizeGlobalSettings({
    maintenanceMessage: 'SetupBox is being looked after right now. Please try again soon.',
  }).maintenanceMessage, /^Telnexa /);
  assert.equal(v81.normalizeGlobalSettings({ maintenanceMessage: 'Back at 9' }).maintenanceMessage, 'Back at 9');
});
