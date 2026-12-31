'use strict';
/* v10.10 advanced remote access */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const v = require('../src/v1010');

test('perms: normalize + denial (volume only, no premium, kids only)', () => {
  const p = v.normalizePerms({ channel: false, volume: true, premium: false, kidsOnly: true });
  assert.strictEqual(p.channel, false);
  assert.ok(v.commandDenial(p, { type: 'channelUp' }));
  assert.strictEqual(v.commandDenial(p, { type: 'volumeUp' }), null);
  assert.ok(v.commandDenial(v.normalizePerms({ premium: false }), { type: 'selectChannel' }, { premiumOnly: true }));
  assert.ok(v.commandDenial(p, { type: 'selectChannel' }, { category: 'Movies' }));
  assert.strictEqual(v.commandDenial(v.normalizePerms({ kidsOnly: true }), { type: 'selectChannel' }, { category: 'Kids' }), null);
  assert.ok(v.commandDenial(v.normalizePerms({ guide: false }), { type: 'showGuide' }));
});

test('expiry presets 1h/tonight/7d', () => {
  const now = new Date('2026-12-28T12:00:00Z');
  assert.strictEqual(v.expiryForPreset('1h', now).getTime() - now.getTime(), 3600000);
  assert.strictEqual(v.expiryForPreset('7d', now).getTime() - now.getTime(), 7 * 86400000);
  const tonight = v.expiryForPreset('tonight', now);
  assert.ok(tonight > now && tonight.getTime() - now.getTime() < 86400000);
});

test('lock modes: owner/kids/party/approve denial', () => {
  assert.ok(v.lockDenial('owner', { isOwner: false, cmd: { type: 'volumeUp' } }));
  assert.strictEqual(v.lockDenial('owner', { isOwner: true, cmd: { type: 'volumeUp' } }), null);
  assert.strictEqual(v.lockDenial('kids', { tvLocal: true, cmd: { type: 'channelUp' } }), null);
  assert.ok(v.lockDenial('kids', { isGuest: true, cmd: { type: 'channelUp' } }));
  assert.strictEqual(v.lockDenial('party', { isGuest: true, cmd: { type: 'volumeUp' } }), null);
  assert.ok(v.lockDenial('party', { isGuest: true, cmd: { type: 'play' } }));
  assert.ok(v.lockDenial('approve', { isGuest: true, cmd: { type: 'channelUp' } }));
  assert.strictEqual(v.lockDenial('approve', { isGuest: true, approved: true, cmd: { type: 'channelUp' } }), null);
});

test('scenes presets + commands + schedule due + health + limiter', () => {
  assert.strictEqual(v.SCENE_PRESETS.length, 3);
  const cmds = v.sceneCommands(v.normalizeScene({ name: 'X', volume: 70, quality: '1080' }), 'ch1');
  assert.deepStrictEqual(cmds.map((c) => c.type), ['selectChannel', 'volume', 'setQuality', 'play']);
  assert.strictEqual(cmds[1].volume, 70);
  assert.strictEqual(v.sceneDue({ scheduleTime: '19:30', scheduleDays: [1] },
    { hour: 19, minute: 30, weekday: 1 }), true);
  assert.strictEqual(v.sceneDue({ scheduleTime: '19:30', scheduleDays: [2] },
    { hour: 19, minute: 30, weekday: 1 }), false);
  assert.strictEqual(v.healthQuality(50).label, 'excellent');
  const lim = v.createAttemptLimiter({ max: 3, windowMs: 60000 });
  lim.fail('k'); lim.fail('k');
  assert.strictEqual(lim.fail('k').suspicious, true);
  assert.strictEqual(lim.blocked('k'), true);
  lim.clear('k'); assert.strictEqual(lim.blocked('k'), false);
});

test('client/server wiring strings + version + SW', () => {
  const root = path.join(__dirname, '..', '..');
  const app = fs.readFileSync(path.join(root, 'client/src/App.jsx'), 'utf8');
  const panel = fs.readFileSync(path.join(root, 'client/src/RemoteV1010.jsx'), 'utf8');
  const idx = fs.readFileSync(path.join(root, 'server/src/index.js'), 'utf8');
  assert.ok(app.includes('AdvancedRemote') && app.includes('tv-ping-flash'));
  for (const s of ['Devices &amp; sessions', 'Guest access with permissions', 'Lock mode',
    'Scenes — one tap', 'Touchpad', 'Who did what', 'Find my TV', 'All TVs sync',
    'remote:health-ping', 'guest-qr']) assert.ok(panel.includes(s), s);
  for (const s of ['authorizeCommand', 'pairing code rotates', 'remoteAccess.registerRoutes',
    'runDueScenes', 'advancedRemote: true']) assert.ok(idx.includes(s), s);
  assert.ok(idx.includes("const VERSION = '11.4.7'") || idx.includes('11.4.7'));
  const sw = fs.readFileSync(path.join(root, 'client/public/sw.js'), 'utf8');
  assert.ok(sw.includes('telnexa-shell-v39'));
});

/* Integration against demo server */
const { spawn } = require('child_process');
async function withServer(fn) {
  const port = 4600 + Math.floor(Math.random() * 300);
  const child = spawn(process.execPath, ['src/index.js'], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, PORT: String(port), DATABASE_URL: '', JWT_SECRET: 'test-v1010',
      ADMIN_EMAILS: 'owner@v1010.test' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const base = `http://127.0.0.1:${port}`;
  try {
    for (let i = 0; i < 60; i++) {
      try { const r = await fetch(`${base}/api/ping`); if (r.ok) break; } catch { /* wait */ }
      await new Promise((r) => setTimeout(r, 250));
    }
    // Demo seed finishes just after listen; wait until login works.
    for (let i = 0; i < 40; i++) {
      const r = await fetch(`${base}/api/auth/login`, { method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'demo@example.com', password: 'demo1234' }) });
      if (r.ok) break;
      await new Promise((res) => setTimeout(res, 250));
    }
    await fn(base);
  } finally { child.kill('SIGKILL'); }
}
async function j(base, method, p, body, token) {
  const r = await fetch(base + p, {
    method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, data: await r.json().catch(() => ({})) };
}

test('integration: pairing rotation, devices, grant perms, locks, scenes, audit', async () => {
  await withServer(async (base) => {
    const reg = await j(base, 'POST', '/api/auth/login',
      { email: 'demo@example.com', password: 'demo1234' });
    const token = reg.data.token; assert.ok(token, JSON.stringify(reg.data));
    const tvRes = await j(base, 'POST', '/api/tvs', { name: 'Living Room' });
    const tv = tvRes.data.tv; assert.ok(tv.pairingCode);
    const claim = await j(base, 'POST', '/api/tvs/claim', { pairingCode: tv.pairingCode }, token);
    assert.strictEqual(claim.status, 200, JSON.stringify(claim.data));
    assert.notStrictEqual(claim.data.tv.pairingCode, tv.pairingCode, 'code rotated');
    const tvId = tv.id;
    // rename + devices
    let r = await j(base, 'PATCH', `/api/tvs/${tvId}/rename`, { name: 'Bedroom' }, token);
    assert.strictEqual(r.data.tv.name, 'Bedroom');
    r = await j(base, 'GET', `/api/tvs/${tvId}/devices`, null, token);
    assert.ok(r.data.devices.length >= 1 && r.data.tv.pairingCode);
    // guest grant volume-only, tonight
    r = await j(base, 'POST', `/api/tvs/${tvId}/grants`, {
      name: 'Sam', pin: '1234', preset: 'tonight',
      permissions: { channel: false, volume: true, guide: false, playback: false, premium: false, kidsOnly: false },
    }, token);
    assert.strictEqual(r.status, 201, JSON.stringify(r.data));
    assert.ok(r.data.link.includes('/remote?guest='));
    const gClaim = await j(base, 'POST', '/api/guest/claim',
      { guestCode: r.data.guest.guestCode, pin: '1234', name: 'Sam' });
    assert.strictEqual(gClaim.status, 200, JSON.stringify(gClaim.data));
    assert.strictEqual(gClaim.data.permissions.channel, false);
    const gToken = gClaim.data.token;
    // guest volume ok, channel denied
    r = await j(base, 'POST', `/api/tvs/${tvId}/guest-command`, { type: 'volumeUp' }, gToken);
    assert.strictEqual(r.status, 200, JSON.stringify(r.data));
    r = await j(base, 'POST', `/api/tvs/${tvId}/guest-command`, { type: 'channelUp' }, gToken);
    assert.strictEqual(r.status, 403, JSON.stringify(r.data));
    // party mode: guest play denied, volume ok (grant also denies play)
    r = await j(base, 'POST', `/api/tvs/${tvId}/lock-mode`, { mode: 'party' }, token);
    assert.strictEqual(r.data.lockMode, 'party');
    r = await j(base, 'POST', `/api/tvs/${tvId}/guest-command`, { type: 'play' }, gToken);
    assert.strictEqual(r.status, 403);
    // kids lock + unlock PIN
    r = await j(base, 'POST', `/api/tvs/${tvId}/lock-mode`, { mode: 'kids', kidsPin: '2468' }, token);
    assert.strictEqual(r.status, 200, JSON.stringify(r.data));
    r = await j(base, 'POST', `/api/tvs/${tvId}/guest-command`, { type: 'volumeUp' }, gToken);
    assert.strictEqual(r.status, 403);
    r = await j(base, 'POST', `/api/tvs/${tvId}/kids-unlock`, { pin: '0000' });
    assert.strictEqual(r.status, 401);
    r = await j(base, 'POST', `/api/tvs/${tvId}/kids-unlock`, { pin: '2468' });
    assert.strictEqual(r.status, 200, JSON.stringify(r.data));
    // approve mode: guest blocked until approved
    await j(base, 'POST', `/api/tvs/${tvId}/lock-mode`, { mode: 'approve' }, token);
    r = await j(base, 'POST', `/api/tvs/${tvId}/guest-command`, { type: 'volumeUp' }, gToken);
    assert.strictEqual(r.status, 403);
    // guest requests via owner-created request endpoint needs auth user; use owner token simulate person
    r = await j(base, 'POST', `/api/tvs/${tvId}/requests`, { name: 'Sam', guestId: gClaim.data.tv ? undefined : undefined }, token);
    // scenes preset run
    await j(base, 'POST', `/api/tvs/${tvId}/lock-mode`, { mode: 'off' }, token);
    r = await j(base, 'POST', '/api/remote/scenes/preset/movie-night/run', { tvIds: [tvId] }, token);
    assert.strictEqual(r.status, 200, JSON.stringify(r.data));
    r = await j(base, 'POST', '/api/remote/scenes',
      { name: 'Cricket Night', volume: 65, tvId, scheduleTime: '19:30' }, token);
    assert.strictEqual(r.status, 201, JSON.stringify(r.data));
    // ping tv + health + audit
    r = await j(base, 'POST', `/api/tvs/${tvId}/ping-tv`, { sound: true }, token);
    assert.strictEqual(r.status, 200); assert.ok(r.data.code);
    r = await j(base, 'GET', '/api/remote/health', null, token);
    assert.strictEqual(r.data.ok, true);
    r = await j(base, 'GET', `/api/tvs/${tvId}/remote-audit`, null, token);
    assert.ok(r.data.audit.length >= 3, 'audit entries');
    // revoke all rotates code
    const before = (await j(base, 'GET', `/api/tvs/${tvId}/devices`, null, token)).data.tv.pairingCode;
    r = await j(base, 'POST', `/api/tvs/${tvId}/devices/revoke-all`, {}, token);
    assert.strictEqual(r.status, 200);
    assert.notStrictEqual(r.data.pairingCode, before);
    // health version
    r = await j(base, 'GET', '/api/health');
    assert.strictEqual(r.data.version, '11.4.7');
    assert.strictEqual(r.data.features.advancedRemote, true);
  });
});

/* ---- v10.10 strong ads ---- */
const adsx = require('../src/ads1010');
test('ads lifecycle transitions', () => {
  assert.ok(adsx.canTransition('draft', 'pending_payment'));
  assert.ok(adsx.canTransition('pending_payment', 'active'));
  assert.ok(adsx.canTransition('active', 'paused'));
  assert.ok(adsx.canTransition('paused', 'active'));
  assert.ok(adsx.canTransition('active', 'completed'));
  assert.ok(!adsx.canTransition('draft', 'active'));
  assert.ok(!adsx.canTransition('completed', 'active'));
});
test('ads pacing daily cap + even + daypart', () => {
  assert.strictEqual(adsx.dailyCap({ dailyBudgetGbp: 2 }, { per1000ImpressionsGbp: 5 }), 400);
  assert.strictEqual(adsx.pacingOk({ dailyCapImpressions: 100 }, 100).ok, false);
  assert.strictEqual(adsx.pacingOk({ dailyCapImpressions: 100 }, 50).ok, true);
  assert.ok(adsx.daypartOk(['evening'], 19));
  assert.ok(!adsx.daypartOk(['evening'], 9));
  assert.ok(adsx.daypartOk(['night'], 1));
  assert.ok(adsx.daypartOk([], 3));
});
test('ads viewable + fraud dedupe + creative validation', () => {
  assert.strictEqual(adsx.viewable({ visible: true, watchSec: 2 }), true);
  assert.strictEqual(adsx.viewable({ visible: false, watchSec: 10 }), false);
  assert.strictEqual(adsx.viewable({ visible: true, watchSec: 0 }), false);
  const k1 = adsx.dedupeKey({ adId: 'a', type: 'click', deviceId: 'd1', now: 100000000 });
  const k2 = adsx.dedupeKey({ adId: 'a', type: 'click', deviceId: 'd1', now: 100060000 });
  assert.strictEqual(k1, k2);
  assert.ok(adsx.isDuplicate([{ dedupeKey: k1, counted: true }], k2));
  assert.ok(!adsx.validateCreative({ mediaUrl: 'http://x/ad.png', format: 'skippable' }).ok);
  assert.ok(!adsx.validateCreative({ mediaUrl: 'https://x/ad.mp4', format: 'bumper', creativeMeta: { durationSec: 20 } }).ok);
  assert.ok(adsx.validateCreative({ mediaUrl: 'https://x/ad.png', format: 'skippable', creativeMeta: { width: 1280, height: 720 } }).ok);
});
test('ads stats CTR/CPM/skip/view-through/A-B winner/invoice/csv', () => {
  const ad = { id: 'ad1', title: 'Sale', business: 'Shop', amountGbp: 25, impressions: 5000,
    creativeB: { mediaUrl: 'https://x/b.png' } };
  const events = [];
  for (let i = 0; i < 200; i++) events.push({ adId: 'ad1', type: 'impression', variant: i < 100 ? 'A' : 'B', at: '2026-12-28T10:00:00Z' });
  for (let i = 0; i < 10; i++) events.push({ adId: 'ad1', type: 'click', variant: 'A', at: '2026-12-28T10:00:00Z' });
  for (let i = 0; i < 2; i++) events.push({ adId: 'ad1', type: 'click', variant: 'B', at: '2026-12-28T10:00:00Z' });
  for (let i = 0; i < 50; i++) events.push({ adId: 'ad1', type: 'skip', at: '2026-12-28T10:00:00Z' });
  for (let i = 0; i < 80; i++) events.push({ adId: 'ad1', type: 'complete', at: '2026-12-28T10:00:00Z' });
  const s = adsx.statsFor(ad, events);
  assert.strictEqual(s.impressions, 200); assert.strictEqual(s.ctr, 6);
  assert.strictEqual(s.skipRate, 25); assert.strictEqual(s.viewThroughRate, 40);
  assert.strictEqual(s.ab.winner, 'A');
  assert.ok(adsx.invoiceFor(ad, s).invoiceNumber.startsWith('TLX-AD-'));
  assert.ok(adsx.csvFor(ad, s).includes('TOTAL'));
});
test('ads integration: draft->submit->bypass, viewable/fraud events, invoice/csv, moderation reject', async () => {
  await withServer(async (base) => {
    const boss = await j(base, 'POST', '/api/auth/login', { email: 'demo@example.com', password: 'demo1234' });
    const token = boss.data.token; assert.ok(token);
    let r = await j(base, 'POST', '/api/ads/apply', {
      business: 'Shop', contactName: 'A', contactEmail: 'a@x.com', title: 'Strong Ad',
      mediaUrl: 'data:image/png;base64,iVBORw0KGgo=', impressions: 1000, days: 7,
      dailyCapImpressions: 100, dayparts: ['morning', 'afternoon', 'evening', 'night'],
      draft: true,
    }, token);
    assert.strictEqual(r.status, 201, JSON.stringify(r.data));
    assert.strictEqual(r.data.ad.status, 'draft');
    const adId = r.data.ad.id;
    r = await j(base, 'POST', `/api/ads/${adId}/bypass-payment`, {}, token);
    assert.strictEqual(r.status, 400, 'draft cannot bypass');
    r = await j(base, 'POST', `/api/ads/${adId}/submit`, {}, token);
    assert.strictEqual(r.data.ad.status, 'pending_payment');
    r = await j(base, 'POST', `/api/ads/${adId}/bypass-payment`, {}, token);
    assert.strictEqual(r.status, 200, JSON.stringify(r.data));
    assert.strictEqual(r.data.ad.status, 'active');
    // serve + viewable impression counted, duplicate not, click dedupe
    r = await j(base, 'GET', '/api/ads/serve?placement=preroll');
    assert.ok(r.data.ad, JSON.stringify(r.data));
    const serveToken = r.data.serveToken;
    let e = await j(base, 'POST', `/api/ads/${adId}/event`,
      { type: 'impression', visible: false, watchSec: 0, deviceId: 'dev1', serveToken }, token);
    assert.strictEqual(e.data.counted, false); assert.strictEqual(e.data.reason, 'not_viewable');
    e = await j(base, 'POST', `/api/ads/${adId}/event`,
      { type: 'impression', visible: true, watchSec: 3, deviceId: 'dev1', serveToken }, token);
    assert.strictEqual(e.data.counted, true, JSON.stringify(e.data));
    e = await j(base, 'POST', `/api/ads/${adId}/event`,
      { type: 'impression', visible: true, watchSec: 3, deviceId: 'dev1', serveToken }, token);
    assert.strictEqual(e.data.counted, false); assert.strictEqual(e.data.reason, 'duplicate');
    e = await j(base, 'POST', `/api/ads/${adId}/event`, { type: 'click', deviceId: 'dev1' }, token);
    assert.strictEqual(e.data.counted, true);
    e = await j(base, 'POST', `/api/ads/${adId}/event`, { type: 'click', deviceId: 'dev1' }, token);
    assert.strictEqual(e.data.counted, false, 'click fraud dedupe');
    // stats/invoice/csv
    r = await j(base, 'GET', `/api/ads/${adId}/stats`, null, token);
    assert.strictEqual(r.data.stats.impressions, 1);
    assert.strictEqual(r.data.stats.clicks, 1);
    r = await j(base, 'GET', `/api/ads/${adId}/invoice`, null, token);
    assert.ok(r.data.invoice.invoiceNumber);
    const csv = await fetch(`${base}/api/ads/${adId}/stats.csv`,
      { headers: { authorization: `Bearer ${token}` } });
    assert.ok((await csv.text()).includes('TOTAL'));
    // creative validation blocks http + long bumper
    r = await j(base, 'POST', '/api/ads/apply', {
      business: 'X', title: 'Bad', mediaUrl: 'http://x/ad.png', impressions: 1000,
    }, token);
    assert.strictEqual(r.status, 400);
    // moderation reject with reason + credit note flag
    r = await j(base, 'PATCH', `/api/admin/ads/${adId}`,
      { status: 'refund_flagged', reason: 'Advertiser dispute', creditAmountGbp: 5 }, token);
    assert.strictEqual(r.status, 200, JSON.stringify(r.data));
    assert.strictEqual(r.data.ad.creditNote.amountGbp, 5);
    // v11.4.6 attack 08: unsigned/forged webhook is rejected outright
    // (signature secret not configured in tests = fail closed).
    const wh = { id: 'evt_test_1', type: 'checkout.session.completed', data: { object: { id: 'cs_1' } } };
    let w = await j(base, 'POST', '/api/ads/webhook', wh);
    assert.ok([400, 503].includes(w.status), `forged webhook rejected, got ${w.status}`);
    assert.notStrictEqual(w.data.received, true);
  });
});
test('pre-roll sequencing: ad first, premium instant, countdown', () => {
  assert.deepStrictEqual(
    adsx.prerollGate({ premium: false, adDone: false }).startMain, false);
  assert.strictEqual(adsx.prerollGate({ premium: false, adDone: false }).reason, 'ad_first');
  assert.strictEqual(adsx.prerollGate({ premium: true, adDone: false }).startMain, true);
  assert.strictEqual(adsx.prerollGate({ premium: false, adDone: true }).startMain, true);
  const c = adsx.adCountdown({ format: 'skippable', elapsedSec: 3, skipAfterSec: 5 });
  assert.strictEqual(c.skippable, false); assert.strictEqual(c.skipInSec, 2);
  assert.ok(c.message.includes('Your video will start after ad'));
  assert.strictEqual(adsx.adCountdown({ format: 'skippable', elapsedSec: 5 }).skippable, true);
  assert.strictEqual(adsx.adCountdown({ format: 'bumper', elapsedSec: 5 }).skippable, false);
  const fs2 = require('fs'); const path2 = require('path');
  const root2 = path2.join(__dirname, '..', '..');
  const mobile = fs2.readFileSync(path2.join(root2, 'client/src/MobileTv.jsx'), 'utf8');
  const app2 = fs2.readFileSync(path2.join(root2, 'client/src/App.jsx'), 'utf8');
  const v109c = fs2.readFileSync(path2.join(root2, 'client/src/V109.jsx'), 'utf8');
  assert.ok(mobile.includes('adGateOpen') && mobile.includes('do not load main video'));
  assert.ok(app2.includes('Pre-roll gate') && app2.includes('adGateOpen'));
  assert.ok(v109c.includes('Your video will start after ad'));
});
