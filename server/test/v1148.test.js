/* Telnexa v11.4.9 — lock-screen accuracy, score badge, sound restore.
   Dhruvin's iPhone screenshot: card + pause icon + ±10s, no sound,
   no score. */
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..', '..');
const read = (r) => fs.readFileSync(path.join(root, r), 'utf8');
const bgImport = () => import(path.join(root, 'client/src/backgroundPlay.js'));

const liveMatch = {
  id: 'm1', status: 'live', icon: '🏏',
  teamA: 'Adelaide Strikers', scoreA: '167/5',
  teamB: 'Melbourne Stars', scoreB: '49/4',
};

test('version 11.4.9 + SW v40 + footer + health flag', () => {
  for (const r of ['package.json', 'client/package.json', 'server/package.json']) {
    assert.equal(JSON.parse(read(r)).version, '11.4.9', r);
  }
  assert.match(read('client/public/sw.js'), /telnexa-shell-v41/);
  assert.match(read('server/src/index.js'), /const VERSION = '11\.4\.9'/);
  assert.match(read('server/src/index.js'), /lockScreenScoreV1148: true/);
  assert.match(read('client/src/App.jsx'), /v11\.4\.9/);
  assert.match(read('README.md'), /v11\.4\.9/);
});

test('handler plan: LIVE has no seek, prev/next channel; catch-up seeks', async () => {
  const bg = await bgImport();
  const live = bg.lockScreenHandlerPlan({ live: true });
  assert.equal(live.seekbackward, false);
  assert.equal(live.seekforward, false);
  assert.equal(live.seekto, false);
  assert.equal(live.previoustrack, true);
  assert.equal(live.nexttrack, true);
  assert.equal(live.play, true); assert.equal(live.pause, true);
  const cu = bg.lockScreenHandlerPlan({ live: false });
  assert.equal(cu.seekbackward, true);
  assert.equal(cu.seekforward, true);
  assert.equal(cu.seekto, true);
  const v109 = read('client/src/V109.jsx');
  assert.match(v109, /lockScreenHandlerPlan\(\{live:!!live\}\)/);
  assert.match(v109, /set\('seekbackward',plan\.seekbackward/);
  assert.match(v109, /set\('previoustrack',plan\.previoustrack/);
  assert.match(v109, /set\('nexttrack',plan\.nexttrack/);
  const mtv = read('client/src/MobileTv.jsx');
  assert.match(mtv, /onPrev:\(\)=>stepChannelRef\.current\?\.\(-1\)/);
  assert.match(mtv, /onNext:\(\)=>stepChannelRef\.current\?\.\(1\)/);
});

test('position state: live offset/total, catch-up real, clamped, paused rate 0', async () => {
  const bg = await bgImport();
  assert.deepEqual(
    bg.lockScreenPosition({ live: true, liveElapsed: 754, liveTotal: 1800, position: 14, duration: 1825, playing: true }),
    { duration: 1800, position: 754, playbackRate: 1 });
  assert.deepEqual(
    bg.lockScreenPosition({ live: false, position: 9999, duration: 1800, playbackRate: 1.5, playing: true }),
    { duration: 1800, position: 1800, playbackRate: 1.5 });
  assert.equal(
    bg.lockScreenPosition({ live: true, liveElapsed: -5, liveTotal: 1800, playing: false }).position, 0);
  assert.equal(
    bg.lockScreenPosition({ live: false, position: 100, duration: 1800, playing: false }).playbackRate, 0,
    'paused must not extrapolate progress');
  assert.equal(bg.lockScreenPosition({ live: false, position: NaN, duration: 0 }), null);
  assert.equal(bg.lockScreenPosition({ live: true, liveElapsed: 10, liveTotal: Infinity }), null);
  const v109 = read('client/src/V109.jsx');
  assert.match(v109, /setInterval\(tick,1000\)/, 'position refreshed every 1s');
  assert.doesNotMatch(v109, /lastPosState/, 'old 5s throttle gone');
});

test('sound restore: unmute + volume BEFORE play; never 0 unless user muted', async () => {
  const bg = await bgImport();
  assert.deepEqual(bg.effectiveSound({ volume: 0, muted: false, prevVolume: 65 }),
    { volume: 65, muted: false, restored: true });
  assert.deepEqual(bg.effectiveSound({ volume: 0, muted: false }),
    { volume: 80, muted: false, restored: true });
  assert.equal(bg.effectiveSound({ volume: 40, muted: true }).muted, true);
  assert.equal(bg.effectiveSound({ volume: 40, muted: false }).volume, 40);

  const calls = [];
  const yt = {
    unMute: () => calls.push('unMute'), mute: () => calls.push('mute'),
    setVolume: (v) => calls.push(`setVolume:${v}`),
    playVideo: () => calls.push('playVideo'),
  };
  const { actions } = bg.restoreSoundAndPlay({ yt, volume: 0, muted: false, prevVolume: 70 });
  assert.deepEqual(calls, ['unMute', 'setVolume:70', 'playVideo']);
  assert.ok(actions.indexOf('yt.unMute') < actions.indexOf('yt.playVideo'));

  const calls2 = [];
  const yt2 = { ...yt, unMute: () => calls2.push('unMute'), mute: () => calls2.push('mute'),
    setVolume: (v) => calls2.push(`setVolume:${v}`), playVideo: () => calls2.push('playVideo') };
  bg.restoreSoundAndPlay({ yt: yt2, volume: 50, muted: true });
  assert.deepEqual(calls2, ['mute', 'setVolume:50', 'playVideo'], 'user mute respected');

  const video = { muted: true, volume: 0, play: () => Promise.resolve() };
  bg.restoreSoundAndPlay({ video, volume: 60, muted: false });
  assert.equal(video.muted, false); assert.equal(video.volume, 0.6);

  const mtv = read('client/src/MobileTv.jsx');
  assert.match(mtv, /restoreSoundAndPlay\(\{/);
  assert.doesNotMatch(mtv, /const play = useCallback\(\(\) => \{\s*try \{ ytPlayerRef\.current\?\.\playVideo/,
    'bare playVideo without sound restore is gone');
});

test('score badge: metadata artist carries score while playing; clean without match', async () => {
  const bg = await bgImport();
  const meta = bg.metadataWithScore({
    showTitle: 'एपिसोड 1 | Amchya Ladkya Na', channelName: 'Marathi Serials', match: liveMatch,
  });
  assert.equal(meta.title, 'एपिसोड 1 | Amchya Ladkya Na');
  assert.equal(meta.artist, 'Marathi Serials • 🏏 Adelaide Strikers 167/5 vs Melbourne Stars 49/4');
  const clean = bg.metadataWithScore({ showTitle: 'Ep 1', channelName: 'Marathi Serials', match: null });
  assert.equal(clean.artist, 'Marathi Serials'); assert.equal(clean.score, '');
  const finished = bg.metadataWithScore({ showTitle: 'Ep 1', channelName: 'X', match: { ...liveMatch, status: 'finished' } });
  assert.equal(finished.score, '');
  assert.ok(bg.scoreBadgeText({ ...liveMatch, teamA: 'A'.repeat(60), teamB: 'B'.repeat(60) }).length <= 64);
  const v109 = read('client/src/V109.jsx');
  assert.match(v109, /metadataWithScore\(\{showTitle:title,channelName:artist,match:liveMatch\}\)/);
  assert.match(v109, /generateScoreArtwork/);
  assert.match(v109, /badgeKey/, 'artwork regenerated only on score/channel change');
});

test('artwork badge: canvas strip drawn with score text; failure falls back null', async () => {
  const bg = await bgImport();
  const drawn = [];
  const ctx = {
    fillStyle: '', font: '', textAlign: '', textBaseline: '',
    fillRect: (...a) => drawn.push(['fillRect', ...a]),
    drawImage: (...a) => drawn.push(['drawImage', a.length]),
    measureText: (t) => ({ width: t.length * 10 }),
    fillText: (t, x, y) => drawn.push(['fillText', t, x, y]),
  };
  const doc = { createElement: () => ({ width: 0, height: 0, getContext: () => ctx, toDataURL: () => 'data:image/png;base64,BADGE' }) };
  class FakeImg {
    set src(v) { this.naturalWidth = 480; this.naturalHeight = 360; queueMicrotask(() => this.onload && this.onload()); }
  }
  const url = await bg.generateScoreArtwork({
    src: 'https://i.ytimg.com/vi/x/hqdefault.jpg',
    text: '🏏 Adelaide Strikers 167/5 vs Melbourne Stars 49/4', doc, ImageCtor: FakeImg,
  });
  assert.equal(url, 'data:image/png;base64,BADGE');
  assert.ok(drawn.some((d) => d[0] === 'drawImage'), 'thumbnail drawn');
  assert.ok(drawn.some((d) => d[0] === 'fillText' && /167\/5/.test(d[1])), 'score text on badge strip');
  assert.equal(await bg.generateScoreArtwork({ src: 'x', text: '', doc, ImageCtor: FakeImg }), null);
  const badDoc = { createElement: () => { throw new Error('no canvas'); } };
  assert.equal(await bg.generateScoreArtwork({ src: 'x', text: '🏆 A 1 vs B 0', doc: badDoc, ImageCtor: FakeImg }), null);
});

test('honest playbackState + keep-alive standby + diagnostic panel', async () => {
  const bg = await bgImport();
  const diag = bg.backgroundDiagSnapshot({
    eligibility: { eligible: true, reason: 'staff' }, keepAlive: 'standby',
    playerState: 'paused', muted: false, volume: 80, live: true,
    score: '🏏 A 1 vs B 0', playing: false, at: '2026-12-31T10:39:00Z',
  });
  assert.equal(diag.reason, 'staff'); assert.equal(diag.mode, 'live');
  assert.equal(diag.volume, 80); assert.equal(diag.playing, false);
  const v109 = read('client/src/V109.jsx');
  assert.match(v109, /syncPlaybackState/);
  assert.doesNotMatch(v109, /retryPlay[\s\S]{0,400}playbackState='playing'/,
    'retries no longer claim playing optimistically');
  assert.match(v109, /standbyKeepAlive\(\)/, 'silent track parks once real playback confirmed');
  assert.match(v109, /Real player first/);
  assert.match(v109, /Background play diagnostic/);
  assert.match(v109, /Keep-alive session:/);
  assert.match(v109, /Player state:/);
  assert.match(v109, /Lock-screen score:/);
});
