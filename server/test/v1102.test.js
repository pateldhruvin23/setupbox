/* Telnexa v11.3.0 — UI-perfect audit fixes. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..', '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

test('version 11.3.0 + SW v26 + ui layer loaded last', () => {
  for (const rel of ['package.json', 'client/package.json', 'server/package.json']) {
    assert.equal(JSON.parse(read(rel)).version, '11.4.6', rel);
  }
  assert.match(read('client/public/sw.js'), /telnexa-shell-v36/);
  const main = read('client/src/main.jsx');
  assert.ok(main.indexOf('ui-v1102.css') > main.indexOf('ui-v11.css') && main.indexOf('v111.css') > main.indexOf('ui-v1102.css'));
});

test('audit CSS: TV controls, nav contrast/taps, dots, hero, gates, advertise', () => {
  const css = read('client/src/ui-v1102.css');
  for (const needle of ['.tv-controls .tv-ctl-label{display:none}',
    '.nav a.btn-primary', 'color:var(--accent-ink)!important',
    '.nav nav>a{min-height:44px', '.theme-ctl .accent-dot{width:22px',
    'grid-template-columns:auto minmax(0,1fr) auto',
    '.hero--cinema .poster-collage', '.login-gate', '.gate-points',
    '.adv-hero-panel', '.adv-stats div', '.auth-points', '.v11-footer-links a{min-height:44px',
    '.store-search-field', '.eyebrow{']) {
    assert.ok(css.includes(needle), needle);
  }
});

test('store: single state with real Retry, no error+empty, no dead search button', () => {
  const app = read('client/src/App.jsx');
  assert.ok(app.includes('onAction={() => load(q.trim())} actionLabel="Retry"'));
  assert.ok(app.includes('!loading && !error && channels.length === 0'));
  assert.ok(!app.includes('> Search</button>'));
});

test('standard login gates + advertise panel, no emoji stat mix', () => {
  for (const rel of ['client/src/App.jsx', 'client/src/Guide.jsx', 'client/src/MobileTv.jsx']) {
    assert.ok(read(rel).includes('login-gate'), rel);
  }
  const adv = read('client/src/V109.jsx');
  assert.ok(adv.includes('adv-hero-panel'));
  assert.ok(!adv.includes('TV + 📱') && !adv.includes('📣 Advertise'));
  assert.ok(read('client/src/App.jsx').includes('tv-ctl-label'));
});
