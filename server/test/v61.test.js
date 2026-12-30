'use strict';
/**
 * v6.1 backend tests: permission model units + end-to-end employee
 * permission matrix against a spawned demo server (memory mode).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');

const {
  PERMISSION_KEYS, PRESETS, normalizePermissions,
  effectivePermissions, hasPermission, isSuperAdmin,
} = require('../src/permissions');
const { memoryStore } = require('../src/store');

test('permissions: presets, normalisation, effective sets', () => {
  assert.ok(PERMISSION_KEYS.includes('analytics.view'));
  assert.deepEqual(normalizePermissions(['analytics.view', 'bogus', 'analytics.view']),
    ['analytics.view']);
  assert.deepEqual(normalizePermissions({ 'users.view': true, 'users.ban': false }),
    ['users.view']);
  assert.deepEqual(normalizePermissions('["channels.view"]'), ['channels.view']);
  assert.deepEqual(effectivePermissions({ role: 'super_admin' }), PERMISSION_KEYS);
  assert.deepEqual(effectivePermissions({ role: 'admin' }), PERMISSION_KEYS); // legacy
  assert.deepEqual(effectivePermissions({ role: 'user' }), []);
  const emp = { role: 'employee', staffPermissions: PRESETS.analyst.permissions };
  assert.equal(hasPermission(emp, 'analytics.view'), true);
  assert.equal(hasPermission(emp, 'users.view'), false);
  assert.deepEqual(effectivePermissions({ ...emp, staffSuspended: true }), []);
  assert.equal(isSuperAdmin({ role: 'employee' }), false);
  for (const preset of Object.values(PRESETS)) {
    assert.ok(preset.permissions.every((k) => PERMISSION_KEYS.includes(k)));
  }
});

test('store: employee invite upsert/find/delete (memory)', async () => {
  const store = memoryStore();
  const inv = await store.upsertEmployeeInvite({
    email: 'New@Example.com', permissions: ['analytics.view'], preset: 'analyst',
  });
  assert.equal(inv.email, 'new@example.com');
  const again = await store.upsertEmployeeInvite({
    email: 'new@example.com', permissions: ['users.view'], preset: 'support',
  });
  assert.equal(again.id, inv.id);
  assert.deepEqual(again.permissions, ['users.view']);
  assert.equal((await store.findEmployeeInviteByEmail('new@example.com')).id, inv.id);
  assert.equal(await store.deleteEmployeeInvite(inv.id), true);
  assert.equal(await store.findEmployeeInviteByEmail('new@example.com'), null);
});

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

test('integration: employee permission matrix, toggles, invite flow', async (t) => {
  const port = 4800 + Math.floor(Math.random() * 400);
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'index.js')], {
    env: {
      ...process.env, PORT: String(port), DATABASE_URL: '',
      ADMIN_EMAILS: 'boss@example.com', APP_URL: 'http://localhost:5173',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(() => { child.kill('SIGKILL'); });
  await waitForHealth(base, child);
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
    try { json = JSON.parse(text); } catch { /* csv etc */ }
    return { status: r.status, json, text };
  };
  const register = (email, name) => call('POST', '/api/auth/register', {
    body: { email, password: 'secret123', agreeTerms: true, name },
  });

  const boss = await register('boss@example.com', 'Boss');
  assert.equal(boss.json.user.role, 'super_admin');
  const bossToken = boss.json.token;
  // v9: staff must clock in (face) before admin access by default.
  // This suite tests the permission matrix, so the boss turns the
  // clock gate off; v9.test.js covers the gate itself.
  await call('PATCH', '/api/admin/settings', {
    token: bossToken,
    body: { settings: { staff: { clockInRequired: false, faceClockRequired: false } } },
  });
  const worker = await register('worker@example.com', 'Worker');
  const plain = await register('plain@example.com', 'Plain');
  assert.equal(plain.json.user.role, 'user');

  // Normal user: no admin at all.
  assert.equal((await call('GET', '/api/admin/me', { token: plain.json.token })).status, 403);
  assert.equal((await call('GET', '/api/admin/analytics', { token: plain.json.token })).status, 403);

  // Super admin makes worker an Analyst (analytics + overview + export).
  const made = await call('POST', '/api/admin/employees', {
    token: bossToken, body: { email: 'worker@example.com', preset: 'analyst' },
  });
  assert.equal(made.status, 201);
  assert.equal(made.json.employee.role, 'employee');
  const workerId = made.json.employee.id;
  const workerToken = worker.json.token; // same token: permissions are live

  const me = await call('GET', '/api/admin/me', { token: workerToken });
  assert.equal(me.status, 200);
  assert.equal(me.json.isSuperAdmin, false);
  assert.ok(me.json.permissions.includes('analytics.view'));
  assert.ok(!me.json.permissions.includes('users.view'));

  // Allowed vs denied endpoints.
  assert.equal((await call('GET', '/api/admin/analytics', { token: workerToken })).status, 200);
  assert.equal((await call('GET', '/api/admin/overview', { token: workerToken })).status, 200);
  assert.equal((await call('GET', '/api/admin/users', { token: workerToken })).status, 403);
  assert.equal((await call('GET', '/api/admin/channels', { token: workerToken })).status, 403);
  assert.equal((await call('GET', '/api/admin/audit', { token: workerToken })).status, 403);
  assert.equal((await call('GET', '/api/admin/employees', { token: workerToken })).status, 403);
  const ann = await call('POST', '/api/admin/announcements', {
    token: workerToken, body: { title: 'Hi', body: 'Nope' },
  });
  assert.equal(ann.status, 403);
  // v8: data export is a major action — approval first, then download.
  const csvReq = await call('GET', '/api/admin/export/users', { token: workerToken });
  assert.equal(csvReq.status, 202);
  assert.equal(csvReq.json.approvalRequired, true);
  await call('POST', `/api/admin/approvals/${csvReq.json.approval.id}/decide`, {
    token: boss.json.token, body: { approve: true },
  });
  const csv = await call('GET', `/api/admin/export/users?approvalId=${csvReq.json.approval.id}`,
    { token: workerToken });
  assert.equal(csv.status, 200);
  assert.ok(csv.text.includes('worker@example.com'));

  // Employee cannot self-promote or touch the super admin.
  const selfPromote = await call('PATCH', `/api/admin/users/${workerId}`, {
    token: workerToken, body: { role: 'super_admin' },
  });
  assert.equal(selfPromote.status, 403);
  const banBoss = await call('PATCH', `/api/admin/users/${boss.json.user.id}`, {
    token: workerToken, body: { banned: true },
  });
  assert.equal(banBoss.status, 403);

  // Toggle analytics OFF -> immediate 403 with the same token.
  const toggled = await call('PATCH', `/api/admin/employees/${workerId}`, {
    token: bossToken, body: { permissions: ['overview.view'] },
  });
  assert.equal(toggled.status, 200);
  assert.equal((await call('GET', '/api/admin/analytics', { token: workerToken })).status, 403);
  assert.equal((await call('GET', '/api/admin/overview', { token: workerToken })).status, 200);

  // Suspend -> all admin access gone; restore -> back.
  await call('PATCH', `/api/admin/employees/${workerId}`, {
    token: bossToken, body: { suspended: true },
  });
  const meSuspended = await call('GET', '/api/admin/me', { token: workerToken });
  assert.deepEqual(meSuspended.json.permissions, []);
  assert.equal((await call('GET', '/api/admin/overview', { token: workerToken })).status, 403);
  await call('PATCH', `/api/admin/employees/${workerId}`, {
    token: bossToken, body: { suspended: false, permissions: ['users.view', 'users.verify'] },
  });
  assert.equal((await call('GET', '/api/admin/users', { token: workerToken })).status, 200);
  // users.verify allows verify but not ban.
  const verify = await call('PATCH', `/api/admin/users/${plain.json.user.id}`, {
    token: workerToken, body: { emailVerified: true },
  });
  assert.equal(verify.status, 200);
  const ban = await call('PATCH', `/api/admin/users/${plain.json.user.id}`, {
    token: workerToken, body: { banned: true },
  });
  assert.equal(ban.status, 403);

  // Invite flow: invite unknown email, register -> employee automatically.
  const invite = await call('POST', '/api/admin/employees', {
    token: bossToken, body: { email: 'newhire@example.com', preset: 'moderator' },
  });
  assert.equal(invite.status, 201);
  assert.equal(invite.json.invited, true);
  const hire = await register('newhire@example.com', 'New Hire');
  assert.equal(hire.json.user.role, 'employee');
  assert.ok(hire.json.user.permissions.includes('channels.delete'));
  const list = await call('GET', '/api/admin/employees', { token: bossToken });
  assert.equal(list.json.employees.length, 3); // worker + new hire + v8 demo employee
  assert.equal(list.json.invites.length, 0);
  assert.ok(list.json.superAdmins.some((u) => u.email === 'boss@example.com'));

  // Audit recorded employee + permission changes.
  const audit = await call('GET', '/api/admin/audit', { token: bossToken });
  const actions = audit.json.audit.map((a) => a.action);
  assert.ok(actions.includes('employee.create'));
  assert.ok(actions.includes('employee.invite'));
  assert.ok(actions.includes('employee.update'));

  // Remove employee -> back to normal user, admin denied.
  const removed = await call('DELETE', `/api/admin/employees/${workerId}`, { token: bossToken });
  assert.equal(removed.status, 200);
  assert.equal((await call('GET', '/api/admin/me', { token: workerToken })).status, 403);

  // Super admin still full access everywhere.
  for (const url of ['/api/admin/overview', '/api/admin/users', '/api/admin/channels',
    '/api/admin/analytics', '/api/admin/audit', '/api/admin/employees']) {
    assert.equal((await call('GET', url, { token: bossToken })).status, 200, url);
  }
});
