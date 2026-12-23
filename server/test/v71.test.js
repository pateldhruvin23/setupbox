'use strict';
/**
 * v7.1 — mobile LIVE lock: join at broadcast position, no seeking
 * in live mode, drift correction to the live edge, catch-up seekable.
 * The rules live in client/src/livePlayback.js (pure ESM) so the
 * exact code the player runs is what is tested here.
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

let L;
before(async () => {
  L = await import(pathToFileURL(
    path.join(__dirname, '..', '..', 'client', 'src', 'livePlayback.js'),
  ).href);
});

const prog = (startMinAgo, durMin, showId = 's1') => {
  const start = Date.now() - startMinAgo * 60000;
  return {
    id: 'p1', showId, status: 'live',
    startsAt: new Date(start).toISOString(),
    endsAt: new Date(start + durMin * 60000).toISOString(),
  };
};

test('mode: live is the default, catch-up only when explicit', () => {
  assert.equal(L.modeFromSaved(null), 'live');
  assert.equal(L.modeFromSaved({}), 'live');
  assert.equal(L.modeFromSaved({ mode: 'live' }), 'live');
  assert.equal(L.modeFromSaved({ catchUp: true }), 'catchup');
  assert.equal(L.modeFromSaved({ mode: 'catchup' }), 'catchup');
});

test('seeking is blocked in live, allowed in catch-up', () => {
  assert.equal(L.canSeek('live'), false);
  assert.equal(L.canSeek('catchup'), true);
  assert.equal(L.isLiveMode('live'), true);
  assert.equal(L.isLiveMode('catchup'), false);
});

test('live offset joins mid-programme at the broadcast position', () => {
  const p = prog(12, 30); // started 12 min ago, 30 min show
  const offset = L.liveOffsetSec(p, Date.now());
  assert.ok(Math.abs(offset - 720) <= 2, `offset ${offset}`);
  assert.equal(L.programmeDurationSec(p), 1800);
  // Before start clamps to 0, after end clamps to duration.
  assert.equal(L.liveOffsetSec(p, Date.now() - 20 * 60000), 0);
  assert.equal(L.liveOffsetSec(p, Date.now() + 60 * 60000), 1800);
  assert.equal(L.liveProgrammeEnded(p, Date.now()), false);
  assert.equal(L.liveProgrammeEnded(p, Date.now() + 19 * 60000), true);
});

test('liveProgrammeOf prefers annotated list, falls back to schedule.now', () => {
  const p = prog(5, 30, 's9');
  assert.equal(L.liveProgrammeOf({ programmes: [{ ...p, status: 'past' }, p] }).showId, 's9');
  const fromSchedule = L.liveProgrammeOf({
    schedule: { now: { show: { id: 'sx' }, startsAt: p.startsAt, endsAt: p.endsAt } },
  });
  assert.equal(fromSchedule.showId, 'sx');
  assert.equal(L.liveProgrammeOf({ programmes: [], schedule: {} }), null);
  assert.equal(L.liveProgrammeOf(null), null);
});

test('start position: live edge in live, resume in catch-up', () => {
  const p = prog(10, 30, 's1');
  const now = Date.now();
  const liveStart = L.startPositionSec({
    mode: 'live', programme: p, showId: 's1', resumePos: 42, serverNowMs: now,
  });
  assert.ok(Math.abs(liveStart - 600) <= 2, `live start ${liveStart}`);
  // A different show is not on air: no live offset leaks into it.
  assert.equal(L.startPositionSec({
    mode: 'live', programme: p, showId: 'other', resumePos: 42, serverNowMs: now,
  }), 0);
  assert.equal(L.startPositionSec({
    mode: 'catchup', programme: p, showId: 's1', resumePos: 42, serverNowMs: now,
  }), 42);
  assert.equal(L.startPositionSec({
    mode: 'catchup', programme: p, showId: 's1', resumePos: 0, serverNowMs: now,
  }), 0);
});

test('drift correction only in live while playing beyond threshold', () => {
  const base = { mode: 'live', playing: true, actualPos: 100, expectedPos: 600 };
  assert.deepEqual(L.driftAction(base), { type: 'seek', to: 600 });
  // Small drift is left alone (no jitter).
  assert.equal(L.driftAction({ ...base, actualPos: 598 }).type, 'none');
  assert.equal(L.driftAction({ ...base, actualPos: 603 }).type, 'none');
  // Ahead of the edge is corrected too.
  assert.deepEqual(
    L.driftAction({ ...base, actualPos: 700 }), { type: 'seek', to: 600 },
  );
  // Catch-up never auto-seeks; paused live waits for resume re-sync.
  assert.equal(L.driftAction({ ...base, mode: 'catchup' }).type, 'none');
  assert.equal(L.driftAction({ ...base, playing: false }).type, 'none');
  // Embeds we cannot control are left alone.
  assert.equal(L.driftAction({ ...base, controllable: false }).type, 'none');
});

/* Integration: EPG gives the mobile player a live programme +
   server clock, and health advertises the live lock. */
const PORT = 4199;
let server;
before(async () => {
  server = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'index.js')], {
    env: { ...process.env, PORT: String(PORT), DATABASE_URL: '', JWT_SECRET: 'test-secret' },
    stdio: 'ignore',
  });
  for (let i = 0; i < 50; i += 1) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/api/health`);
      if (r.ok) return;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('server did not start');
});
after(() => { server?.kill(); });

test('health + EPG expose live programme and server time', async () => {
  const health = await (await fetch(`http://127.0.0.1:${PORT}/api/health`)).json();
  assert.equal(health.features.mobileLiveLocked, true);

  const login = await fetch(`http://127.0.0.1:${PORT}/api/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'demo@example.com', password: 'demo1234' }),
  });
  assert.equal(login.status, 200);
  const { token } = await login.json();
  const epg = await (await fetch(`http://127.0.0.1:${PORT}/api/epg`, {
    headers: { authorization: `Bearer ${token}` },
  })).json();
  assert.ok(epg.serverNow, 'serverNow present for clock-skew correction');
  assert.ok(Math.abs(new Date(epg.serverNow).getTime() - Date.now()) < 60000);
  const withLive = (epg.channels || []).filter((c) => L.liveProgrammeOf(c));
  assert.ok(withLive.length >= 1, 'at least one channel broadcasting live');
  const p = L.liveProgrammeOf(withLive[0]);
  const offset = L.liveOffsetSec(p, new Date(epg.serverNow).getTime());
  assert.ok(offset >= 0 && offset <= L.programmeDurationSec(p));
});
