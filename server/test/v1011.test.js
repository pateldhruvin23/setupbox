'use strict';
/* v10.11 AI Employees */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const team = require('../src/aiTeam');

const profiles = () => team.EMPLOYEES.map(team.defaultProfile);

test('eight employees, profiles normalise safely', () => {
  assert.strictEqual(team.EMPLOYEES.length, 8);
  assert.deepStrictEqual(team.EMPLOYEES.map((e) => e.key),
    ['operations', 'content', 'youtube', 'creative', 'social', 'ads', 'support', 'revenue']);
  const p = team.normalizeProfile({
    key: 'content', name: '  Priya  ', colour: 'red', autonomy: 'yolo',
    permissions: ['content', 'hack'], shift: { mode: 'hours', start: '25:99', days: [1, 9] },
  });
  assert.strictEqual(p.name, 'Priya');
  assert.strictEqual(p.colour, team.employeeDef('content').colour);
  assert.strictEqual(p.autonomy, 'approval');
  assert.deepStrictEqual(p.permissions, ['content']);
  assert.strictEqual(p.shift.start, '09:00');
  assert.deepStrictEqual(p.shift.days, [1]);
});

test('routing: English + Hinglish to specialists, ambiguous to manager', () => {
  const cases = [
    ['channel health check karo, duplicate shows batao', 'content'],
    ['YouTube par kids cartoon channels dhundo', 'youtube'],
    ['banner banao premium ke liye', 'creative'],
    ['Instagram reel caption aur 7 din calendar banao', 'social'],
    ['ads CTR aur fraud check karo', 'ads'],
    ['support complaint reply draft karo', 'support'],
    ['premium churn aur system health report do', 'revenue'],
    ['sab kuch morning briefing do', 'operations'],
    ['kuch interesting socho', 'operations'],
  ];
  for (const [text, key] of cases) {
    assert.strictEqual(team.routeTask(text, profiles()).key, key, text);
  }
});

test('guardrails: major always approval, draft/report safe, autonomy cannot bypass', () => {
  for (const text of [
    'offer publish karo', 'Instagram post karo', 'announcement bhej do',
    'duplicate shows delete karo', 'user ko ban karo', 'advertiser ko refund karo',
    'premium price change karo £6.99', 'ad approve karo',
  ]) {
    assert.strictEqual(team.classifyTask(text).major, true, text);
  }
  for (const text of [
    'channel health report do', 'Instagram caption draft banao',
    'refund report batao', 'ads check karo',
  ]) {
    assert.strictEqual(team.classifyTask(text).major, false, text);
  }
  for (const level of team.AUTONOMY) {
    assert.strictEqual(team.autonomyAllows(level, 'major'), false, level);
  }
  assert.strictEqual(team.autonomyAllows('suggest', 'draft'), false);
  assert.strictEqual(team.autonomyAllows('approval', 'draft'), true);
  assert.strictEqual(team.autonomyAllows('approval', 'flag'), false);
  assert.strictEqual(team.autonomyAllows('auto-safe', 'flag'), true);
});

test('shifts: London hours, overnight, off-duty switch', () => {
  const base = team.defaultProfile(team.employeeDef('content'));
  const day = { ...base, shift: { mode: 'hours', start: '09:00', end: '18:00', days: [1] } };
  // Monday 2026-12-28 10:00 UTC = 10:00 London (GMT).
  assert.strictEqual(team.isOnDuty(day, new Date('2026-12-28T10:00:00Z')), true);
  assert.strictEqual(team.isOnDuty(day, new Date('2026-12-28T20:00:00Z')), false);
  assert.strictEqual(team.isOnDuty(day, new Date('2026-12-29T10:00:00Z')), false);
  const night = { ...base, shift: { mode: 'hours', start: '22:00', end: '06:00', days: [1, 2] } };
  assert.strictEqual(team.isOnDuty(night, new Date('2026-12-28T23:00:00Z')), true);
  assert.strictEqual(team.isOnDuty(night, new Date('2026-12-29T03:00:00Z')), true);
  assert.strictEqual(team.isOnDuty({ ...base, onDuty: false }), false);
  assert.strictEqual(team.isOnDuty(base), true);
});

test('daily briefing due once per London date after hour', () => {
  const morning = new Date('2026-12-28T10:00:00Z');
  assert.strictEqual(team.dailyDue({ lastDateKey: null, now: morning, hour: 9 }), true);
  assert.strictEqual(team.dailyDue({ lastDateKey: '2026-12-28', now: morning, hour: 9 }), false);
  assert.strictEqual(team.dailyDue({ lastDateKey: null, now: new Date('2026-12-28T07:00:00Z'), hour: 9 }), false);
  assert.strictEqual(team.dailyDue({ lastDateKey: null, now: morning, hour: 9, enabled: false }), false);
});

test('empty data is plain, real data counts are exact', () => {
  const empty = team.buildReport('content', { channels: [], shows: [] });
  assert.strictEqual(empty.empty, true);
  assert.match(empty.summary, /No channels yet/);
  const emptyAds = team.buildReport('ads', { ads: [], adEvents: [] });
  assert.match(emptyAds.summary, /No ad campaigns yet/);
  const snap = {
    channels: [
      { id: 'c1', name: 'Kids', category: 'Kids', description: 'Fun', logoUrl: '/x.png' },
      { id: 'c2', name: 'Empty', category: '', description: '', logoUrl: '' },
    ],
    shows: [
      { id: 's1', channelId: 'c1', title: 'Cartoon One', youtubeVideoId: 'v1' },
      { id: 's2', channelId: 'c1', title: 'Cartoon One copy', youtubeVideoId: 'v1' },
    ],
    users: [], ads: [], adEvents: [], approvals: [], alerts: [], linkChecks: [],
  };
  const report = team.buildReport('content', snap);
  assert.strictEqual(report.metrics.channels, 2);
  assert.strictEqual(report.metrics.duplicates, 1);
  assert.ok(report.metrics.issues >= 1);
  assert.ok(report.metrics.gaps.includes('Movies'));
  const ops = team.buildReport('operations', snap);
  assert.match(ops.summary, /2 channel\(s\), 2 show\(s\)/);
});

test('performance from real records only', () => {
  const perf = team.performanceFor(
    [{ status: 'done' }, { status: 'done' }, { status: 'failed' }, { status: 'waiting' }],
    [{ kind: 'draft', at: '2026-12-28T10:00:00Z' }, { kind: 'approval_raised' }],
  );
  assert.strictEqual(perf.successRate, 67);
  assert.strictEqual(perf.drafts, 1);
  assert.strictEqual(perf.approvalsRaised, 1);
  assert.strictEqual(team.performanceFor([], []).successRate, null);
});

test('optional AI brain: no key / failure falls back, success polishes', async () => {
  assert.strictEqual(await team.callAiText('x', { env: {}, fetchImpl: async () => { throw new Error('no'); } }), null);
  assert.strictEqual(await team.callAiText('x', {
    env: { GROQ_API_KEY: 'test' },
    fetchImpl: async () => ({ ok: false, status: 500, json: async () => ({}) }),
  }), null);
  const ok = await team.callAiText('x', {
    env: { GROQ_API_KEY: 'test' },
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({ choices: [{ message: { content: 'Short summary.' } }] }),
    }),
  });
  assert.deepStrictEqual(ok, { text: 'Short summary.', provider: 'groq' });
});

test('wiring strings + version + SW + collections', () => {
  const root = path.join(__dirname, '..', '..');
  const read = (r) => fs.readFileSync(path.join(root, r), 'utf8');
  for (const rel of ['package.json', 'client/package.json', 'server/package.json']) {
    assert.strictEqual(JSON.parse(read(rel)).version, '10.11.0', rel);
  }
  assert.match(read('client/public/sw.js'), /telnexa-shell-v18/);
  const panel = read('client/src/AdminPanel.jsx');
  assert.ok(panel.includes('AI TEAM') && panel.includes('AiTeamTab'));
  const ui = read('client/src/AiTeam.jsx');
  for (const s of ['Give a task', 'Approval Inbox', 'Edit profile', 'AI employees', 'Activity & audit']) {
    assert.ok(ui.includes(s), s);
  }
  const store = read('server/src/store.js');
  for (const c of ['ai_employees', 'ai_tasks', 'ai_approvals', 'ai_activity', 'ai_team_state']) {
    assert.ok(store.includes(c), c);
  }
  assert.ok(read('server/src/permissions.js').includes('ai_team.approve'));
  assert.ok(read('client/src/AdminV8.jsx').includes('AI Employees (v10.11)'));
});

/* Integration against demo server */
const { spawn } = require('child_process');
async function withServer(fn) {
  const port = 4900 + Math.floor(Math.random() * 200);
  const child = spawn(process.execPath, ['src/index.js'], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...process.env, PORT: String(port), DATABASE_URL: '',
      JWT_SECRET: 'test-v1011', ADMIN_EMAILS: 'demo@example.com',
      GROQ_API_KEY: '', GEMINI_API_KEY: '', OPENAI_API_KEY: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const base = `http://127.0.0.1:${port}`;
  try {
    for (let i = 0; i < 80; i++) {
      try { const r = await fetch(`${base}/api/ping`); if (r.ok) break; } catch { /* wait */ }
      await new Promise((r) => setTimeout(r, 250)); // eslint-disable-line no-await-in-loop
    }
    await fn(base);
  } finally { child.kill('SIGKILL'); }
}
async function j(base, method, p, body, token) {
  const r = await fetch(base + p, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, data: await r.json().catch(() => ({})) };
}
async function login(base, email) {
  for (let i = 0; i < 40; i++) {
    const r = await j(base, 'POST', '/api/auth/login', { email, password: 'demo1234' }); // eslint-disable-line no-await-in-loop
    if (r.data.token) return r.data.token;
    await new Promise((res) => setTimeout(res, 250)); // eslint-disable-line no-await-in-loop
  }
  throw new Error(`login failed ${email}`);
}

test('integration: permissions, lifecycle, guardrail approval, toggle', async () => {
  await withServer(async (base) => {
    const health = await j(base, 'GET', '/api/health');
    assert.strictEqual(health.data.version, '10.11.0');
    assert.strictEqual(health.data.features.aiEmployees, true);

    const viewer = await login(base, 'viewer@example.com');
    let r = await j(base, 'GET', '/api/admin/ai-team', null, viewer);
    assert.strictEqual(r.status, 403, JSON.stringify(r.data));

    const admin = await login(base, 'demo@example.com');
    r = await j(base, 'GET', '/api/admin/ai-team', null, admin);
    assert.strictEqual(r.status, 200, JSON.stringify(r.data));
    assert.strictEqual(r.data.employees.length, 8);
    assert.ok(r.data.employees.every((e) => e.performance));

    // Hinglish routing + lifecycle queued -> working -> done/waiting.
    r = await j(base, 'POST', '/api/admin/ai-team/tasks',
      { text: 'Channel health check karo, duplicate shows batao', employeeKey: 'manager' }, admin);
    assert.strictEqual(r.status, 201, JSON.stringify(r.data));
    assert.strictEqual(r.data.task.employeeKey, 'content');
    assert.deepStrictEqual(r.data.task.transitions.map((t) => t.status).slice(0, 2),
      ['queued', 'working']);
    assert.ok(['done', 'waiting'].includes(r.data.task.status));
    assert.ok(r.data.task.report.summary.length > 0);

    // Major action never executes: waits in Approval Inbox.
    r = await j(base, 'POST', '/api/admin/ai-team/tasks',
      { text: 'Free trial offer publish karo', employeeKey: 'creative' }, admin);
    assert.strictEqual(r.data.task.status, 'waiting', JSON.stringify(r.data));
    const list = await j(base, 'GET', '/api/admin/ai-team', null, admin);
    const pending = list.data.approvals.find((a) => a.status === 'pending');
    assert.ok(pending, 'pending approval exists');

    // Viewer cannot decide; admin rejects -> task completes, nothing published.
    r = await j(base, 'POST', `/api/admin/ai-team/approvals/${pending.id}/decide`,
      { approve: true }, viewer);
    assert.strictEqual(r.status, 403);
    r = await j(base, 'POST', `/api/admin/ai-team/approvals/${pending.id}/decide`,
      { approve: false, note: 'not now' }, admin);
    assert.strictEqual(r.status, 200, JSON.stringify(r.data));
    assert.strictEqual(r.data.approval.status, 'rejected');
    assert.strictEqual(r.data.executed, false);

    // Profile edit persists (name/autonomy/on-duty).
    r = await j(base, 'PATCH', '/api/admin/ai-team/employees/content',
      { name: 'Priya', autonomy: 'auto-safe', onDuty: true }, admin);
    assert.strictEqual(r.data.employee.name, 'Priya');
    assert.strictEqual(r.data.employee.autonomy, 'auto-safe');

    // Off-duty specific employee: task stays queued.
    await j(base, 'PATCH', '/api/admin/ai-team/employees/ads', { onDuty: false }, admin);
    r = await j(base, 'POST', '/api/admin/ai-team/tasks',
      { text: 'Ads report do', employeeKey: 'ads' }, admin);
    assert.strictEqual(r.data.task.status, 'queued');
    await j(base, 'PATCH', '/api/admin/ai-team/employees/ads', { onDuty: true }, admin);

    // Global toggle off blocks the feature plainly.
    const settings = await j(base, 'GET', '/api/admin/settings', null, admin);
    const current = settings.data.settings || settings.data;
    current.v1011 = { ...(current.v1011 || {}), aiEmployees: false };
    r = await j(base, 'PATCH', '/api/admin/settings', { settings: current }, admin);
    assert.strictEqual(r.status, 200, JSON.stringify(r.data));
    r = await j(base, 'GET', '/api/admin/ai-team', null, admin);
    assert.strictEqual(r.status, 503, JSON.stringify(r.data));
  });
});
