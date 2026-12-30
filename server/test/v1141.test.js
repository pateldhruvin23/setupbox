/* Telnexa v11.4.1 — R2 free-tier guard: tracking, threshold alerts
 * once/month, monthly ops reset, storage sum, 95% DB fallback,
 * projection maths, optional Cloudflare API parse, integration. */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const r2 = require('../src/r2Usage');
const mediaStorage = require('../src/mediaStorage');
const { memoryStore } = require('../src/store');

const root = path.join(__dirname, '..', '..');
const read = (r) => fs.readFileSync(path.join(root, r), 'utf8');
const bigPng = `data:image/png;base64,${Buffer.alloc(4096, 7).toString('base64')}`;
const GB = 1024 ** 3;

function setR2Env() {
  process.env.MEDIA_S3_BUCKET = 'telnexa-images';
  process.env.MEDIA_S3_REGION = 'auto';
  process.env.MEDIA_S3_ACCESS_KEY_ID = 'test-access';
  process.env.MEDIA_S3_SECRET_ACCESS_KEY = 'test-secret';
  process.env.MEDIA_S3_ENDPOINT = 'https://acct123.r2.cloudflarestorage.com';
  process.env.MEDIA_S3_PUBLIC_BASE_URL = 'https://pub-test.r2.dev';
}
function clearR2Env() {
  for (const k of Object.keys(process.env)) if (k.startsWith('MEDIA_S3_')) delete process.env[k];
  mediaStorage._setFetchForTest(null);
  mediaStorage.setGuardCheck(null);
  mediaStorage.setUsageHook(null);
}

test('version 11.4.1 + SW v31 + v1141 css last + docs/env', () => {
  for (const r of ['package.json', 'client/package.json', 'server/package.json']) {
    assert.equal(JSON.parse(read(r)).version, '11.4.6', r);
  }
  assert.match(read('client/public/sw.js'), /telnexa-shell-v36/);
  assert.match(read('server/src/index.js'), /const VERSION = '11\.4\.6'/);
  const main = read('client/src/main.jsx');
  assert.ok(main.indexOf('v1141.css') > main.indexOf('v114.css'));
  assert.match(main, /startR2ViewCounter/);
  const env = read('.env.example');
  assert.match(env, /CF_API_TOKEN=/);
  assert.match(env, /CF_ACCOUNT_ID=/);
  const guide = read('R2-SETUP.md');
  for (const needle of ['Free-tier guard', '70%', 'CF_API_TOKEN', 'Hard guard', 'Class B']) {
    assert.ok(guide.includes(needle), needle);
  }
  assert.match(read('README.md'), /v11\.4\.6/);
});

test('storage sum: keyed objects, re-upload same key never double-counts', async () => {
  const store = memoryStore();
  const tracker = r2.createR2UsageTracker({ store, notify: async () => {} });
  await tracker.load();
  tracker.recordUpload({ key: 'setupbox/channels/a.png', bytes: 1000, ok: true });
  tracker.recordUpload({ key: 'setupbox/channels/a.png', bytes: 1000, ok: true });
  tracker.recordUpload({ key: 'setupbox/channels/b.png', bytes: 500, ok: true });
  tracker.recordUpload({ key: 'setupbox/channels/c.png', bytes: 999, ok: false });
  const s = await tracker.summary({ configured: true });
  assert.equal(s.storage.used, 1500);
  assert.equal(s.storage.objectCount, 2);
  assert.equal(s.classA.used, 4, 'every PUT attempt is a Class A op');
  assert.equal(s.source, 'telnexa-tracked-estimate');
  await tracker.flush(true);
  const row = await store.v8Get('r2_usage', 'main');
  assert.ok(row.state.objects['setupbox/channels/a.png'] === 1000, 'persisted size+key');
});

test('threshold alerts fire once per threshold per month, jump sends one', async () => {
  const store = memoryStore();
  const sent = [];
  const now = new Date('2026-12-15T12:00:00Z');
  const tracker = r2.createR2UsageTracker({
    store, notify: async (a) => sent.push(a), nowFn: () => now,
  });
  await tracker.load();
  // 71% storage crosses 70 only.
  tracker._setStateForTest({ objects: { k: Math.round(10 * GB * 0.71) } });
  let alerts = await tracker.evaluateAlerts(now);
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].threshold, 70);
  alerts = await tracker.evaluateAlerts(now);
  assert.equal(alerts.length, 0, 'no repeat in same month');
  // Jump to 96%: only the highest new threshold alerts (95), 85 marked.
  const st = tracker._state();
  st.objects.k = Math.round(10 * GB * 0.96);
  alerts = await tracker.evaluateAlerts(now);
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].threshold, 95);
  assert.match(sent[sent.length - 1].body, /fall back to database/);
  assert.equal(sent.length, 2);
  // Next month: storage still over -> monthly reminder fires again.
  const jan = new Date('2027-01-02T12:00:00Z');
  alerts = await tracker.evaluateAlerts(jan);
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].threshold, 95);
});

test('monthly ops reset (UTC), storage cumulative', () => {
  const state = r2.emptyState();
  state.objects = { a: 1234 };
  const dec = r2.monthOf(state, new Date('2026-12-31T23:59:00Z'));
  dec.classA = 900000; dec.classBServer = 5; dec.classBBrowser = 7;
  const janSummary = r2.usageSummary(state, new Date('2027-01-01T00:01:00Z'));
  assert.equal(janSummary.month, '2027-01');
  assert.equal(janSummary.classA.used, 0, 'Class A reset');
  assert.equal(janSummary.classB.used, 0, 'Class B reset');
  assert.equal(janSummary.storage.used, 1234, 'storage cumulative');
  const decSummary = r2.usageSummary(state, new Date('2026-12-31T23:59:00Z'));
  assert.equal(decSummary.classB.used, 12);
  assert.equal(decSummary.classB.server, 5);
  assert.equal(decSummary.classB.browserEstimate, 7);
});

test('projection maths: ops rate + storage growth rate', () => {
  const state = r2.emptyState();
  // 10 Dec (10 days elapsed incl. partial): 500k Class A = 50k/day ->
  // 1M reached ~10 days later (20 Dec), month-end ~1.55M.
  const now = new Date('2026-12-11T00:00:00Z'); // exactly 10 days elapsed
  const m = r2.monthOf(state, now);
  m.classA = 500000;
  state.objects = { k: 5 * GB };
  state.history = [{ date: '2026-12-01', storageBytes: 4 * GB, classA: 0, classB: 0 }];
  const s = r2.usageSummary(state, now);
  assert.equal(s.classA.pct, 50);
  assert.equal(s.classA.projectedDate, '2026-12-21');
  assert.ok(s.classA.projectedMonthEnd > 1500000 && s.classA.projectedMonthEnd < 1600000,
    `month-end ${s.classA.projectedMonthEnd}`);
  // Storage: +1GB in 10 days = 0.1GB/day, 5GB left -> 50 days -> 30 Jan.
  assert.equal(s.storage.projectedDate, '2027-01-30');
  // No usage -> no projection.
  const empty = r2.usageSummary(r2.emptyState(), now);
  assert.equal(empty.storage.projectedDate, null);
  assert.equal(empty.classB.pct, 0);
});

test('95% hard guard: maybeStore falls back to DB, strict throws, toggle off allows', async () => {
  setR2Env();
  const store = memoryStore();
  const tracker = r2.createR2UsageTracker({ store, notify: async () => {} });
  await tracker.load();
  tracker._setStateForTest({ objects: { k: Math.round(10 * GB * 0.96) } });
  mediaStorage.setGuardCheck(() => tracker.guardReason());
  mediaStorage.setUsageHook((u) => tracker.recordUpload(u));
  let puts = 0;
  mediaStorage._setFetchForTest(async () => { puts += 1; return { ok: true, status: 200, text: async () => '' }; });
  try {
    assert.match(tracker.guardReason(), /96%/);
    // Site path: image stays a data URL (DB storage), no R2 PUT, no error.
    assert.equal(await mediaStorage.maybeStoreDataUrl(bigPng, 'channels'), bigPng);
    assert.equal(puts, 0);
    const deep = await mediaStorage.offloadDeep({ logoUrl: bigPng }, 'channels');
    assert.equal(deep.logoUrl, bigPng);
    // Strict admin path: clear 409.
    await assert.rejects(() => mediaStorage.uploadImageDataUrl(bigPng, 'x'),
      (e) => e.status === 409 && e.code === 'r2_guard_fallback');
    const s = await tracker.summary();
    assert.equal(s.guardActive, true);
    assert.equal(s.fallbackActive, true);
    // Admin turns guard off -> uploads flow again and get tracked.
    await tracker.updateSettings({ hardGuard: false });
    assert.equal(tracker.guardReason(), null);
    const url = await mediaStorage.maybeStoreDataUrl(bigPng, 'channels');
    assert.match(url, /^https:\/\/pub-test\.r2\.dev\//);
    assert.equal(puts, 1);
    const s2 = await tracker.summary();
    assert.equal(s2.classA.used, 1);
    assert.ok(s2.storage.used > Math.round(10 * GB * 0.96));
    // Settings validation: thresholds sorted/deduped/clamped.
    const settings = await tracker.updateSettings({ thresholds: [95, 70, 70, 200, 85], guardAtPct: 130 });
    assert.deepEqual(settings.thresholds, [70, 85, 95]);
    assert.equal(settings.guardAtPct, 100);
  } finally { clearR2Env(); }
});

test('browser Class B beacon: memory-batched, capped, flushed into month', async () => {
  const store = memoryStore();
  const tracker = r2.createR2UsageTracker({ store, notify: async () => {} });
  await tracker.load();
  assert.equal(tracker.noteBrowserViews(37), 37);
  assert.equal(tracker.noteBrowserViews(99999), 500, 'per-beacon cap');
  assert.equal(tracker.noteBrowserViews('junk'), 0);
  const s = await tracker.summary();
  assert.equal(s.classB.browserEstimate, 537);
  tracker.recordServerClassB(3);
  const s2 = await tracker.summary();
  assert.equal(s2.classB.used, 540);
});

test('Cloudflare API parse: Class A/B action split + storage max', async () => {
  const parsed = r2.parseCfResponse({ data: { viewer: { accounts: [{
    r2OperationsAdaptiveGroups: [
      { sum: { requests: 100 }, dimensions: { actionType: 'PutObject' } },
      { sum: { requests: 5 }, dimensions: { actionType: 'ListObjects' } },
      { sum: { requests: 900 }, dimensions: { actionType: 'GetObject' } },
      { sum: { requests: 10 }, dimensions: { actionType: 'HeadObject' } },
      { sum: { requests: 50 }, dimensions: { actionType: 'DeleteObject' } },
    ],
    r2StorageAdaptiveGroups: [
      { max: { payloadSize: 111, objectCount: 3 }, dimensions: { bucketName: 'telnexa-images' } },
      { max: { payloadSize: 222, objectCount: 4 }, dimensions: { bucketName: 'telnexa-images' } },
    ],
  }] } } });
  assert.deepEqual(parsed, { classA: 105, classB: 910, storageBytes: 222, objectCount: 4 });
  assert.throws(() => r2.parseCfResponse({ errors: [{ message: 'bad token' }] }), /bad token/);
  // Daily check with fake CF fetch stores real totals; failure keeps estimate.
  const store = memoryStore();
  const tracker = r2.createR2UsageTracker({
    store, notify: async () => {}, bucketName: () => 'telnexa-images',
    env: { CF_API_TOKEN: 'tok', CF_ACCOUNT_ID: 'acct' },
  });
  await tracker.load();
  const okFetch = async (url, opts) => {
    assert.match(url, /api\.cloudflare\.com\/client\/v4\/graphql/);
    assert.equal(opts.headers.Authorization, 'Bearer tok');
    const body = JSON.parse(opts.body);
    assert.equal(body.variables.bucket, 'telnexa-images');
    return { ok: true, status: 200, json: async () => ({ data: { viewer: { accounts: [{
      r2OperationsAdaptiveGroups: [{ sum: { requests: 7 }, dimensions: { actionType: 'PutObject' } }],
      r2StorageAdaptiveGroups: [{ max: { payloadSize: 999, objectCount: 2 } }],
    }] } } }) };
  };
  const r1 = await tracker.dailyCheck({ force: true, fetchImpl: okFetch });
  assert.equal(r1.ran, true);
  let s = await tracker.summary();
  assert.equal(s.cloudflare.storageBytes, 999);
  assert.equal(s.source, 'cloudflare-api+telnexa-estimate');
  const r2nd = await tracker.dailyCheck({ force: false, fetchImpl: okFetch });
  assert.equal(r2nd.ran, false, 'daily check runs once per UTC day');
  await tracker.dailyCheck({ force: true, fetchImpl: async () => { throw new Error('network down'); } });
  s = await tracker.summary();
  assert.match(s.cloudflare.error, /network down/);
  assert.equal(s.cloudflare.storageBytes, 999, 'last good CF figures kept');
});

/* ---- integration: real server, demo mode + demo seed ---- */
test('server: usage endpoint, settings, check, beacon, alert row', async () => {
  const port = 7500 + Math.floor(Math.random() * 400);
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'index.js')], {
    env: {
      ...process.env, PORT: String(port), DATABASE_URL: '', NODE_ENV: 'production',
      CLIENT_ORIGIN: 'https://setupbox-eight.vercel.app', ADMIN_EMAILS: 'boss@example.com',
      R2_USAGE_DEMO_SEED: '1',
      MEDIA_S3_BUCKET: '', MEDIA_S3_ACCESS_KEY_ID: '', MEDIA_S3_SECRET_ACCESS_KEY: '',
      CF_API_TOKEN: '', CF_ACCOUNT_ID: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout.on('data', (d) => { log += d; });
  child.stderr.on('data', (d) => { log += d; });
  const base = `http://127.0.0.1:${port}`;
  const j = async (method, p, body, token) => {
    const res = await fetch(`${base}${p}`, {
      method,
      headers: { 'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, data: await res.json().catch(() => ({})) };
  };
  try {
    let health = null;
    for (let i = 0; i < 60 && !health; i += 1) {
      try {
        const res = await fetch(`${base}/api/health`);
        if (res.ok) health = await res.json();
      } catch { /* not up */ }
      if (!health) await new Promise((r) => setTimeout(r, 250));
    }
    assert.ok(health, `server did not come up: ${log.slice(-600)}`);
    assert.equal(health.version, '11.4.6');
    assert.equal(health.features.r2FreeTierGuard, true);

    let r = await j('POST', '/api/auth/register',
      { email: 'boss@example.com', password: 'channel99', name: 'Boss', agreeTerms: true });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    const token = r.data.token;

    // Demo-seeded usage: 74% storage, 82% Class A, 68% Class B.
    r = await j('GET', '/api/admin/media/r2-usage', undefined, token);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.usage.storage.pct, 74);
    assert.equal(r.data.usage.classA.pct, 82);
    assert.equal(r.data.usage.classB.pct, 68);
    assert.equal(r.data.usage.classB.browserEstimate, 5600000);
    assert.equal(r.data.usage.sourceLabel, 'Telnexa-tracked estimate');
    assert.equal(r.data.usage.guardActive, false);
    assert.ok(r.data.usage.storage.projectedDate, 'projection present');

    // Unauthenticated + non-admin cannot read usage.
    r = await j('GET', '/api/admin/media/r2-usage');
    assert.equal(r.status, 401);

    // Browser beacon counts (capped), no auth needed.
    r = await j('POST', '/api/media/r2-views', { count: 25 });
    assert.equal(r.data.counted, 25);
    r = await j('GET', '/api/admin/media/r2-usage', undefined, token);
    assert.equal(r.data.usage.classB.browserEstimate, 5600025);

    // Manual check crosses 70 (storage+classA) -> alerts + alert rows,
    // second check sends nothing new (dedupe).
    r = await j('POST', '/api/admin/media/r2-usage/check', {}, token);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.ok(r.data.alertsCreated >= 2, `alerts ${r.data.alertsCreated}`);
    r = await j('POST', '/api/admin/media/r2-usage/check', {}, token);
    assert.equal(r.data.alertsCreated, 0, 'dedupe: no repeat alerts');
    r = await j('GET', '/api/admin/alerts', undefined, token);
    const r2Alerts = (r.data.alerts || []).filter((a) => a.type === 'r2_usage');
    assert.ok(r2Alerts.length >= 2, 'in-app alert rows created');
    assert.match(r2Alerts[0].title, /R2 free tier/);

    // Settings round-trip (super admin) + security overview carries usage.
    r = await j('PUT', '/api/admin/media/r2-usage/settings',
      { hardGuard: true, thresholds: [80, 90], guardAtPct: 90 }, token);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.deepEqual(r.data.settings.thresholds, [80, 90]);
    r = await j('GET', '/api/admin/security/overview', undefined, token);
    assert.equal(r.status, 200);
    assert.equal(r.data.r2Usage.storage.pct, 74);
    assert.deepEqual(r.data.r2Usage.settings.thresholds, [80, 90]);
  } finally {
    child.kill('SIGTERM');
  }
});
