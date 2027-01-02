/* Telnexa v11.4.1 — bell panel clipping + background play wiring. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..', '..');
const read = (r) => fs.readFileSync(path.join(root, r), 'utf8');
const bgImport = () => import(path.join(root, 'client/src/backgroundPlay.js'));

test('version 11.4.1 + SW v28 + v1131 css last', () => {
  for (const r of ['package.json', 'client/package.json', 'server/package.json']) {
    assert.equal(JSON.parse(read(r)).version, '11.4.9', r);
  }
  assert.match(read('client/public/sw.js'), /telnexa-shell-v41/);
  assert.match(read('server/src/index.js'), /const VERSION = '11\.4\.9'/);
  const main = read('client/src/main.jsx');
  assert.ok(main.indexOf('v1131.css') > main.indexOf('v113.css'));
  assert.match(main, /stb_sw_reloaded'\) === '11\.4\.9'/);
});

test('bell panel fixed inset-inline on phone, never off left edge', () => {
  const css = read('client/src/v1131.css');
  assert.match(css, /@media\(max-width:820px\)\{[^}]*\.bell-panel\{[^}]*position:fixed;[^}]*left:12px;[^}]*right:12px;/s);
  assert.match(css, /\.bell-panel\{[^}]*max-width:calc\(100vw - 24px\)/s);
});

test('visibility: premium keeps playing, free pauses+upsell, ad untouched', async () => {
  const bg = await bgImport();
  assert.equal(bg.visibilityAction({ hidden: true, playing: true, premium: true, enabled: true }), 'keep');
  assert.equal(bg.visibilityAction({ hidden: true, playing: true, premium: false, enabled: false }), 'pause-upsell');
  assert.equal(bg.visibilityAction({ hidden: true, playing: true, premium: true, enabled: false }), 'pause');
  assert.equal(bg.visibilityAction({ hidden: true, playing: false, premium: true, enabled: true }), 'none');
  assert.equal(bg.visibilityAction({ hidden: true, playing: true, premium: true, enabled: true, adActive: true }), 'none');
  assert.equal(bg.visibilityAction({ hidden: false, wasPlaying: true, premium: true, enabled: true }), 'resume');
  assert.equal(bg.visibilityAction({ hidden: false, wasPlaying: true, premium: false, enabled: false }), 'none');
  assert.equal(bg.visibilityAction({ hidden: false, wasPlaying: false, premium: true, enabled: true }), 'none');
});

test('media session position state validated/clamped (no stuck 0:00)', async () => {
  const bg = await bgImport();
  assert.deepEqual(bg.mediaSessionPosition({ duration: 1199, position: 300, playbackRate: 1 }),
    { duration: 1199, position: 300, playbackRate: 1 });
  assert.equal(bg.mediaSessionPosition({ duration: 100, position: 250 }).position, 100);
  assert.equal(bg.mediaSessionPosition({ duration: 100, position: -5 }).position, 0);
  assert.equal(bg.mediaSessionPosition({ duration: 0, position: 5 }), null);
  assert.equal(bg.mediaSessionPosition({ duration: NaN, position: 5 }), null);
  assert.equal(bg.mediaSessionPosition({ duration: 100, position: 5, playbackRate: 0 }).playbackRate, 0); /* v11.4.9: paused rate 0, no extrapolated progress */
});

test('lock-screen seek: live never back, forward = edge, catch-up clamps', async () => {
  const bg = await bgImport();
  assert.equal(bg.mediaSeekTarget({ action: 'seekbackward', live: true, liveEdge: 500, position: 500 }), null);
  assert.equal(bg.mediaSeekTarget({ action: 'seekforward', live: true, liveEdge: 512, position: 480 }), 512);
  assert.equal(bg.mediaSeekTarget({ action: 'seekto', live: true, liveEdge: 512, seekTime: 10 }), 512);
  assert.equal(bg.mediaSeekTarget({ action: 'seekbackward', position: 100, duration: 600, seekOffset: 10 }), 90);
  assert.equal(bg.mediaSeekTarget({ action: 'seekforward', position: 595, duration: 600, seekOffset: 10 }), 600);
  assert.equal(bg.mediaSeekTarget({ action: 'seekto', position: 0, duration: 600, seekTime: 42 }), 42);
  assert.equal(bg.mediaSeekTarget({ action: 'seekto', duration: 600, seekTime: NaN }), null);
  assert.ok(bg.RESUME_RETRY_DELAYS_MS.length >= 3);
  assert.equal(bg.artworkList('https://i.ytimg.com/vi/x/hq.jpg')[0].type, 'image/jpeg');
  assert.equal(bg.artworkList('')[0].src, '/icon-512.png');
});

test('media session handlers wired even paused + retry + help card', () => {
  const v109 = read('client/src/V109.jsx');
  for (const a of ['play', 'pause', 'stop', 'seekto', 'seekbackward', 'seekforward']) {
    assert.match(v109, new RegExp(`set\\('${a}'`), a);
  }
  assert.match(v109, /setPositionState/);
  assert.match(v109, /RESUME_RETRY_DELAYS_MS/);
  assert.match(v109, /pagehide/);
  assert.match(v109, /userPaused/);
  assert.match(v109, /BackgroundPlayHelp/);
  assert.match(v109, /tap <b>▶ Play on the lock screen<\/b>/);
  assert.match(v109, /iOS may still pause YouTube embeds/);
  const mtv = read('client/src/MobileTv.jsx');
  assert.match(mtv, /onSeek:bgSeek/);
  assert.match(mtv, /adActive:!adGateOpen\|\|midAd/);
  assert.match(mtv, /autoPictureInPicture/);
  assert.match(mtv, /webkitSetPresentationMode\('picture-in-picture'\)/);
  assert.match(mtv, /<BackgroundPlayHelp compact \/>/);
  /* No YouTube audio extraction / ToS bypass anywhere in the change. */
  assert.doesNotMatch(v109 + mtv, /yt-dlp|youtube-dl|audio.*extract|extract.*audio/i);
});
