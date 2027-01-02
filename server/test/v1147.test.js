/* Telnexa v11.4.7 — in-app confirm/prompt dialogs replace native
 * window.confirm/window.prompt (auto-cancelled by automated browsers,
 * which blocked house-ad activation, task comments, duplicate removal). */
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..', '..');
const read = (r) => fs.readFileSync(path.join(root, r), 'utf8');
const clientFiles = () => fs.readdirSync(path.join(root, 'client/src'))
  .filter((f) => /\.(jsx?|tsx?)$/.test(f));

test('version 11.4.7 + SW v38 + footer', () => {
  for (const r of ['package.json', 'client/package.json', 'server/package.json']) {
    assert.equal(JSON.parse(read(r)).version, '11.4.9', r);
  }
  assert.match(read('client/public/sw.js'), /telnexa-shell-v41/);
  assert.match(read('server/src/index.js'), /const VERSION = '11\.4\.9'/);
  assert.match(read('server/src/index.js'), /inAppDialogsV1147: true/);
  assert.match(read('client/src/App.jsx'), /v11\.4\.9/);
  assert.match(read('README.md'), /v11\.4\.9/);
});

test('no native confirm/prompt/alert anywhere in client/src', () => {
  for (const f of clientFiles()) {
    const src = read(`client/src/${f}`);
    assert.doesNotMatch(src, /window\.(confirm|prompt|alert)\s*\(/, f);
  }
});

test('confirmDialog module exports promise API + host, mounted once at root', () => {
  const mod = read('client/src/confirmDialog.jsx');
  assert.match(mod, /export function confirmDialog\(/);
  assert.match(mod, /export function promptDialog\(/);
  assert.match(mod, /export function ConfirmDialogHost\(/);
  assert.match(mod, /role="alertdialog"/);
  assert.match(mod, /Escape/); // Esc = cancel
  assert.match(mod, /Enter/); // Enter = confirm/submit
  const main = read('client/src/main.jsx');
  assert.match(main, /<ConfirmDialogHost \/>/);
  assert.equal((main.match(/<ConfirmDialogHost \/>/g) || []).length, 1);
  assert.ok(main.indexOf('v1147.css') > main.indexOf('v1146.css'), 'v1147 css last');
});

test('every former native-dialog site now awaits the in-app dialog', () => {
  const sites = {
    'AdminPanel.jsx': 6, 'AdminV8.jsx': 12, 'AdminV9.jsx': 5,
    'V109.jsx': 4, 'RemoteV1010.jsx': 1, 'App.jsx': 2, 'V112.jsx': 1,
  };
  let total = 0;
  for (const [f, n] of Object.entries(sites)) {
    const src = read(`client/src/${f}`);
    const count = (src.match(/await (confirmDialog|promptDialog)\(/g) || []).length;
    assert.equal(count, n, `${f}: expected ${n} awaited dialogs, got ${count}`);
    assert.match(src, /from '\.\/confirmDialog\.jsx'/, f);
    total += count;
  }
  assert.equal(total, 31); // v11.4.9 added chat/tasks/files dialogs
});

test('house-ad bypass + task comment + duplicate removal use in-app dialog', () => {
  const v109 = read('client/src/V109.jsx');
  assert.equal((v109.match(/await confirmDialog\(`Bypass payment and activate/g) || []).length, 2);
  assert.match(read('client/src/AdminV8.jsx'), /await promptDialog\('Add a comment'\)/);
  assert.match(read('client/src/V112.jsx'), /await confirmDialog\(`Remove \$\{dup\.duplicateCount\} duplicate/);
  // prompt cancel semantics preserved: null -> '' fallback at approval sites
  assert.match(read('client/src/AdminV8.jsx'), /await promptDialog\(approve \? 'Approval note \(optional\)' : 'Reason for rejecting'\) \|\| ''/);
});

test('CSP media-src allows data: in vercel.json and server security.js (video ads not black)', () => {
  assert.match(read('client/vercel.json'), /media-src 'self' data: blob: https:/);
  assert.match(read('server/src/security.js'), /media-src 'self' data: blob: https:/);
});

test('ad player converts data:video creatives to blob URL with non-black fallback', () => {
  const v109 = read('client/src/V109.jsx');
  assert.match(v109, /startsWith\('data:video'\)/);
  assert.match(v109, /URL\.createObjectURL\(new Blob/);
  assert.match(v109, /URL\.revokeObjectURL\(videoSrc\)/);
  assert.match(v109, /onError=\{\(\)=>setVideoError\(true\)\}/);
});

/* ---- v11.4.7 hard fixes: background play + score on screen ---- */
const bgImport = () => import(path.join(root, 'client/src/backgroundPlay.js'));
const stripImport = () => import(path.join(root, 'client/src/liveScoreStrip.js'));

test('background eligibility: premium OR ad-free OR staff, free locked', async () => {
  const bg = await bgImport();
  const future = new Date(Date.now() + 864e5).toISOString();
  assert.equal(bg.backgroundPlayEligibility({ isPremium: true }).reason, 'premium');
  assert.equal(bg.backgroundPlayEligibility({ adFree: { active: true } }).reason, 'ad-free');
  assert.equal(bg.backgroundPlayEligibility({ adFreeUntil: future }).eligible, true);
  assert.equal(bg.backgroundPlayEligibility({ role: 'employee', staffPreset: 'manager' }).reason, 'staff');
  assert.equal(bg.backgroundPlayEligibility({ isManager: true }).eligible, true);
  assert.equal(bg.backgroundPlayEligibility({ role: 'super_admin' }).eligible, true);
  assert.equal(bg.backgroundPlayEligibility({ role: 'user' }).eligible, false);
  assert.equal(bg.backgroundPlayEligibility(null).eligible, false);
  // Owner on free plan but Manager: state ON, not locked.
  const mgr = bg.backgroundPlayState({ user: { role: 'employee', isManager: true } });
  assert.equal(mgr.active, true); assert.match(mgr.label, /ON/);
  assert.equal(bg.backgroundPlayState({ user: { role: 'user' } }).state, 'locked');
  assert.equal(bg.backgroundPlayState({ user: { adFree: { active: true } } }).active, true);
  assert.equal(bg.visibilityAction({ hidden: true, playing: true, eligible: true, enabled: true }), 'keep');
  assert.equal(bg.visibilityAction({ hidden: true, playing: true, eligible: false, enabled: false }), 'pause-upsell');
  assert.deepEqual(bg.RESUME_RETRY_DELAYS_MS, [0, 500, 1500, 3000, 6000]);
  assert.match(bg.SILENT_AUDIO_DATA_URI, /^data:audio\/wav;base64,/);
});

test('keep-alive + MediaSession + PiP wiring present, one helper everywhere', () => {
  const v109 = read('client/src/V109.jsx');
  assert.match(v109, /export function startKeepAlive/);
  assert.match(v109, /export function stopKeepAlive/);
  assert.match(v109, /keepAliveEl\.volume=0\.001/);
  assert.match(v109, /backgroundPlayEligible/);
  const mtv = read('client/src/MobileTv.jsx');
  assert.match(mtv, /bgRef\.current\?\.arm/); // armed inside play tap
  assert.match(mtv, /backgroundPlayEligible\(user\)/); // PiP gate
  assert.match(mtv, /documentPictureInPicture/);
  assert.match(mtv, /webkitSetPresentationMode/);
  assert.match(mtv, /Test background play/);
  assert.match(mtv, /<LiveScoreStrip[\s/>]/); // score on Watch
  assert.match(read('client/src/App.jsx'), /<LiveScoreStrip[\s/>]/); // Home top
  assert.match(read('client/src/Guide.jsx'), /<LiveScoreStrip[\s/>]/); // Guide
});

test('score strip logic: clock format, detail, empty state, polling', async () => {
  const st = await stripImport();
  assert.equal(st.SCORE_POLL_MS, 30000);
  assert.doesNotMatch(st.formatMatchClock('2026-12-31T08:15:00+00:00'), /T\d\d:/);
  assert.match(st.formatMatchClock('2026-12-31T08:15:00+00:00'), /^\d{2}:\d{2}$/);
  assert.equal(st.formatMatchClock("67'"), "67'");
  const line = st.matchDetailLine({ competition: 'Big Bash League', sport: 'cricket', overs: '12.3', clock: '2026-12-31T08:15:00+00:00', summary: 'live' });
  assert.match(line, /Big Bash League/); assert.doesNotMatch(line, /2026-12-31T/);
  assert.equal(st.scoreStripState({ matches: [] }).kind, 'empty');
  assert.equal(st.scoreStripState({ matches: [], enabled: false }).kind, 'off');
  const top = st.pickTopMatch([{ id: 1, status: 'completed' }, { id: 2, status: 'live' }]);
  assert.equal(top.id, 2);
  const v109 = read('client/src/V109.jsx');
  assert.match(v109, /SCORE_POLL_MS/);
  assert.match(v109, /No live match right now/);
  assert.match(v109, /__telnexaVideoPlaying/); // never fight player session
  assert.doesNotMatch(v109, /!matches\.length\)return null/);
});

test('sportScoreSports saved subset expands to all 4, re-restriction sticks', () => {
  const v81 = require('../src/v81');
  const expanded = v81.normalizeGlobalSettings({ v109: { sportScoreSports: ['cricket'] } });
  assert.deepEqual(expanded.v109.sportScoreSports, ['football', 'basketball', 'cricket', 'tennis']);
  const restricted = v81.normalizeGlobalSettings({ v109: { sportScoreSports: ['cricket'], sportScoreSportsV1147: true } });
  assert.deepEqual(restricted.v109.sportScoreSports, ['cricket']);
  assert.match(read('client/src/V109.jsx'), /sportScoreSportsV1147:true/);
});

test('glass design: default glass, classic rollback, normalisation', () => {
  const v81 = require('../src/v81');
  assert.equal(v81.defaultGlobalSettings().ui.design, 'glass');
  assert.equal(v81.normalizeGlobalSettings({}).ui.design, 'glass');
  assert.equal(v81.normalizeGlobalSettings({ ui: { design: 'classic' } }).ui.design, 'classic');
  assert.equal(v81.normalizeGlobalSettings({ ui: { design: 'bogus' } }).ui.design, 'glass');
  assert.equal(v81.publicGlobalSettings({ ui: { design: 'classic' } }).ui.design, 'classic');
});

test('glass CSS fully scoped for real rollback + TV overlap fix + admin control', () => {
  const css = read('client/src/v1147-glass.css');
  // every design rule scoped; only the two overlap bug-fixes unscoped
  const unscoped = css.split('\n').filter((l) => /^[.#a-z]/.test(l) && l.includes('{')
    && !l.includes('data-design'));
  assert.ok(unscoped.every((l) => /tv-fullscreen-hint|tv-info-banner|logo-mark|adm-brand-mark|auth-logo/.test(l)),
    `unscoped glass rules leak into classic: ${unscoped.join(' | ')}`);
  assert.match(css, /html\[data-design="glass"\] \.mtv-bigplay::before/); // play ring
  assert.match(css, /g-aurora/); // ambience
  assert.match(css, /prefers-reduced-motion/);
  assert.match(css, /\.tv-fullscreen-hint\{[^}]*right:18px;top:16px/); // corner hints
  assert.match(read('client/src/main.jsx'), /v1147-glass\.css/);
  assert.match(read('client/src/globalConfig.js'), /dataset\.design/);
  const adm = read('client/src/AdminV8.jsx');
  assert.match(adm, /Design: New Glass \/ Classic \(rollback\)/);
  assert.match(adm, /Roll back to the Classic design/);
  assert.match(read('client/public/sw.js'), /telnexa-shell-v41/);
});

test('logo has no border/box frame anywhere', () => {
  const css = read('client/src/v1147-glass.css');
  assert.match(css, /\.logo-mark:has\(>img\),\.adm-brand-mark\{[^}]*background:transparent!important;border:none!important;box-shadow:none!important/);
  assert.doesNotMatch(read('client/index.html'), /boot-mark\{[^}]*background:linear-gradient/);
});

test('gemini media routing: split, fallback without key, setup doc', async () => {
  const gi = require('../src/geminiImage');
  assert.equal(gi.geminiImageConfigured({}), false);
  assert.equal(gi.mediaAiStatus({}).media.provider, 'gemini');
  assert.equal(gi.mediaAiStatus({}).media.configured, false);
  assert.equal(gi.mediaAiStatus({ GROQ_API_KEY: 'x' }).text.provider, 'groq');
  const noKey = await gi.generateGeminiImage('a logo', {}, { env: {} });
  assert.equal(noKey.ok, false); assert.equal(noKey.reason, 'no_key');
  assert.match(noKey.message, /Gemini key set karo/);
  // mock Gemini success + cache
  let calls = 0;
  const fetchImpl = async () => { calls += 1; return { ok: true, json: async () => ({
    candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png',
      data: Buffer.from('png-bytes').toString('base64') } }] } }] }) }; };
  const env = { GEMINI_API_KEY: 'test-key' };
  const a = await gi.generateGeminiImage('unique logo prompt xyz', { kind: 'logo' }, { env, fetchImpl });
  assert.equal(a.ok, true); assert.equal(a.provider, 'gemini');
  assert.match(a.dataUrl, /^data:image\/png;base64,/);
  const b = await gi.generateGeminiImage('unique logo prompt xyz', { kind: 'logo' }, { env, fetchImpl });
  assert.equal(b.cached, true); assert.equal(calls, 1);
  // paid-tier failure falls back gracefully
  const fail = await gi.generateGeminiImage('another prompt abc', {}, { env,
    fetchImpl: async () => ({ ok: false, status: 403 }) });
  assert.equal(fail.ok, false); assert.match(fail.message, /paid-tier/);
  // text brain prefers Groq over Gemini
  const v105src = read('server/src/v105.js').split('async function callAiBrain')[1];
  assert.ok(v105src.indexOf('env.GROQ_API_KEY') < v105src.indexOf('env.GEMINI_API_KEY'),
    'text AI must try Groq before Gemini');
  assert.match(read('server/src/aiV10.js'), /\/api\/ai\/image/);
  assert.match(read('GEMINI-SETUP.md'), /not on the Gemini API free tier/);
  assert.match(read('server/src/index.js'), /geminiImageConfigured/);
});

test('series grouping messy titles + fixed daily slot + next day', () => {
  const { parseEpisode } = require('../src/episodeSort');
  const { groupSeries, flowForDay, isSeriesChannel } = require('../src/seriesFlow');
  assert.equal(parseEpisode('Taarak Mehta Ep 1778-1780 FULL MOVIE').episode, 1778);
  assert.equal(parseEpisode('Taarak Mehta Ep 1778-1780 FULL MOVIE').episodeEnd, 1780);
  assert.equal(parseEpisode('Maddam Sir एपिसोड 45 भाग 2').episode, 45);
  const shows = [
    { id: 'a2', title: 'Anupamaa Episode 124 Latest Update', createdAt: '2026-12-28T00:00:00Z' },
    { id: 'a1', title: 'Anupamaa Ep 123 | 12 Dec 2026 | Star Plus', createdAt: '2026-12-28T00:00:00Z' },
    { id: 'a3', title: 'Anupamaa Ep 125 Full Episode HD', createdAt: '2026-12-28T00:00:00Z' },
    { id: 'b1', title: 'Doraemon S02E15 Hindi Dubbed', createdAt: '2026-12-28T00:00:00Z' },
    { id: 'b2', title: 'Doraemon S02E16', createdAt: '2026-12-28T00:00:00Z' },
  ];
  const groups = groupSeries(shows);
  assert.equal(groups.length, 2);
  assert.deepEqual(groups.find((g) => g.name === 'Anupamaa').episodes.map((s) => s.id), ['a1', 'a2', 'a3']);
  const ch = { name: 'Star Plus Serials', category: 'Drama', createdAt: '2026-12-28T00:00:00Z' };
  const d1 = flowForDay(ch, shows, new Date('2026-12-31T10:00:00Z'), {});
  const d2 = flowForDay(ch, shows, new Date('2027-01-01T10:00:00Z'), {});
  const s1 = d1.find((f) => f.name === 'Anupamaa');
  const s2 = d2.find((f) => f.name === 'Anupamaa');
  assert.equal(s1.slotTime, s2.slotTime); // same time every day
  assert.notEqual(s1.today.id, s2.today.id); // next episode next day
  assert.equal(s1.tomorrow.id, s2.today.id);
  // slot collisions avoided
  assert.equal(new Set(d1.map((f) => f.slotTime)).size, d1.length);
  // movie/song channels untouched
  assert.equal(isSeriesChannel({ name: 'Bollywood Movies', category: 'Movies' }, shows, {}), false);
  assert.equal(isSeriesChannel({ name: 'Hindi Songs', category: 'Music' }, shows, {}), false);
  assert.equal(flowForDay({ name: 'Bollywood Movies', category: 'Movies' }, shows, new Date(), {}).length, 0);
  assert.equal(flowForDay({ name: 'Hindi Songs', category: 'Music' }, shows, new Date(), {}).length, 0);
  assert.equal(isSeriesChannel(ch, shows, { seriesDailyFlow: false }), false);
  assert.match(read('client/src/Guide.jsx'), /Daily \{programme\.seriesFlow\.slotTime\}/);
});
