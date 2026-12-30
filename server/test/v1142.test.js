/* Telnexa v11.4.4 — ADFREE3: 3 days ad-free WITHOUT Premium. */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const v9 = require('../src/v9');
const v109 = require('../src/v109');
const root = path.join(__dirname, '..', '..');
const read = (r) => fs.readFileSync(path.join(root, r), 'utf8');

test('version 11.4.4 + SW v32 + v1142 css last', () => {
  for (const r of ['package.json', 'client/package.json', 'server/package.json'])
    assert.equal(JSON.parse(read(r)).version, '11.4.4', r);
  assert.match(read('client/public/sw.js'), /telnexa-shell-v34/);
  const main = read('client/src/main.jsx');
  assert.ok(main.indexOf('v1142.css') > main.indexOf('v1141.css'));
  assert.match(read('README.md'), /ADFREE3/);
});

test('ad-free logic: separate from premium, extends, expires', () => {
  const now = new Date('2026-12-30T12:00:00Z');
  const u = { adFreeUntil: '2027-01-02T12:00:00Z', staffMeta: { adFree: { code: 'ADFREE3' } } };
  assert.equal(v9.isAdFree(u, now), true);
  assert.equal(v9.adFreeStatus(u, now).daysLeft, 3);
  assert.equal(v9.isPremium(u, now), false, 'ad-free is NOT premium');
  assert.equal(v9.adFreeUntil(u, 3, now), '2027-01-05T12:00:00.000Z', 'extends from expiry');
  assert.equal(v9.isAdFree({ adFreeUntil: '2026-12-29T00:00:00Z' }, now), false);
  const promo = v9.normalizePromo({ code: 'adfree3', kind: 'ad_free_days', value: 3, maxUses: 0 });
  assert.deepEqual([promo.code, promo.kind, promo.value], ['ADFREE3', 'ad_free_days', 3]);
  assert.match(v9.promoBenefitLabel(promo), /3 ad-free days \(no Premium\)/);
  assert.match(read('server/src/store.js'), /ad_free_until TIMESTAMPTZ/);
});

test('ad eligibility: adFree blocks even premium-audience ads', () => {
  const ad = { status: 'active', startsAt: '2026-01-01', endsAt: '2027-01-01', audience: 'all', placement: 'both' };
  assert.equal(v109.adEligible(ad, { premium: false, adFree: true }), false);
  assert.equal(v109.adEligible(ad, { premium: false, adFree: false }), true);
  for (const f of ['client/src/MobileTv.jsx', 'client/src/App.jsx'])
    assert.match(read(f), /adsOff/, f);
  assert.match(read('client/src/Premium.jsx'), /Ads OFF/);
  assert.match(read('client/src/AdminV9.jsx'), /ad_free_days/);
});

test('server: ADFREE3 seeded, redeem gives ad-free not premium, ads serve null', async () => {
  const port = 7900 + Math.floor(Math.random() * 300);
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'index.js')], {
    env: { ...process.env, PORT: String(port), DATABASE_URL: '', NODE_ENV: 'production',
      CLIENT_ORIGIN: 'https://setupbox-eight.vercel.app', ADMIN_EMAILS: 'boss@example.com' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = ''; child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
  const base = `http://127.0.0.1:${port}`;
  const j = async (method, p, body, token) => {
    const res = await fetch(`${base}${p}`, { method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, data: await res.json().catch(() => ({})) };
  };
  try {
    let health = null;
    for (let i = 0; i < 60 && !health; i += 1) {
      try { const r = await fetch(`${base}/api/health`); if (r.ok) health = await r.json(); } catch {}
      if (!health) await new Promise((r) => setTimeout(r, 250));
    }
    assert.ok(health, log.slice(-600));
    assert.equal(health.version, '11.4.4');
    assert.equal(health.features.adFreePromo, true);
    let r = await j('POST', '/api/auth/register', { email: 'fan@example.com', password: 'channel99', name: 'Fan', agreeTerms: true });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    const token = r.data.token;
    r = await j('POST', '/api/premium/redeem', { code: 'ADFREE3' }, token);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.match(r.data.message, /3 days ad-free/);
    assert.equal(r.data.adFree.active, true);
    assert.equal(r.data.premium.active, false, 'no Premium granted');
    r = await j('GET', '/api/premium/me', undefined, token);
    assert.equal(r.data.adFree.active, true);
    assert.equal(r.data.premium.active, false);
    r = await j('GET', '/api/ads/serve?placement=preroll', undefined, token);
    assert.equal(r.data.ad, null); assert.equal(r.data.adFree, true);
    r = await j('POST', '/api/premium/redeem', { code: 'ADFREE3' }, token);
    assert.equal(r.status, 400, 'once per user');
    // Admin creates another ad-free code with max uses.
    r = await j('POST', '/api/auth/register', { email: 'boss@example.com', password: 'channel99', name: 'Boss', agreeTerms: true });
    const boss = r.data.token;
    r = await j('POST', '/api/admin/v9/promos', { code: 'QUIET7', kind: 'ad_free_days', value: 7, maxUses: 5 }, boss);
    assert.equal(r.status, 201, JSON.stringify(r.data));
    assert.equal(r.data.promo.kind, 'ad_free_days');
    r = await j('GET', '/api/admin/v9/promos', undefined, boss);
    assert.ok(r.data.promos.some((p) => p.code === 'ADFREE3' && p.kind === 'ad_free_days' && p.value === 3));
  } finally { child.kill('SIGTERM'); }
});
