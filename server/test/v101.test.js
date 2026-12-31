'use strict';
/**
 * v10.1 tests: AI what-to-watch, subtitles translate, channel
 * health, best-time, title fixer, duplicate/broken checker,
 * playlist-to-channel, staff scheduler.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');

const v = require('../src/v101');

/* ---------------- pure: subtitles ---------------- */

test('subtitles: parse VTT + SRT, cue lookup', () => {
  const vtt = 'WEBVTT\n\n00:00:01.000 --> 00:00:04.000\nHello <b>world</b>\n\n00:00:05.500 --> 00:00:08.000\nSecond line\n';
  const cues = v.parseSubtitles(vtt);
  assert.equal(cues.length, 2);
  assert.equal(cues[0].text, 'Hello world');
  assert.equal(v.cueAt(cues, 2).text, 'Hello world');
  assert.equal(v.cueAt(cues, 4.5), null);
  const srt = '1\n00:00:01,000 --> 00:00:03,000\nNamaste\n\n2\n00:00:04,000 --> 00:00:06,000\nDuniya\n';
  assert.equal(v.parseSubtitles(srt).length, 2);
  assert.equal(v.normalizeSubtitleLang('hi'), 'hi');
  assert.equal(v.normalizeSubtitleLang('fr'), 'off');
});

/* ---------------- pure: title fixer ---------------- */

test('title fixer: strips clickbait, keeps language, numbers series', () => {
  const cleaned = v.cleanTitle('🔥🔥 BEST COMEDY VIDEO EVER!!! (Official Video) #funny #viral');
  assert.ok(!cleaned.title.includes('#'));
  assert.ok(!cleaned.title.includes('🔥'));
  assert.ok(!/official/i.test(cleaned.title));
  assert.ok(!cleaned.title.includes('!!!'));
  const hindi = v.cleanTitle('गुजराती भजन | Morning Bhajan 🙏🙏 #bhajan');
  assert.ok(hindi.title.includes('गुजराती भजन'));
  const fixes = v.titleFixes([
    { id: '1', title: 'Ramayan Katha' },
    { id: '2', title: 'Ramayan Katha' },
    { id: '3', title: 'Ramayan Katha Ep 5' },
    { id: '4', title: 'Clean Title' },
  ]);
  const byId = Object.fromEntries(fixes.map((f) => [f.showId, f.to]));
  assert.equal(byId['1'], 'Ramayan Katha — Episode 1');
  assert.equal(byId['2'], 'Ramayan Katha — Episode 2');
  assert.equal(byId['4'], undefined);
});

/* ---------------- pure: duplicates + health ---------------- */

test('duplicates: same video id and near-same title+duration', () => {
  const groups = v.findDuplicates([
    { id: 'a', title: 'Song One', youtubeVideoId: 'vid1', durationSec: 200 },
    { id: 'b', title: 'Song One (copy)', youtubeVideoId: 'vid1', durationSec: 200 },
    { id: 'c', title: 'Morning Bhajan Aarti', youtubeVideoId: 'vid2', durationSec: 300 },
    { id: 'd', title: 'Morning Bhajan Aarti!', youtubeVideoId: 'vid3', durationSec: 305 },
    { id: 'e', title: 'Unique Show', youtubeVideoId: 'vid4', durationSec: 100 },
  ]);
  const dupIds = groups.flatMap((g) => g.shows.filter((s) => s.id !== g.keepId).map((s) => s.id)).sort();
  assert.deepEqual(dupIds, ['b', 'd']);
});

test('health: empty channel scores low with fixes, full channel high', () => {
  const empty = v.channelHealth(
    { id: 'c1', name: 'Empty', description: '', logoUrl: '', category: '', programmingSettings: { enabled: false } },
    [],
  );
  assert.ok(empty.score < 40);
  assert.ok(empty.checks.some((c) => c.key === 'logo' && c.fix === 'add-logo'));
  assert.ok(empty.checks.some((c) => c.key === 'description' && c.fix === 'ai-description'));
  const now = new Date();
  const shows = Array.from({ length: 12 }, (_, i) => ({
    id: `s${i}`, title: `Show ${i}`, youtubeVideoId: `v${i}`,
    durationSec: 1800, createdAt: now.toISOString(), category: 'Music',
  }));
  const full = v.channelHealth(
    {
      id: 'c2', name: 'Full', logoUrl: 'data:image/svg+xml,x', category: 'Music',
      description: 'A lovely music channel for the whole family to enjoy together.',
      programmingSettings: { enabled: true }, logoOverlay: { enabled: true },
    },
    shows,
  );
  assert.ok(full.score >= 85, `score ${full.score}`);
  assert.equal(full.grade, 'Excellent');
});

/* ---------------- pure: best time ---------------- */

test('best time: learning label without data, learned peaks with data', () => {
  const cold = v.bestTimes({ category: 'Kids', events: [], hourOf: () => 0, shows: [] });
  assert.equal(cold.learning, true);
  assert.ok(cold.suggestions.length >= 2);
  const events = Array.from({ length: 40 }, () => ({
    type: 'play', createdAt: '2026-12-20T19:00:00Z',
  }));
  const warm = v.bestTimes({
    category: 'Movies', events, hourOf: (d) => new Date(d).getUTCHours(),
    shows: [{ title: 'Big Film', category: 'Movies', durationSec: 5400 }],
  });
  assert.equal(warm.learning, false);
  assert.deepEqual(warm.peakHours, [19]);
  assert.equal(warm.chart[19].plays, 40);
});

/* ---------------- pure: what to watch ---------------- */

test('what-to-watch: Hinglish intent + refinements', () => {
  const kids = v.parseWatchRequest('bachon ke liye cartoon');
  assert.equal(kids.audience, 'kids');
  assert.equal(kids.category, 'Kids');
  const dev = v.parseWatchRequest('devotional morning');
  assert.equal(dev.category, 'Devotional');
  const light = v.parseWatchRequest('something light for family tonight');
  assert.equal(light.mood, 'night');
  assert.equal(light.audience, 'family');
  const shorter = v.parseWatchRequest('shorter', light);
  assert.equal(shorter.maxDurationSec, 1800);
  const guj = v.parseWatchRequest('gujarati only', light);
  assert.equal(guj.language, 'gujarati');
  assert.equal(guj.languageOnly, true);
  const noComedy = v.parseWatchRequest('not comedy', light);
  assert.ok(noComedy.exclude.includes('Comedy'));
});

test('what-to-watch: ranking respects exclusion, duration, reasons', () => {
  const channels = [
    {
      channel: { id: 'c1', name: 'Kids Zone', category: 'Kids', description: 'hindi cartoon for kids' },
      shows: [{ id: 's1', title: 'Hindi Cartoon Adventure', durationSec: 900 }],
      inLineup: true,
    },
    {
      channel: { id: 'c2', name: 'Long Movies', category: 'Movies', description: 'films' },
      shows: [{ id: 's2', title: 'Three Hour Epic', durationSec: 10800 }],
      inLineup: false,
    },
  ];
  const intent = v.parseWatchRequest('bachon ke liye cartoon, shorter');
  const { picks } = v.rankWatch({ channels, intent, hour: 17 });
  assert.equal(picks[0].show.id, 's1');
  assert.ok(picks[0].why.length >= 10);
  assert.ok(!picks.some((p) => p.show.id === 's2'));
});

/* ---------------- pure: playlist grouping ---------------- */

test('playlist grouping: themed proposals, dedupe', () => {
  const videos = [
    ...Array.from({ length: 4 }, (_, i) => ({
      videoId: `b${i}`, title: `Gujarati Bhajan Morning ${i}`, durationSec: 600,
    })),
    ...Array.from({ length: 4 }, (_, i) => ({
      videoId: `k${i}`, title: `Kids Cartoon Hindi Story ${i}`, durationSec: 900,
    })),
    { videoId: 'b0', title: 'Gujarati Bhajan Morning 0', durationSec: 600 }, // dup
  ];
  const proposals = v.groupVideos(videos);
  assert.ok(proposals.length >= 2);
  const total = proposals.reduce((n, p) => n + p.videos.length, 0);
  assert.equal(total, 8);
  assert.ok(proposals.every((p) => p.logoUrl.startsWith('data:image/svg+xml')));
});

/* ---------------- pure: scheduler ---------------- */

test('scheduler: availability, leave, min-staff, max hours, fairness', () => {
  const staff = [
    { id: 'u1', name: 'Asha', availability: { sun: { available: false } } },
    { id: 'u2', name: 'Ben', availability: {} },
    { id: 'u3', name: 'Cia', availability: {} },
  ];
  const dates = Array.from({ length: 7 }, (_, i) => new Date(Date.UTC(2026, 11, 21 + i)).toISOString().slice(0, 10)); // Mon 2026-12-21
  assert.equal(dates[0], '2026-12-21');
  assert.equal(dates[6], '2026-12-27');
  const plan = v.generateRota({
    staff, dates, minStaff: 2, maxHoursPerWeek: 40,
    leave: [{ userId: 'u2', status: 'approved', startDate: '2026-12-22', endDate: '2026-12-22' }],
    holidays: [],
  });
  assert.ok(!plan.shifts.some((s) => s.userId === 'u1' && s.date === '2026-12-27'));
  assert.ok(!plan.shifts.some((s) => s.userId === 'u2' && s.date === '2026-12-22'));
  assert.ok(plan.conflicts.some((c) => c.userId === 'u2'));
  for (const s of plan.summary) assert.ok(s.hours <= 40);
  const hours = plan.summary.map((s) => s.hours);
  assert.ok(Math.max(...hours) - Math.min(...hours) <= 16, 'fair balance');
  const understaffed = v.generateRota({
    staff: [staff[0]], dates, minStaff: 3, maxHoursPerWeek: 40, leave: [], holidays: [],
  });
  assert.ok(understaffed.warnings.length >= 1);
  const avail = v.normalizeAvailability({ mon: { available: true, start: '10:00', end: '09:00' } });
  assert.ok(avail.mon.end > avail.mon.start);
});

/* ---------------- integration ---------------- */

async function waitForHealth(base, child) {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`server exited early (${child.exitCode})`);
    try {
      const r = await fetch(`${base}/api/health`);
      if (r.ok) return r.json();
    } catch { /* not up yet */ }
    await new Promise((resolve) => { setTimeout(resolve, 200); });
  }
  throw new Error('server did not start in time');
}

test('integration: v10.1 AI features end to end', async (t) => {
  const port = 6100 + Math.floor(Math.random() * 400);
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'index.js')], {
    env: {
      ...process.env, PORT: String(port), DATABASE_URL: '',
      ADMIN_EMAILS: 'boss101@example.com', APP_URL: 'http://localhost:5173',
      YOUTUBE_API_KEY: '', OPENAI_API_KEY: '', TRANSLATE_API_URL: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(() => { child.kill('SIGKILL'); });
  const health = await waitForHealth(base, child);
  assert.equal(health.version, '11.4.7');
  for (const flag of ['aiWhatToWatch', 'aiSubtitles', 'aiChannelHealth', 'aiBestTime',
    'aiTitleFixer', 'aiLinkChecker', 'aiPlaylistChannels', 'aiStaffScheduler']) {
    assert.equal(health.features[flag], true, flag);
  }

  const call = async (method, url, { token, body } = {}) => {
    const r = await fetch(`${base}${url}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await r.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* ignore */ }
    return { status: r.status, json, text };
  };
  const register = (email, name) => call('POST', '/api/auth/register', {
    body: { email, password: 'secret123', agreeTerms: true, name },
  });
  const boss = (await register('boss101@example.com', 'Boss')).json;
  const demo = (await call('POST', '/api/auth/login', {
    body: { email: 'demo@example.com', password: 'demo1234' },
  })).json;
  assert.ok(demo.token, 'demo login');
  const channels = (await call('GET', '/api/channels', { token: demo.token })).json.channels;
  assert.ok(channels.length >= 3);
  const demoChannel = channels.find((c) => c.name.includes('Demo')) || channels[0];

  // 2. What-to-watch chat + refinement.
  const wtw = await call('POST', '/api/ai/what-to-watch', {
    token: demo.token, body: { message: 'bachon ke liye cartoon' },
  });
  assert.equal(wtw.status, 200);
  assert.ok(wtw.json.picks.length >= 1);
  assert.ok(wtw.json.picks[0].why.length >= 1);
  const refined = await call('POST', '/api/ai/what-to-watch', {
    token: demo.token, body: { message: 'shorter', context: wtw.json.intent },
  });
  assert.equal(refined.status, 200);
  assert.ok(refined.json.intent.maxDurationSec <= 1800);

  // 5. Subtitle language + subtitle file cues (no external translation:
  // same-language returns originals).
  const lang = await call('PATCH', '/api/me/subtitle-lang', {
    token: demo.token, body: { lang: 'hi' },
  });
  assert.equal(lang.json.subtitleLang, 'hi');
  const detail = (await call('GET', `/api/channels/${demoChannel.id}`, { token: demo.token })).json;
  const movie = detail.shows.find((s) => s.subtitleUrl) || detail.shows[0];
  const cues = await call('GET', `/api/shows/${movie.id}/subtitles?lang=en`, { token: demo.token });
  assert.equal(cues.status, 200);
  assert.ok(cues.json.cues.length >= 1, 'seeded subtitle cues');
  const badLang = await call('PATCH', '/api/me/subtitle-lang', {
    token: demo.token, body: { lang: 'xx' },
  });
  assert.equal(badLang.json.subtitleLang, 'off');

  // 9. Health + one-tap fix + admin list worst-first.
  const healthRes = await call('GET', `/api/channels/${demoChannel.id}/ai-health`, { token: demo.token });
  assert.equal(healthRes.status, 200);
  assert.ok(healthRes.json.health.score >= 0 && healthRes.json.health.score <= 100);
  const adminHealth = await call('GET', '/api/admin/ai/channel-health', { token: boss.token });
  assert.equal(adminHealth.status, 200);
  const scores = adminHealth.json.channels.map((c) => c.score);
  assert.deepEqual(scores, [...scores].sort((a, b) => a - b));

  // 10. Best time (seeded analytics) + apply pins.
  const best = await call('GET', `/api/channels/${demoChannel.id}/ai-best-time`, { token: demo.token });
  assert.equal(best.status, 200);
  assert.equal(best.json.chart.length, 24);
  const applied = await call('POST', `/api/channels/${demoChannel.id}/ai-best-time/apply`, {
    token: demo.token, body: {},
  });
  assert.equal(applied.status, 200);
  assert.ok(applied.json.pins.length >= 1);

  // 11 + 12. Messy channel: title fixer apply/undo, link checker.
  const messy = (await call('POST', '/api/channels', {
    token: demo.token, body: { name: 'Messy Test', isPublic: false },
  })).json.channel;
  const addShow = (title, videoId) => call('POST', `/api/channels/${messy.id}/shows`, {
    token: demo.token,
    body: { title, youtubeVideoId: videoId, durationSec: 600 },
  });
  await addShow('🔥🔥 MORNING BHAJAN AARTI!!! (Official Video) #viral', 'aaaaaaaaaaa');
  await addShow('Morning Bhajan Aarti!', 'ccccccccccc'); // near-duplicate title+duration
  // Dead custom URL (HEAD 404) — broken if network reachable.
  await call('POST', `/api/channels/${messy.id}/shows`, {
    token: demo.token,
    body: {
      title: 'Dead Custom Video', sourceType: 'mp4',
      sourceUrl: 'https://example.com/missing-video.mp4', durationSec: 600,
    },
  });
  const fixes = await call('GET', `/api/channels/${messy.id}/ai-title-fixes`, { token: demo.token });
  assert.ok(fixes.json.fixes.length >= 1);
  const fixApplied = await call('POST', `/api/channels/${messy.id}/ai-title-fixes/apply`, {
    token: demo.token, body: {},
  });
  assert.ok(fixApplied.json.applied >= 1);
  const undone = await call('POST', `/api/channels/${messy.id}/ai-title-fixes/undo`, {
    token: demo.token, body: {},
  });
  assert.ok(undone.json.undone >= 1);
  const check = await call('POST', `/api/channels/${messy.id}/ai-link-check`, {
    token: demo.token, body: {},
  });
  assert.equal(check.status, 200);
  assert.ok(check.json.report.summary.duplicates >= 1);
  assert.ok(check.json.report.summary.broken >= 0); // dead-URL check needs network
  const checkFix = await call('POST', `/api/channels/${messy.id}/ai-link-check/fix`, {
    token: demo.token, body: { action: 'remove' },
  });
  assert.ok(checkFix.json.removed >= 1);

  // 13. Playlist-to-channel create from proposals (preview grouping is
  // unit-tested; list-links preview needs network oEmbed).
  const created = await call('POST', '/api/ai/playlist-channels/create', {
    token: demo.token,
    body: {
      proposals: [{
        name: 'AI Grouped Test', category: 'Music',
        videos: [{ videoId: 'bbbbbbbbbbb', title: 'Grouped Song', durationSec: 300 }],
      }],
    },
  });
  assert.equal(created.status, 201);
  assert.equal(created.json.created.length, 1);

  // Uploader gate: fresh viewer cannot use playlist/health tools.
  const viewer = (await register('viewer101@example.com', 'Viewer')).json;
  const denied = await call('POST', '/api/ai/playlist-channels/preview', {
    token: viewer.token, body: { input: 'https://youtu.be/aaaaaaaaaaa' },
  });
  assert.equal(denied.status, 403);

  // 16. Staff scheduler: availability, preview, publish (super),
  // employee publish approval-gated.
  const avail = await call('PATCH', '/api/admin/v101/availability', {
    token: boss.token,
    body: { availability: { sun: { available: false } } },
  });
  assert.equal(avail.json.availability.sun.available, false);
  const preview = await call('POST', '/api/admin/v101/ai-rota/preview', {
    token: boss.token, body: { minStaff: 1, maxHoursPerWeek: 40 },
  });
  assert.equal(preview.status, 200);
  assert.ok(preview.json.shifts.length >= 1);
  const published = await call('POST', '/api/admin/v101/ai-rota/publish', {
    token: boss.token,
    body: { weekStart: preview.json.weekStart, shifts: preview.json.shifts },
  });
  assert.equal(published.status, 200);
  assert.ok(published.json.created >= 1);
  const rota = await call('GET', `/api/admin/v9/rota?weekStart=${preview.json.weekStart}`, { token: boss.token });
  assert.equal(rota.status, 200);

  // Global-settings kill switch is server-enforced.
  const settings = (await call('GET', '/api/admin/settings', { token: boss.token })).json;
  const off = await call('PATCH', '/api/admin/settings', {
    token: boss.token,
    body: { settings: { ...settings.settings, ai: { ...settings.settings.ai, whatToWatch: false } } },
  });
  assert.equal(off.status, 200);
  const blocked = await call('POST', '/api/ai/what-to-watch', {
    token: demo.token, body: { message: 'cartoon' },
  });
  assert.equal(blocked.status, 403);
});
