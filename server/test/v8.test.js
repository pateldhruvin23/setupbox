'use strict';
/** v8 advanced admin: pure logic + integration against demo server. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const v8 = require('../src/v8');

test('v8 logic: IP/CIDR, flags, approvals config', () => {
  assert.equal(v8.ipMatchesRule('203.0.113.10', '203.0.113.10'), true);
  assert.equal(v8.ipMatchesRule('203.0.113.99', '203.0.113.0/24'), true);
  assert.equal(v8.ipMatchesRule('203.0.114.99', '203.0.113.0/24'), false);
  assert.equal(v8.ipMatchesRule('::ffff:203.0.113.10', '203.0.113.10'), true);
  assert.equal(v8.ipAllowed('1.2.3.4', []), true);
  assert.equal(v8.validIpRule('198.51.100.0/24'), true);
  assert.equal(v8.validIpRule('999.1.1.1'), false);
  assert.equal(v8.normalizeFlags({ store: false }).store, false);
  assert.equal(v8.normalizeFlags({}).maintenance, false);
  assert.deepEqual(v8.normalizeApprovalRequired(['user.delete', 'bogus']), ['user.delete']);
  assert.ok(v8.DEFAULT_APPROVAL_REQUIRED.includes('bulk.delete'));
});

test('v8 logic: attendance, performance, alerts, analytics', () => {
  const rec = {
    clockInAt: '2026-12-23T09:00:00', clockOutAt: '2026-12-23T17:00:00',
    breaks: [{ startAt: '2026-12-23T13:00:00', endAt: '2026-12-23T13:30:00' }],
  };
  assert.equal(v8.workedSeconds(rec), 7.5 * 3600);
  assert.deepEqual(v8.attendanceFlags({ clockInAt: '2026-12-23T09:30:00' }, '09:00', '2026-12-23'), ['late']);
  const perf = v8.performanceFor({
    userId: 'e1',
    tasks: [{ assigneeId: 'e1', status: 'done', createdAt: '2026-12-22T10:00:00', completedAt: '2026-12-22T12:00:00', deadline: '2026-12-22T13:00:00' }],
    audit: [{ adminId: 'e1', createdAt: '2026-12-22T11:00:00' }],
    attendance: [{ userId: 'e1', ...rec }],
    approvals: [{ decidedBy: 'e1', decidedAt: '2026-12-22T12:00:00' }],
    since: '2026-12-20T00:00:00', until: '2026-12-23T23:59:59',
  });
  assert.equal(perf.tasksDone, 1); assert.equal(perf.onTimeRate, 100);
  assert.equal(perf.attendanceHours, 7.5); assert.equal(perf.approvalsHandled, 1);
  const alerts = v8.evaluateAlerts({
    signupsLastHour: 50, signupsBaselineHourly: 2, emailOk: false, pushOk: false,
    pendingApprovals: [{ status: 'pending', createdAt: new Date(Date.now() - 48 * 3600000) }],
    overdueTasks: [{ status: 'todo', deadline: new Date(Date.now() - 3600000) }],
  });
  assert.deepEqual(alerts.map((a) => a.type).sort(),
    ['approval_old', 'email_down', 'push_down', 'signup_spike', 'task_overdue']);
  const adv = v8.advancedAnalytics({
    users: [
      { id: 'u1', createdAt: new Date(Date.now() - 40 * 86400000), emailVerified: true, staffMeta: { lastDevice: 'Android', lastCountry: 'GB' } },
      { id: 'u2', createdAt: new Date(), emailVerified: false, staffMeta: {} },
    ],
    events: [{ userId: 'u1', type: 'play', createdAt: new Date() }],
    searches: [{ query: 'Cricket', createdAt: new Date() }, { query: 'cricket', createdAt: new Date() }],
    channels: [{ ownerId: 'u1' }], days: 30,
  });
  assert.equal(adv.topSearches[0].count, 2);
  assert.equal(adv.funnel[3].count, 1);
  assert.equal(adv.countrySplit.find((c) => c.label === 'GB').count, 1);
  assert.equal(adv.retention.find((r) => r.days === 30).rate, 100);
  assert.equal(v8.announcementDue({ status: 'scheduled', scheduledAt: new Date(Date.now() - 1000) }), true);
  assert.ok(v8.nextRecurrence({ recurrence: 'daily', scheduledAt: new Date(Date.now() - 1000) }));
  assert.equal(v8.bannerActive({ enabled: true }), true);
  assert.equal(v8.normalizeLayout([{ key: 'live', hidden: true }, 'bogus']).length, v8.WIDGET_KEYS.length);
});

async function waitForHealth(base, child) {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`server exited early (${child.exitCode})`);
    try { const r = await fetch(`${base}/api/health`); if (r.ok) return r.json(); } catch { /* up soon */ }
    await new Promise((r) => { setTimeout(r, 200); });
  }
  throw new Error('server did not start');
}

test('v8 integration: roles, approvals, tasks, attendance, bulk, flags, chat, IP/device', async (t) => {
  const port = 5200 + Math.floor(Math.random() * 400);
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'index.js')], {
    env: { ...process.env, PORT: String(port), DATABASE_URL: '', ADMIN_EMAILS: 'boss@example.com' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(() => { child.kill('SIGKILL'); });
  const health = await waitForHealth(base, child);
  assert.equal(health.features.adminV8, true);
  const call = async (method, url, { token, body, headers } = {}) => {
    const r = await fetch(`${base}${url}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(headers || {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await r.text();
    let json = null; try { json = JSON.parse(text); } catch { /* csv */ }
    return { status: r.status, json, text };
  };
  // Boss (super admin via ADMIN_EMAILS) + employee + normal user.
  const boss = (await call('POST', '/api/auth/register', { body: { email: 'boss@example.com', password: 'secret123', agreeTerms: true, name: 'Boss' } })).json;
  assert.equal(boss.user.role, 'super_admin');
  // v9: staff must clock in (face) before admin access by default.
  // This suite tests v8 features, so the boss turns the clock gate
  // off; v9.test.js covers the gate itself.
  await call('PATCH', '/api/admin/settings', {
    token: boss.token,
    body: { settings: { staff: { clockInRequired: false, faceClockRequired: false } } },
  });
  const empReg = (await call('POST', '/api/auth/register', { body: { email: 'emp@example.com', password: 'secret123', agreeTerms: true, name: 'Emp' } })).json;
  const victim = (await call('POST', '/api/auth/register', { body: { email: 'victim@example.com', password: 'secret123', agreeTerms: true, name: 'Vic' } })).json;

  // Custom role with chat/tasks/channels.delete; assign with override.
  const roleRes = await call('POST', '/api/admin/roles', {
    token: boss.token,
    body: {
      name: 'Content Lead', permissions: ['overview.view', 'live.view', 'channels.view', 'channels.delete', 'tasks.view', 'chat.use', 'problems.report', 'bulk.actions', 'users.view', 'users.delete', 'data.export'],
      approvalRequired: ['channel.delete', 'user.delete', 'bulk.delete', 'data.export'],
    },
  });
  assert.equal(roleRes.status, 201);
  const role = roleRes.json.role;
  await call('POST', '/api/admin/employees', { token: boss.token, body: { email: 'emp@example.com', preset: 'support' } });
  const metaRes = await call('PATCH', `/api/admin/employees/${empReg.user.id}/meta`, {
    token: boss.token,
    body: { roleId: role.id, overrides: { add: ['attendance.view'], remove: [] }, shiftStart: '09:00' },
  });
  assert.equal(metaRes.status, 200);
  assert.ok(metaRes.json.employee.permissions.includes('chat.use'));
  assert.ok(metaRes.json.employee.permissions.includes('attendance.view')); // override
  const emp = empReg; // same token, permissions read live from DB

  // Role edit propagates.
  await call('PATCH', `/api/admin/roles/${role.id}`, {
    token: boss.token,
    body: { name: 'Content Lead', permissions: [...role.permissions, 'alerts.view'], approvalRequired: role.approvalRequired },
  });
  const empMe = await call('GET', '/api/admin/me', { token: emp.token });
  assert.ok(empMe.json.permissions.includes('alerts.view'));

  // Employee delete user -> approval queued, not executed; boss approves.
  const del = await call('DELETE', `/api/admin/users/${victim.user.id}`, { token: emp.token });
  assert.equal(del.status, 202);
  assert.equal(del.json.approvalRequired, true);
  const stillThere = await call('GET', '/api/admin/users?q=victim', { token: boss.token });
  assert.equal(stillThere.json.users.length, 1);
  const decide = await call('POST', `/api/admin/approvals/${del.json.approval.id}/decide`, {
    token: boss.token, body: { approve: true, note: 'ok' },
  });
  assert.equal(decide.json.approval.status, 'approved');
  const gone = await call('GET', '/api/admin/users?q=victim', { token: boss.token });
  assert.equal(gone.json.users.length, 0);

  // Rejected approval does not execute (export).
  const exp = await call('GET', '/api/admin/export/users', { token: emp.token });
  assert.equal(exp.status, 202);
  await call('POST', `/api/admin/approvals/${exp.json.approval.id}/decide`, {
    token: boss.token, body: { approve: false, note: 'no' },
  });
  const exp2 = await call('GET', '/api/admin/export/users', { token: emp.token });
  assert.equal(exp2.status, 202); // still gated

  // Tasks lifecycle + attendance.
  const task = await call('POST', '/api/admin/tasks', {
    token: boss.token,
    body: { title: 'Review channels', assigneeId: empReg.user.id, priority: 'high', deadline: new Date(Date.now() + 86400000).toISOString() },
  });
  assert.equal(task.status, 201);
  const done = await call('PATCH', `/api/admin/tasks/${task.json.task.id}`, {
    token: emp.token, body: { status: 'done', comment: 'All good' },
  });
  assert.equal(done.json.task.status, 'done');
  assert.equal(done.json.task.comments.length, 1);
  assert.equal((await call('POST', '/api/admin/attendance/clock-in', { token: emp.token })).status, 200);
  assert.equal((await call('POST', '/api/admin/attendance/break-start', { token: emp.token })).status, 200);
  assert.equal((await call('POST', '/api/admin/attendance/break-end', { token: emp.token })).status, 200);
  assert.equal((await call('POST', '/api/admin/attendance/clock-out', { token: emp.token })).status, 200);
  const perf = await call('GET', '/api/admin/performance?period=week', { token: boss.token });
  assert.ok(perf.json.rows.find((r) => r.userId === empReg.user.id).tasksDone >= 1);

  // Chat permissions + message + pin.
  const channels = await call('GET', '/api/admin/chat/channels', { token: emp.token });
  const general = channels.json.channels.find((c) => c.slug === 'general');
  assert.ok(general);
  const msg = await call('POST', '/api/admin/chat/messages', {
    token: emp.token, body: { channelId: general.id, text: 'Hello team' },
  });
  assert.equal(msg.status, 201);
  const pin = await call('POST', `/api/admin/chat/messages/${msg.json.message.id}/pin`, { token: boss.token });
  assert.equal(pin.json.message.pinned, true);
  const normal = (await call('POST', '/api/auth/register', { body: { email: 'normal@example.com', password: 'secret123', agreeTerms: true, } })).json;
  assert.equal((await call('GET', '/api/admin/chat/channels', { token: normal.token })).status, 403);

  // Bulk verify (no approval) + bulk delete (approval).
  const bulk = await call('POST', '/api/admin/bulk', {
    token: boss.token, body: { kind: 'users', action: 'verify', ids: [normal.user.id] },
  });
  assert.equal(bulk.json.done, 1);
  const bulkDel = await call('POST', '/api/admin/bulk', {
    token: emp.token, body: { kind: 'users', action: 'delete', ids: [normal.user.id] },
  });
  assert.equal(bulkDel.status, 202);

  // Scheduled announcement due -> job sends (via send-now path + status).
  const sched = await call('POST', '/api/admin/scheduled-announcements', {
    token: boss.token,
    body: { title: 'Hi', body: 'There', target: 'verified', scheduledAt: new Date(Date.now() - 1000).toISOString() },
  });
  assert.equal(sched.status, 201);
  const sentNow = await call('POST', `/api/admin/scheduled-announcements/${sched.json.scheduled.id}/send-now`, { token: boss.token });
  assert.equal(sentNow.json.scheduled.status, 'sent');

  // Banners public + feature flag gating + maintenance.
  const banner = await call('POST', '/api/admin/banners', {
    token: boss.token, body: { title: 'Sale', text: 'Now on', kind: 'banner', enabled: true },
  });
  assert.equal(banner.status, 201);
  const pub = await call('GET', '/api/public/config');
  assert.ok(pub.json.banners.some((b) => b.title === 'Sale'));
  await call('PATCH', '/api/admin/flags', { token: boss.token, body: { flags: { store: false } } });
  assert.equal((await call('GET', '/api/store', { token: normal.token })).status, 503);
  await call('PATCH', '/api/admin/flags', { token: boss.token, body: { flags: { store: true, maintenance: true } } });
  assert.equal((await call('GET', '/api/channels', { token: normal.token })).status, 503);
  assert.equal((await call('GET', '/api/admin/me', { token: boss.token })).status, 200); // staff bypass
  await call('PATCH', '/api/admin/flags', { token: boss.token, body: { flags: { maintenance: false } } });

  // IP restriction: employee blocked from a non-allowed IP.
  const ipMeta = await call('PATCH', `/api/admin/employees/${empReg.user.id}/meta`, {
    token: boss.token, body: { allowedIps: ['203.0.113.10'], deviceRestriction: true },
  });
  assert.deepEqual(ipMeta.json.employee.staffMeta.allowedIps, ['203.0.113.10']);
  const badIp = await call('PATCH', `/api/admin/employees/${empReg.user.id}/meta`, {
    token: boss.token, body: { allowedIps: ['not-an-ip'] },
  });
  assert.equal(badIp.status, 400);
  const blocked = await call('GET', '/api/admin/me', { token: emp.token });
  assert.equal(blocked.status, 403);
  assert.equal(blocked.json.code, 'ip_restricted');
  // Device restriction: clear IPs, new device pending -> approve -> ok.
  await call('PATCH', `/api/admin/employees/${empReg.user.id}/meta`, {
    token: boss.token, body: { allowedIps: [], deviceRestriction: true },
  });
  const pending = await call('GET', '/api/admin/me', {
    token: emp.token, headers: { 'x-device-id': 'test-device-1' },
  });
  assert.equal(pending.status, 403);
  assert.equal(pending.json.code, 'device_pending');
  const devices = await call('GET', '/api/admin/security/devices', { token: boss.token });
  const device = devices.json.devices.find((d) => d.deviceId === 'test-device-1');
  assert.ok(device);
  await call('PATCH', `/api/admin/security/devices/${device.id}`, {
    token: boss.token, body: { status: 'approved' },
  });
  const allowed = await call('GET', '/api/admin/me', {
    token: emp.token, headers: { 'x-device-id': 'test-device-1' },
  });
  assert.equal(allowed.status, 200);
  // Turn restriction back off for the remaining checks.
  await call('PATCH', `/api/admin/employees/${empReg.user.id}/meta`, {
    token: boss.token, body: { deviceRestriction: false },
  });

  // Live / activity / health / advanced / alerts endpoints.
  for (const url of ['/api/admin/live', '/api/admin/activity', '/api/admin/health',
    '/api/admin/analytics/advanced', '/api/admin/alerts', '/api/admin/security/devices']) {
    assert.equal((await call('GET', url, { token: boss.token })).status, 200, url);
  }
  // Problem report escalation.
  const problem = await call('POST', '/api/admin/problems', {
    token: emp.token, body: { title: 'Store broken', priority: 'high' },
  });
  assert.equal(problem.status, 201);
  // Dashboard layout save.
  const layout = await call('PUT', '/api/admin/dashboard-layout', {
    token: emp.token, body: { layout: [{ key: 'tasks', hidden: false }, { key: 'live', hidden: true }] },
  });
  assert.equal(layout.json.layout[0].key, 'tasks');
});
