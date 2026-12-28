/* v10.11.2 blank-screen fix regression tests */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = (rel) => fs.readFileSync(path.join(__dirname, '..', '..', rel), 'utf8');

test('version 10.11.2 + SW v20', () => {
  for (const rel of ['package.json', 'client/package.json', 'server/package.json']) {
    assert.equal(JSON.parse(read(rel)).version, '10.11.2', rel);
  }
  assert.match(read('client/public/sw.js'), /telnexa-shell-v20/);
  assert.match(read('server/src/index.js'), /const VERSION = '10\.11\.2'/);
});

test('TV ad/ping/cursor state lives in TvScreen, not Nav (blank /tv root cause)', () => {
  const app = read('client/src/App.jsx');
  const navStart = app.indexOf('function Nav(');
  const tvStart = app.indexOf('function TvScreen(');
  assert.ok(navStart > -1 && tvStart > navStart);
  const nav = app.slice(navStart, tvStart);
  const tv = app.slice(tvStart, app.indexOf('function Tv(', tvStart));
  for (const name of ['pingFlash', 'adDone', 'adGateOpen', 'tvCursor', 'tvSearch']) {
    assert.ok(!nav.includes(`const [${name}`) && !nav.includes(`const ${name} =`), `${name} must not be declared in Nav`);
    assert.ok(tv.includes(name), `${name} used in TvScreen`);
  }
  assert.match(tv, /const \[adDone, setAdDone\] = useState\(false\)/);
  assert.match(tv, /const \[pingFlash, setPingFlash\] = useState\(null\)/);
});

test('global ErrorBoundary with reload + clear cache wraps the app', () => {
  const main = read('client/src/main.jsx');
  assert.match(main, /ErrorBoundary/);
  const eb = read('client/src/ErrorBoundary.jsx');
  assert.match(eb, /getDerivedStateFromError/);
  assert.match(eb, /Clear cache/);
  assert.match(eb, /caches\.delete/);
  assert.match(eb, /unregister/);
});

test('boot skeleton has max-timeout retry + clear cache', () => {
  const html = read('client/index.html');
  assert.match(html, /boot-clear/);
  assert.match(html, /12000/);
  assert.match(html, /taking too long/);
});

test('TV loading/error/empty states always show message + buttons', () => {
  const app = read('client/src/App.jsx');
  assert.match(app, /Connecting your TV/);
  assert.match(app, /TV could not connect/);
  assert.match(app, /tv-empty-actions/);
  assert.match(app, /Open guide/);
});

test('auth loading times out and only 401 clears the token', () => {
  const app = read('client/src/App.jsx');
  assert.match(app, /setTimeout\(\(\) => \{ if \(!settled\) setAuthReady\(true\); \}, 8000\)/);
  assert.match(app, /e\?\.status === 401/);
});

test('SW update: skipWaiting, clients.claim, reload once on controllerchange', () => {
  const sw = read('client/public/sw.js');
  assert.match(sw, /skipWaiting/);
  assert.match(sw, /clients\.claim/);
  assert.match(sw, /SKIP_WAITING/);
  const main = read('client/src/main.jsx');
  assert.match(main, /controllerchange/);
  assert.match(main, /stb_sw_reloaded/);
});

test('ad gate never blanks: loading placeholder + 8s timeout', () => {
  const v109 = read('client/src/V109.jsx');
  assert.match(v109, /v109-ad-loading/);
  assert.match(v109, /Your video will start in a moment/);
  assert.match(v109, /8000/);
  assert.ok(!v109.includes('if(!ad)return null'));
});

test('null-data guards in guide/home', () => {
  assert.match(read('client/src/Guide.jsx'), /Array\.isArray\(data\?\.channels\)/);
  assert.match(read('client/src/UiV106.jsx'), /Array\.isArray\(d\?\.channels\)/);
});
