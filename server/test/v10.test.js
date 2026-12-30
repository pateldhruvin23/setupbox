'use strict';
/**
 * v10 backend tests: Telnexa AI (built-in) channel generator +
 * auto-fill, uploader-only Studio, notification control
 * (master/type/channel), exact integer volume, wake-up health.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');

const v10 = require('../src/v10');
const push = require('../src/push');

/* ---------------- exact volume ---------------- */

test('volume: integer 0-100, exact 5 steps, no float drift', () => {
  let s = { volume: 37.4829, muted: false, prevVolume: 50 };
  s = v10.applyVolumeCommand(s, { type: 'volumeUp' });
  assert.equal(s.volume, 42); // 37 + 5, integer
  s = v10.applyVolumeCommand(s, { type: 'volumeDown' });
  assert.equal(s.volume, 37);
  s = v10.applyVolumeCommand(s, { type: 'volume', volume: 63.7 });
  assert.equal(s.volume, 64);
  s = v10.applyVolumeCommand(s, { type: 'volume', volume: 250 });
  assert.equal(s.volume, 100);
  s = v10.applyVolumeCommand(s, { type: 'volumeUp' });
  assert.equal(s.volume, 100);
  s = v10.applyVolumeCommand(s, { type: 'volume', volume: -10 });
  assert.equal(s.volume, 0);
  assert.equal(s.muted, true);
});

test('volume: mute remembers and restores exact previous; volume-up unmutes', () => {
  let s = { volume: 43, muted: false, prevVolume: 50 };
  s = v10.applyVolumeCommand(s, { type: 'mute' });
  assert.deepEqual(s, { volume: 43, muted: true, prevVolume: 43 });
  s = v10.applyVolumeCommand(s, { type: 'unmute' });
  assert.equal(s.volume, 43);
  assert.equal(s.muted, false);
  // Muted, then volume-up: unmute at remembered + 5.
  s = v10.applyVolumeCommand(s, { type: 'mute' });
  s = v10.applyVolumeCommand(s, { type: 'volumeUp' });
  assert.deepEqual(s, { volume: 48, muted: false, prevVolume: 48 });
  // Down to zero mutes and remembers where we came from.
  s = v10.applyVolumeCommand({ volume: 3, muted: false, prevVolume: 40 }, { type: 'volumeDown' });
  assert.equal(s.volume, 0);
  assert.equal(s.muted, true);
  assert.equal(s.prevVolume, 3);
  s = v10.applyVolumeCommand(s, { type: 'unmute' });
  assert.equal(s.volume, 3);
  // Toggle from zero restores remembered level, never silent.
  s = v10.applyVolumeCommand({ volume: 0, muted: true, prevVolume: 55 }, { type: 'toggleMute' });
  assert.equal(s.volume, 55);
  assert.equal(s.muted, false);
});

/* ---------------- notifications ---------------- */

test('notifications: master overrides all, channel overrides type', () => {
  const base = v10.defaultNotificationPrefs();
  assert.equal(v10.shouldNotify(base, 'newUploads', 'ch1'), true);
  assert.equal(v10.shouldNotify({ ...base, master: false }, 'newUploads', 'ch1'), false);
  assert.equal(v10.shouldNotify({ ...base, master: false }, 'announcements'), false);
  assert.equal(v10.shouldNotify({ ...base, aiAdds: false }, 'aiAdds', 'ch1'), false);
  assert.equal(v10.shouldNotify({ ...base, aiAdds: false }, 'newUploads', 'ch1'), true);
  const chanOff = v10.normalizeNotificationPrefs({ channels: { ch1: false } }, base);
  assert.equal(v10.shouldNotify(chanOff, 'newUploads', 'ch1'), false);
  assert.equal(v10.shouldNotify(chanOff, 'aiAdds', 'ch1'), false);
  assert.equal(v10.shouldNotify(chanOff, 'newUploads', 'ch2'), true);
  assert.equal(v10.shouldNotify(chanOff, 'announcements'), true);
  // Turning the channel back on clears the stored off entry.
  const backOn = v10.normalizeNotificationPrefs({ channels: { ch1: true } }, chanOff);
  assert.equal(v10.shouldNotify(backOn, 'newUploads', 'ch1'), true);
  // Legacy prefs (pre-v10 shape) migrate forward.
  const legacy = v10.normalizeNotificationPrefs({ newUploads: false });
  assert.equal(legacy.master, true);
  assert.equal(legacy.offers, true);
  assert.equal(v10.shouldNotify(legacy, 'newUploads'), false);
  // push module uses the same normalisation.
  const viaPush = push.normalizeNotificationPrefs({ master: false }, base);
  assert.equal(viaPush.master, false);
});

/* ---------------- uploader ---------------- */

test('uploader: staff + owners/editors grandfathered, pending/revoked respected', () => {
  assert.equal(v10.uploaderStatus({ role: 'super_admin' }), 'approved');
  assert.equal(v10.uploaderStatus({ role: 'employee' }), 'approved');
  assert.equal(v10.uploaderStatus({ role: 'user' }, [{ myRole: 'owner' }]), 'approved');
  assert.equal(v10.uploaderStatus({ role: 'user' }, [{ myRole: 'editor' }]), 'approved');
  assert.equal(v10.uploaderStatus({ role: 'user' }, [{ myRole: 'viewer' }]), 'none');
  assert.equal(v10.uploaderStatus({ role: 'user' }, []), 'none');
  assert.equal(
    v10.uploaderStatus({ role: 'user', staffMeta: { uploader: { status: 'pending' } } }),
    'pending');
  assert.equal(
    v10.uploaderStatus({ role: 'user', staffMeta: { uploader: { status: 'revoked' } } }),
    'revoked');
  assert.equal(
    v10.uploaderStatus({ role: 'user', staffMeta: { uploader: { status: 'approved' } } }),
    'approved');
});

/* ---------------- AI engine ---------------- */

test('AI: topic detection for Dhruvin-style ideas', () => {
  const a = v10.detectTopic('gujarati bhajan morning');
  assert.equal(a.language, 'gujarati');
  assert.equal(a.category, 'Devotional');
  assert.equal(a.mood, 'morning');
  const b = v10.detectTopic('kids cartoon hindi');
  assert.equal(b.language, 'hindi');
  assert.equal(b.category, 'Kids');
  assert.equal(b.audience, 'kids');
  const c = v10.detectTopic('funny gujarati comedy for evening');
  assert.equal(c.category, 'Comedy');
  assert.equal(c.mood, 'evening');
  const plan = v10.planChannel('gujarati bhajan morning');
  assert.equal(plan.name, 'Gujarati Bhajan Morning');
  assert.equal(plan.category, 'Devotional');
  assert.ok(plan.logoUrl.startsWith('data:image/svg+xml;base64,'));
  assert.ok(plan.queries.length >= 2);
  assert.ok(plan.description.includes('24/7'));
});

test('AI: rankShows dedupes, skips shorts/live, respects min duration', () => {
  const topic = v10.detectTopic('gujarati bhajan morning');
  const results = [
    { videoId: 'a', title: 'Gujarati Bhajan Morning Aarti', channelTitle: 'Bhakti', durationSec: 600, thumbnail: 'x' },
    { videoId: 'a', title: 'duplicate', durationSec: 600 },
    { videoId: 'b', title: 'short clip', durationSec: 40 },
    { videoId: 'c', title: 'Bhajan LIVE stream', durationSec: 3600 },
    { videoId: 'd', title: 'Gujarati bhajan collection', durationSec: 1800 },
    { videoId: 'e', title: 'seen already', durationSec: 900 },
  ];
  const ranked = v10.rankShows(results, topic, { excludeVideoIds: ['e'], limit: 10 });
  const ids = ranked.map((r) => r.videoId);
  assert.ok(ids.includes('a') && ids.includes('d'));
  assert.ok(!ids.includes('b') && !ids.includes('c') && !ids.includes('e'));
  assert.equal(new Set(ids).size, ids.length);
  const longOnly = v10.rankShows(results, topic, { minDurationSec: 1000, limit: 10 });
  assert.ok(longOnly.every((r) => r.durationSec >= 1000));
});

test('AI extras: recommend why, smart search, describe, writer, schedule, cleanup, insights, help', () => {
  const channels = [
    { id: '1', name: 'Gujarati Bhajan', category: 'Devotional', featured: true, showCount: 20 },
    { id: '2', name: 'Hindi Comedy', category: 'Comedy', showCount: 5 },
    { id: '3', name: 'Kids Cartoon', category: 'Kids', showCount: 9 },
  ];
  const recs = v10.recommend({
    channels: [...channels, { id: '4', name: 'Morning Aarti', category: 'Devotional', showCount: 12 }],
    favourites: ['1'], recent: [],
  });
  assert.ok(recs[0].why.length > 0);
  const found = v10.smartSearch('funny gujarati comedy for evening', { channels, shows: [] });
  assert.ok(found.channels.length >= 1);
  const desc = v10.describeChannel({ name: 'Test', category: 'Music' }, [{ title: 'Old Hindi Songs' }]);
  assert.ok(desc.description.includes('Test') && desc.tags.length > 0);
  const post = v10.writeAnnouncement({ topic: 'new bhajan channel', tone: 'exciting' });
  assert.ok(post.title && post.body);
  const sched = v10.scheduleOptimiser({
    category: 'Devotional',
    shows: [{ id: 's1', title: 'Aarti', category: 'Devotional', durationSec: 600 }],
  });
  assert.ok(sched.suggestions.length >= 1 && sched.suggestions[0].time === '06:00'
    && sched.suggestions[0].showId === 's1');
  const cleanup = v10.cleanupSuggestions([
    { id: '1', title: 'Same', youtubeId: 'x', durationSec: 600, posterUrl: 'p' },
    { id: '2', title: 'Same', youtubeId: 'x', durationSec: 600, posterUrl: 'p' },
    { id: '3', title: 'Tiny', youtubeId: 'y', durationSec: 20, posterUrl: '' },
  ]);
  assert.ok(cleanup.length >= 2);
  const ins = v10.analyticsInsights({ totalUsers: 10, activeUsers7: 4, newUsers7: 2, premiumUsers: 1, channels: 3 });
  assert.ok(ins.summary.includes('10') && ins.suggestions.length > 0);
  assert.ok(/uploader/i.test(v10.helpAnswer('studio kaise milega').answer));
  assert.ok(/volume|awaaz/i.test(v10.helpAnswer('awaaz kam hai').answer));
  assert.ok(/notification/i.test(v10.helpAnswer('notifications band karne hai').answer));
  assert.equal(v10.autofillDue({ enabled: true, frequency: 'daily', lastRunAt: null }), true);
  assert.equal(v10.autofillDue({
    enabled: true, frequency: 'daily', lastRunAt: new Date().toISOString(),
  }), false);
  assert.equal(v10.autofillDue({ enabled: true, frequency: 'once', lastRunAt: null }), false);
});

/* ---------------- integration ---------------- */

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

test('integration: v10 uploader gate, AI channel/autofill, notifications, volume, wake', async (t) => {
  const port = 5600 + Math.floor(Math.random() * 400);
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'index.js')], {
    env: {
      ...process.env, PORT: String(port), DATABASE_URL: '',
      ADMIN_EMAILS: 'boss@example.com', APP_URL: 'http://localhost:5173',
      YOUTUBE_API_KEY: '', OPENAI_API_KEY: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(() => { child.kill('SIGKILL'); });
  const health = await waitForHealth(base, child);
  assert.equal(health.version, '11.4.4');
  assert.equal(health.features.aiChannelGenerator, true);
  assert.equal(health.features.uploaderStudio, true);
  assert.equal(health.features.exactVolume, true);
  assert.equal(health.ai.engine, 'builtin');
  assert.ok(health.wake && typeof health.wake.pingCount === 'number');

  const ping = await fetch(`${base}/api/ping`);
  assert.equal(ping.status, 200);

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
    try { json = JSON.parse(text); } catch { /* csv */ }
    return { status: r.status, json, text };
  };
  const register = (email, name) => call('POST', '/api/auth/register', {
    body: { email, password: 'secret123', agreeTerms: true, name },
  });
  const boss = (await register('boss@example.com', 'Boss')).json;
  const viewer = (await register('viewer2@example.com', 'Viewer')).json;
  assert.equal(viewer.user.isUploader, false);

  // Non-uploader cannot create a channel (403), can still browse.
  const denied = await call('POST', '/api/channels', {
    token: viewer.token, body: { name: 'Nope' },
  });
  assert.equal(denied.status, 403);
  assert.equal(denied.json.code, 'uploader_required');
  const store = await call('GET', '/api/store', { token: viewer.token });
  assert.equal(store.status, 200);

  // Instant self-serve opt-in, then creation works.
  const became = await call('POST', '/api/uploader/become', { token: viewer.token, body: {} });
  assert.equal(became.json.status, 'approved');
  assert.equal(became.json.user.isUploader, true);

  // AI preview without a YouTube key: plan + clear warning, no fake shows.
  const preview = await call('POST', '/api/ai/channel/preview', {
    token: viewer.token, body: { idea: 'gujarati bhajan morning' },
  });
  assert.equal(preview.status, 200);
  assert.equal(preview.json.plan.name, 'Gujarati Bhajan Morning');
  assert.equal(preview.json.engine, 'builtin');
  assert.ok(/YouTube search is not configured/.test(preview.json.warning));
  assert.equal(preview.json.shows.length, 0);

  // AI create with supplied shows: programming + logo overlay on.
  const created = await call('POST', '/api/ai/channel/create', {
    token: viewer.token,
    body: {
      plan: preview.json.plan,
      shows: [
        { videoId: 'vid1', title: 'Morning Aarti', durationSec: 600 },
        { videoId: 'vid2', title: 'Bhajan Collection', durationSec: 1800 },
        { videoId: 'vid1', title: 'duplicate', durationSec: 600 },
      ],
      frequency: 'daily',
    },
  });
  assert.equal(created.status, 201);
  assert.equal(created.json.addedCount, 2);
  assert.ok(created.json.channel.channelNumber >= 101);
  const channelId = created.json.channel.id;

  // Auto-fill preview (no key -> warning), run with approved, undo.
  const fillPreview = await call('POST', `/api/channels/${channelId}/ai-autofill/preview`, {
    token: viewer.token, body: { topic: 'gujarati bhajan' },
  });
  assert.equal(fillPreview.status, 200);
  const filled = await call('POST', `/api/channels/${channelId}/ai-autofill/run`, {
    token: viewer.token,
    body: { shows: [{ videoId: 'vid3', title: 'Evening Bhajan', durationSec: 900 }] },
  });
  assert.equal(filled.json.addedCount, 1);
  const undone = await call('POST', `/api/channels/${channelId}/ai-autofill/undo`, {
    token: viewer.token, body: {},
  });
  assert.equal(undone.json.removed, 1);

  // Notification control: master + per-channel via API.
  const prefs = await call('PUT', '/api/me/notification-prefs', {
    token: viewer.token, body: { master: true, aiAdds: true },
  });
  assert.equal(prefs.status, 200);
  const chanOff = await call('POST', '/api/me/notifications/channel', {
    token: viewer.token, body: { channelId, enabled: false },
  });
  assert.equal(chanOff.json.prefs.channels[channelId], false);
  const chanOn = await call('POST', '/api/me/notifications/channel', {
    token: viewer.token, body: { channelId, enabled: true },
  });
  assert.equal(chanOn.json.prefs.channels[channelId], undefined);

  // Exact volume through the real remote socket path.
  const tvCreated = await call('POST', '/api/tvs', {
    token: viewer.token, body: { name: 'Test TV' },
  });
  const tvId = tvCreated.json.tv.id;
  const { io } = require(path.join(__dirname, '..', '..', 'client', 'node_modules', 'socket.io-client'));
  const socket = io(base, { auth: { token: viewer.token }, transports: ['websocket'] });
  await new Promise((resolve, reject) => {
    socket.on('connect', resolve);
    socket.on('connect_error', reject);
    setTimeout(() => reject(new Error('socket timeout')), 8000);
  });
  const cmd = (command) => new Promise((resolve, reject) => {
    socket.emit('remote:command', { tvId, command }, (ack) => {
      if (ack?.ok) resolve(ack.payload);
      else reject(new Error(ack?.error || 'command failed'));
    });
  });
  let payload = await cmd({ type: 'volume', volume: 43.6 });
  assert.equal(payload.playback.volume, 44);
  payload = await cmd({ type: 'volumeUp' });
  assert.equal(payload.playback.volume, 49);
  payload = await cmd({ type: 'mute' });
  assert.equal(payload.playback.muted, true);
  assert.equal(payload.playback.prevVolume, 49);
  payload = await cmd({ type: 'volumeUp' });
  assert.equal(payload.playback.volume, 54);
  assert.equal(payload.playback.muted, false);
  socket.close();

  // AI extras + global AI switch off -> 403.
  const help = await call('POST', '/api/ai/help', {
    token: viewer.token, body: { question: 'awaaz kam hai, volume kaise badhau' },
  });
  assert.equal(help.status, 200);
  assert.ok(/volume/i.test(help.json.answer));
  const settings = await call('GET', '/api/admin/settings', { token: boss.token });
  const next = settings.json.settings;
  next.ai = { ...next.ai, enabled: false };
  const saved = await call('PATCH', '/api/admin/settings', {
    token: boss.token, body: { settings: next },
  });
  assert.equal(saved.status, 200);
  const blocked = await call('POST', '/api/ai/channel/preview', {
    token: viewer.token, body: { idea: 'hindi songs' },
  });
  assert.equal(blocked.status, 403);
});
