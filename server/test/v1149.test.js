/* Telnexa v11.4.9 — YouTube-link ads, image+audio ads, premium ad
   UI, PIN eye + keypad on every device, retention cleanup fix.
   Dhruvin: "jo ad ki link hum YouTube se add karte hain wo nahi
   chal rahi", image ad par audio option, PIN eye toggle. */
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..', '..');
const read = (r) => fs.readFileSync(path.join(root, r), 'utf8');
const adsx = require('../src/ads1010');
const creativeImport = () => import(path.join(root, 'client/src/adCreative.js'));

test('version 11.4.9 + SW v41 + footer + health flags', () => {
  for (const r of ['package.json', 'client/package.json', 'server/package.json']) {
    assert.equal(JSON.parse(read(r)).version, '11.4.9', r);
  }
  assert.match(read('client/public/sw.js'), /telnexa-shell-v41/);
  assert.match(read('server/src/index.js'), /const VERSION = '11\.4\.9'/);
  assert.match(read('server/src/index.js'), /youtubeAdsV1149: true/);
  assert.match(read('server/src/index.js'), /imageAudioAdsV1149: true/);
  assert.match(read('server/src/index.js'), /pinEyeKeypadV1149: true/);
  assert.match(read('client/src/App.jsx'), /v11\.4\.9/);
  assert.match(read('README.md'), /v11\.4\.9/);
});

test('YouTube link classifies as youtube creative (root-cause fix)', async () => {
  const urls = [
    'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    'https://youtu.be/dQw4w9WgXcQ?t=3',
    'https://www.youtube.com/shorts/dQw4w9WgXcQ',
    'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ',
    'https://m.youtube.com/watch?feature=share&v=dQw4w9WgXcQ',
  ];
  for (const u of urls) {
    assert.equal(adsx.youtubeVideoId(u), 'dQw4w9WgXcQ', u);
    // even when the form declared image (the old broken state)
    assert.deepEqual(adsx.classifyAdMedia(u, 'image'),
      { mediaType: 'youtube', youtubeVideoId: 'dQw4w9WgXcQ' }, u);
  }
  assert.equal(adsx.classifyAdMedia('https://x.test/ad.mp4', 'image').mediaType, 'video');
  assert.equal(adsx.classifyAdMedia('data:video/mp4;base64,AAAA', 'image').mediaType, 'video');
  assert.equal(adsx.classifyAdMedia('https://x.test/ad.png', 'video').mediaType, 'image');
  assert.equal(adsx.classifyAdMedia('data:image/png;base64,AAAA', 'video').mediaType, 'image');
  const c = await creativeImport();
  for (const u of urls) assert.equal(c.youtubeVideoId(u), 'dQw4w9WgXcQ', u);
  assert.match(c.youtubeEmbedUrl('dQw4w9WgXcQ', 'https://example.test'),
    /youtube-nocookie\.com\/embed\/dQw4w9WgXcQ\?.*autoplay=1.*mute=1.*enablejsapi=1/);
});

test('server normalizes + serves youtube/audio fields, heals old ads', () => {
  const routes = read('server/src/v109routes.js');
  assert.match(routes, /classifyAdMedia\(ad\.mediaUrl, ad\.mediaType\)/);
  assert.match(routes, /Object\.assign\(fresh, adsx\.classifyAdMedia/); // serve-time heal
  assert.match(routes, /audioUrl: o\.audioUrl/); // house ads
  assert.match(routes, /youtubeVideoId: ad\.creativeB\.youtubeVideoId/); // A/B variant
  const v109 = read('server/src/v109.js');
  assert.match(v109, /\['image','video','youtube'\]/);
  assert.match(v109, /o\.audioUrl=str\(b\.audioUrl/);
});

test('image+audio validation: caps, type, image-only', () => {
  const base = { mediaUrl: 'https://x.test/ad.png', mediaType: 'image' };
  assert.equal(adsx.validateCreative({ ...base, audioUrl: 'data:audio/mpeg;base64,AAAA' }).ok, true);
  assert.equal(adsx.validateCreative({ ...base, audioUrl: 'https://x.test/voice.mp3' }).ok, true);
  assert.equal(adsx.validateCreative({ ...base, audioUrl: 'http://x.test/voice.mp3' }).ok, false);
  assert.equal(adsx.validateCreative({ ...base, audioUrl: 'data:image/png;base64,AAAA' }).ok, false);
  assert.equal(adsx.validateCreative({
    mediaUrl: 'https://x.test/ad.mp4', mediaType: 'video', audioUrl: 'https://x.test/v.mp3',
  }).ok, false);
  const big = 'data:audio/mpeg;base64,' + 'A'.repeat(8 * 1024 * 1024);
  assert.equal(adsx.validateCreative({ ...base, audioUrl: big }).ok, false);
  // YouTube creative passes creative validation
  assert.equal(adsx.validateCreative({
    mediaUrl: 'https://youtu.be/dQw4w9WgXcQ', mediaType: 'youtube',
  }).ok, true);
});

test('ad duration + skip rules like YouTube', async () => {
  const c = await creativeImport();
  assert.equal(c.adDurationSec({ format: 'bumper', mediaType: 'youtube', mediaDurationSec: 30 }), 6);
  assert.equal(c.adDurationSec({ mediaType: 'youtube', mediaDurationSec: 42 }), 42);
  assert.equal(c.adDurationSec({ mediaType: 'youtube', mediaDurationSec: 300 }), 60);
  assert.equal(c.adDurationSec({ mediaType: 'image' }), 15);
  assert.equal(c.adDurationSec({ mediaType: 'image', hasAudio: true, audioDurationSec: 12 }), 12);
  assert.equal(c.adDurationSec({ mediaType: 'image', hasAudio: true, audioDurationSec: 90 }), 30);
  assert.deepEqual(c.adSkipState({ elapsedSec: 3, skipAfterSec: 5 }), { canSkip: false, skipInSec: 2 });
  assert.deepEqual(c.adSkipState({ elapsedSec: 5, skipAfterSec: 5 }), { canSkip: true, skipInSec: 0 });
  assert.equal(c.adSkipState({ format: 'bumper', elapsedSec: 6 }).canSkip, false);
});

test('AdPlayer embeds YouTube, plays image audio, never traps viewer', () => {
  const v = read('client/src/V109.jsx');
  assert.match(v, /loadYouTubeApi/);
  assert.match(v, /youtube-nocookie\.com/);
  assert.match(v, /onStateChange.*finishRef\.current\('complete'\)/s);
  assert.match(v, /data-ad-type=\{mediaType\}/);
  assert.match(v, /v1149-ad-badge">Ad</);
  assert.match(v, /Skip Ad ⏭/);
  assert.match(v, /Tap for sound/);
  assert.match(v, /<audio ref=\{audioRef\}/);
  assert.match(v, /videoError.*setTimeout\(\(\) => finishRef\.current\('complete'\), 3000\)/s);
  // Advertise form: type picker, YouTube detect, audio upload/link
  assert.match(v, /▶️ YouTube link/);
  assert.match(v, /YouTube ad detected/);
  assert.match(v, /Add audio to this image/);
  assert.match(v, /accept="audio\/\*"/);
  assert.match(v, /uploadAudio/);
});

test('CSP allows YouTube embed + data/blob audio-video', () => {
  for (const f of ['client/vercel.json', 'server/src/security.js']) {
    const src = read(f);
    assert.match(src, /media-src 'self' data: blob: https:/, f);
    assert.match(src, /frame-src https:\/\/www\.youtube\.com https:\/\/www\.youtube-nocookie\.com/, f);
    assert.match(src, /script-src[^"]*https:\/\/www\.youtube\.com/, f);
  }
});

test('PIN eye toggle + keypad on gate and settings, all devices', () => {
  const v = read('client/src/V113.jsx');
  assert.match(v, /export function PinInput/);
  assert.match(v, /type=\{show \? 'text' : 'password'\}/);
  assert.match(v, /aria-label=\{show \? 'Hide PIN' : 'Show PIN'\}/);
  assert.match(v, /pin-keypad/);
  assert.match(v, /inputMode="numeric"/);
  assert.equal((v.match(/<PinInput /g) || []).length, 2); // gate + profile settings
  const css = read('client/src/v1149.css');
  assert.match(css, /\.pin-eye\{/);
  assert.match(css, /\.pin-key\{[^}]*min-height:56px/);
  assert.match(css, /@media \(max-width:560px\)/);
  assert.match(css, /html\[data-design="glass"\] \.v1149-ad/); // glass scoped
  assert.match(read('client/src/main.jsx'), /import '\.\/v1149\.css'/);
  // routes still gated both places
  const app = read('client/src/App.jsx');
  assert.match(app, /path="\/advertise" element=\{<PinGate/);
  assert.match(app, /path="\/studio" element=\{<PinGate/);
});

test('retention cleanup: no param for placeholder-less SQL', () => {
  const store = read('server/src/store.js');
  assert.match(store, /sql\.includes\('\$1'\) \? \[days\] : \[\]/);
});

test('live score pin/unpin: pinned everywhere, unpinned Home only', async () => {
  const s = await import(path.join(root, 'client/src/liveScoreStrip.js'));
  assert.equal(s.scorePinned(null), true); // default pinned
  assert.equal(s.scorePinned('1'), true);
  assert.equal(s.scorePinned('0'), false);
  for (const surface of ['home', 'watch', 'guide']) {
    assert.equal(s.scoreStripVisible({ pinned: true, surface }), true, surface);
  }
  assert.equal(s.scoreStripVisible({ pinned: false, surface: 'home' }), true);
  assert.equal(s.scoreStripVisible({ pinned: false, surface: 'watch' }), false);
  assert.equal(s.scoreStripVisible({ pinned: false, surface: 'guide' }), false);
  const v = read('client/src/V109.jsx');
  assert.match(v, /score-pin-btn/);
  assert.match(v, /localStorage\.setItem\(SCORE_PIN_KEY/);
  assert.match(read('client/src/Guide.jsx'), /LiveScoreStrip surface="guide"/);
  assert.match(read('client/src/MobileTv.jsx'), /LiveScoreStrip surface="watch"/);
  assert.match(read('server/src/index.js'), /scorePinV1149: true/);
});

test('v11.4.9 device upload: 50GB chunk plan, resume, validation, R2 multipart routes', () => {
  const vu = require('../src/videoUpload');
  assert.equal(vu.MAX_BYTES, 50 * 1024 * 1024 * 1024);
  const plan = vu.planChunks(50 * 1024 * 1024 * 1024);
  assert.ok(plan.partCount <= 10000, 'S3 multipart part limit');
  assert.equal(plan.parts.at(-1).end, plan.size);
  const small = vu.planChunks(40 * 1024 * 1024, 16 * 1024 * 1024);
  assert.equal(small.partCount, 3);
  assert.deepEqual(vu.missingParts(small, [1, 3]).map((p) => p.partNumber), [2]);
  assert.match(vu.validateUpload({ fileName: 'a.mkv', size: 10, contentType: 'video/x-matroska' }).error, /MP4/);
  assert.match(vu.validateUpload({ fileName: 'a.mp4', size: vu.MAX_BYTES + 1, contentType: 'video/mp4' }).error, /50GB/);
  assert.equal(vu.validateUpload({ fileName: 'a.mp4', size: 100, contentType: 'video/mp4' }).ext, 'mp4');
  const st = vu.statusPayload();
  assert.match(st.storageNote, /10GB|R2/);
  const src = read('server/src/videoUpload.js');
  for (const r of ['/status', '/init', '/part-url', '/complete', '/abort']) assert.ok(src.includes(r), r);
  assert.match(src, /r2_not_configured/); assert.match(src, /r2_guard/);
  assert.match(src, /presignedUrl/); assert.doesNotMatch(src, /v8Create\('shows'/);
  const client = read('client/src/videoUpload.js');
  assert.match(client, /missingParts/); assert.match(client, /localStorage/);
  assert.match(client, /pause\(\)/); assert.match(client, /cancel/);
  const app = read('client/src/App.jsx');
  assert.match(app, /Upload from this device/);
  assert.match(app, /Only upload content you own/);
  assert.match(app, /embed-shielded/);
  const ms = read('server/src/mediaStorage.js');
  assert.match(ms, /presignedUrl/); assert.match(ms, /UNSIGNED-PAYLOAD/);
  const store = read('server/src/store.js');
  assert.match(store, /video_uploads/);
});

test('v11.4.9 Advertise on PC + advanced Admin Ads', () => {
  const css = read('client/src/v1149.css');
  assert.match(css, /a\[href="\/advertise"\]/);
  assert.match(css, /\.nav-links\{overflow:visible/);
  const v109 = read('client/src/V109.jsx');
  for (const t of ['Ad campaigns — advanced', 'Export CSV', 'House ads', 'Advertiser ads',
    'Pending approvals', 'Top campaigns by impressions', 'Edit campaign',
    'nothing auto-approves', 'ad-preview-frame']) assert.ok(v109.includes(t), t);
  const routes = read('server/src/v109routes.js');
  assert.match(routes, /advanced Admin Ads edit/);
  assert.match(routes, /dailyCapImpressions/);
});

test('v11.4.9 face scan self-hosted (CSP root cause), descriptor-only, bypass intact', () => {
  const face = read('client/src/face.js');
  assert.match(face, /\/face\/face-api\.js/);
  assert.match(face, /\/face\/model/);
  assert.doesNotMatch(face, /cdn\.jsdelivr/);
  assert.match(face, /isSecureContext/);
  assert.match(face, /facingMode: \{ ideal: 'user' \}/);
  const fs = require('fs'); const path = require('path');
  for (const f of ['face-api.js', 'model/tiny_face_detector_model.bin',
    'model/face_landmark_68_model.bin', 'model/face_recognition_model.bin',
    'model/tiny_face_detector_model-weights_manifest.json',
    'model/face_landmark_68_model-weights_manifest.json',
    'model/face_recognition_model-weights_manifest.json']) {
    const full = path.join(__dirname, '..', '..', 'client', 'public', 'face', f);
    assert.ok(fs.existsSync(full) && fs.statSync(full).size > 1000, f);
  }
  const v8 = read('server/src/adminV8.js');
  assert.match(v8, /face_not_enrolled/); assert.match(v8, /face_mismatch/);
  assert.match(v8, /super admin is\s*\n?\s*\* exempt|isEmployee\(me\)/);
  const v9r = read('server/src/adminV9.js');
  assert.match(v9r, /clock\/bypass-grant/); assert.match(v9r, /clock\/bypass-use/);
  assert.match(read('server/src/index.js'), /faceSelfHostedV1149: true/);
  assert.match(read('server/src/index.js'), /deviceUploadV1149: true/);
});

test('v11.4.9 versions page + admin toggle default off', () => {
  const v = require('../src/versions');
  assert.equal(v.VERSION_HISTORY[0].version, '11.4.9');
  assert.ok(v.VERSION_HISTORY.some((x) => x.version === '11.4.7'));
  assert.ok(v.VERSION_HISTORY.every((x) => x.date && x.title && x.details.length));
  const src = read('server/src/versions.js');
  assert.match(src, /showVersionsToUsers === true/);
  assert.match(src, /versions_hidden/);
  const client = read('client/src/Versions.jsx');
  assert.match(client, /Show version history to users/);
  assert.match(client, /Current live version/);
  assert.match(read('client/src/App.jsx'), /path="\/versions"/);
  assert.match(read('client/src/AdminPanel.jsx'), /VersionsAdmin/);
});

test('v11.4.9 staff files view/download/print accurate', () => {
  const srv = read('server/src/adminV9.js');
  assert.match(srv, /files\/:id\/content/);
  assert.match(srv, /filename\*=UTF-8/);
  assert.match(srv, /attachment.*inline|mode === 'download' \? 'attachment' : 'inline'/);
  assert.match(srv, /application\/pdf/);
  assert.match(srv, /folderVisible/);
  const client = read('client/src/AdminV9.jsx');
  assert.match(client, /staffFileAction/);
  assert.match(client, /👁 View/); assert.match(client, /⬇ Download/); assert.match(client, /🖨 Print/);
  assert.doesNotMatch(client, /download=\{f\.name\}/);
});

test('v11.4.9 bills totals, finance summary, QR token verify', () => {
  const f = require('../src/finance');
  const t = f.billTotals([{ name: 'Ad', qty: 2, rate: 50 }, { name: 'Design', qty: 1, rate: 25 }],
    { taxPct: 20, discount: 10 });
  assert.equal(t.subtotal, 125); assert.equal(t.tax, 25); assert.equal(t.total, 140);
  assert.equal(f.billStatus({ status: 'pending', dueDate: '2020-01-01' }), 'overdue');
  assert.equal(f.billStatus({ status: 'paid', dueDate: '2020-01-01' }), 'paid');
  const s = f.financeSummary([
    { type: 'income', amount: 100, date: '2027-01-05', category: 'Ads' },
    { type: 'expense', amount: 40, date: '2027-01-06', category: 'Hosting' }],
    [{ status: 'paid', total: 140 }, { status: 'pending', total: 60 }], 25);
  assert.equal(s.profit, 60); assert.equal(s.billsPaid, 140); assert.equal(s.adsRevenue, 25);
  assert.equal(s.byMonth[0].month, '2027-01');
  const tok = f.idToken('user-123');
  assert.equal(f.verifyIdToken(tok), 'user-123');
  assert.equal(f.verifyIdToken(tok.slice(0, -2) + 'xx'), null);
  assert.equal(f.verifyIdToken('garbage'), null);
  const client = read('client/src/Finance.jsx');
  for (const x of ['Bills management', 'Financial management', 'Print / PDF bill',
    'STAFF ID', 'Scan QR to verify', 'printDocument', 'Telnexa ID verification']) {
    assert.ok(client.includes(x), x);
  }
  assert.match(read('server/src/permissions.js'), /bills\.manage/);
  assert.match(read('server/src/permissions.js'), /finance\.manage/);
  assert.match(read('client/src/App.jsx'), /\/verify\/:token/);
  const srv = read('server/src/finance.js');
  assert.doesNotMatch(srv, /salary|passwordHash|face.*descriptor/);
});

test('v11.4.9 multi-member tasks + ID card popup', () => {
  const srv = read('server/src/adminV8.js');
  assert.match(srv, /memberIds/);
  assert.match(srv, /legacy assignee migrates into members/);
  assert.match(srv, /Added to a task/);
  assert.match(srv, /\(t\.memberIds \|\| \[\]\)\.includes\(me\.id\)/);
  const client = read('client/src/AdminV8.jsx');
  for (const x of ['task-board', 'My tasks', 'Members (add one or many)',
    'Search members to add', 'Edit / members', 'OVERDUE']) assert.ok(client.includes(x), x);
  const fin = read('client/src/Finance.jsx');
  for (const x of ['Open ID card — share / download / print', 'Flip card',
    'navigator.share', 'Download PNG', 'Copy verify link', 'idcard-popup']) {
    assert.ok(fin.includes(x), x);
  }
});

test('v11.4.9 premium packages + premium chat features', () => {
  const pkg = require('../src/packages');
  const n = pkg.normalizePackage({ name: 'Yearly', price: 39.999, durationDays: 365,
    allowances: { devices: 5, discountPct: 150 } });
  assert.equal(n.price, 40); assert.equal(n.allowances.devices, 5);
  assert.equal(n.allowances.discountPct, 100);
  assert.equal(pkg.SEED.name, 'Premium Monthly');
  const fin = read('client/src/Finance.jsx');
  assert.match(fin, /Generate new package/);
  assert.match(fin, /Edit price \/ allowances/);
  assert.match(read('client/src/Premium.jsx'), /premium-packages/);
  const chat = read('server/src/adminV8.js');
  for (const x of ['replyTo', 'reactions', 'mentions', 'chat/messages/:id/react',
    'Only your own messages can be edited']) assert.ok(chat.includes(x), x);
  const client = read('client/src/AdminV8.jsx');
  for (const x of ['chat-bubble', 'Search in this chat', 'Voice note', 'chat-date-sep', '↩ Reply']) {
    assert.ok(client.includes(x), x);
  }
});

test('v11.4.9 staff files any-type + secure sharing', () => {
  const srv = read('server/src/adminV9.js');
  assert.match(srv, /ANY file kind allowed/);
  assert.match(srv, /executableWarning/);
  assert.match(srv, /share_denied/);
  assert.match(srv, /fileshare:/);
  assert.match(srv, /Only admin can make a file public/);
  const client = read('client/src/AdminV9.jsx');
  for (const x of ['Any file from device', 'FilePreview', 'Share “', 'secure link copied',
    'will NOT work for anyone else']) assert.ok(client.includes(x), x);
});
