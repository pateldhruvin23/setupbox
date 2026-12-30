'use strict';
/**
 * v9 backend tests: premium/promo, employee profile, leave, rota,
 * payroll, onboarding, KB, meetings, files, homepage offers, proof
 * attachments, attendance admin control, face-scan clock gate and
 * the forgotten-clock-out bug fix (stale shift auto-close).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');

const v9 = require('../src/v9');
const tz = require('../src/timezone');
const v8 = require('../src/v8');
const addDayKey = (key, n) => { const d = new Date(`${key}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

/* ---------------- pure logic ---------------- */

test('premium: status, expiry, extension', () => {
  const now = new Date('2026-12-24T12:00:00Z');
  assert.equal(v9.isPremium({}, now), false);
  const user = { staffMeta: { premium: { plan: 'premium', until: '2027-01-10T00:00:00Z' } } };
  assert.equal(v9.isPremium(user, now), true);
  assert.equal(v9.premiumStatus(user, now).daysLeft, 17);
  const expired = { staffMeta: { premium: { plan: 'premium', until: '2026-12-01T00:00:00Z' } } };
  assert.equal(v9.isPremium(expired, now), false);
  // Extension stacks on the later of now / current expiry.
  assert.equal(v9.premiumUntil(user, 30, now), '2027-02-09T00:00:00.000Z');
  assert.equal(v9.premiumUntil({}, 30, now), '2027-01-23T12:00:00.000Z');
});

test('promo: validation, limits, stats', () => {
  const now = new Date('2026-12-24T12:00:00Z');
  const days = { id: 'p1', ...v9.normalizePromo({ code: ' free30 ', kind: 'premium_days', value: 30, maxUses: 2 }) };
  assert.equal(days.code, 'FREE30');
  assert.equal(days.value, 30);
  assert.equal(v9.promoError(days, [], 'u1', now), null);
  assert.match(v9.promoError(days, [{ promoId: 'p1', userId: 'a' }, { promoId: 'p1', userId: 'b' }], 'u1', now), /usage limit/);
  assert.match(v9.promoError(days, [{ promoId: 'p1', userId: 'u1' }], 'u1', now), /already used/);
  assert.match(v9.promoError({ ...days, enabled: false }, [], 'u1', now), /turned off/);
  assert.match(v9.promoError({ ...days, expiresAt: '2026-12-01' }, [], 'u1', now), /expired/);
  assert.throws(() => v9.normalizePromo({ code: 'x!', kind: 'premium_days' }), /at least 3/);
  const stats = v9.promoStats(days, [{ promoId: 'p1', createdAt: '2026-12-20' }, { promoId: 'other' }]);
  assert.equal(stats.uses, 1);
  assert.equal(stats.remaining, 1);
});

test('attachments: kinds, size cap, count cap', () => {
  assert.equal(v9.attachmentKind('data:image/png;base64,AAA'), 'image');
  assert.equal(v9.attachmentKind('data:image/gif;base64,AAA'), 'gif');
  assert.equal(v9.attachmentKind('data:video/mp4;base64,AAA'), 'video');
  assert.equal(v9.attachmentKind('https://x.example/clip.webm'), 'video');
  assert.equal(v9.attachmentKind('https://x.example/doc.pdf'), 'document');
  assert.equal(v9.attachmentKind('javascript:alert(1)'), 'unsupported');
  assert.equal(v9.validateAttachments([{ url: 'https://x.example/a.png' }])[0].kind, 'image');
  assert.throws(() => v9.validateAttachments([{ url: 'https://x.example/a.pdf' }]),
    /image, GIF or short video/);
  assert.equal(v9.validateAttachments([{ url: 'https://x.example/a.pdf' }],
    { kinds: ['image', 'gif', 'video', 'document', 'link'] }).length, 1);
  const big = `data:image/png;base64,${'A'.repeat(8 * 1024 * 1024)}`;
  assert.throws(() => v9.validateAttachments([{ url: big }]), /max 1MB upload in database-saver mode/);
  assert.equal(v9.validateAttachments(
    Array.from({ length: 6 }, () => ({ url: 'https://x.example/a.png' }))).length, 5);
});

test('offers: audience + schedule visibility', () => {
  const now = new Date('2026-12-24T12:00:00Z');
  const base = { kind: 'offer', enabled: true, audience: 'all' };
  assert.equal(v9.offerVisibleTo(base, { premium: false }, now), true);
  assert.equal(v9.offerVisibleTo({ ...base, audience: 'free' }, { premium: true }, now), false);
  assert.equal(v9.offerVisibleTo({ ...base, audience: 'premium' }, { premium: false }, now), false);
  assert.equal(v9.offerVisibleTo({ ...base, audience: 'premium' }, { premium: true }, now), true);
  assert.equal(v9.offerVisibleTo({ ...base, enabled: false }, {}, now), false);
  assert.equal(v9.offerVisibleTo({ ...base, startsAt: '2026-12-25T00:00:00Z' }, {}, now), false);
  assert.equal(v9.offerVisibleTo({ ...base, endsAt: '2026-12-24T00:00:00Z' }, {}, now), false);
});

test('BUG FIX pure: stale open shift auto-closes, fresh one does not', () => {
  const now = new Date('2026-12-24T09:00:00Z'); // 09:00 London (GMT)
  const yesterday = { clockInAt: '2026-12-23T09:00:00Z', clockOutAt: null };
  assert.equal(v9.isStaleOpen(yesterday, now), true);
  assert.equal(v9.isStaleOpen({ clockInAt: '2026-12-24T08:00:00Z', clockOutAt: null }, now), false);
  assert.equal(v9.isStaleOpen({ ...yesterday, clockOutAt: '2026-12-23T17:00:00Z' }, now), false);
  // With a 17:00 shift end: closes at 17:00 London same day.
  const patch = v9.autoClosePatch(yesterday, '17:00');
  assert.equal(patch.clockOutAt, '2026-12-23T17:00:00.000Z');
  assert.equal(patch.autoClosed, true);
  assert.equal(patch.needsReview, true);
  // Without a shift end: closes at London midnight (end of that day).
  const patch2 = v9.autoClosePatch(yesterday);
  assert.equal(patch2.clockOutAt, '2026-12-24T00:00:00.000Z'); // London midnight
  assert.ok(new Date(patch2.clockOutAt) > new Date(yesterday.clockInAt));
  // Summer (BST): 09:00 London = 08:00Z; midnight London = 23:00Z previous UTC day.
  const summer = { clockInAt: '2026-07-01T08:00:00Z', clockOutAt: null };
  assert.equal(v9.isStaleOpen(summer, new Date('2026-07-02T08:00:00Z')), true);
  assert.equal(v9.autoClosePatch(summer).clockOutAt, '2026-07-01T23:00:00.000Z');
  assert.equal(
    v9.autoClosePatch(summer, '17:00').clockOutAt,
    '2026-07-01T16:00:00.000Z'); // 17:00 BST
});

test('face: descriptor validation, distance, average, threshold', () => {
  const a = v9.DEMO_FACE_DESCRIPTOR;
  assert.equal(a.length, 128);
  assert.ok(v9.validateDescriptor(a));
  assert.equal(v9.validateDescriptor([1, 2, 3]), null);
  assert.equal(v9.validateDescriptor(Array(128).fill(NaN)), null);
  assert.equal(v9.descriptorDistance(a, a), 0);
  assert.equal(v9.faceMatch(a, a, 0.5).match, true);
  const far = a.map((v) => v + 0.2); // distance ~2.26
  assert.equal(v9.faceMatch(a, far, 0.5).match, false);
  const near = a.map((v) => v + 0.01); // distance ~0.11
  assert.equal(v9.faceMatch(a, near, 0.5).match, true);
  const avg = v9.averageDescriptors([a, a, near]);
  assert.equal(v9.faceMatch(a, avg, 0.5).match, true);
});

test('leave: inclusive days, balances, who-is-off', () => {
  assert.equal(v9.leaveDays('2026-12-24', '2026-12-24'), 1);
  assert.equal(v9.leaveDays('2026-12-24', '2026-12-28'), 5);
  assert.equal(v9.leaveDays('2026-12-28', '2026-12-24'), 0);
  const year = String(new Date().getFullYear());
  const bal = v9.leaveBalances({ id: 'u1' }, [
    { userId: 'u1', type: 'annual', status: 'approved', days: 5, startDate: `${year}-06-01` },
    { userId: 'u1', type: 'annual', status: 'pending', days: 3, startDate: `${year}-07-01` },
    { userId: 'u1', type: 'sick', status: 'approved', days: 2, startDate: `${year}-06-01` },
  ]);
  assert.deepEqual(bal.annual, { allowance: 25, used: 5, pending: 3, remaining: 20 });
  assert.equal(bal.unpaid.remaining, null);
  const reqs = [
    { userId: 'u1', status: 'approved', startDate: '2026-12-23', endDate: '2026-12-27' },
    { userId: 'u2', status: 'pending', startDate: '2026-12-23', endDate: '2026-12-27' },
  ];
  assert.equal(v9.onLeaveOn(reqs, 'u1', '2026-12-24'), true);
  assert.equal(v9.onLeaveOn(reqs, 'u2', '2026-12-24'), false);
});

test('rota warnings + week dates', () => {
  const week = v9.weekDates('2026-12-21'); // Monday start
  assert.deepEqual(week, ['2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24',
    '2026-12-25', '2026-12-26', '2026-12-27']);
  const shifts = [
    { date: '2026-12-21', userId: 'a' }, { date: '2026-12-21', userId: 'b' },
    { date: '2026-12-22', userId: 'a' },
  ];
  const warn = v9.rotaWarnings(shifts, week, 2);
  assert.equal(warn.length, 6); // every day except Monday understaffed
  assert.ok(warn.some((w) => w.date === '2026-12-22' && w.scheduled === 1 && w.understaffed));
});

test('payroll: hours, overtime over 8h/day at 1.5x, breaks excluded', () => {
  const records = [
    { userId: 'u1', clockInAt: '2026-12-01T09:00:00Z', clockOutAt: '2026-12-01T19:00:00Z',
      breaks: [{ startAt: '2026-12-01T13:00:00Z', endAt: '2026-12-01T14:00:00Z' }] }, // 9h worked
    { userId: 'u1', clockInAt: '2026-12-02T09:00:00Z', clockOutAt: '2026-12-02T17:00:00Z', breaks: [] }, // 8h
    { userId: 'u1', clockInAt: '2026-11-30T09:00:00Z', clockOutAt: '2026-11-30T17:00:00Z', breaks: [] }, // other month
  ];
  const slip = v9.payslip({
    user: { id: 'u1', name: 'U', staffMeta: { employeeProfile: { hourlyRate: 10 } } },
    records, month: '2026-12', workedSecondsFn: v8.workedSeconds,
  });
  assert.equal(slip.totalHours, 17);
  assert.equal(slip.overtimeHours, 1);
  assert.equal(slip.regularHours, 16);
  assert.equal(slip.grossPay, 16 * 10 + 1 * 15);
});

test('onboarding progress, KB search, folder visibility, profile privacy', () => {
  const steps = v9.normalizeOnboardingSteps(null);
  assert.ok(steps.some((s) => s.kind === 'face'));
  const prog = v9.onboardingProgress({ steps: steps.map((s, i) => ({ ...s, done: i < 3 })) });
  assert.equal(prog.done, 3);
  assert.equal(prog.complete, false);
  const articles = [
    { title: 'Clock in SOP', body: 'Use face scan', category: 'Attendance' },
    { title: 'Refund guide', body: 'Stripe dashboard', category: 'Billing' },
  ];
  assert.equal(v9.kbSearch(articles, 'face').length, 1);
  assert.equal(v9.kbSearch(articles, '', 'Billing').length, 1);
  assert.equal(v9.folderVisible({ allowedPermissions: [] }, []), true);
  assert.equal(v9.folderVisible({ allowedPermissions: ['files.manage'] }, ['files.view']), false);
  assert.equal(v9.folderVisible({ allowedPermissions: ['files.manage'] }, ['files.manage']), true);
  const pub = v9.publicEmployeeProfile({
    department: 'Support', hourlyRate: 15, emergencyContact: { name: 'X' }, phone: '123',
  });
  assert.equal(pub.department, 'Support');
  assert.equal(pub.hourlyRate, undefined);
  assert.equal(pub.emergencyContact, undefined);
  assert.equal(pub.phone, undefined);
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

test('integration: v9 gate, face clock, stale fix, premium, HR sections', async (t) => {
  const port = 5100 + Math.floor(Math.random() * 400);
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'index.js')], {
    env: {
      ...process.env, PORT: String(port), DATABASE_URL: '',
      ADMIN_EMAILS: 'boss@example.com', APP_URL: 'http://localhost:5173',
      STRIPE_SECRET_KEY: '', STRIPE_PRICE_ID: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(() => { child.kill('SIGKILL'); });
  const health = await waitForHealth(base, child);
  assert.equal(health.version, '11.4.3');
  assert.equal(health.features.faceClock, true);
  assert.equal(health.features.premium, true);
  assert.equal(health.stripeConfigured, false);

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
    try { json = JSON.parse(text); } catch { /* csv */ }
    return { status: r.status, json, text };
  };
  const register = (email, name) => call('POST', '/api/auth/register', {
    body: { email, password: 'secret123', agreeTerms: true, name },
  });
  const boss = (await register('boss@example.com', 'Boss')).json;
  const emp = (await register('emp@example.com', 'Emp')).json;
  const emp2 = (await register('emp2@example.com', 'Emp Two')).json;
  const user = (await register('user@example.com', 'User')).json;
  const bossT = boss.token; const empT = emp.token; const emp2T = emp2.token; const userT = user.token;

  // Make Emp an employee with broad (but not all) permissions.
  const made = await call('POST', '/api/admin/employees', {
    token: bossT,
    body: {
      email: 'emp@example.com',
      permissions: ['overview.view', 'chat.use', 'problems.report', 'tasks.view',
        'attendance.view', 'attendance.manage', 'offers.manage', 'kb.view',
        'leave.manage', 'rota.view', 'rota.manage', 'files.view', 'meetings.view',
        'onboarding.view', 'staffprofile.view', 'billing.view', 'billing.manage',
        'payroll.view'],
    },
  });
  assert.equal(made.status, 201);
  await call('POST', '/api/admin/employees', {
    token: bossT, body: { email: 'emp2@example.com', permissions: ['overview.view', 'chat.use', 'kb.view'] },
  });

  /* --- E: clock gate --- */
  const gated = await call('GET', '/api/admin/overview', { token: empT });
  assert.equal(gated.status, 403);
  assert.equal(gated.json.code, 'clock_in_required');
  // /me and clock-status stay reachable; super admin never gated.
  assert.equal((await call('GET', '/api/admin/me', { token: empT })).status, 200);
  const status0 = await call('GET', '/api/admin/v9/clock-status', { token: empT });
  assert.equal(status0.json.clockInRequired, true);
  assert.equal(status0.json.faceEnrolled, false);
  assert.equal((await call('GET', '/api/admin/overview', { token: bossT })).status, 200);

  // Clock in without a face: told to register first.
  const noFace = await call('POST', '/api/admin/attendance/clock-in', { token: empT, body: {} });
  assert.equal(noFace.status, 403);
  assert.equal(noFace.json.code, 'face_not_enrolled');

  // Enrol (3 samples averaged), wrong face rejected, right face in.
  const descriptor = v9.DEMO_FACE_DESCRIPTOR;
  const enrol = await call('POST', '/api/admin/v9/face/enrol', {
    token: empT, body: { descriptors: [descriptor, descriptor, descriptor] },
  });
  assert.equal(enrol.status, 200);
  const wrong = await call('POST', '/api/admin/attendance/clock-in', {
    token: empT, body: { faceDescriptor: descriptor.map((v) => v + 0.2) },
  });
  assert.equal(wrong.status, 403);
  assert.equal(wrong.json.code, 'face_mismatch');
  const clockIn = await call('POST', '/api/admin/attendance/clock-in', {
    token: empT, body: { faceDescriptor: descriptor },
  });
  assert.equal(clockIn.status, 200);
  assert.equal(clockIn.json.record.faceVerifiedIn, true);
  assert.equal((await call('GET', '/api/admin/overview', { token: empT })).status, 200);

  /* --- D: chat + problem proof attachments --- */
  const chat = await call('POST', '/api/admin/chat/messages', {
    token: empT,
    body: { channelId: (await call('GET', '/api/admin/chat/channels', { token: empT })).json.channels[0].id,
      text: 'proof attached', attachments: [{ url: 'https://x.example/proof.png' }] },
  });
  assert.equal(chat.status, 201);
  assert.equal(chat.json.message.attachments[0].kind, 'image');
  const problem = await call('POST', '/api/admin/problems', {
    token: empT,
    body: { title: 'Guide wrong', attachments: [{ url: 'https://x.example/clip.mp4' }] },
  });
  assert.equal(problem.status, 201);
  const approvals = await call('GET', '/api/admin/approvals', { token: bossT });
  assert.ok(approvals.json.approvals.some(
    (a) => a.title === 'Guide wrong' && a.attachments?.[0]?.kind === 'video'));

  /* --- C: homepage offers audience --- */
  await call('POST', '/api/admin/banners', {
    token: empT,
    body: { kind: 'offer', title: 'Free users offer', audience: 'free',
      mediaUrl: 'https://x.example/offer.gif', ctaLabel: 'Get Premium', linkUrl: '/profile' },
  });
  await call('POST', '/api/admin/banners', {
    token: empT, body: { kind: 'offer', title: 'Premium members offer', audience: 'premium' },
  });
  const guestOffers = await call('GET', '/api/home/offers');
  assert.ok(guestOffers.json.offers.some((o) => o.title === 'Free users offer'));
  assert.ok(!guestOffers.json.offers.some((o) => o.title === 'Premium members offer'));

  /* --- 6: promo codes --- */
  const promo = await call('POST', '/api/admin/v9/promos', {
    token: bossT, body: { code: 'TEST30', kind: 'premium_days', value: 30, maxUses: 1 },
  });
  assert.equal(promo.status, 201);
  await call('POST', '/api/admin/v9/promos', {
    token: bossT, body: { code: 'SAVE25', kind: 'percent_off', value: 20 },
  });
  const redeem = await call('POST', '/api/premium/redeem', {
    token: userT, body: { code: 'test30' },
  });
  assert.equal(redeem.status, 200);
  assert.equal(redeem.json.premium.active, true);
  // Per-user once + max uses: second user cannot reuse the 1-use code.
  const user2 = (await register('user2@example.com', 'User Two')).json;
  assert.equal((await call('POST', '/api/premium/redeem', {
    token: user2.token, body: { code: 'TEST30' },
  })).status, 400);
  const pct = await call('POST', '/api/premium/redeem', {
    token: user2.token, body: { code: 'SAVE25' },
  });
  assert.equal(pct.status, 200);
  assert.match(pct.json.message, /20% off saved/);

  // Premium user now sees premium offer, not the free one.
  const premiumOffers = await call('GET', '/api/home/offers', { token: userT });
  assert.ok(premiumOffers.json.offers.some((o) => o.title === 'Premium members offer'));
  assert.ok(!premiumOffers.json.offers.some((o) => o.title === 'Free users offer'));

  /* --- 5: Stripe unconfigured = clear 503, never a fake payment --- */
  const checkout = await call('POST', '/api/premium/checkout', { token: user2.token, body: {} });
  assert.equal(checkout.status, 503);
  assert.match(checkout.json.error, /not set up yet.*STRIPE_SECRET_KEY/);
  const mePremium = await call('GET', '/api/premium/me', { token: userT });
  assert.equal(mePremium.json.invoices.length, 1);
  assert.equal(mePremium.json.invoices[0].source, 'promo:TEST30');

  // Premium-only channel: premium user can create, free user cannot
  // create one or add it from the store.
  await call('PATCH', `/api/admin/users/${user.user.id}`, {
    token: bossT, body: { emailVerified: true },
  });
  await call('POST', '/api/uploader/become', { token: userT, body: {} });
  const premChannel = await call('POST', '/api/channels', {
    token: userT, body: { name: 'Premium Movies', isPublic: true, premiumOnly: true },
  });
  assert.equal(premChannel.status, 201);
  assert.equal(premChannel.json.channel.premiumOnly, true);
  assert.equal((await call('POST', '/api/channels', {
    token: user2.token, body: { name: 'Nope', premiumOnly: true },
  })).status, 403);
  assert.equal((await call('POST', `/api/store/${premChannel.json.channel.id}/add`, {
    token: user2.token, body: {},
  })).status, 403);

  // Employee premium grant is approval-gated; super admin approves.
  const grantReq = await call('POST', '/api/admin/v9/billing/grant', {
    token: empT, body: { userId: user2.user.id, days: 7 },
  });
  assert.equal(grantReq.status, 202);
  const pending = await call('GET', '/api/admin/approvals?status=pending', { token: bossT });
  const grantApproval = pending.json.approvals.find((a) => a.action === 'premium.grant');
  assert.ok(grantApproval);
  await call('POST', `/api/admin/approvals/${grantApproval.id}/decide`, {
    token: bossT, body: { approve: true },
  });
  assert.equal((await call('GET', '/api/premium/me', { token: user2.token }))
    .json.premium.active, true);

  /* --- 15: employee profile + privacy --- */
  const profile = await call('PATCH', `/api/admin/v9/staff-profiles/${emp.user.id}`, {
    token: bossT,
    body: { department: 'Support', jobTitle: 'Lead', employeeCode: 'SB-100',
      joiningDate: '2026-12-01', hourlyRate: 20,
      emergencyContact: { name: 'Mum', phone: '07000000000' } },
  });
  assert.equal(profile.status, 200);
  assert.equal(profile.json.profile.hourlyRate, 20);
  const myProfile = await call('GET', '/api/admin/v9/my-profile', { token: empT });
  assert.equal(myProfile.json.profile.employeeCode, 'SB-100');
  assert.equal(myProfile.json.faceEnrolled, true);
  // Face descriptor + emergency contact never leak via public user.
  const meUser = await call('GET', '/api/auth/me', { token: empT });
  assert.equal(JSON.stringify(meUser.json).includes('descriptor'), false);
  assert.equal(JSON.stringify(meUser.json).includes('07000000000'), false);

  /* --- 16: leave --- */
  const today = tz.dayKey(new Date());
  // Keep leave inside the current year (balances are per-year; near
  // New Year today+2 would land in next year and used would read 0).
  const leaveStart = addDayKey(today, 2).startsWith(today.slice(0, 4)) ? 2 : 0;
  const leave = await call('POST', '/api/admin/v9/leave', {
    token: empT,
    body: { type: 'annual', startDate: addDayKey(today, leaveStart), endDate: addDayKey(today, leaveStart + 1),
      reason: 'Family' },
  });
  assert.equal(leave.status, 201);
  assert.equal(leave.json.request.days, 2);
  const decided = await call('PATCH', `/api/admin/v9/leave/${leave.json.request.id}/decide`, {
    token: bossT, body: { approve: true, note: 'Enjoy' },
  });
  assert.equal(decided.json.request.status, 'approved');
  const leaveView = await call('GET', '/api/admin/v9/leave', { token: empT });
  assert.equal(leaveView.json.balances.annual.used, 2);
  await call('POST', '/api/admin/v9/holidays', {
    token: bossT, body: { date: '2026-12-25', name: 'Christmas Day' },
  });

  /* --- 17: rota + swap --- */
  const monday = addDayKey(today, -((new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7));
  const shift = await call('POST', '/api/admin/v9/rota', {
    token: bossT,
    body: { userId: emp.user.id, date: monday, start: '09:00', end: '17:00' },
  });
  assert.equal(shift.status, 201);
  const rotaView = await call('GET', `/api/admin/v9/rota?week=${monday}`, { token: empT });
  assert.ok(rotaView.json.warnings.length > 0); // understaffed days flagged
  const swap = await call('POST', '/api/admin/v9/rota/swaps', {
    token: empT, body: { shiftId: shift.json.shift.id, toUserId: emp2.user.id },
  });
  assert.equal(swap.status, 201);
  const swapDecide = await call('PATCH', `/api/admin/v9/rota/swaps/${swap.json.swap.id}/decide`, {
    token: bossT, body: { approve: true },
  });
  assert.equal(swapDecide.json.swap.status, 'approved');

  /* --- 19/20/25/26: onboarding, KB, meetings, files --- */
  const onboarding = await call('POST', '/api/admin/v9/onboarding/assign', {
    token: bossT, body: { userId: emp2.user.id },
  });
  assert.equal(onboarding.status, 201);
  const record = onboarding.json.record;
  const step = await call('PATCH', `/api/admin/v9/onboarding/records/${record.id}/step`, {
    token: bossT,
    body: { stepId: record.steps[1].id, done: true,
      document: { url: 'https://x.example/id.pdf' } },
  });
  assert.equal(step.json.record.steps[1].document.kind, 'document');
  const signoff = await call('POST', `/api/admin/v9/onboarding/records/${record.id}/signoff`, {
    token: bossT, body: {},
  });
  assert.equal(signoff.json.record.signedOffBy, boss.user.id);

  await call('POST', '/api/admin/v9/kb', {
    token: bossT,
    body: { title: 'Face clock SOP', category: 'Attendance', body: 'Clock in with face scan.' },
  });
  const kb = await call('GET', '/api/admin/v9/kb?q=face', { token: empT });
  assert.ok(kb.json.articles.some((a) => a.title === 'Face clock SOP'));
  assert.equal((await call('POST', '/api/admin/v9/kb', {
    token: empT, body: { title: 'Nope', body: 'x' },
  })).status, 403); // kb.view only, no kb.edit

  const meeting = await call('POST', '/api/admin/v9/meetings', {
    token: bossT,
    body: { title: 'Weekly sync', startsAt: new Date(Date.now() + 86400000).toISOString(),
      attendeeIds: [emp.user.id], agenda: 'Roadmap',
      actionItems: [{ title: 'Prepare rota', assigneeId: emp.user.id }] },
  });
  assert.equal(meeting.status, 201);
  assert.ok(meeting.json.meeting.actionItems[0].taskId);
  const tasks = await call('GET', '/api/admin/tasks', { token: empT });
  assert.ok(JSON.stringify(tasks.json).includes('Prepare rota'));

  const folder = await call('POST', '/api/admin/v9/files/folders', {
    token: bossT, body: { name: 'Handbook', allowedPermissions: ['files.view'] },
  });
  assert.equal(folder.status, 201);
  const file = await call('POST', '/api/admin/v9/files', {
    token: bossT,
    body: { folderId: folder.json.folder.id, name: 'Staff handbook',
      url: 'https://x.example/handbook.pdf' },
  });
  assert.equal(file.status, 201);
  const filesView = await call('GET', '/api/admin/v9/files', { token: empT });
  assert.ok(filesView.json.files.some((f) => f.name === 'Staff handbook'));

  /* --- A: attendance admin control --- */
  const control = await call('GET', '/api/admin/v9/attendance/manage', { token: empT });
  assert.ok(control.json.staff.some((s) => s.id === emp2.user.id));
  // Admin clocks Emp Two in/out on their behalf (audited, no face).
  const adminIn = await call('POST', '/api/admin/v9/attendance/manage/clock', {
    token: bossT, body: { userId: emp2.user.id, action: 'clock-in', reason: 'Forgot phone' },
  });
  assert.equal(adminIn.status, 200);
  assert.equal(adminIn.json.record.adminEdited, true);
  const adminOut = await call('POST', '/api/admin/v9/attendance/manage/clock', {
    token: bossT, body: { userId: emp2.user.id, action: 'clock-out', reason: 'Shift done' },
  });
  assert.equal(adminOut.status, 200);
  // Mark absent + add a manual entry + edit it.
  const absent = await call('POST', '/api/admin/v9/attendance/manage/records', {
    token: bossT, body: { userId: emp2.user.id, clockInAt: `${addDayKey(today, -1)}T09:00:00Z`, status: 'absent' },
  });
  assert.equal(absent.status, 201);
  const manual = await call('POST', '/api/admin/v9/attendance/manage/records', {
    token: bossT,
    body: { userId: emp.user.id,
      clockInAt: `${addDayKey(today, -2)}T09:00:00Z`,
      clockOutAt: `${addDayKey(today, -2)}T19:00:00Z`, reason: 'Paper timesheet' },
  });
  assert.equal(manual.status, 201);
  const edited = await call('PATCH',
    `/api/admin/v9/attendance/manage/records/${manual.json.record.id}`, {
      token: bossT, body: { needsReview: false, reason: 'Checked' },
    });
  assert.equal(edited.json.record.adminEdited, true);

  /* --- 18: payroll from attendance (10h day = 8 + 2 overtime) --- */
  const month = addDayKey(today, -2).slice(0, 7);
  const payroll = await call('GET', `/api/admin/v9/payroll?month=${month}`, { token: bossT });
  const empRow = payroll.json.rows.find((r) => r.userId === emp.user.id);
  assert.ok(empRow.totalHours >= 10);
  assert.ok(empRow.overtimeHours >= 2);
  assert.equal(empRow.hourlyRate, 20);
  const csv = await call('GET', `/api/admin/v9/payroll/export?month=${month}`, { token: bossT });
  assert.equal(csv.status, 200);
  assert.match(csv.text, /Emp/);

  /* --- B: forgotten clock-out regression ---
     Emp is still clocked in from earlier. Admin back-dates that open
     record to yesterday (forgot to clock out). Next day must NOT be
     stuck: status auto-closes it and a fresh face clock-in works. */
  const attendance = await call('GET', '/api/admin/attendance', { token: empT });
  const open = attendance.json.records.find((r) => r.userId === emp.user.id && !r.clockOutAt);
  assert.ok(open, 'emp should have an open record');
  const yesterday = addDayKey(today, -1);
  await call('PATCH', `/api/admin/v9/attendance/manage/records/${open.id}`, {
    token: bossT,
    body: { clockInAt: `${yesterday}T09:00:00Z`, reason: 'Simulate forgotten clock-out' },
  });
  const statusAfter = await call('GET', '/api/admin/v9/clock-status', { token: empT });
  assert.equal(statusAfter.json.clockedIn, false);
  assert.ok(statusAfter.json.staleClosed.length >= 1);
  assert.equal(statusAfter.json.staleClosed[0].autoClosed, true);
  assert.equal(statusAfter.json.staleClosed[0].needsReview, true);
  // Gate applies again, then fresh clock-in succeeds (the old bug
  // blocked exactly this).
  assert.equal((await call('GET', '/api/admin/overview', { token: empT })).status, 403);
  const freshIn = await call('POST', '/api/admin/attendance/clock-in', {
    token: empT, body: { faceDescriptor: descriptor },
  });
  assert.equal(freshIn.status, 200);
  // Clock out also needs the face.
  assert.equal((await call('POST', '/api/admin/attendance/clock-out', {
    token: empT, body: {},
  })).status, 403);
  const clockOut = await call('POST', '/api/admin/attendance/clock-out', {
    token: empT, body: { faceDescriptor: descriptor },
  });
  assert.equal(clockOut.status, 200);
  assert.equal(clockOut.json.record.faceVerifiedOut, true);

  /* --- E: one-time bypass --- */
  const grant = await call('POST', '/api/admin/v9/clock/bypass-grant', {
    token: bossT, body: { userId: emp.user.id },
  });
  assert.equal(grant.status, 200);
  const bypassUse = await call('POST', '/api/admin/v9/clock/bypass-use', {
    token: empT, body: {},
  });
  assert.equal(bypassUse.status, 200);
  assert.equal(bypassUse.json.record.bypass, true);
  // Bypass is consumed: clock out (face), then bypass no longer works.
  await call('POST', '/api/admin/attendance/clock-out', {
    token: empT, body: { faceDescriptor: descriptor },
  });
  assert.equal((await call('POST', '/api/admin/v9/clock/bypass-use', {
    token: empT, body: {},
  })).status, 403);

  /* --- permission denial: emp2 has no offers/billing/attendance control --- */
  await call('POST', '/api/admin/v9/clock/bypass-grant', {
    token: bossT, body: { userId: emp2.user.id },
  });
  await call('POST', '/api/admin/v9/clock/bypass-use', { token: emp2T, body: {} });
  assert.equal((await call('GET', '/api/admin/v9/billing', { token: emp2T })).status, 403);
  assert.equal((await call('GET', '/api/admin/v9/attendance/manage', { token: emp2T })).status, 403);
  assert.equal((await call('POST', '/api/admin/banners', {
    token: emp2T, body: { kind: 'offer', title: 'Nope' },
  })).status, 403);
});
