'use strict';
/**
 * v8.0.2 — ONE live broadcast clock.
 * Regression: guide ON NOW diverged from actual playback (TV
 * restarted shows from 0, rotation/scheduled playback used separate
 * maths + server-local midnight while the guide used the EPG engine).
 * These tests assert guide == liveBroadcast == TV/mobile join offset
 * at many instants, for scheduled, 24/7 auto and rotation channels,
 * in the broadcast timezone (Europe/London, DST-safe).
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const { guideProgrammes, scheduleSummary } = require('../src/guide');
const { computeSchedule, liveBroadcast } = require('../src/schedule');
const { normalizeProgramming } = require('../src/programming');
const tz = require('../src/timezone');

let L;
before(async () => {
  L = await import(pathToFileURL(
    path.join(__dirname, '..', '..', 'client', 'src', 'livePlayback.js'),
  ).href);
});

const mkShows = (extra = {}) => Array.from({ length: 6 }, (_, i) => ({
  id: `s${i}`, title: `Show ${i}`, durationSec: 1800, sortOrder: i,
  category: ['News', 'Kids', 'Movies', 'Music'][i % 4],
  createdAt: '2026-01-01T00:00:00.000Z', ...extra,
}));
const rotationChannel = { id: 'rot', name: 'Rotation', programmingSettings: null };
const autoChannel = {
  id: 'auto', name: 'Auto',
  programmingSettings: normalizeProgramming({ enabled: true, noRepeatHours: 2 }),
};
const scheduledShows = () => {
  const shows = mkShows();
  shows[0].scheduleTime = '06:00';
  shows[1].scheduleTime = '09:30';
  shows[2].scheduleTime = '13:00';
  shows[3].scheduleTime = '17:45';
  shows[4].scheduleTime = '20:00';
  shows[5].scheduleTime = '22:30';
  return shows;
};
const scheduledChannel = { id: 'sched', name: 'Scheduled', programmingSettings: null };

function guideOnNow(channel, shows, now) {
  const from = new Date(now.getTime() - 12 * 3600 * 1000);
  const to = new Date(now.getTime() + 12 * 3600 * 1000);
  return guideProgrammes(channel, shows, from, to, now)
    .find((p) => p.status === 'live') || null;
}

test('guide ON NOW == playback programme/offset at many times, all modes', () => {
  const cases = [
    [rotationChannel, mkShows()],
    [autoChannel, mkShows()],
    [scheduledChannel, scheduledShows()],
  ];
  // Winter + summer (BST) days, every 47 minutes across 24h.
  for (const day of ['2026-12-23', '2026-07-15']) {
    for (const [channel, shows] of cases) {
      for (let mins = 0; mins < 24 * 60; mins += 47) {
        const now = new Date(`${day}T00:00:00Z`);
        now.setUTCMinutes(mins);
        const guide = guideOnNow(channel, shows, now);
        const live = liveBroadcast(channel, shows, now);
        const summary = scheduleSummary(channel, shows, now);
        const computed = computeSchedule(shows, now, channel);
        if (!guide) {
          assert.equal(live.programme, null,
            `${channel.id} ${now.toISOString()}: guide gap but playback has a programme`);
          continue;
        }
        assert.ok(live.programme, `${channel.id} ${now.toISOString()}: guide live, playback none`);
        assert.equal(live.programme.showId, guide.showId);
        assert.equal(live.programme.startsAt, guide.startsAt);
        assert.equal(live.programme.endsAt, guide.endsAt);
        assert.equal(summary.now.show.id, guide.showId);
        assert.equal(computed.now.show.id, guide.showId);
        const expectedOffset = Math.floor((now - new Date(guide.startsAt)) / 1000);
        assert.equal(live.programme.offsetSec, expectedOffset);
        assert.equal(computed.now.offsetSec, expectedOffset);
        // TV join (broadcastStartSec) == mobile join (startPositionSec).
        const payload = {
          live: { mode: 'live', programme: live.programme },
          serverNow: now.toISOString(),
        };
        const tvStart = L.broadcastStartSec({
          payload, showId: guide.showId, serverNowMs: now.getTime(),
        });
        const mobileStart = L.startPositionSec({
          mode: 'live',
          programme: { showId: guide.showId, startsAt: guide.startsAt, endsAt: guide.endsAt },
          showId: guide.showId, serverNowMs: now.getTime(),
        });
        assert.equal(tvStart, mobileStart);
        assert.equal(tvStart, expectedOffset);
        assert.ok(tvStart > 0 || expectedOffset === 0,
          'joining mid-programme must not restart from 0');
      }
    }
  }
});

test('rotation is deterministic: same instant, same show+offset everywhere', () => {
  const now = new Date('2026-07-15T18:17:30Z'); // 19:17 London (BST)
  const a = liveBroadcast(rotationChannel, mkShows(), now);
  const b = liveBroadcast(rotationChannel, mkShows(), now);
  assert.deepEqual(a.programme, b.programme);
  // Rotation day starts at London midnight (23:00Z in summer).
  assert.equal(tz.startOfDay(now).toISOString(), '2026-07-14T23:00:00.000Z');
  assert.equal(a.programme.offsetSec,
    Math.floor((now - new Date(a.programme.startsAt)) / 1000));
});

test('scheduled times mean London wall time, DST-safe', () => {
  // 20:00 London in summer = 19:00Z; in winter = 20:00Z.
  const summer = guideOnNow(scheduledChannel, scheduledShows(),
    new Date('2026-07-15T19:10:00Z'));
  assert.equal(summer.showId, 's4');
  assert.equal(summer.startsAt, '2026-07-15T19:00:00.000Z');
  const winter = guideOnNow(scheduledChannel, scheduledShows(),
    new Date('2026-12-23T20:10:00Z'));
  assert.equal(winter.showId, 's4');
  assert.equal(winter.startsAt, '2026-12-23T20:00:00.000Z');
  // DST transition days: spring forward 2026-03-29 (01:00 -> 02:00),
  // fall back 2026-10-25. Midnight + wall times stay sane.
  assert.equal(tz.startOfDay(new Date('2026-03-29T12:00:00Z')).toISOString(),
    '2026-03-29T00:00:00.000Z');
  assert.equal(tz.addDays(new Date('2026-03-29T12:00:00Z'), 1).toISOString(),
    '2026-03-29T23:00:00.000Z'); // 23-hour day
  assert.equal(tz.addDays(new Date('2026-10-25T12:00:00Z'), 1).toISOString(),
    '2026-10-26T00:00:00.000Z'); // 25-hour day
  assert.equal(tz.wallTimeOnDay(new Date('2026-07-15T12:00:00Z'), 20 * 60).toISOString(),
    '2026-07-15T19:00:00.000Z');
  assert.equal(tz.TIME_ZONE, 'Europe/London');
});

test('client broadcast helpers: skew, mode, wrap, drift', () => {
  assert.equal(L.serverSkewMs('2026-12-23T10:00:05.000Z',
    new Date('2026-12-23T10:00:00.000Z').getTime()), 5000);
  const payload = {
    live: {
      mode: 'live',
      programme: {
        showId: 's1', startsAt: '2026-12-23T10:00:00.000Z',
        endsAt: '2026-12-23T10:30:00.000Z', offsetSec: 600,
      },
    },
  };
  assert.equal(L.broadcastModeOf(payload), 'live');
  assert.equal(L.broadcastModeOf({ live: { mode: 'ondemand' } }), 'catchup');
  assert.equal(L.broadcastProgrammeOf(payload).showId, 's1');
  assert.equal(L.broadcastStartSec({
    payload, showId: 'other', serverNowMs: Date.parse('2026-12-23T10:10:00Z'),
  }), 0);
  // Video shorter than slot: expected position wraps, no end-loop.
  const prog = L.broadcastProgrammeOf(payload);
  assert.equal(L.expectedLivePosSec({
    programme: prog, serverNowMs: Date.parse('2026-12-23T10:25:00Z'),
    videoDurationSec: 600,
  }), 300);
  assert.equal(L.driftAction({
    mode: 'live', playing: true, actualPos: 0, expectedPos: 600,
  }).type, 'seek');
});

/* ---------- integration: EPG == TV now-playing on the demo server --- */
const PORT = 4299;
let server;
before(async () => {
  server = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'index.js')], {
    env: { ...process.env, PORT: String(PORT), DATABASE_URL: '', JWT_SECRET: 'test-secret' },
    stdio: 'ignore',
  });
  for (let i = 0; i < 60; i += 1) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/api/health`);
      if (r.ok) return;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('server did not start');
});
after(() => { server?.kill(); });

test('integration: guide ON NOW == TV playback, join offset not zero-restart', async () => {
  const health = await (await fetch(`http://127.0.0.1:${PORT}/api/health`)).json();
  assert.equal(health.version, '10.11.2');
  assert.equal(health.features.unifiedLiveClock, true);

  const login = await fetch(`http://127.0.0.1:${PORT}/api/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'demo@example.com', password: 'demo1234' }),
  });
  assert.equal(login.status, 200);
  const { token } = await login.json();
  const auth = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };

  const epg = await (await fetch(`http://127.0.0.1:${PORT}/api/epg`, { headers: auth })).json();
  assert.equal(epg.timeZone, 'Europe/London');
  assert.ok(epg.channels.length >= 2);

  const tvRes = await fetch(`http://127.0.0.1:${PORT}/api/tvs`, {
    method: 'POST', headers: auth, body: JSON.stringify({ name: 'Test TV' }),
  });
  const { tv } = await tvRes.json();
  // Claim so remote commands work as owner.
  await fetch(`http://127.0.0.1:${PORT}/api/tvs/claim`, {
    method: 'POST', headers: auth,
    body: JSON.stringify({ pairingCode: tv.pairingCode }),
  });

  for (const channel of epg.channels) {
    const guideLive = (channel.programmes || []).find((p) => p.status === 'live');
    if (!guideLive) continue;
    const cmd = await fetch(`http://127.0.0.1:${PORT}/api/tvs/${tv.id}/remote`, {
      method: 'POST', headers: auth,
      body: JSON.stringify({ type: 'selectChannel', channelId: channel.id }),
    });
    assert.equal(cmd.status, 200, `selectChannel ${channel.name}`);
    const now = await (await fetch(`http://127.0.0.1:${PORT}/api/tvs/${tv.id}/now`)).json();
    assert.ok(now.serverNow && now.live, 'now payload carries live clock');
    assert.equal(now.live.mode, 'live');
    assert.equal(now.live.programme.showId, guideLive.showId,
      `${channel.name}: TV programme must equal guide ON NOW`);
    assert.equal(now.playback.showId, guideLive.showId);
    assert.equal(now.live.programme.startsAt, guideLive.startsAt);
    const expected = Math.floor(
      (new Date(now.serverNow) - new Date(guideLive.startsAt)) / 1000,
    );
    assert.ok(Math.abs(now.live.programme.offsetSec - expected) <= 2,
      `offset ${now.live.programme.offsetSec} vs guide ${expected}`);
    // TV client join position from this payload == guide offset.
    const join = L.broadcastStartSec({
      payload: now, showId: guideLive.showId,
      serverNowMs: new Date(now.serverNow).getTime(),
    });
    assert.ok(Math.abs(join - expected) <= 2);
  }

  // Explicit show pick = on-demand from start; channel change = live.
  const channel = epg.channels[0];
  const otherShow = channel.shows.find((s) => s.id !== channel.programmes
    .find((p) => p.status === 'live')?.showId) || channel.shows[0];
  await fetch(`http://127.0.0.1:${PORT}/api/tvs/${tv.id}/remote`, {
    method: 'POST', headers: auth,
    body: JSON.stringify({ type: 'selectShow', showId: otherShow.id }),
  });
  let now = await (await fetch(`http://127.0.0.1:${PORT}/api/tvs/${tv.id}/now`)).json();
  assert.equal(now.live.mode, 'ondemand');
  assert.equal(now.playback.showId, otherShow.id);
  assert.ok(now.live.programme.offsetSec <= 5, 'explicit pick starts at beginning');

  await fetch(`http://127.0.0.1:${PORT}/api/tvs/${tv.id}/remote`, {
    method: 'POST', headers: auth,
    body: JSON.stringify({ type: 'selectChannel', channelId: channel.id }),
  });
  now = await (await fetch(`http://127.0.0.1:${PORT}/api/tvs/${tv.id}/now`)).json();
  assert.equal(now.live.mode, 'live');
  const guideLive = channel.programmes.find((p) => p.status === 'live');
  if (guideLive) assert.equal(now.playback.showId, guideLive.showId);
});
