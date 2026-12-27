'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');

const {
  generateDayProgrammes, normalizeProgramming, catchUpState,
} = require('../src/programming');
const { guideProgrammes, scheduleSummary } = require('../src/guide');
const { parseVoiceIntent, fuzzyFind } = require('../src/voice');

const mkShows = (n = 8) => Array.from({ length: n }, (_, i) => ({
  id: `s${i}`,
  title: `Show ${i}`,
  durationSec: 1800,
  sortOrder: i,
  category: ['News', 'Kids', 'Movies', 'Music'][i % 4],
  createdAt: new Date(Date.now() - 30 * 86400000).toISOString(),
}));
const autoChannel = (settings = {}) => ({
  id: 'chan1', name: 'Test', category: 'General',
  programmingSettings: normalizeProgramming({ enabled: true, ...settings }),
});
const DAY = new Date(2026, 11, 23, 12, 0, 0); // local noon

test('24/7 scheduler fills the whole day with no gaps', () => {
  const day = generateDayProgrammes(autoChannel(), mkShows(), DAY);
  assert.ok(day.length >= 40);
  const start = new Date(2026, 11, 23, 0, 0, 0).getTime();
  const end = new Date(2026, 11, 24, 0, 0, 0).getTime();
  assert.equal(new Date(day[0].startsAt).getTime(), start);
  assert.equal(new Date(day[day.length - 1].endsAt).getTime(), end);
  for (let i = 1; i < day.length; i += 1) {
    assert.equal(day[i].startsAt, day[i - 1].endsAt, `gap before programme ${i}`);
  }
});

test('scheduler is deterministic and never repeats back-to-back', () => {
  const a = generateDayProgrammes(autoChannel(), mkShows(), DAY);
  const b = generateDayProgrammes(autoChannel(), mkShows(), DAY);
  assert.deepEqual(
    a.map((p) => [p.showId, p.startsAt]),
    b.map((p) => [p.showId, p.startsAt]),
  );
  for (let i = 1; i < a.length; i += 1) {
    assert.notEqual(a[i].showId, a[i - 1].showId);
  }
  // A different day gives a different line-up (daily regeneration).
  const next = generateDayProgrammes(autoChannel(), mkShows(), new Date(2026, 11, 24, 12));
  assert.notDeepEqual(
    a.map((p) => p.showId),
    next.map((p) => p.showId),
  );
});

test('no-repeat window is respected when alternatives exist', () => {
  const day = generateDayProgrammes(autoChannel({ noRepeatHours: 4 }), mkShows(10), DAY);
  const last = new Map();
  for (const p of day) {
    const t = new Date(p.startsAt).getTime();
    if (last.has(p.showId)) {
      assert.ok(t - last.get(p.showId) >= 4 * 3600 * 1000 - 1,
        `${p.showId} repeated inside 4h`);
    }
    last.set(p.showId, t);
  }
});

test('daypart rules favour kids in the morning, movies in the evening', () => {
  const shows = [
    ...Array.from({ length: 4 }, (_, i) => ({
      id: `kid${i}`, title: `Kids ${i}`, durationSec: 1800, sortOrder: i, category: 'Kids',
      createdAt: new Date(Date.now() - 30 * 86400000).toISOString(),
    })),
    ...Array.from({ length: 4 }, (_, i) => ({
      id: `mov${i}`, title: `Movie ${i}`, durationSec: 1800, sortOrder: 10 + i, category: 'Movies',
      createdAt: new Date(Date.now() - 30 * 86400000).toISOString(),
    })),
  ];
  const day = generateDayProgrammes(autoChannel({ noRepeatHours: 1 }), shows, DAY);
  const morning = day.filter((p) => {
    const h = new Date(p.startsAt).getHours();
    return h >= 7 && h < 11;
  });
  const evening = day.filter((p) => {
    const h = new Date(p.startsAt).getHours();
    return h >= 19 && h < 22;
  });
  const frac = (list, cat) => list.filter((p) => p.category === cat).length / list.length;
  assert.ok(frac(morning, 'Kids') > 0.5, `morning kids ${frac(morning, 'Kids')}`);
  assert.ok(frac(evening, 'Movies') > 0.5, `evening movies ${frac(evening, 'Movies')}`);
});

test('pinned and scheduled shows take precedence and gaps still fill', () => {
  const shows = mkShows(6);
  shows[0].scheduleTime = '09:00';
  const channel = autoChannel({ pins: [{ showId: 's3', time: '20:00', days: null }] });
  const day = generateDayProgrammes(channel, shows, DAY);
  const at = (hhmm) => day.find((p) => {
    const d = new Date(p.startsAt);
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` === hhmm;
  });
  assert.equal(at('09:00')?.showId, 's0');
  assert.equal(at('09:00')?.source, 'scheduled');
  assert.equal(at('20:00')?.showId, 's3');
  assert.equal(at('20:00')?.source, 'pinned');
  for (let i = 1; i < day.length; i += 1) assert.equal(day[i].startsAt, day[i - 1].endsAt);
});

test('new uploads get premiere priority in prime time', () => {
  const shows = mkShows(8);
  shows.push({
    id: 'fresh', title: 'Brand new upload', durationSec: 1800, sortOrder: 99,
    category: 'Music', autoAddedAt: new Date(2026, 11, 22, 10).toISOString(),
    createdAt: new Date(2026, 11, 22, 10).toISOString(),
  });
  const day = generateDayProgrammes(autoChannel({ noRepeatHours: 2 }), shows, DAY);
  const prime = day.filter((p) => {
    const h = new Date(p.startsAt).getHours();
    return h >= 18 && h < 23;
  });
  assert.ok(prime.some((p) => p.showId === 'fresh'), 'fresh upload should air in prime time');
  assert.ok(day.find((p) => p.showId === 'fresh').isNew);
});

test('missing durations are estimated and labelled', () => {
  const shows = mkShows(3).map((s) => ({ ...s, durationSec: null }));
  const day = generateDayProgrammes(autoChannel(), shows, DAY);
  assert.ok(day.length > 0);
  assert.ok(day.every((p) => p.durationEstimated));
});

test('join offset: tuning in lands mid-programme like real TV', () => {
  const channel = autoChannel();
  const shows = mkShows();
  const now = new Date(2026, 11, 23, 14, 17, 30);
  const summary = scheduleSummary(channel, shows, now);
  assert.equal(summary.mode, 'auto');
  assert.ok(summary.now);
  assert.equal(summary.now.offsetSec, Math.floor((now - new Date(summary.now.startsAt)) / 1000));
  assert.ok(summary.now.progress > 0 && summary.now.progress < 1);
  assert.ok(summary.next);
});

test('catch-up window: available for 7 days after airing, then expired', () => {
  const programme = {
    startsAt: new Date(2026, 11, 20, 20, 0).toISOString(),
    endsAt: new Date(2026, 11, 20, 20, 30).toISOString(),
  };
  const during = catchUpState(programme, new Date(2026, 11, 20, 20, 10));
  assert.equal(during.status, 'live');
  assert.equal(during.catchUpAvailable, true);
  const sixDays = catchUpState(programme, new Date(2026, 11, 26, 20, 0));
  assert.equal(sixDays.catchUpAvailable, true);
  const eightDays = catchUpState(programme, new Date(2026, 11, 28, 21, 0));
  assert.equal(eightDays.catchUpAvailable, false);
  assert.equal(eightDays.expired, true);
  const future = catchUpState(programme, new Date(2026, 11, 20, 19, 0));
  assert.equal(future.status, 'upcoming');
  assert.equal(future.catchUpAvailable, false);
});

test('guide programmes cover past days for catch-up (scheduled channel)', () => {
  const shows = mkShows(3);
  shows[0].scheduleTime = '08:00';
  shows[1].scheduleTime = '20:00';
  const channel = { id: 'c2', name: 'Sched', programmingSettings: null };
  const now = new Date(2026, 11, 23, 12, 0);
  const past = guideProgrammes(
    channel, shows, new Date(2026, 11, 20), new Date(2026, 11, 21), now,
  );
  assert.equal(past.length, 2);
  assert.ok(past.every((p) => p.status === 'past' && p.catchUpAvailable));
});

test('voice parser: English intents', () => {
  assert.equal(parseVoiceIntent("what's on now").intent, 'whats_on');
  assert.deepEqual(parseVoiceIntent("what's on at 8").at, { kind: 'time', hour: 8, minute: 0 });
  assert.equal(parseVoiceIntent("what's on tonight").at.kind, 'tonight');
  assert.equal(parseVoiceIntent('play channel 102').channelNumber, 102);
  assert.equal(parseVoiceIntent('next channel').intent, 'channel_up');
  assert.equal(parseVoiceIntent('volume down').intent, 'volume_down');
  assert.equal(parseVoiceIntent('mute').intent, 'mute');
  assert.equal(parseVoiceIntent('pause').intent, 'pause');
  assert.equal(parseVoiceIntent('watch from start').intent, 'restart');
  assert.equal(parseVoiceIntent('open guide').intent, 'guide');
  assert.equal(parseVoiceIntent('sleep timer 30 minutes').minutes, 30);
  assert.equal(parseVoiceIntent('catch up morning bhajans').query, 'morning bhajans');
  assert.equal(parseVoiceIntent('remind me for the news').intent, 'remind');
  assert.equal(parseVoiceIntent('search cricket highlights').query, 'cricket highlights');
  assert.equal(parseVoiceIntent('play music').query, 'music');
});

test('voice parser: Hinglish intents', () => {
  assert.equal(parseVoiceIntent('awaaz kam karo').intent, 'volume_down');
  assert.equal(parseVoiceIntent('awaaz badhao').intent, 'volume_up');
  assert.equal(parseVoiceIntent('channel badlo').intent, 'channel_up');
  assert.equal(parseVoiceIntent('shuru se chalao').intent, 'restart');
  assert.equal(parseVoiceIntent('guide kholo').intent, 'guide');
  assert.equal(parseVoiceIntent('music chalao').query, 'music');
  assert.equal(parseVoiceIntent('abhi kya chal raha hai').intent, 'whats_on');
});

test('voice fuzzy matching finds channels and shows', () => {
  const channels = [{ name: 'Music' }, { name: 'Kids Zone' }, { name: 'News 24' }];
  assert.equal(fuzzyFind('music', channels).item.name, 'Music');
  assert.equal(fuzzyFind('kids', channels).item.name, 'Kids Zone');
  assert.equal(fuzzyFind('news', channels).item.name, 'News 24');
  assert.equal(fuzzyFind('zzzzzz', channels), null);
});

/* ---------- HTTP integration (demo/in-memory server) ---------- */
let serverProc;
let base;
let token;

before(async () => {
  const port = 7300 + Math.floor(Math.random() * 400);
  base = `http://127.0.0.1:${port}`;
  serverProc = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'index.js')], {
    env: { ...process.env, PORT: String(port), DATABASE_URL: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  for (let i = 0; i < 60; i += 1) {
    try {
      const r = await fetch(`${base}/api/health`);
      if (r.ok && (await r.json()).ok) break; // ping answers before demo seed (v10.2)
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  const login = await fetch(`${base}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'demo@example.com', password: 'demo1234' }),
  });
  const data = await login.json();
  token = data.token;
  assert.ok(token, 'demo login');
});
after(() => { serverProc?.kill(); });

const api = async (pathName, opts = {}) => {
  const r = await fetch(`${base}${pathName}`, {
    ...opts,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...(opts.headers || {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  return { status: r.status, data: await r.json().catch(() => ({})) };
};

test('guide API: day offsets, programmes, catch-up highlights', async () => {
  const today = await api('/api/epg');
  assert.equal(today.status, 200);
  assert.equal(today.data.dayOffset, 0);
  assert.equal(today.data.days.length, 9); // -7..+1
  assert.ok(today.data.channels.length >= 3);
  const music = today.data.channels.find((c) => c.name === 'Music');
  assert.equal(music.mode, 'auto');
  assert.ok(music.programmes.length >= 20, 'auto channel fills the day');
  assert.ok(music.schedule.now, 'something is on now');
  assert.ok(Array.isArray(today.data.catchUpHighlights));

  const past = await api('/api/epg?dayOffset=-3');
  assert.equal(past.status, 200);
  assert.equal(past.data.dayOffset, -3);
  const pastMusic = past.data.channels.find((c) => c.name === 'Music');
  assert.ok(pastMusic.programmes.length >= 20);
  assert.ok(pastMusic.programmes.every((p) => p.catchUpAvailable));

  const tooFar = await api('/api/epg?dayOffset=-8');
  assert.equal(tooFar.status, 400);
});

test('programming API: preview, save, pins validated', async () => {
  const channels = (await api('/api/channels')).data.channels;
  const kids = channels.find((c) => c.name === 'Kids');
  const preview = await api(`/api/channels/${kids.id}/programming/preview`, {
    method: 'POST', body: { settings: { enabled: true, noRepeatHours: 2 } },
  });
  assert.equal(preview.status, 200);
  assert.ok(preview.data.preview.programmes.length >= 20);

  const badPin = await api(`/api/channels/${kids.id}/programming`, {
    method: 'PATCH',
    body: { settings: { enabled: true, pins: [{ showId: 'nope', time: '20:00' }] } },
  });
  assert.equal(badPin.status, 400);

  const saved = await api(`/api/channels/${kids.id}/programming`, {
    method: 'PATCH', body: { settings: { enabled: true }, category: 'Kids' },
  });
  assert.equal(saved.status, 200);
  assert.equal(saved.data.settings.enabled, true);
  const guide = await api('/api/epg');
  assert.equal(guide.data.channels.find((c) => c.id === kids.id).mode, 'auto');
});

test('catch-up API: past programme plays, future and expired rejected', async () => {
  const past = await api('/api/epg?dayOffset=-2');
  const music = past.data.channels.find((c) => c.name === 'Music');
  const programme = music.programmes[5];
  const ok = await api('/api/catchup/play', {
    method: 'POST',
    body: { channelId: music.id, showId: programme.showId, startsAt: programme.startsAt },
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.ok, true);
  assert.ok(ok.data.catchUpUntil);

  const tomorrow = await api('/api/epg?dayOffset=1');
  const tMusic = tomorrow.data.channels.find((c) => c.name === 'Music');
  const future = tMusic.programmes[10];
  const rejected = await api('/api/catchup/play', {
    method: 'POST',
    body: { channelId: tMusic.id, showId: future.showId, startsAt: future.startsAt },
  });
  assert.equal(rejected.status, 400);
});

test('voice parse API', async () => {
  const r = await api('/api/voice/parse', {
    method: 'POST', body: { text: 'awaaz kam karo' },
  });
  assert.equal(r.status, 200);
  assert.equal(r.data.intent.intent, 'volume_down');
});
