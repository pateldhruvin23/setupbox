'use strict';
/**
 * v10.2 tests: Neon quota graceful degradation + DB quota-saver.
 * The production incident: Neon suspended compute ("exceeded the quota"),
 * store.init() threw before listen, Render crash-looped the server.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');

const dbSaver = require('../src/dbSaver');
const mediaRefs = require('../src/mediaRefs');
const { aggregateAnalytics } = require('../src/analytics');

/* ---------------- pure: error classification ---------------- */

test('classify: Neon quota message is quota, refused is unreachable', () => {
  assert.equal(dbSaver.classifyDbError(
    new Error('Your account or project has exceeded the quota. Upgrade your plan to increase limits.'),
  ), 'quota');
  const refused = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:5432'),
    { code: 'ECONNREFUSED' });
  assert.equal(dbSaver.classifyDbError(refused), 'unreachable');
  assert.equal(dbSaver.classifyDbError(new Error('syntax error at or near "x"')), null);
  const tagged = dbSaver.tagDbError(
    new Error('Your account or project has exceeded the quota.'));
  assert.equal(tagged.status, 503);
  assert.equal(tagged.code, 'db_quota');
  assert.match(tagged.friendly, /data is safe/i);
});

/* ---------------- pure: scheduler + analytics buffer ---------------- */

test('scheduler: in-memory due checks, degraded skip, quiet hours', async () => {
  let degraded = true;
  const scheduler = dbSaver.createScheduler({ isDegraded: () => degraded, tickMs: 10 });
  let runs = 0;
  scheduler.register('job', 1000, async () => { runs += 1; }, { initialDelayMs: 0 });
  await scheduler.tick();
  assert.equal(runs, 0, 'no DB work while degraded');
  assert.equal(scheduler.status()[0].skippedWhileDegraded, 1);
  degraded = false;
  scheduler.jobs.get('job').nextDueAt = 0;
  await scheduler.tick();
  assert.equal(runs, 1);
  await scheduler.tick();
  assert.equal(runs, 1, 'not due again — timer alone touches nothing');
  process.env.DB_SAVER_QUIET = '0-23';
  assert.equal(dbSaver.inQuietHours(new Date('2026-12-26T12:00:00Z')), true);
  delete process.env.DB_SAVER_QUIET;
  assert.equal(dbSaver.inQuietHours(), false);
});

test('analytics buffer: aggregates heartbeats, preserves counts', async () => {
  const flushed = [];
  const buffer = dbSaver.createAnalyticsBuffer({
    flush: async (row) => { flushed.push(row); },
  });
  for (let i = 0; i < 10; i += 1) {
    buffer.add({ userId: 'u1', channelId: 'c1', showId: 's1', type: 'heartbeat', seconds: 30 });
  }
  buffer.add({ userId: 'u1', channelId: 'c1', showId: 's1', type: 'play', seconds: 0 });
  buffer.add({ userId: 'u1', channelId: 'c1', showId: 's1', type: 'play', seconds: 0 });
  assert.equal(buffer.status().bufferedBuckets, 2);
  await buffer.flushNow();
  assert.equal(flushed.length, 2, '12 events -> 2 DB rows');
  const heartbeat = flushed.find((r) => r.type === 'heartbeat');
  assert.equal(heartbeat.seconds, 300);
  assert.equal(heartbeat.count, 10);
  const agg = aggregateAnalytics({
    events: flushed.map((r) => ({ ...r, createdAt: new Date() })),
    days: 7,
  });
  assert.equal(agg.totalPlays, 2, 'play count preserved through aggregation');
  assert.equal(agg.totalWatchSeconds, 300);
});

/* ---------------- pure: media refs / egress stripping ---------------- */

test('media refs: big data URLs become cached refs, small SVG stays', () => {
  const big = `data:image/png;base64,${'A'.repeat(100000)}`;
  const logo = mediaRefs.channelLogo({ id: 'ch1', logoUrl: big });
  assert.match(logo, /^\/api\/media\/channel\/ch1\/logo\?v=[0-9a-f]{10}$/);
  assert.ok(logo.length < 80);
  const svg = 'data:image/svg+xml,<svg/>';
  assert.equal(mediaRefs.channelLogo({ id: 'ch1', logoUrl: svg }), svg);
  assert.equal(mediaRefs.channelLogo({ id: 'ch1', logoUrl: 'https://x.test/a.png' }),
    'https://x.test/a.png');
  const row = mediaRefs.stripRow('staff_messages', {
    id: 'm1', text: 'hi', attachments: [{ url: big, name: 'proof.png' }],
  });
  assert.match(row.attachments[0].url, /\/api\/media\/generic\/staff_messages\/m1\/attachments\.0\.url\?v=/);
  assert.match(row.attachments[0].url, /&t=[0-9a-f]{24}$/, 'staff media is signed');
  const token = row.attachments[0].url.split('&t=')[1];
  assert.equal(mediaRefs.verifySign('staff_messages', 'm1', 'attachments.0.url', token), true);
  assert.equal(mediaRefs.verifySign('staff_messages', 'm1', 'attachments.0.url', 'f'.repeat(24)), false);
  const banner = mediaRefs.stripRow('banners', { id: 'b1', mediaUrl: big });
  assert.doesNotMatch(banner.mediaUrl, /&t=/, 'banner media is public');
  const decoded = dbSaver.decodeDataUrl(`data:image/png;base64,${Buffer.from('hello').toString('base64')}`);
  assert.equal(decoded.contentType, 'image/png');
  assert.equal(decoded.buffer.toString(), 'hello');
});

/* ---------------- integration helpers ---------------- */

async function waitForHealth(base, child) {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`server exited early (${child.exitCode})`);
    try {
      const r = await fetch(`${base}/api/health`);
      const body = await r.json().catch(() => null);
      // Ready (200 ok) or degraded (200 degraded) — not merely initialising.
      if (body && (body.ok || body.degraded)) return body;
    } catch { /* not up yet */ }
    await new Promise((resolve) => { setTimeout(resolve, 200); });
  }
  throw new Error('server did not start in time');
}

function spawnServer(env) {
  const port = 6500 + Math.floor(Math.random() * 400);
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'index.js')], {
    env: { ...process.env, PORT: String(port), ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return { child, base: `http://127.0.0.1:${port}` };
}

/* ---------------- integration: degraded boot (the incident) ---------------- */

test('integration: DB unreachable -> server stays up, ping/health answer, 503 db_unavailable', async (t) => {
  const { child, base } = spawnServer({
    DATABASE_URL: 'postgres://user:pass@127.0.0.1:1/setupbox',
    ADMIN_EMAILS: 'boss102@example.com',
  });
  t.after(() => { child.kill('SIGKILL'); });
  const health = await waitForHealth(base, child);
  assert.equal(child.exitCode, null, 'server must NOT crash-loop');
  assert.equal(health.version, '11.4.0');
  assert.equal(health.degraded, true);
  assert.equal(health.db.state, 'unreachable');
  assert.equal(health.dbSaver.enabled, true);
  const ping = await fetch(`${base}/api/ping`);
  assert.equal(ping.status, 200);
  assert.deepEqual(await ping.json(), { ok: true });
  const login = await fetch(`${base}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'a@b.c', password: 'secret123' }),
  });
  assert.equal(login.status, 503);
  const body = await login.json();
  assert.equal(body.code, 'db_unavailable');
  assert.match(body.error, /unreachable/i);
});

/* ---------------- integration: saver features (demo mode) ---------------- */

test('integration: media refs, analytics queue, db-saver admin, cleanup', async (t) => {
  const { child, base } = spawnServer({
    DATABASE_URL: '', ADMIN_EMAILS: 'boss102@example.com',
    APP_URL: 'http://localhost:5173', YOUTUBE_API_KEY: '',
  });
  t.after(() => { child.kill('SIGKILL'); });
  const health = await waitForHealth(base, child);
  assert.equal(health.version, '11.4.0');
  assert.equal(health.degraded, false);
  assert.equal(health.features.dbQuotaSaver, true);
  assert.ok(health.dbSaver.jobs.some((j) => j.name === 'youtube-sync'
    && j.intervalMinutes === 60), 'auto-sync batched to hourly in saver mode');

  const call = async (method, url, { token, body } = {}) => {
    const r = await fetch(`${base}${url}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await r.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* ignore */ }
    return { status: r.status, json, text, headers: r.headers };
  };
  const boss = (await call('POST', '/api/auth/register', {
    body: { email: 'boss102@example.com', password: 'secret123', agreeTerms: true, name: 'Boss' },
  })).json;
  assert.ok(boss.token);

  // Big uploaded logo -> list payload carries only a media reference.
  const bigLogo = `data:image/png;base64,${Buffer.concat([Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]), Buffer.alloc(59992, 7)]).toString('base64')}`;
  const created = await call('POST', '/api/channels', {
    token: boss.token, body: { name: 'Saver Channel', logoUrl: bigLogo },
  });
  assert.equal(created.status, 201, created.text);
  assert.match(created.json.channel.logoUrl, /\/api\/media\/channel\/.+\/logo\?v=/);
  assert.ok(!created.text.includes('base64'), 'no data URL in payload');
  const channelId = created.json.channel.id;

  const media = await fetch(`${base}/api/media/channel/${channelId}/logo`);
  assert.equal(media.status, 200);
  assert.equal(media.headers.get('content-type'), 'image/png');
  assert.match(media.headers.get('cache-control'), /immutable/);
  assert.equal((await media.arrayBuffer()).byteLength, 60000);
  const etag = media.headers.get('etag');
  const cached = await fetch(`${base}/api/media/channel/${channelId}/logo`,
    { headers: { 'If-None-Match': etag } });
  assert.equal(cached.status, 304);

  // Edit form sends the reference back: stored logo must survive.
  const patched = await call('PATCH', `/api/channels/${channelId}`, {
    token: boss.token,
    body: { name: 'Saver Channel Renamed', logoUrl: created.json.channel.logoUrl },
  });
  assert.equal(patched.status, 200, patched.text);
  const mediaAfter = await fetch(`${base}/api/media/channel/${channelId}/logo`);
  assert.equal((await mediaAfter.arrayBuffer()).byteLength, 60000, 'logo not overwritten by ref');

  // Analytics ingest queues without DB validation queries.
  const queued = await call('POST', '/api/analytics/events', {
    token: boss.token,
    body: { type: 'heartbeat', seconds: 30, channelId },
  });
  assert.equal(queued.status, 202);
  assert.equal(queued.json.queued, true);

  // Admin db-saver report + cleanup.
  const report = await call('GET', '/api/admin/db-saver', { token: boss.token });
  assert.equal(report.status, 200, report.text);
  assert.equal(report.json.saverEnabled, true);
  assert.equal(report.json.neonFree.computeCuHoursPerMonth, 100);
  assert.ok(report.json.jobs.length >= 5);
  assert.ok(report.json.storage.tables.length >= 5);
  const cleanup = await call('POST', '/api/admin/db-saver/cleanup', {
    token: boss.token, body: {},
  });
  assert.equal(cleanup.status, 200, cleanup.text);
  assert.equal(cleanup.json.ok, true);
});
