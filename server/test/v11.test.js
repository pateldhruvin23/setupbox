/* Telnexa v11.3.0 FINAL — UI/UX polish, domain-ready, background play. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..', '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

test('version 11.3.0 everywhere + SW v26', () => {
  for (const rel of ['package.json', 'client/package.json', 'server/package.json']) {
    assert.equal(JSON.parse(read(rel)).version, '11.4.4', rel);
  }
  assert.match(read('server/src/index.js'), /const VERSION = '11\.4\.4'/);
  assert.match(read('client/public/sw.js'), /telnexa-shell-v34/);
  assert.match(read('client/src/main.jsx'), /'11\.4\.4'/);
  assert.match(read('client/src/main.jsx'), /ui-v11\.css/);
});

test('v11 polish layer: hero/auth/footer/focus/reduced-motion', () => {
  const css = read('client/src/ui-v11.css');
  for (const needle of ['.hero--cinema .poster-collage', '.auth-wrap--split', '.v11-footer',
    ':focus-visible', 'prefers-reduced-motion', 'env(safe-area-inset-bottom',
    '.v11-bg-pill.on', '.v11-404', '--v11-tap:44px']) {
    assert.ok(css.includes(needle), needle);
  }
});

test('real 404 page, always-on footer, skip link, proper remote icon', () => {
  const app = read('client/src/App.jsx');
  assert.ok(app.includes('function NotFound()'));
  assert.ok(app.includes('<Route path="*" element={<NotFound />} />'));
  assert.ok(!app.includes('<Navigate to="/" />'));
  assert.ok(app.includes('v11-footer'));
  assert.ok(!app.includes('if (!settings.site.footerText && !settings.site.supportEmail) return null;'));
  assert.ok(app.includes('v11-skip'));
  assert.ok(!app.includes("remote: 'M8 2h8v20H8z|M12 18h.01'"), 'empty-box remote glyph gone');
});

test('store: guests browse, no pink login banner; adding still needs auth', () => {
  const idx = read('server/src/index.js');
  assert.match(idx, /app\.get\('\/api\/store', optionalAuth/);
  assert.match(idx, /app\.post\('\/api\/store\/:id\/add', auth/);
  const app = read('client/src/App.jsx');
  assert.ok(app.includes('Public channels will appear here. Login to add'));
  assert.equal((app.match(/login\|unauthor\|401/g) || []).length, 0, 'v11.3.0 single-state store, no guest banner');
});

test('SEO + domain-ready: robots, sitemap, OG, no hardcoded domain in app', () => {
  assert.ok(read('client/public/robots.txt').includes('Sitemap: https://YOUR-DOMAIN/sitemap.xml'));
  assert.ok(read('client/public/sitemap.xml').includes('https://YOUR-DOMAIN/guide'));
  const html = read('client/index.html');
  for (const needle of ['og:title', 'twitter:card', 'rel="canonical"', 'application/ld+json', 'manifest.webmanifest']) {
    assert.ok(html.includes(needle), needle);
  }
  assert.ok(!html.includes('vercel.app') && !html.includes('amazonlightsail'));
  const guide = read('CUSTOM-DOMAIN.md');
  for (const needle of ['CLIENT_ORIGIN', 'APP_URL', 'PUBLIC_API_URL', 'VITE_API_URL', 'Lightsail', 'Vercel']) {
    assert.ok(guide.includes(needle), needle);
  }
  const vercel = JSON.parse(read('client/vercel.json'));
  assert.ok(vercel.headers?.length >= 2);
});

test('background play visibility logic: premium vs free', async () => {
  const bg = await import(path.join(root, 'client/src/backgroundPlay.js'));
  const premium = { isPremium: true };
  const free = { isPremium: false };
  assert.equal(bg.backgroundPlayState({ user: premium }).label, 'Background Play ON');
  assert.equal(bg.backgroundPlayState({ user: premium }).active, true);
  assert.equal(bg.backgroundPlayState({ user: premium, pref: 'off' }).state, 'off');
  assert.equal(bg.backgroundPlayState({ user: free }).state, 'locked');
  assert.equal(bg.backgroundPlayState({ user: free }).active, false);
  assert.equal(bg.backgroundPlayState({ user: premium, adminEnabled: false }).state, 'disabled');
  assert.equal(bg.backgroundPlayState({ user: { premium: { until: new Date(Date.now() + 864e5).toISOString() } } }).active, true);
  // return toast only when it really played in background
  const now = 1_000_000;
  assert.equal(bg.backgroundReturnToast({ hiddenAt: now - 12 * 60000, now, wasPlaying: true, premium: true, enabled: true }), 'Played in background 12m');
  assert.equal(bg.backgroundReturnToast({ hiddenAt: now - 42000, now, wasPlaying: true, premium: true, enabled: true }), 'Played in background 42s');
  assert.equal(bg.backgroundReturnToast({ hiddenAt: now - 12 * 60000, now, wasPlaying: true, premium: false, enabled: false }), null);
  assert.equal(bg.backgroundReturnToast({ hiddenAt: now - 2000, now, wasPlaying: true, premium: true, enabled: true }), null);
  assert.equal(bg.backgroundReturnToast({ hiddenAt: now - 12 * 60000, now, wasPlaying: false, premium: true, enabled: true }), null);
  assert.deepEqual(bg.mediaSessionTitle({ showTitle: 'News at Ten', channelName: 'Telnexa One' }),
    { title: 'News at Ten', artist: 'Telnexa One', album: 'Telnexa' });
});

test('background play UI wired: player pill, profile test, honest iOS note', () => {
  assert.ok(read('client/src/MobileTv.jsx').includes('mtv-bg-pill'));
  const v109 = read('client/src/V109.jsx');
  assert.ok(v109.includes('BackgroundPlayPanel'));
  assert.ok(v109.includes('Test background play'));
  assert.ok(v109.includes('iOS may still pause YouTube'));
  assert.ok(read('client/src/App.jsx').includes('<BackgroundPlayPanel user={user} />'));
});

test('guest store API + health version (live server, demo mode)', async (t) => {
  const { spawn } = require('node:child_process');
  const port = 6100 + Math.floor(Math.random() * 400);
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'index.js')], {
    env: { ...process.env, PORT: String(port), DATABASE_URL: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(() => { child.kill('SIGKILL'); });
  let health = null;
  for (let i = 0; i < 100 && !health; i++) {
    try { const r = await fetch(`${base}/api/health`); if (r.ok) health = await r.json(); } catch { /* booting */ }
    if (!health) await new Promise((r) => setTimeout(r, 200));
  }
  assert.ok(health, 'server started');
  assert.equal(health.version, '11.4.4');
  const storeRes = await fetch(`${base}/api/store`);
  assert.equal(storeRes.status, 200, 'guest can browse store');
  assert.ok(Array.isArray((await storeRes.json()).channels));
  const addRes = await fetch(`${base}/api/store/nope/add`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  assert.ok([401, 403].includes(addRes.status), 'adding still needs login');
});

test('v11.3.0 hero posters fit their column, never cover copy', () => {
  const css = read('client/src/ui-v11.css');
  assert.ok(css.includes('width:min(172px,calc((100% + 84px)/4))'));
  assert.ok(css.includes('.hero-copy{max-width:600px}'));
  assert.ok(css.includes('.hero-copy .hero-sub{max-width:52ch}'));
});
