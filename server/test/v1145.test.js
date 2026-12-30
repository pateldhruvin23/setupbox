/* Telnexa v11.4.5 — performance: batch guide query, gzip, cache, slim. */
'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { spawn } = require('node:child_process');
const perf = require('../src/perf');
const { memoryStore } = require('../src/store');

const root = path.join(__dirname, '..', '..');
const read = (r) => fs.readFileSync(path.join(root, r), 'utf8');

test('version 11.4.5 + SW v35 + v1145 css last + health feature + env docs', () => {
  for (const r of ['package.json', 'client/package.json', 'server/package.json']) {
    assert.equal(JSON.parse(read(r)).version, '11.4.6', r);
  }
  assert.match(read('client/public/sw.js'), /telnexa-shell-v36/);
  const main = read('client/src/main.jsx');
  assert.ok(main.indexOf('v1145.css') > main.indexOf('v1144.css'));
  assert.match(read('server/src/index.js'), /performanceV1145: true/);
  assert.match(read('.env.example'), /PERF_CACHE/);
  assert.match(read('.env.example'), /DB_POOL_MAX/);
  assert.match(read('README.md'), /v11\.4\.6/);
});

test('guidePayload batches shows once; no per-channel listShows in guide', () => {
  const idx = read('server/src/index.js');
  const guide = idx.slice(idx.indexOf('async function guidePayload'),
    idx.indexOf('async function cachedGuidePayload'));
  assert.match(guide, /listShowsForChannels\(channels\.map/);
  assert.doesNotMatch(guide, /store\.listShows\(/);
  assert.match(idx, /perf\.gzipJson\(\)/);
  assert.match(idx, /epg:\$\{userId\}:\$\{offset\}/);
  assert.match(idx, /store:\$\{req\.user\?\.id \|\| 'guest'\}/);
});

test('memory listShowsForChannels groups + orders like listShows', async () => {
  const store = memoryStore();
  const u = await store.createUser({ email: 'a@b.c', passwordHash: 'x' });
  const c1 = await store.createChannel({ ownerId: u.id, name: 'One' });
  const c2 = await store.createChannel({ ownerId: u.id, name: 'Two' });
  await store.createShow({ channelId: c1.id, title: 'B', sortOrder: 2 });
  await store.createShow({ channelId: c1.id, title: 'A', sortOrder: 1 });
  await store.createShow({ channelId: c2.id, title: 'C', sortOrder: 0 });
  const grouped = await store.listShowsForChannels([c1.id, c2.id, 'missing']);
  assert.deepEqual(grouped.get(c1.id).map((s) => s.title), ['A', 'B']);
  assert.deepEqual(grouped.get(c2.id).map((s) => s.title), ['C']);
  assert.deepEqual(grouped.get('missing'), []);
  assert.equal((await store.listShowsForChannels([])).size, 0);
});

test('PG batch query is a single ANY query; pool + indexes idempotent', () => {
  const store = read('server/src/store.js');
  assert.match(store, /channel_id = ANY\(\$1\)/);
  assert.match(store, /DB_POOL_MAX/);
  assert.match(store, /saver \? 6 : 8/);
  for (const idx of ['shows_channel_sort_idx', 'channel_members_user_idx',
    'channels_owner_idx', 'channels_public_store_idx',
    'reminders_user_channel_idx', 'playback_channel_idx']) {
    assert.match(store, new RegExp(`CREATE INDEX IF NOT EXISTS ${idx}`), idx);
    assert.match(read('server/schema.sql'),
      new RegExp(`CREATE INDEX IF NOT EXISTS ${idx}`), `schema ${idx}`);
  }
});

test('ttl cache: hit, expiry, per-user isolation keys, invalidate', () => {
  let now = 1000;
  const cache = perf.createTtlCache({ now: () => now });
  cache.set('epg:user1:0', { channels: ['private'] }, 25000);
  assert.deepEqual(cache.get('epg:user1:0'), { channels: ['private'] });
  assert.equal(cache.get('epg:user2:0'), undefined, 'never cross-user');
  now += 25001;
  assert.equal(cache.get('epg:user1:0'), undefined, 'expired');
  cache.set('store:guest:', { channels: [] }, 45000);
  cache.invalidate();
  assert.equal(cache.get('store:guest:'), undefined, 'mutation clears');
  assert.equal(perf.cacheTtls({ PERF_CACHE: '0' }).enabled, false);
  assert.equal(perf.cacheTtls({}).epg, 25000);
  assert.equal(perf.cacheTtls({ PERF_CACHE_EPG_SECONDS: '5' }).epg, 5000);
});

test('gzip middleware: big JSON gzipped, small/refused/media untouched', async () => {
  const run = (headers, body, reqPath = '/api/epg') => new Promise((resolve) => {
    const req = { method: 'GET', path: reqPath, headers };
    const res = {
      headersSent: false, writableEnded: false, _headers: {},
      setHeader(k, v) { this._headers[k] = v; },
      getHeader(k) { return this._headers[k]; },
      removeHeader(k) { delete this._headers[k]; },
      json(b) { this._json = b; resolve(this); return this; },
      end(buf) { this._buf = buf; this.writableEnded = true; resolve(this); },
    };
    perf.gzipJson()(req, res, () => res.json(body));
  });
  const big = { channels: Array.from({ length: 200 }, (_, i) => ({ id: i, title: `Show ${i}` })) };
  const gz = await run({ 'accept-encoding': 'gzip, deflate' }, big);
  assert.equal(gz._headers['Content-Encoding'], 'gzip');
  assert.match(gz._headers.Vary, /Accept-Encoding/);
  assert.deepEqual(JSON.parse(zlib.gunzipSync(gz._buf).toString()), big);
  assert.ok(gz._buf.length < Buffer.byteLength(JSON.stringify(big)) / 2);
  const small = await run({ 'accept-encoding': 'gzip' }, { ok: true });
  assert.deepEqual(small._json, { ok: true });
  assert.equal(small._headers['Content-Encoding'], undefined);
  const refused = await run({ 'accept-encoding': 'gzip;q=0' }, big);
  assert.deepEqual(refused._json, big);
  const media = await run({ 'accept-encoding': 'gzip' }, big, '/api/media/channels/x/logo');
  assert.deepEqual(media._json, big, 'media ETag/304 path untouched');
});

test('slim helpers drop duplicates, keep camelCase shape', () => {
  const show = perf.slimShow({
    id: 's1', title: 'Ep 1', youtubeVideoId: 'abc', youtube_video_id: 'abc',
    durationSec: 1800, duration_sec: 1800, channelId: 'c1', channel_id: 'c1',
  });
  assert.equal(show.youtubeVideoId, 'abc');
  assert.equal(show.youtube_video_id, undefined);
  assert.equal(show.durationSec, 1800);
  const channel = perf.slimChannel({
    id: 'c1', logoUrl: 'https://x/logo.png', logo_url: 'https://x/logo.png',
    programmingSettings: { enabled: true }, programming_settings: { enabled: true },
  });
  assert.equal(channel.logoUrl, 'https://x/logo.png');
  assert.equal(channel.logo_url, undefined);
  assert.deepEqual(channel.programmingSettings, { enabled: true });
  assert.equal(channel.programming_settings, undefined);
});

test('client: dedupe + SWR + hidden polling + warm-up throttle', () => {
  const api = read('client/src/api.js');
  assert.match(api, /inFlightGets/);
  assert.match(api, /options\.swr/);
  assert.match(api, /onUpdate/);
  assert.match(api, /5 \* 60000/);
  assert.match(read('client/src/Guide.jsx'), /document\.hidden/);
  assert.match(read('client/src/Guide.jsx'), /swr: true/);
  assert.match(read('client/src/MobileTv.jsx'), /document\.hidden\) refreshGuide/);
  assert.match(read('client/src/AdminV8.jsx'), /document\.hidden\) reload\(\); \}, 30000/);
  assert.match(read('client/src/V109.jsx'), /document\.hidden\)load\(\)/);
});

/* ---- integration: real server, demo mode ---- */
let serverProc; let base; let token;
before(async () => {
  const port = 7600 + Math.floor(Math.random() * 300);
  base = `http://127.0.0.1:${port}`;
  serverProc = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'index.js')], {
    env: { ...process.env, PORT: String(port), DATABASE_URL: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  for (let i = 0; i < 80; i += 1) {
    try {
      const r = await fetch(`${base}/api/health`);
      if (r.ok && (await r.json()).ok) break;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  const login = await fetch(`${base}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'demo@example.com', password: 'demo1234' }),
  });
  token = (await login.json()).token;
  assert.ok(token, 'demo login');
});
after(() => { serverProc?.kill(); });

const api = async (pathName, opts = {}, tok = token) => {
  const r = await fetch(`${base}${pathName}`, {
    ...opts,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}`, ...(opts.headers || {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  return { status: r.status, headers: r.headers, data: await r.json().catch(() => ({})) };
};

test('epg over HTTP: gzip when accepted, slim shape, cache + mutation bust', async () => {
  const plain = await fetch(`${base}/api/epg`, {
    headers: { Authorization: `Bearer ${token}`, 'Accept-Encoding': 'identity' },
  });
  const plainText = await plain.text();
  assert.equal(plain.headers.get('content-encoding'), null);
  const gz = await fetch(`${base}/api/epg`, {
    headers: { Authorization: `Bearer ${token}`, 'Accept-Encoding': 'gzip' },
  });
  assert.equal(gz.headers.get('content-encoding'), 'gzip');
  const gzData = await gz.json(); // fetch decompresses transparently
  assert.ok(gzData.channels.length >= 3);
  const firstShow = gzData.channels.flatMap((c) => c.shows || [])[0];
  assert.ok(firstShow, 'shows still present');
  assert.equal(firstShow.youtube_video_id, undefined, 'snake duplicates slimmed');
  assert.ok('youtubeVideoId' in firstShow);
  assert.ok(Buffer.byteLength(plainText) > 1024);

  // Mutation busts the cache: new private channel appears immediately.
  const name = `Perf Private ${Date.now()}`;
  const created = await api('/api/channels', { method: 'POST', body: { name } });
  assert.ok([200, 201].includes(created.status), JSON.stringify(created.data));
  const afterCreate = await api('/api/epg');
  assert.ok(afterCreate.data.channels.some((c) => c.name === name),
    'new channel visible without waiting for TTL');

  // Per-user isolation: a second user never sees the private channel,
  // even though demo's guide is cached.
  const email = `perf-${Date.now()}@example.com`;
  const reg = await fetch(`${base}/api/auth/register`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: 'Perf1234', name: 'Perf', agreeTerms: true }),
  });
  const regData = await reg.json();
  assert.ok(regData.token, JSON.stringify(regData));
  const other = await api('/api/epg', {}, regData.token);
  assert.ok(!other.data.channels.some((c) => c.name === name),
    'private channel not leaked via cache');
  const store = await api('/api/store');
  assert.equal(store.status, 200);
  const config = await fetch(`${base}/api/public/config`);
  assert.equal(config.status, 200);
  const offers = await fetch(`${base}/api/home/offers`);
  assert.equal(offers.status, 200);
});
