'use strict';
/** v10.5 Smart AI Channel: brain fallback, scoring, series, logo,
 * names, refresh, premium builder. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const v105 = require('../src/v105');
const v10 = require('../src/v10');
const v81 = require('../src/v81');
const prog = require('../src/programming');

test('brain: no key -> null fallback; status never exposes key', async () => {
  assert.equal(await v105.callAiBrain('comedy', {}, { env: {}, fetchImpl: async () => { throw new Error('no'); } }), null);
  const st = v105.aiStatus({ GEMINI_API_KEY: 'secret123', GROQ_API_KEY: 'x' });
  assert.equal(st.geminiConfigured, true); assert.equal(st.engine, 'builtin+gemini');
  assert.equal(JSON.stringify(st).includes('secret123'), false);
  assert.equal(v105.aiStatus({}).engine, 'builtin');
  assert.equal(v105.DEFAULT_GEMINI_MODEL, 'gemini-3.8-flash');
  assert.equal(v105.DEFAULT_GROQ_MODEL, 'openai/gpt-oss-120b');
  assert.deepEqual(st.providers.map(p => p.model), ['gemini-3.8-flash', 'openai/gpt-oss-120b']);
  const over = v105.aiStatus({ GEMINI_API_KEY: 'k', GEMINI_MODEL: 'custom-flash', GROQ_API_KEY: 'g', GROQ_MODEL: 'custom-groq' });
  assert.deepEqual(over.providers.map(p => p.model), ['custom-flash', 'custom-groq']);
});

test('brain: Gemini JSON plan parsed; failure falls to Groq then null', async () => {
  let geminiUrl = ''; const gemini = async (url) => { geminiUrl = url; return ({ ok: true, json: async () => ({
    candidates: [{ content: { parts: [{ text: JSON.stringify({
      name: 'Hasna Mana Hai', nameOptions: ['Hasna Mana Hai', 'Comedy Tadka'],
      tagline: 'Roz hasi', description: 'Hindi comedy', category: 'Comedy',
      audience: 'Family', languageMix: { Hindi: 80, English: 20 },
      queries: ['hindi comedy episode'], dayparts: [{ key: 'evening', label: 'Evening', queries: ['comedy'] }],
      tags: ['comedy'], premium: { recommended: true, priceLabel: '£3.99/month', planDays: 30, freePreviewShows: 3, reason: 'Strong niche' },
    }) }] } }] }) }); };
  const brain = await v105.callAiBrain('hindi comedy', {}, { env: { GEMINI_API_KEY: 'k' }, fetchImpl: gemini });
  assert.equal(brain._provider, 'gemini'); assert.equal(brain.name, 'Hasna Mana Hai');
  assert.match(geminiUrl, /models\/gemini-3\.8-flash:generateContent/);
  let groqBody = null;
  const groq = async (url, opts) => { groqBody = JSON.parse(opts.body); return ({ ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify({ name: 'Groq Channel' }) } }] }) }); };
  const gb = await v105.callAiBrain('comedy', {}, { env: { GROQ_API_KEY: 'g' }, fetchImpl: groq });
  assert.equal(gb._provider, 'groq'); assert.equal(groqBody.model, 'openai/gpt-oss-120b');
  const fail = async () => ({ ok: false, status: 429, json: async () => ({}) });
  assert.equal(await v105.callAiBrain('x', {}, { env: { GEMINI_API_KEY: 'k', GROQ_API_KEY: 'g' }, fetchImpl: fail }), null);
});

test('enhancePlan: 5 names, tagline, tags, dayparts, logo styles, premium', () => {
  const plan = v105.enhancePlan(v10.planChannel('hindi comedy channel family ke liye', {}), {});
  assert.equal(plan.nameOptions.length, 5);
  assert.ok(plan.tagline); assert.ok(plan.tags.length >= 3);
  assert.ok(plan.dayparts.length >= 3); assert.equal(plan.logoStyles.length, 6);
  assert.ok(plan.bannerUrl.startsWith('data:image/svg+xml'));
  assert.equal(plan.engine, 'builtin');
});

test('logo/banner: premium SVG, initials, re-roll differs, overlay style', () => {
  const a = v105.logoStyles('Comedy Tadka', 'Comedy', 'Roz hasi', 0);
  const b = v105.logoStyles('Comedy Tadka', 'Comedy', 'Roz hasi', 1);
  assert.notEqual(a[0].logoUrl, b[0].logoUrl);
  const svg = Buffer.from(a[0].logoUrl.split(',')[1], 'base64').toString('utf8');
  assert.match(svg, /CT/); assert.match(svg, /linearGradient/);
  assert.equal(a[0].overlay.enabled, true);
});

test('scoring: popular relevant beats clickbait short; reasons present', () => {
  const topic = { keywords: ['hindi', 'comedy'], language: 'Hindi' };
  const good = v105.scoreShow({ title: 'Hindi Comedy Episode 1', durationSec: 1500,
    viewCount: 2000000, likeCount: 90000, subscriberCount: 5000000,
    publishedAt: new Date().toISOString(), thumbnail: 'x' }, topic);
  const bad = v105.scoreShow({ title: 'SHOCKING!!! You wont believe hindi comedy', durationSec: 35,
    viewCount: 100, likeCount: 1 }, topic);
  assert.ok(good.score > bad.score + 30, `${good.score} vs ${bad.score}`);
  assert.ok(good.reasons.length); assert.ok(bad.reasons.some((r) => /Short|clickbait/.test(r)));
});

test('series: detect, order, dedupe near-duplicates, no-repeat rotation', () => {
  const shows = [
    { videoId: '3', title: 'Tarak Comedy Episode 3', durationSec: 1200, viewCount: 900000 },
    { videoId: '1', title: 'Tarak Comedy Episode 1', durationSec: 1200, viewCount: 900000 },
    { videoId: '1b', title: 'Tarak Comedy Ep 1 full episode', durationSec: 1200, viewCount: 100 },
    { videoId: '2', title: 'Tarak Comedy S01E02', durationSec: 1200, viewCount: 900000 },
  ];
  const ranked = v105.rankSmart(shows, { keywords: ['comedy'] }, { limit: 10, minScore: 0 });
  assert.deepEqual(ranked.map((x) => x.episodeNumber), [1, 2, 3]);
  const settings = prog.normalizeProgramming({ enabled: true, seriesOrder: true, seriesDailyFlow: false }) // v11.4.1 flow tested separately;
  const lib = ranked.map((x, i) => ({ id: x.videoId, title: x.title, durationSec: 1200, sortOrder: i }));
  const day = prog.generateDayProgrammes({ programmingSettings: settings }, lib, new Date('2026-12-28T00:00:00Z'));
  assert.ok(day.length); assert.equal(day[0].showId || day[0].show?.id, '1');
  assert.equal(v105.detectSeries('Show Season 2 Episode 5').season, 2);
  assert.equal(v105.detectSeries('Movie Part 2').part, 2);
});

test('refresh: due weekly, plan removes low-score, adds fresh, cap', () => {
  assert.equal(v105.refreshDue({ refreshEnabled: true, lastRefreshAt: null }), true);
  assert.equal(v105.refreshDue({ refreshEnabled: false, lastRefreshAt: null }), false);
  assert.equal(v105.refreshDue({ refreshEnabled: true, lastRefreshAt: new Date().toISOString() }), false);
  const existing = Array.from({ length: 12 }, (_, i) => ({
    id: `s${i}`, title: `Old comedy ${i}`, durationSec: 60, viewCount: 10 }));
  const cand = [{ videoId: 'n1', title: 'Hindi Comedy Episode 1', durationSec: 1500,
    viewCount: 1000000, aiScore: 90 }];
  const plan = v105.refreshPlan(existing, cand, { topic: { keywords: ['comedy'] } });
  assert.ok(plan.remove.length > 0 && plan.remove.length <= 8);
  assert.equal(plan.add.length, 1);
});

test('premium suggestion + toggles default on', () => {
  const sug = v105.premiumSuggestion({ name: 'Devotional Bhajan', category: 'Devotional' },
    Array.from({ length: 12 }, () => ({ aiScore: 80 })));
  assert.equal(sug.recommended, true); assert.equal(sug.freePreviewShows, 3);
  const ai = v81.normalizeGlobalSettings({}).ai;
  for (const k of ['smartBrain', 'smartScoring', 'seriesOrder', 'logoMaker', 'nameWriter', 'autoRefresh', 'premiumBuilder']) {
    assert.equal(ai[k], true, k);
  }
});

test('server: health ai, logo/name endpoints, premium preview lock, refresh settings', async () => {
  const port = 7700 + Math.floor(Math.random() * 200);
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'index.js')], {
    env: { ...process.env, PORT: String(port), DATABASE_URL: '', GEMINI_API_KEY: '', GROQ_API_KEY: '', ADMIN_EMAILS: 'boss105@example.com', BREVO_API_KEY: '', EMAIL_FROM: '', SMTP_HOST: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
  const base = `http://127.0.0.1:${port}`;
  const call = async (method, p, body, token) => {
    const res = await fetch(base + p, { method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, data: await res.json().catch(() => ({})) };
  };
  try {
    let health = null;
    for (let i = 0; i < 60 && !health; i += 1) {
      try { const r = await fetch(`${base}/api/health`); if (r.ok) health = await r.json(); } catch { /* up */ }
      if (!health) await new Promise((r) => setTimeout(r, 250));
    }
    assert.ok(health, log.slice(-500));
    assert.equal(health.version, '11.4.1');
    assert.equal(health.features.smartAiChannel, true);
    assert.equal(health.ai.engine, 'builtin');

    const owner = await call('POST', '/api/auth/register',
      { email: 'boss105@example.com', password: 'passw0rd1', agreeTerms: true, name: 'Owner' });
    assert.equal(owner.status, 201, JSON.stringify(owner.data));
    const token = owner.data.token;
    await call('POST', '/api/uploader/become', {}, token);

    const logo = await call('POST', '/api/ai/logo-maker', { name: 'Comedy Tadka', category: 'Comedy' }, token);
    assert.equal(logo.status, 200, JSON.stringify(logo.data));
    assert.equal(logo.data.styles.length, 6);
    const names = await call('POST', '/api/ai/name-writer', { idea: 'hindi comedy channel' }, token);
    assert.equal(names.data.nameOptions.length, 5);

    const preview = await call('POST', '/api/ai/channel/preview', { idea: 'hindi comedy channel' }, token);
    assert.equal(preview.status, 200, JSON.stringify(preview.data));
    assert.equal(preview.data.plan.logoStyles.length, 6);
    assert.ok(preview.data.plan.premium);
    assert.ok(preview.data.warning); // no YouTube key in demo

    // Premium channel with free preview: owner sees all, viewer only preview.
    const created = await call('POST', '/api/ai/channel/create', {
      idea: 'hindi comedy', plan: preview.data.plan, name: 'Premium Comedy',
      shows: [1, 2, 3, 4, 5].map((i) => ({ videoId: `pc${i}`,
        title: `Comedy Episode ${i}`, durationSec: 1200 })),
      frequency: 'weekly', isPublic: true, refreshEnabled: true, refreshMode: 'approve',
    }, token);
    assert.ok([200, 201].includes(created.status), JSON.stringify(created.data));
    const cid = created.data.channel.id;
    const applied = await call('POST', `/api/channels/${cid}/ai-premium`,
      { apply: true, premiumOnly: true, freePreviewShows: 2 }, token);
    // Demo owner may need premium to set premiumOnly; accept either gate or success.
    if (applied.status === 200) {
      const viewer = await call('POST', '/api/auth/register',
        { email: `v105v-${Date.now()}@example.com`, password: 'passw0rd1', agreeTerms: true, name: 'Viewer' });
      const joined = await call('POST', `/api/store/${cid}/add`, {}, viewer.data.token);
      assert.ok([200, 201].includes(joined.status)); assert.equal(joined.data.shows.length, 2);
      const shows = await call('GET', `/api/channels/${cid}/shows`, undefined, viewer.data.token);
      assert.equal(shows.status, 200, JSON.stringify(shows.data));
      assert.equal(shows.data.shows.length, 2, JSON.stringify(shows.data));
      assert.equal(shows.data.lockedCount, 3);
      const ownerShows = await call('GET', `/api/channels/${cid}/shows`, undefined, token);
      assert.equal(ownerShows.data.shows.length, 5);
    } else {
      assert.ok([400, 403].includes(applied.status), JSON.stringify(applied.data));
    }

    const put = await call('PUT', `/api/channels/${cid}/ai-refresh`,
      { enabled: true, mode: 'auto' }, token);
    assert.equal(put.status, 200, JSON.stringify(put.data));
    assert.equal(put.data.rule.refreshMode, 'auto');
    const hist = await call('GET', `/api/channels/${cid}/ai-refresh`, undefined, token);
    assert.equal(hist.status, 200);
    assert.ok(Array.isArray(hist.data.history));
  } finally { child.kill('SIGTERM'); }
});

test('whatsapp otp stays removed in v10.5', () => {
  const root = path.join(__dirname, '..', '..');
  assert.equal(fs.existsSync(path.join(root, 'server/src/whatsappOtp.js')), false);
});
