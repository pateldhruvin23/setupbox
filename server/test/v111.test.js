/* Telnexa v11.2.1 — advance UX surprise. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..', '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const { defaultGlobalSettings, normalizeGlobalSettings } = require('../src/v81');

test('version 11.2.1 + SW v26 + v111 css last', () => {
  for (const rel of ['package.json', 'client/package.json', 'server/package.json']) {
    assert.equal(JSON.parse(read(rel)).version, '11.2.1', rel);
  }
  assert.match(read('client/public/sw.js'), /telnexa-shell-v26/);
  const main = read('client/src/main.jsx');
  assert.ok(main.indexOf('v111.css') > main.indexOf('ui-v1102.css'));
  assert.match(read('server/src/index.js'), /VERSION = '11\.2\.1'/);
  assert.match(read('server/src/index.js'), /advanceUxV111: true/);
});

test('v111 settings default on and admin can turn each off', () => {
  const d = defaultGlobalSettings().v111;
  for (const k of ['commandPalette', 'myList', 'onboarding', 'offlineBanner', 'jumpBackIn', 'installPrompt']) {
    assert.equal(d[k], true, k);
  }
  const off = normalizeGlobalSettings({ v111: { commandPalette: false, onboarding: false } }).v111;
  assert.equal(off.commandPalette, false);
  assert.equal(off.onboarding, false);
  assert.equal(off.myList, true);
  const admin = read('client/src/AdminV8.jsx');
  for (const k of ['commandPalette', 'myList', 'onboarding', 'offlineBanner', 'jumpBackIn', 'installPrompt']) {
    assert.ok(admin.includes(`'v111','${k}'`), k);
  }
});

test('universal search, tour, offline, jump back in, install present + mounted', () => {
  const v = read('client/src/V111.jsx');
  for (const needle of ['CommandPalette', 'ctrlKey', "e.key === '/'", 'ArrowDown', 'WelcomeTour',
    'OfflineBanner', 'JumpBackIn', 'InstallPolish', 'telnexa_tour_v111', '+ My List']) {
    assert.ok(v.includes(needle), needle);
  }
  assert.ok(read('client/src/App.jsx').includes('<V111 user={user} />'));
  const css = read('client/src/v111.css');
  assert.ok(css.includes('prefers-reduced-motion'));
  assert.ok(css.includes(':focus-visible'));
});

test('My List prefs helpers cap and toggle', () => {
  const prefs = read('client/src/mobilePrefs.js');
  for (const needle of ['myList: []', 'toggleMyList', 'removeMyList', 'inMyList', 'slice(0, 40)']) {
    assert.ok(prefs.includes(needle), needle);
  }
});
