/* Telnexa v11.4.4 — Live Score any sport, onboarding, ads UI, ADFREE3
 * homepage offer, knowledge base. */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const liveScore = require('../src/liveScore');
const v109 = require('../src/v109');
const v9 = require('../src/v9');
const root = path.join(__dirname, '..', '..');
const read = (r) => fs.readFileSync(path.join(root, r), 'utf8');

test('version 11.4.4 + SW v33 + v1143 css last', () => {
  for (const r of ['package.json', 'client/package.json', 'server/package.json'])
    assert.equal(JSON.parse(read(r)).version, '11.4.6', r);
  assert.match(read('client/public/sw.js'), /telnexa-shell-v36/);
  const main = read('client/src/main.jsx');
  assert.ok(main.indexOf('v1143.css') > main.indexOf('v1142.css'));
  assert.match(read('README.md'), /ADFREE3/);
  assert.match(read('README.md'), /Live Score/);
});

test('live score logic: any sport, manual fields, score line', () => {
  const foot = v109.normalizeMatch({ sport: 'football', teamA: 'Arsenal', teamB: 'Chelsea',
    scoreA: '2', scoreB: '1', clock: "67'", period: '2nd half', status: 'live',
    competition: 'Premier League' });
  assert.equal(foot.sport, 'football');
  assert.equal(v109.scoreLine(foot), "Arsenal 2 vs Chelsea 1 (67')");
  assert.match(v109.mediaSessionForMatch(foot).title, /⚽/);
  const cric = v109.normalizeMatch({ teamA: 'India', teamB: 'England', scoreA: '186/5', overs: '16.2' });
  assert.equal(cric.sport, 'cricket', 'old cricket matches default to cricket');
  assert.equal(v109.scoreLine(cric), 'India 186/5 vs England — (16.2 ov)');
  assert.equal(liveScore.normalizeSport('soccer'), 'football');
  assert.equal(liveScore.normalizeSport('nonsense'), 'cricket');
});

test('live score API parse: common shapes, unknown -> manual fallback', () => {
  const a = liveScore.parseApiPayload({ matches: [
    { id: 'm1', sport: 'football', homeTeam: 'Arsenal', awayTeam: 'Chelsea',
      homeScore: 2, awayScore: 1, minute: "67'", status: 'live', league: 'Premier League' },
    { teamA: 'India', teamB: 'England', scoreA: '186/5', overs: '16.2', status: 'in play' },
    { junk: true },
  ] });
  assert.equal(a.length, 2);
  assert.deepEqual([a[0].teamA, a[0].scoreA, a[0].status, a[0].source],
    ['Arsenal', '2', 'live', 'api']);
  assert.equal(a[1].status, 'live');
  assert.deepEqual(liveScore.parseApiPayload({ nope: 1 }), []);
  assert.deepEqual(liveScore.parseApiPayload(null), []);
  // Quota-safe polling: min 60s, default 120s, max 1h.
  assert.equal(liveScore.pollIntervalMs({}), 120000);
  assert.equal(liveScore.pollIntervalMs({ SCORE_POLL_SECONDS: '5' }), 60000);
  assert.equal(liveScore.pollIntervalMs({ SCORE_POLL_SECONDS: '99999' }), 3600000);
  assert.equal(liveScore.apiConfigured({ CRICKET_API_URL: 'https://x' }), true);
  assert.equal(liveScore.apiConfigured({}), false);
});

test('onboarding + ads UI + KB UI present in client', () => {
  const tour = read('client/src/V111.jsx');
  for (const s of ['Add your channels', 'Phone = remote', 'ADFREE3', 'notifications', 'Skip', 'telnexa-tour'])
    assert.match(tour, new RegExp(s.replace(/[=]/g, '\\$&')), s);
  const v109jsx = read('client/src/V109.jsx');
  for (const s of ['LiveScoreCard', 'LiveScoreAdmin', 'LIVE SCORE', 'ads-grid', 'ad-badge', 'Manual update is'])
    assert.match(v109jsx, new RegExp(s), s);
  const kb = read('client/src/AdminV9.jsx');
  for (const s of ['kb-grid', 'kb-card', 'Tags (comma', 'Pin to top'])
    assert.match(kb, new RegExp(s.replace(/[()]/g, '\\$&')), s);
});

test('kb logic: tags, pinned first, search', () => {
  const art = v9.normalizeKbArticle({ title: 'X', tags: 'a, b, a', pinned: true, category: '' });
  assert.deepEqual(art.tags, ['a', 'b']);
  assert.equal(art.category, 'General');
  assert.equal(art.visibility, 'staff');
  assert.equal(v9.normalizeKbArticle({ title: ' ' }), null);
  const list = v9.kbSearch([
    { title: 'B', body: '', category: 'G', tags: [] },
    { title: 'A', body: '', category: 'G', tags: ['daily'], pinned: true },
  ], 'daily', '');
  assert.deepEqual(list.map((x) => x.title), ['A']);
});

test('server: live-score CRUD any sport, ADFREE3 offer + KB seeded, health', async () => {
  const port = 8200 + Math.floor(Math.random() * 300);
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'index.js')], {
    env: { ...process.env, PORT: String(port), DATABASE_URL: '', NODE_ENV: 'production',
      CLIENT_ORIGIN: 'https://setupbox-eight.vercel.app', ADMIN_EMAILS: 'boss@example.com',
      CRICKET_API_URL: '', SCORE_API_URL: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = ''; child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
  const base = `http://127.0.0.1:${port}`;
  const j = async (method, p, body, token) => {
    const res = await fetch(`${base}${p}`, { method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, data: await res.json().catch(() => ({})) };
  };
  try {
    let health = null;
    for (let i = 0; i < 40 && !health; i += 1) {
      try { const r = await j('GET', '/api/health'); if (r.data.version) health = r.data; } catch { /* boot */ }
      if (!health) await new Promise((r) => setTimeout(r, 400));
    }
    assert.ok(health, `server did not boot: ${log.slice(-500)}`);
    assert.equal(health.version, '11.4.6');
    assert.equal(health.features.liveScoreAnySport, true);

    // Demo seed matches: cricket + football, manual free, no API needed.
    const list = await j('GET', '/api/live-score/matches');
    assert.equal(list.status, 200);
    assert.equal(list.data.manualFree, true);
    assert.equal(list.data.apiConfigured, false);
    assert.ok(list.data.matches.some((m) => m.sport === 'football'), 'football demo match');
    assert.ok(list.data.matches.some((m) => m.sport === 'cricket'), 'cricket demo match');
    const alias = await j('GET', '/api/cricket/matches');
    assert.equal(alias.status, 200, 'cricket alias still works');

    // Admin manual update (demo super admin).
    const login = await j('POST', '/api/auth/login', { email: 'demo@example.com', password: 'demo1234' });
    const token = login.data.token;
    assert.ok(token, `demo login: ${JSON.stringify(login.data).slice(0, 200)}`);
    const created = await j('POST', '/api/live-score/matches',
      { sport: 'tennis', teamA: 'Alcaraz', teamB: 'Sinner', competition: 'Wimbledon',
        scoreA: '6-4 3-2', scoreB: '', period: 'Set 2', status: 'live' }, token);
    assert.equal(created.status, 201, JSON.stringify(created.data).slice(0, 300));
    const id = created.data.match.id;
    const upd = await j('PATCH', `/api/live-score/matches/${id}`,
      { scoreA: '6-4 4-2', event: { at: 'Set 2', text: 'Break of serve!' } }, token);
    assert.equal(upd.data.match.scoreA, '6-4 4-2');
    assert.match(upd.data.match.ballByBall.at(-1).text, /Break/);
    const refresh = await j('POST', '/api/live-score/refresh', {}, token);
    assert.ok([200, 502].includes(refresh.status), 'no licensed API -> SportScore free sync attempt');
    assert.match(refresh.data.error || refresh.data.message || '', /sportscore|manual/i);
    const del = await j('DELETE', `/api/live-score/matches/${id}`, undefined, token);
    assert.equal(del.data.ok, true);

    // ADFREE3 homepage offer seeded (public config banners).
    const cfg = await j('GET', '/api/public/config');
    const banners = [...(cfg.data.offers || []), ...(cfg.data.banners || [])];
    const offer = banners.find((b) => /ADFREE3/i.test(`${b.title} ${b.text}`));
    assert.ok(offer, `ADFREE3 offer seeded: ${JSON.stringify(banners).slice(0, 300)}`);
    assert.equal(offer.kind, 'offer');
    assert.match(offer.text, /no Premium/i);

    // Knowledge base seeded + CRUD with tags/pinned.
    const kb = await j('GET', '/api/admin/v9/kb?q=live-score', undefined, token);
    assert.equal(kb.status, 200, JSON.stringify(kb.data).slice(0, 200));
    assert.ok(kb.data.articles.length >= 1, 'starter KB article searchable by tag');
    const made = await j('POST', '/api/admin/v9/kb',
      { title: 'Test SOP v1143', category: 'Testing', summary: 's', tags: 'x, y', pinned: true, body: 'Body' }, token);
    assert.equal(made.status, 201, JSON.stringify(made.data).slice(0, 200));
    assert.deepEqual(made.data.article.tags, ['x', 'y']);
    const patched = await j('PATCH', `/api/admin/v9/kb/${made.data.article.id}`,
      { summary: 's2' }, token);
    assert.equal(patched.data.article.summary, 's2');
    assert.equal(patched.data.article.title, 'Test SOP v1143', 'patch keeps other fields');
    const gone = await j('DELETE', `/api/admin/v9/kb/${made.data.article.id}`, undefined, token);
    assert.equal(gone.data.ok, true);
  } finally {
    child.kill('SIGTERM');
  }
});
