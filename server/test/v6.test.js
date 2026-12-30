'use strict';
/**
 * v6 backend tests: push payload + dead-subscription cleanup (mocked
 * transport), notification prefs, captions default, share meta escaping,
 * analytics aggregation, store featured/hidden listing, and an end-to-end
 * admin/authz flow against a spawned demo server.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');

const { memoryStore } = require('../src/store');
const {
  createPushSender, buildPushPayload, normalizeNotificationPrefs,
} = require('../src/push');
const { aggregateAnalytics, channelStats } = require('../src/analytics');
const { escapeHtml, buildShareMetaHtml, buildOgSvg } = require('../src/share');

test('captions default off, notification prefs default on, not banned', async () => {
  const store = memoryStore();
  const user = await store.createUser({ email: 'a@example.com', passwordHash: 'x' });
  assert.equal(user.captionsEnabled, false);
  assert.equal(user.banned, false);
  assert.deepEqual(user.notificationPrefs, {
    master: true, newUploads: true, reminders: true, announcements: true,
    offers: true, aiAdds: true, channels: {},
  });
  const updated = await store.updateUser(user.id, { captionsEnabled: true });
  assert.equal(updated.captionsEnabled, true);
  assert.deepEqual(normalizeNotificationPrefs({ reminders: false }, user.notificationPrefs), {
    master: true, newUploads: true, reminders: false, announcements: true,
    offers: true, aiAdds: true, channels: {},
  });
});

test('push: payload shape, pref opt-out, dead subscription cleanup', async () => {
  const store = memoryStore();
  const optedIn = await store.createUser({ email: 'in@example.com', passwordHash: 'x' });
  const optedOut = await store.createUser({
    email: 'out@example.com', passwordHash: 'x',
    notificationPrefs: { newUploads: false },
  });
  const banned = await store.createUser({ email: 'ban@example.com', passwordHash: 'x', banned: true });
  await store.upsertPushSubscription(optedIn.id, {
    endpoint: 'https://push.example/good', keys: { p256dh: 'k1', auth: 'a1' },
  });
  await store.upsertPushSubscription(optedIn.id, {
    endpoint: 'https://push.example/dead', keys: { p256dh: 'k2', auth: 'a2' },
  });
  await store.upsertPushSubscription(optedOut.id, {
    endpoint: 'https://push.example/out', keys: { p256dh: 'k3', auth: 'a3' },
  });
  await store.upsertPushSubscription(banned.id, {
    endpoint: 'https://push.example/banned', keys: { p256dh: 'k4', auth: 'a4' },
  });

  const sender = createPushSender({ store, env: {} });
  const calls = [];
  sender.setTransportForTest(async (subscription, payloadString) => {
    calls.push({ subscription, payload: JSON.parse(payloadString) });
    if (subscription.endpoint.endsWith('/dead')) {
      throw Object.assign(new Error('Gone'), { statusCode: 410 });
    }
  });

  const result = await sender.sendPushToUsers(
    [optedIn.id, optedOut.id, banned.id],
    { title: 'New upload', body: 'Hello', url: '/c/ABC12345' },
    'newUploads',
  );
  assert.equal(result.sent, 1);
  assert.equal(result.removed, 1);
  assert.equal(result.skippedUsers, 2); // opted out + banned
  assert.equal(calls.length, 2); // good + dead only
  assert.deepEqual(calls[0].payload, {
    title: 'New upload', body: 'Hello', url: '/c/ABC12345', data: { url: '/c/ABC12345' },
  });
  const remaining = await store.listAllPushSubscriptions();
  assert.ok(!remaining.some((s) => s.endpoint.endsWith('/dead')), 'dead sub deleted');
  assert.equal(remaining.length, 3);

  // Unconfigured (no VAPID env, no test transport): graceful no-op.
  sender.setTransportForTest(null);
  const off = await sender.sendPushToUsers([optedIn.id], { title: 'x' }, 'newUploads');
  assert.equal(off.configured, false);
  assert.equal(off.sent, 0);
  assert.equal(JSON.parse(buildPushPayload({})).url, '/');
});

test('store listing: featured first, hidden excluded', async () => {
  const store = memoryStore();
  const owner = await store.createUser({ email: 'o@example.com', passwordHash: 'x' });
  await store.createChannel({ ownerId: owner.id, name: 'Plain', isPublic: true });
  await store.createChannel({ ownerId: owner.id, name: 'Featured', isPublic: true, featured: true });
  await store.createChannel({ ownerId: owner.id, name: 'Hidden', isPublic: true, hiddenFromStore: true });
  await store.createChannel({ ownerId: owner.id, name: 'Private', isPublic: false });
  const listed = await store.listPublicChannels();
  assert.deepEqual(listed.map((c) => c.name), ['Featured', 'Plain']);
});

test('share meta + og svg escape HTML', () => {
  const evil = '<script>alert("x")</script>';
  const html = buildShareMetaHtml({
    title: evil, description: `a & b ${evil}`,
    imageUrl: 'https://api.example/og.svg?a=1&b=2',
    redirectUrl: 'https://app.example/c/CODE',
  });
  assert.ok(!html.includes('<script>alert'), 'raw script tag must not appear');
  assert.ok(html.includes('&lt;script&gt;'));
  assert.ok(html.includes('property="og:image" content="https://api.example/og.svg?a=1&amp;b=2"'));
  assert.ok(html.includes('twitter:card'));
  assert.ok(html.includes('https://app.example/c/CODE'));
  assert.equal(escapeHtml(`<a href="x">'`), '&lt;a href=&quot;x&quot;&gt;&#39;');

  const svg = buildOgSvg({
    channel: { name: evil, channelNumber: 101, logoUrl: 'javascript:alert(1)' },
    ownerName: 'Eve <b>',
    nowPlayingTitle: 'Show & Tell',
  });
  assert.ok(svg.includes('width="1200" height="630"'));
  assert.ok(!svg.includes('<script>alert'));
  assert.ok(svg.includes('CH 101'));
  assert.ok(!svg.includes('javascript:'), 'non-http logo must be dropped');
});

test('analytics aggregation: active users, per-day, top lists', () => {
  const now = new Date('2026-12-23T12:00:00Z');
  const day = (offset, hour = 10) => new Date(Date.UTC(2026, 11, 23 - offset, hour));
  const events = [
    { userId: 'u1', channelId: 'c1', showId: 's1', type: 'play', seconds: 0, createdAt: day(0) },
    { userId: 'u1', channelId: 'c1', showId: 's1', type: 'heartbeat', seconds: 60, createdAt: day(0) },
    { userId: 'u2', channelId: 'c1', showId: 's2', type: 'channel_view', seconds: 0, createdAt: day(1) },
    { userId: 'u2', channelId: 'c2', showId: 's3', type: 'play', seconds: 0, createdAt: day(1) },
    { userId: 'u3', channelId: 'c2', showId: 's3', type: 'heartbeat', seconds: 30, createdAt: day(10) },
    { userId: null, channelId: 'c1', showId: null, type: 'share', seconds: 0, createdAt: day(0) },
    { userId: 'u9', channelId: 'c1', showId: 's1', type: 'play', seconds: 0, createdAt: day(60) },
  ];
  const users = [
    { id: 'u1', createdAt: day(0) },
    { id: 'u2', createdAt: day(0) },
    { id: 'u3', createdAt: day(5) },
  ];
  const agg = aggregateAnalytics({
    events, users, days: 30, now,
    channels: [{ id: 'c1', name: 'One' }, { id: 'c2', name: 'Two' }],
    shows: [{ id: 's1', title: 'First' }, { id: 's3', title: 'Third' }],
  });
  assert.equal(agg.activeUsers7, 2);
  assert.equal(agg.activeUsers30, 3);
  assert.equal(agg.totalWatchSeconds, 90);
  assert.equal(agg.totalPlays, 2);
  assert.equal(agg.shares, 1);
  assert.equal(agg.playsPerDay.length, 30);
  assert.deepEqual(agg.playsPerDay[29], { day: '2026-12-23', plays: 1, views: 0, watchSeconds: 60 });
  assert.equal(agg.newUsersPerDay[29].users, 2);
  assert.equal(agg.topChannels[0].channelId, 'c1');
  assert.equal(agg.topChannels[0].name, 'One');
  assert.equal(agg.topShows[0].title, 'First');

  const stats = channelStats({
    events: events.filter((e) => e.channelId === 'c1'),
    shows: [{ id: 's1', title: 'First' }],
    subscribers: 4, days: 30, now,
  });
  assert.equal(stats.views, 1);
  assert.equal(stats.plays, 1);
  assert.equal(stats.watchSeconds, 60);
  assert.equal(stats.subscribers, 4);
  assert.equal(stats.topShows[0].title, 'First');
});

/* ---- integration: spawned demo server (memory mode, no VAPID) ---- */
async function waitForHealth(base, child) {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`server exited early (${child.exitCode})`);
    try {
      const r = await fetch(`${base}/api/health`);
      if (r.ok) return r.json();
    } catch { /* not up yet */ }
    await new Promise((resolve) => { setTimeout(resolve, 200); });
  }
  throw new Error('server did not start in time');
}

test('integration: admin authz, share, analytics, push subscribe, ban', async (t) => {
  const port = 4300 + Math.floor(Math.random() * 500);
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'index.js')], {
    env: {
      ...process.env,
      PORT: String(port),
      DATABASE_URL: '',
      ADMIN_EMAILS: 'boss@example.com',
      VAPID_PUBLIC_KEY: '', VAPID_PRIVATE_KEY: '',
      APP_URL: 'http://localhost:5173',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(() => { child.kill('SIGKILL'); });
  const health = await waitForHealth(base, child);
  assert.equal(health.pushConfigured, false);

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
    try { json = JSON.parse(text); } catch { /* html/svg */ }
    return { status: r.status, json, text, headers: r.headers };
  };

  // Register a normal user and the ADMIN_EMAILS admin.
  const normal = await call('POST', '/api/auth/register', {
    body: { email: 'normal@example.com', password: 'secret123', agreeTerms: true, name: 'Normal' },
  });
  assert.equal(normal.status, 201);
  assert.equal(normal.json.user.captionsEnabled, false);
  const boss = await call('POST', '/api/auth/register', {
    body: { email: 'boss@example.com', password: 'secret123', agreeTerms: true, name: 'Boss' },
  });
  assert.equal(boss.json.user.role, 'super_admin', 'ADMIN_EMAILS auto-promotes on register');

  // Non-admin is forbidden, admin gets the overview.
  const denied = await call('GET', '/api/admin/overview', { token: normal.json.token });
  assert.equal(denied.status, 403);
  const overview = await call('GET', '/api/admin/overview', { token: boss.json.token });
  assert.equal(overview.status, 200);
  assert.ok(overview.json.totals.users >= 3); // demo + normal + boss
  assert.ok(overview.json.totals.channels >= 3);

  // Captions pref round-trip.
  const patched = await call('PATCH', '/api/profile', {
    token: normal.json.token, body: { captionsEnabled: true },
  });
  assert.equal(patched.json.user.captionsEnabled, true);

  // Notification prefs + push subscribe (stored even without VAPID).
  const prefs = await call('PUT', '/api/me/notification-prefs', {
    token: normal.json.token, body: { announcements: false },
  });
  assert.deepEqual(prefs.json.prefs, {
    master: true, newUploads: true, reminders: true, announcements: false,
    offers: true, aiAdds: true, channels: {},
  });
  const pushConfig = await call('GET', '/api/push/config');
  assert.deepEqual(pushConfig.json, { configured: false, publicKey: null });
  const sub = await call('POST', '/api/push/subscribe', {
    token: normal.json.token,
    body: { subscription: { endpoint: 'https://push.example/abc', keys: { p256dh: 'k', auth: 'a' } } },
  });
  assert.equal(sub.status, 201);

  // Share data/meta/og for the seeded public demo channel, by share code.
  const channels = await call('GET', '/api/admin/channels?q=Demo', { token: boss.json.token });
  const demo = channels.json.channels.find((c) => c.name === 'Demo Channel');
  assert.ok(demo?.shareCode);
  const shareData = await call('GET', `/api/share/${demo.shareCode}/data`);
  assert.equal(shareData.status, 200);
  assert.equal(shareData.json.channel.name, 'Demo Channel');
  assert.ok(shareData.json.shows.length >= 3);
  assert.ok(shareData.json.nowPlaying?.title);
  const shareHtml = await call('GET', `/api/share/${demo.shareCode}`);
  assert.equal(shareHtml.status, 200);
  assert.ok(shareHtml.text.includes('og:image'));
  assert.ok(shareHtml.text.includes(`/api/share/${demo.shareCode}/og.svg`));
  assert.ok(shareHtml.text.includes(`/c/${demo.shareCode}`));
  const og = await call('GET', `/api/share/${demo.shareCode}/og.svg`);
  assert.match(og.headers.get('content-type'), /image\/svg\+xml/);
  assert.ok(og.text.includes('Demo Channel'));
  const missing = await call('GET', '/api/share/NOPE1234/data');
  assert.equal(missing.status, 404);

  // Analytics ingest + admin aggregation + channel stats authz.
  const ingest = await call('POST', '/api/analytics/events', {
    token: normal.json.token,
    body: { type: 'heartbeat', channelId: demo.id, seconds: 45 },
  });
  assert.equal(ingest.status, 202); // v10.2: aggregated in memory, flushed in batches
  assert.equal(ingest.json.queued, true);
  const badIngest = await call('POST', '/api/analytics/events', {
    body: { type: 'heartbeat', channelId: demo.id, seconds: 999 },
  });
  assert.equal(badIngest.status, 400);
  const analytics = await call('GET', '/api/admin/analytics?days=30', { token: boss.json.token });
  assert.equal(analytics.status, 200);
  assert.equal(analytics.json.totalWatchSeconds, 45);
  const statsDenied = await call('GET', `/api/channels/${demo.id}/stats`, { token: normal.json.token });
  assert.equal(statsDenied.status, 403);

  // Announcement with no push configured is graceful.
  const announcement = await call('POST', '/api/admin/announcements', {
    token: boss.json.token, body: { title: 'Hello', body: 'World', url: '/' },
  });
  assert.equal(announcement.status, 201);
  assert.equal(announcement.json.push.sent, 0);
  const audit = await call('GET', '/api/admin/audit', { token: boss.json.token });
  assert.ok(audit.json.audit.some((a) => a.action === 'announcement.create'));

  // Assetlinks: unset env -> empty list.
  const assetlinks = await call('GET', '/.well-known/assetlinks.json');
  assert.deepEqual(assetlinks.json, []);

  // Ban: existing token rejected and login refused.
  const ban = await call('PATCH', `/api/admin/users/${normal.json.user.id}`, {
    token: boss.json.token, body: { banned: true },
  });
  assert.equal(ban.json.user.banned, true);
  const meAfterBan = await call('GET', '/api/auth/me', { token: normal.json.token });
  assert.ok([401, 403].includes(meAfterBan.status));
  const loginAfterBan = await call('POST', '/api/auth/login', {
    body: { email: 'normal@example.com', password: 'secret123' },
  });
  assert.equal(loginAfterBan.status, 403);
});
