'use strict';
/**
 * v9 — premium plans + Stripe billing, promo codes, employee profile +
 * ID card, leave, shift rota + swaps, payroll, onboarding, knowledge
 * base, meetings, staff files, homepage offers endpoint, attendance
 * admin control, and the face-scan clock-in gate.
 *
 * Every admin section has its own per-employee permission toggle and is
 * server-enforced. Major employee actions (grant premium, payroll
 * export, delete attendance) go through the v8 approvals queue.
 * Face data: only the descriptor vector is stored, never a photo.
 */
const {
  normalizePermissions, isSuperAdmin, isEmployee, isStaff,
  effectivePermissions, hasPermission,
} = require('./permissions');
const v8 = require('./v8');
const v9 = require('./v9');
const tz = require('./timezone');
const mediaRefs = require('./mediaRefs');
const dbSaver = require('./dbSaver');
const v1146 = require('./v1146');
const promoMutex = v1146.createKeyedMutex();

function createAdminV9(ctx) {
  const {
    app, store, io, auth, optionalAuth, wrap, fail, logAdmin, publicUser,
    staffUser, adminV8, appUrl, perfCache, perfTtls,
  } = ctx;
  const metaOf = (u) => (u?.staffMeta && typeof u.staffMeta === 'object' ? u.staffMeta : {});
  const clean = v9.clean;
  const anyPerm = (...keys) => (req, _res, next) => {
    const me = staffUser(req);
    if (isSuperAdmin(me) || keys.some((k) => hasPermission(me, k))) return next();
    return next(fail(403, `You do not have permission: ${keys.join(' or ')}`, 'permission_denied'));
  };
  const staffOnly = (req, _res, next) => (isStaff(staffUser(req))
    ? next() : next(fail(403, 'Admin access required')));
  const csvCell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const sendCsv = (res, name, rows) => {
    res.set('Content-Type', 'text/csv; charset=utf-8');
    res.set('Content-Disposition', `attachment; filename="${name}.csv"`);
    res.send(rows.map((r) => r.map(csvCell).join(',')).join('\n'));
  };
  async function staffUsers() {
    const users = await store.listAllUsers('', 10000);
    return users.filter((u) => isStaff(u));
  }
  const nameOf = (u) => u?.name || u?.email || '';
  async function updateMeta(user, patch) {
    return store.updateUser(user.id, { staffMeta: { ...metaOf(user), ...patch } });
  }
  const settings = () => adminV8.settings();

  /* ================= premium + billing (5) ================= */
  const stripeConfigured = () => !!(process.env.STRIPE_SECRET_KEY && process.env.STRIPE_PRICE_ID);
  async function stripeApi(path, params = {}, method = 'POST') {
    const key = process.env.STRIPE_SECRET_KEY;
    if (!key) throw fail(503, 'Stripe is not configured yet — the admin needs to set STRIPE_SECRET_KEY and STRIPE_PRICE_ID on the server. No payment was taken.', 'stripe_not_configured');
    const body = new URLSearchParams();
    const add = (prefix, value) => {
      if (value === undefined || value === null) return;
      if (Array.isArray(value)) value.forEach((v, i) => add(`${prefix}[${i}]`, v));
      else if (typeof value === 'object') {
        Object.entries(value).forEach(([k, v]) => add(`${prefix}[${k}]`, v));
      } else body.append(prefix, String(value));
    };
    Object.entries(params).forEach(([k, v]) => add(k, v));
    const res = await fetch(`https://api.stripe.com/v1${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${key}`,
        ...(method === 'POST' ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
      },
      ...(method === 'POST' ? { body: body.toString() } : {}),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw fail(502, `Stripe error: ${data.error?.message || res.status}. No payment was taken.`, 'stripe_error');
    }
    return data;
  }
  async function grantPremium(user, { days, source, stripeCustomerId, stripeSubscriptionId, amountLabel }) {
    const until = v9.premiumUntil(user, days);
    const updated = await updateMeta(user, {
      premium: {
        plan: 'premium', until, source: source || 'admin',
        grantedAt: new Date().toISOString(),
        ...(stripeCustomerId ? { stripeCustomerId } : {}),
        ...(stripeSubscriptionId ? { stripeSubscriptionId } : {}),
      },
    });
    const invoice = await store.v8Create('billing_invoices', {
      userId: user.id, userEmail: user.email, plan: 'premium',
      days: Math.round(days), until, source: source || 'admin',
      amountLabel: amountLabel || (source === 'stripe' ? settings().premium.priceLabel : 'Free / granted'),
      status: 'paid',
    });
    io.to(`user:${user.id}`).emit('premium:updated', { premium: v9.premiumStatus(updated) });
    return { user: updated, invoice, until };
  }

  app.get('/api/premium/me', auth, wrap(async (req, res) => {
    const invoices = (await store.v8List('billing_invoices'))
      .filter((i) => i.userId === req.user.id);
    res.json({
      premium: v9.premiumStatus(req.dbUser),
      adFree: v9.adFreeStatus(req.dbUser),
      plan: {
        priceLabel: settings().premium.priceLabel,
        planDays: settings().premium.planDays,
        enabled: settings().premium.enabled,
        limitMultiplier: settings().premium.limitMultiplier,
      },
      stripeConfigured: stripeConfigured(),
      pendingDiscount: metaOf(req.dbUser).pendingDiscount || null,
      invoices,
    });
  }));

  app.post('/api/premium/checkout', auth, wrap(async (req, res) => {
    if (!settings().premium.enabled) throw fail(503, 'Premium is currently turned off by the admin', 'feature_disabled');
    if (!stripeConfigured()) {
      throw fail(503, 'Online payment is not set up yet — the admin needs to add STRIPE_SECRET_KEY and STRIPE_PRICE_ID on Render. No payment was taken. You can still redeem a promo code below.', 'stripe_not_configured');
    }
    // Percent-off promo (typed now or saved from an earlier redeem).
    let discountPct = Number(metaOf(req.dbUser).pendingDiscount?.percentOff) || 0;
    let promo = null;
    if (req.body?.promoCode) {
      const promos = await store.v8List('promo_codes');
      promo = promos.find((p) => p.code === clean(req.body.promoCode, 40).toUpperCase());
      const redemptions = await store.v8List('promo_redemptions');
      const problem = v9.promoError(promo, redemptions, req.user.id);
      if (problem) throw fail(400, problem);
      if (promo.kind === 'percent_off') discountPct = promo.value;
      else throw fail(400, 'That code gives free premium days — redeem it in Profile instead of checkout');
    }
    const params = {
      mode: 'subscription',
      'line_items[0][price]': process.env.STRIPE_PRICE_ID,
      'line_items[0][quantity]': 1,
      customer_email: req.dbUser.email,
      client_reference_id: req.user.id,
      success_url: `${appUrl()}/profile?premium=success&session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${appUrl()}/profile?premium=cancelled`,
      'metadata[userId]': req.user.id,
      'subscription_data[metadata][userId]': req.user.id,
    };
    // URLSearchParams builder handles nested objects; flat bracket keys
    // above pass through as-is.
    if (discountPct > 0) {
      const coupon = await stripeApi('/coupons', {
        percent_off: discountPct, duration: 'once',
        name: `Telnexa promo ${discountPct}% off`,
      });
      params['discounts[0][coupon]'] = coupon.id;
    }
    const session = await stripeApi('/checkout/sessions', params);
    if (promo) {
      await store.v8Create('promo_redemptions', {
        promoId: promo.id, code: promo.code, userId: req.user.id,
        kind: promo.kind, value: promo.value, via: 'checkout',
      });
    }
    res.json({ url: session.url, sessionId: session.id });
  }));

  /** Verify a finished Stripe checkout and grant premium (idempotent). */
  async function confirmStripeSession(sessionId, expectedUserId = null) {
    const session = await stripeApi(`/checkout/sessions/${encodeURIComponent(sessionId)}`, {}, 'GET');
    const userId = session.client_reference_id || session.metadata?.userId;
    if (!userId) throw fail(400, 'That checkout session is not linked to a Telnexa user');
    // Attack 02/08: another user's paid session must not grant anything
    // when presented by someone else — check BEFORE granting.
    if (expectedUserId && userId !== expectedUserId) {
      throw fail(403, 'That payment belongs to another account');
    }
    const paid = session.payment_status === 'paid' || session.status === 'complete';
    if (!paid) throw fail(402, 'Payment not completed yet — premium was not granted');
    const invoices = await store.v8List('billing_invoices');
    if (invoices.some((i) => i.stripeSessionId === session.id)) {
      const user = await store.findUserById(userId);
      return { user, already: true };
    }
    const user = await store.findUserById(userId);
    if (!user) throw fail(404, 'User not found');
    const granted = await grantPremium(user, {
      days: settings().premium.planDays, source: 'stripe',
      stripeCustomerId: session.customer || null,
      stripeSubscriptionId: session.subscription || null,
      amountLabel: session.amount_total != null
        ? `${(session.currency || 'gbp').toUpperCase()} ${(session.amount_total / 100).toFixed(2)}`
        : settings().premium.priceLabel,
    });
    await store.v8Update('billing_invoices', granted.invoice.id, { stripeSessionId: session.id });
    if (metaOf(user).pendingDiscount) {
      const fresh = await store.findUserById(userId);
      await updateMeta(fresh, { pendingDiscount: null });
    }
    return { user: granted.user, invoice: granted.invoice };
  }
  app.post('/api/premium/confirm', auth, wrap(async (req, res) => {
    if (!stripeConfigured()) throw fail(503, 'Stripe is not configured on the server', 'stripe_not_configured');
    const sessionId = clean(req.body?.sessionId, 200);
    if (!sessionId) throw fail(400, 'sessionId is required');
    const { user } = await confirmStripeSession(sessionId, req.user.id);
    if (user.id !== req.user.id) throw fail(403, 'That payment belongs to another account');
    res.json({ premium: v9.premiumStatus(user), message: 'Premium active — thank you!' });
  }));
  // Stripe webhook: we never trust the payload alone — the session is
  // re-fetched from Stripe with the secret key before granting.
  app.post('/api/premium/webhook', wrap(async (req, res) => {
    // Attack 08: forged webhooks rejected. Signature verified over the
    // raw body; session is still re-fetched from Stripe before granting.
    v1146.verifyStripeSignature(req.rawBody, req.headers['stripe-signature'],
      process.env.STRIPE_WEBHOOK_SECRET);
    const type = req.body?.type || '';
    const objectId = req.body?.data?.object?.id;
    if (type === 'checkout.session.completed' && objectId && stripeConfigured()) {
      await confirmStripeSession(objectId).catch((e) => console.error('[stripe webhook]', e.message));
    }
    res.json({ received: true });
  }));

  /* ================= promo codes (6) ================= */
  app.post('/api/premium/redeem', auth, wrap(async (req, res) => {
    const code = clean(req.body?.code, 40).toUpperCase();
    if (!code) throw fail(400, 'Enter a promo code');
    // Attack 09 (coupon x100): serialise check+claim per code so 20
    // parallel redeems cannot all pass the once-per-user/max-uses check.
    return promoMutex.run(`promo:${code}`, async () => {
    const promos = await store.v8List('promo_codes');
    const promo = promos.find((p) => p.code === code);
    const redemptions = await store.v8List('promo_redemptions');
    const problem = v9.promoError(promo, redemptions, req.user.id);
    if (problem) throw fail(400, problem);
    await store.v8Create('promo_redemptions', {
      promoId: promo.id, code: promo.code, userId: req.user.id,
      kind: promo.kind, value: promo.value, via: 'profile',
    });
    if (promo.kind === 'ad_free_days') {
      const until = v9.adFreeUntil(req.dbUser, promo.value);
      const fresh = await store.findUserById(req.user.id);
      const updated = await store.updateUser(req.user.id, {
        adFreeUntil: until,
        staffMeta: { ...(metaOf(fresh)), adFree: { until, code: promo.code, source: `promo:${promo.code}`, grantedAt: new Date().toISOString() } },
      });
      io.to(`user:${req.user.id}`).emit('adfree:updated', { adFree: v9.adFreeStatus(updated) });
      return res.json({
        premium: v9.premiumStatus(updated), adFree: v9.adFreeStatus(updated),
        message: `${promo.value} days ad-free added — no ads until ${new Date(until).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })}. Premium features are not included.`,
      });
    }
    if (promo.kind === 'premium_days') {
      const { user } = await grantPremium(req.dbUser, {
        days: promo.value, source: `promo:${promo.code}`, amountLabel: `Promo ${promo.code}`,
      });
      return res.json({
        premium: v9.premiumStatus(user), adFree: v9.adFreeStatus(user),
        message: `${promo.value} days of Premium added. Enjoy!`,
      });
    }
    await updateMeta(req.dbUser, {
      pendingDiscount: { percentOff: promo.value, code: promo.code, at: new Date().toISOString() },
    });
    return res.json({
      premium: v9.premiumStatus(req.dbUser), adFree: v9.adFreeStatus(req.dbUser),
      message: `${promo.value}% off saved — it will apply at checkout.`,
    });
    });
  }));

  app.get('/api/admin/v9/billing', auth, anyPerm('billing.view', 'billing.manage'), wrap(async (_req, res) => {
    const [users, invoices] = await Promise.all([
      store.listAllUsers('', 10000), store.v8List('billing_invoices'),
    ]);
    const premiumUsers = users.map((u) => ({ user: publicUser(u), premium: v9.premiumStatus(u) }))
      .filter((r) => r.premium.until);
    res.json({
      stripeConfigured: stripeConfigured(),
      priceLabel: settings().premium.priceLabel,
      premiumActive: premiumUsers.filter((r) => r.premium.active).length,
      premiumUsers, invoices: invoices.slice(0, 100),
      users: users.map((u) => publicUser(u)),
    });
  }));
  app.post('/api/admin/v9/billing/grant', auth, anyPerm('billing.manage'), wrap(async (req, res) => {
    const days = req.body?.days === undefined ? settings().premium.planDays
      : v1146.positiveInt(req.body.days, { min: 1, max: 366, label: 'Days' });
    const target = await store.findUserById(req.body?.userId || '');
    if (!target) throw fail(404, 'User not found');
    const approval = await adminV8.maybeApproval(req, 'premium.grant',
      { userId: target.id, days, reason: clean(req.body?.reason, 300) },
      `Grant ${days} days premium to ${target.email}`);
    if (approval) return adminV8.approvalResponse(res, approval);
    const { user } = await grantPremium(target, { days, source: 'admin' });
    await logAdmin(req, 'premium.grant', 'user', target.id, { days, email: target.email });
    res.json({ premium: v9.premiumStatus(user), message: `Premium granted to ${target.email} for ${days} days.` });
  }));
  app.post('/api/admin/v9/billing/revoke', auth, anyPerm('billing.manage'), wrap(async (req, res) => {
    const target = await store.findUserById(req.body?.userId || '');
    if (!target) throw fail(404, 'User not found');
    const updated = await updateMeta(target, {
      premium: { ...(metaOf(target).premium || {}), until: new Date().toISOString(), revokedBy: req.user.id },
    });
    await logAdmin(req, 'premium.revoke', 'user', target.id, { email: target.email });
    res.json({ premium: v9.premiumStatus(updated), message: `Premium revoked for ${target.email}.` });
  }));

  app.get('/api/admin/v9/promos', auth, anyPerm('promo.manage', 'billing.view'), wrap(async (_req, res) => {
    const [promos, redemptions] = await Promise.all([
      store.v8List('promo_codes'), store.v8List('promo_redemptions'),
    ]);
    res.json({
      promos: promos.map((p) => ({ ...p, stats: v9.promoStats(p, redemptions) })),
      redemptions: redemptions.slice(0, 100),
    });
  }));
  app.post('/api/admin/v9/promos', auth, anyPerm('promo.manage'), wrap(async (req, res) => {
    let data;
    try { data = v9.normalizePromo(req.body || {}); } catch (e) { throw fail(e.status || 400, e.message); }
    const existing = await store.v8List('promo_codes');
    if (existing.some((p) => p.code === data.code)) throw fail(409, `Promo code ${data.code} already exists`);
    const approval = await adminV8.maybeApproval(req, 'promo.create', { promo: data },
      `Create promo code ${data.code}`);
    if (approval) return adminV8.approvalResponse(res, approval);
    const promo = await store.v8Create('promo_codes', { ...data, createdBy: req.user.id });
    await logAdmin(req, 'promo.create', 'promo_code', promo.id, { code: promo.code });
    res.status(201).json({ promo });
  }));
  app.patch('/api/admin/v9/promos/:id', auth, anyPerm('promo.manage'), wrap(async (req, res) => {
    const existing = await store.v8Get('promo_codes', req.params.id);
    if (!existing) throw fail(404, 'Promo code not found');
    let data;
    try { data = v9.normalizePromo({ ...existing, ...req.body, code: existing.code }); }
    catch (e) { throw fail(e.status || 400, e.message); }
    const promo = await store.v8Update('promo_codes', existing.id, data);
    await logAdmin(req, 'promo.update', 'promo_code', promo.id, { code: promo.code, enabled: promo.enabled });
    res.json({ promo });
  }));
  app.delete('/api/admin/v9/promos/:id', auth, anyPerm('promo.manage'), wrap(async (req, res) => {
    if (!(await store.v8Delete('promo_codes', req.params.id))) throw fail(404, 'Promo code not found');
    await logAdmin(req, 'promo.delete', 'promo_code', req.params.id, {});
    res.json({ ok: true });
  }));

  /* ================= homepage offers (C) ================= */
  app.get('/api/home/offers', optionalAuth, wrap(async (req, res) => {
    if (settings().home.offers === false) return res.json({ offers: [] });
    const premium = req.dbUser ? v9.isPremium(req.dbUser) : false;
    // v11.4.5: cached per audience (premium vs free), mutations clear it.
    const cacheKey = `offers:${premium ? 'premium' : 'free'}`;
    const cachedOffers = perfCache?.get(cacheKey);
    if (cachedOffers) return res.json(cachedOffers);
    const banners = await store.v8List('banners');
    const offers = banners
      .filter((b) => v9.OFFER_KINDS.includes(b.kind) && v9.offerVisibleTo(b, { premium }))
      .map((b) => adminV8.publicBanner(b));
    const payload = { offers, premium };
    perfCache?.set(cacheKey, payload, perfTtls?.offers || 0);
    return res.json(payload);
  }));

  /* ================= employee profile + ID card (15) ================= */
  const profileView = (u, full) => ({
    user: publicUser(u),
    profile: full
      ? (metaOf(u).employeeProfile || {})
      : v9.publicEmployeeProfile(metaOf(u).employeeProfile || {}),
    faceEnrolled: !!metaOf(u).face?.descriptor,
    premium: v9.premiumStatus(u),
  });
  app.get('/api/admin/v9/my-profile', auth, staffOnly, wrap(async (req, res) => {
    const staff = await staffUsers();
    res.json({
      ...profileView(staffUser(req), true),
      managers: staff.map((u) => ({ id: u.id, name: nameOf(u), email: u.email })),
    });
  }));
  app.get('/api/admin/v9/staff-profiles', auth, anyPerm('staffprofile.view', 'staffprofile.manage'), wrap(async (req, res) => {
    const staff = await staffUsers();
    const full = isSuperAdmin(staffUser(req)) || hasPermission(staffUser(req), 'staffprofile.manage');
    res.json({ profiles: staff.map((u) => profileView(u, full)) });
  }));
  app.patch('/api/admin/v9/staff-profiles/:id', auth, staffOnly, wrap(async (req, res) => {
    const me = staffUser(req);
    const target = await store.findUserById(req.params.id);
    if (!target || !isStaff(target)) throw fail(404, 'Staff member not found');
    const isSelf = target.id === me.id;
    const canManage = isSuperAdmin(me) || hasPermission(me, 'staffprofile.manage');
    if (!isSelf && !canManage) throw fail(403, 'You can only edit your own profile', 'permission_denied');
    const body = { ...(req.body?.profile || req.body || {}) };
    if (!canManage) {
      // Employees edit their own photo/contact/emergency details only.
      delete body.hourlyRate; delete body.department; delete body.managerId;
      delete body.joiningDate; delete body.employeeCode; delete body.jobTitle;
    }
    let profile;
    try {
      profile = v9.normalizeEmployeeProfile(body, metaOf(target).employeeProfile || {});
    } catch (e) { throw fail(e.status || 400, e.message); }
    const updated = await updateMeta(target, { employeeProfile: profile });
    await logAdmin(req, 'staffprofile.update', 'user', target.id, { email: target.email, self: isSelf });
    res.json(profileView(updated, isSelf || canManage));
  }));

  /* ================= leave management (16) ================= */
  app.get('/api/admin/v9/leave', auth, staffOnly, wrap(async (req, res) => {
    const me = staffUser(req);
    const canManage = isSuperAdmin(me) || hasPermission(me, 'leave.manage');
    const [requests, holidays, staff] = await Promise.all([
      store.v8List('leave_requests'), store.v8List('holidays'), staffUsers(),
    ]);
    const byId = new Map(staff.map((u) => [u.id, u]));
    const visible = (canManage ? requests : requests.filter((r) => r.userId === me.id))
      .map((r) => ({ ...r, userName: nameOf(byId.get(r.userId)) }));
    const today = tz.dayKey(new Date());
    const whoOff = requests.filter((r) => r.status === 'approved'
      && r.startDate <= today && r.endDate >= today)
      .map((r) => ({ userId: r.userId, userName: nameOf(byId.get(r.userId)), type: r.type, endDate: r.endDate }));
    res.json({
      requests: visible, holidays: holidays.sort((a, b) => String(a.date).localeCompare(String(b.date))),
      balances: v9.leaveBalances(me, requests), types: v9.LEAVE_TYPES,
      whoOff, canManage,
      staff: canManage ? staff.map((u) => ({
        ...publicUser(u), balances: v9.leaveBalances(u, requests),
      })) : [],
    });
  }));
  app.post('/api/admin/v9/leave', auth, staffOnly, wrap(async (req, res) => {
    const me = staffUser(req);
    const type = v9.LEAVE_TYPES.includes(req.body?.type) ? req.body.type : 'annual';
    const startDate = clean(req.body?.startDate, 10); const endDate = clean(req.body?.endDate, 10);
    const days = v9.leaveDays(startDate, endDate);
    if (!days) throw fail(400, 'Choose a valid start and end date (end on or after start)');
    if (type !== 'unpaid') {
      const balances = v9.leaveBalances(me, await store.v8List('leave_requests'));
      if (days > balances[type].remaining) {
        throw fail(400, `Not enough ${type} leave left: ${balances[type].remaining} day(s) remaining, you asked for ${days}`);
      }
    }
    const request = await store.v8Create('leave_requests', {
      userId: me.id, type, startDate, endDate, days,
      reason: clean(req.body?.reason, 500), status: 'pending',
      decidedBy: null, decisionNote: '',
    });
    await logAdmin(req, 'leave.apply', 'leave_request', request.id, { type, days });
    await adminV8.notifySupers('Leave request', `${me.email}: ${type} ${startDate} to ${endDate} (${days} days)`);
    res.status(201).json({ request });
  }));
  app.patch('/api/admin/v9/leave/:id/decide', auth, anyPerm('leave.manage'), wrap(async (req, res) => {
    const me = staffUser(req);
    const request = await store.v8Get('leave_requests', req.params.id);
    if (!request) throw fail(404, 'Leave request not found');
    if (request.status !== 'pending') throw fail(400, 'This request has already been decided');
    if (request.userId === me.id && !isSuperAdmin(me)) {
      throw fail(403, 'You cannot approve your own leave', 'permission_denied');
    }
    const approve = !!req.body?.approve;
    const updated = await store.v8Update('leave_requests', request.id, {
      status: approve ? 'approved' : 'rejected', decidedBy: me.id,
      decisionNote: clean(req.body?.note, 500), decidedAt: new Date().toISOString(),
    });
    await logAdmin(req, approve ? 'leave.approve' : 'leave.reject', 'leave_request', request.id, {});
    await adminV8.notifyStaff([request.userId], approve ? 'Leave approved' : 'Leave rejected',
      `${request.type} ${request.startDate} to ${request.endDate}${updated.decisionNote ? `: ${updated.decisionNote}` : ''}`);
    res.json({ request: updated });
  }));
  app.delete('/api/admin/v9/leave/:id', auth, staffOnly, wrap(async (req, res) => {
    const me = staffUser(req);
    const request = await store.v8Get('leave_requests', req.params.id);
    if (!request) throw fail(404, 'Leave request not found');
    const canManage = isSuperAdmin(me) || hasPermission(me, 'leave.manage');
    if (request.userId !== me.id && !canManage) throw fail(403, 'Not your leave request', 'permission_denied');
    if (request.status !== 'pending' && !canManage) throw fail(400, 'Only pending requests can be cancelled');
    await store.v8Delete('leave_requests', request.id);
    await logAdmin(req, 'leave.cancel', 'leave_request', request.id, {});
    res.json({ ok: true });
  }));
  app.post('/api/admin/v9/holidays', auth, anyPerm('leave.manage'), wrap(async (req, res) => {
    const date = clean(req.body?.date, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw fail(400, 'Holiday date must be YYYY-MM-DD');
    const holiday = await store.v8Create('holidays', {
      date, name: clean(req.body?.name, 120) || 'Holiday', createdBy: req.user.id,
    });
    await logAdmin(req, 'holiday.create', 'holiday', holiday.id, { date });
    res.status(201).json({ holiday });
  }));
  app.delete('/api/admin/v9/holidays/:id', auth, anyPerm('leave.manage'), wrap(async (req, res) => {
    if (!(await store.v8Delete('holidays', req.params.id))) throw fail(404, 'Holiday not found');
    await logAdmin(req, 'holiday.delete', 'holiday', req.params.id, {});
    res.json({ ok: true });
  }));
  app.patch('/api/admin/v9/leave/balance/:userId', auth, anyPerm('leave.manage'), wrap(async (req, res) => {
    const target = await store.findUserById(req.params.userId);
    if (!target || !isStaff(target)) throw fail(404, 'Staff member not found');
    const balances = { ...v9.DEFAULT_LEAVE_BALANCES, ...(metaOf(target).leaveBalances || {}) };
    for (const t of v9.LEAVE_TYPES) {
      if (req.body?.[t] !== undefined) balances[t] = Math.round(v9.clampNum(req.body[t], 0, 366, balances[t]));
    }
    await updateMeta(target, { leaveBalances: balances });
    await logAdmin(req, 'leave.balance', 'user', target.id, { balances });
    res.json({ balances });
  }));

  /* ================= shift rota + swaps (17) ================= */
  const mondayOf = (dateStr) => {
    const d = new Date(`${dateStr || tz.dayKey(new Date())}T00:00:00Z`);
    const dow = (d.getUTCDay() + 6) % 7;
    d.setUTCDate(d.getUTCDate() - dow);
    return d.toISOString().slice(0, 10);
  };
  app.get('/api/admin/v9/rota', auth, staffOnly, wrap(async (req, res) => {
    const me = staffUser(req);
    const canManage = isSuperAdmin(me) || hasPermission(me, 'rota.manage');
    const canViewAll = canManage || hasPermission(me, 'rota.view');
    const weekStart = mondayOf(clean(req.query.weekStart, 10) || undefined);
    const dates = v9.weekDates(weekStart);
    const [shifts, swaps, staff, leave] = await Promise.all([
      store.v8List('shift_rota'), store.v8List('shift_swaps'),
      staffUsers(), store.v8List('leave_requests'),
    ]);
    const byId = new Map(staff.map((u) => [u.id, u]));
    const weekShifts = shifts.filter((s) => dates.includes(s.date))
      .filter((s) => canViewAll || s.userId === me.id)
      .map((s) => ({
        ...s, userName: nameOf(byId.get(s.userId)),
        onLeave: v9.onLeaveOn(leave, s.userId, s.date),
      }));
    const requirements = shifts.filter((s) => s.kind === 'requirement' && dates.includes(s.date));
    const minFor = (date) => requirements.find((r) => r.date === date)?.minStaff ?? 2;
    const warnings = dates.map((date) => {
      const scheduled = shifts.filter((s) => s.date === date && s.kind !== 'requirement').length;
      return { date, scheduled, minStaff: minFor(date), understaffed: scheduled < minFor(date) };
    }).filter((w) => w.understaffed);
    res.json({
      weekStart, dates, shifts: weekShifts, warnings, canManage, canViewAll,
      swaps: swaps.filter((s) => canManage || s.fromUserId === me.id || s.toUserId === me.id)
        .map((s) => ({
          ...s, fromName: nameOf(byId.get(s.fromUserId)), toName: nameOf(byId.get(s.toUserId)),
        })),
      staff: staff.map((u) => publicUser(u)),
    });
  }));
  app.post('/api/admin/v9/rota', auth, anyPerm('rota.manage'), wrap(async (req, res) => {
    if (req.body?.kind === 'requirement') {
      const date = clean(req.body.date, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw fail(400, 'date must be YYYY-MM-DD');
      const existing = (await store.v8List('shift_rota'))
        .find((s) => s.kind === 'requirement' && s.date === date);
      const minStaff = Math.round(v9.clampNum(req.body.minStaff, 0, 50, 2));
      const row = existing
        ? await store.v8Update('shift_rota', existing.id, { minStaff })
        : await store.v8Create('shift_rota', { kind: 'requirement', date, minStaff, userId: null });
      return res.json({ requirement: row });
    }
    let data;
    try { data = v9.normalizeShift(req.body || {}); } catch (e) { throw fail(e.status || 400, e.message); }
    const target = await store.findUserById(data.userId || '');
    if (!target || !isStaff(target)) throw fail(400, 'Assign the shift to an employee');
    const shift = await store.v8Create('shift_rota', { ...data, createdBy: req.user.id });
    await logAdmin(req, 'rota.assign', 'shift', shift.id, { user: target.email, date: data.date });
    await adminV8.notifyStaff([target.id], 'Shift assigned', `${data.date} ${data.start}–${data.end}`);
    res.status(201).json({ shift });
  }));
  app.patch('/api/admin/v9/rota/:id', auth, anyPerm('rota.manage'), wrap(async (req, res) => {
    const existing = await store.v8Get('shift_rota', req.params.id);
    if (!existing) throw fail(404, 'Shift not found');
    let data;
    try { data = v9.normalizeShift({ ...existing, ...req.body }); }
    catch (e) { throw fail(e.status || 400, e.message); }
    const shift = await store.v8Update('shift_rota', existing.id, data);
    await logAdmin(req, 'rota.update', 'shift', shift.id, { date: data.date });
    res.json({ shift });
  }));
  app.delete('/api/admin/v9/rota/:id', auth, anyPerm('rota.manage'), wrap(async (req, res) => {
    if (!(await store.v8Delete('shift_rota', req.params.id))) throw fail(404, 'Shift not found');
    await logAdmin(req, 'rota.delete', 'shift', req.params.id, {});
    res.json({ ok: true });
  }));
  app.post('/api/admin/v9/rota/swaps', auth, staffOnly, wrap(async (req, res) => {
    const me = staffUser(req);
    const shift = await store.v8Get('shift_rota', req.body?.shiftId || '');
    if (!shift) throw fail(404, 'Shift not found');
    if (shift.userId !== me.id && !isSuperAdmin(me)) {
      throw fail(403, 'You can only request a swap for your own shift', 'permission_denied');
    }
    const to = await store.findUserById(req.body?.toUserId || '');
    if (!to || !isStaff(to) || to.id === shift.userId) throw fail(400, 'Choose another employee to swap with');
    const swap = await store.v8Create('shift_swaps', {
      shiftId: shift.id, fromUserId: shift.userId, toUserId: to.id,
      date: shift.date, start: shift.start, end: shift.end,
      reason: clean(req.body?.reason, 300), status: 'pending',
    });
    await logAdmin(req, 'rota.swap.request', 'shift_swap', swap.id, { to: to.email });
    await adminV8.notifyStaff([to.id], 'Shift swap request',
      `${nameOf(me)} wants you to take ${shift.date} ${shift.start}–${shift.end}. Admin approval is also needed.`);
    await adminV8.notifySupers('Shift swap needs approval', `${me.email} → ${to.email}, ${shift.date}`);
    res.status(201).json({ swap });
  }));
  app.patch('/api/admin/v9/rota/swaps/:id/decide', auth, staffOnly, wrap(async (req, res) => {
    const me = staffUser(req);
    const swap = await store.v8Get('shift_swaps', req.params.id);
    if (!swap) throw fail(404, 'Swap request not found');
    if (swap.status !== 'pending') throw fail(400, 'This swap has already been decided');
    const approve = !!req.body?.approve;
    const isTarget = swap.toUserId === me.id;
    const canManage = isSuperAdmin(me) || hasPermission(me, 'rota.manage');
    if (!approve && (isTarget || canManage)) {
      const updated = await store.v8Update('shift_swaps', swap.id, {
        status: 'rejected', decidedBy: me.id, decisionNote: clean(req.body?.note, 300),
      });
      await adminV8.notifyStaff([swap.fromUserId], 'Shift swap declined', `${swap.date} swap was declined.`);
      return res.json({ swap: updated });
    }
    if (!canManage) throw fail(403, 'Shift swaps need admin approval (rota.manage)', 'permission_denied');
    if (swap.fromUserId === me.id && !isSuperAdmin(me)) {
      throw fail(403, 'You cannot approve your own swap', 'permission_denied');
    }
    const shift = await store.v8Get('shift_rota', swap.shiftId);
    if (shift) await store.v8Update('shift_rota', shift.id, { userId: swap.toUserId });
    const updated = await store.v8Update('shift_swaps', swap.id, {
      status: 'approved', decidedBy: me.id, decisionNote: clean(req.body?.note, 300),
    });
    await logAdmin(req, 'rota.swap.approve', 'shift_swap', swap.id, {});
    await adminV8.notifyStaff([swap.fromUserId, swap.toUserId], 'Shift swap approved',
      `${swap.date} ${swap.start}–${swap.end} is now assigned to the new employee.`);
    res.json({ swap: updated });
  }));

  /* ================= payroll (18) ================= */
  const monthOf = (v) => (/^\d{4}-\d{2}$/.test(v || '') ? v : tz.dayKey(new Date()).slice(0, 7));
  async function payrollRows(month) {
    const [staff, records] = await Promise.all([
      staffUsers(), store.v8List('attendance_records'),
    ]);
    return staff.map((u) => v9.payslip({
      user: u, records, month, workedSecondsFn: (r) => v8.workedSeconds(r),
    })).sort((a, b) => b.grossPay - a.grossPay);
  }
  app.get('/api/admin/v9/payroll/me', auth, staffOnly, wrap(async (req, res) => {
    const month = monthOf(clean(req.query.month, 7));
    const records = await store.v8List('attendance_records');
    res.json({
      month,
      payslip: v9.payslip({
        user: staffUser(req), records, month,
        workedSecondsFn: (r) => v8.workedSeconds(r),
      }),
      overtimeRule: `Hours over ${v9.OVERTIME_DAILY_HOURS} in a day paid at ${v9.OVERTIME_MULTIPLIER}x`,
    });
  }));
  app.get('/api/admin/v9/payroll', auth, anyPerm('payroll.view', 'payroll.manage'), wrap(async (req, res) => {
    const month = monthOf(clean(req.query.month, 7));
    const rows = await payrollRows(month);
    res.json({
      month, rows,
      totals: {
        grossPay: Math.round(rows.reduce((s, r) => s + r.grossPay, 0) * 100) / 100,
        hours: Math.round(rows.reduce((s, r) => s + r.totalHours, 0) * 100) / 100,
      },
      overtimeRule: `Hours over ${v9.OVERTIME_DAILY_HOURS} in a day paid at ${v9.OVERTIME_MULTIPLIER}x`,
    });
  }));
  app.patch('/api/admin/v9/payroll/rate/:userId', auth, anyPerm('payroll.manage'), wrap(async (req, res) => {
    const target = await store.findUserById(req.params.userId);
    if (!target || !isStaff(target)) throw fail(404, 'Staff member not found');
    const profile = v9.normalizeEmployeeProfile(
      { hourlyRate: req.body?.hourlyRate, currency: req.body?.currency },
      metaOf(target).employeeProfile || {},
    );
    await updateMeta(target, { employeeProfile: profile });
    await logAdmin(req, 'payroll.rate', 'user', target.id, { hourlyRate: profile.hourlyRate });
    res.json({ hourlyRate: profile.hourlyRate, currency: profile.currency || 'GBP' });
  }));
  app.get('/api/admin/v9/payroll/export', auth, anyPerm('payroll.view', 'payroll.manage'), wrap(async (req, res) => {
    const month = monthOf(clean(req.query.month, 7));
    // Employee exports wait for approval; after approval they retry
    // with ?approvalId= (same pattern as v8 data export).
    const approvals = await store.v8List('approvals');
    const approved = req.query.approvalId && approvals.find((a) => a.id === req.query.approvalId
      && a.action === 'payroll.export' && a.status === 'approved'
      && a.requestedBy === req.user.id);
    if (!approved) {
      const approval = await adminV8.maybeApproval(req, 'payroll.export', { month },
        `Export payroll for ${month}`);
      if (approval) return adminV8.approvalResponse(res, approval);
    }
    const rows = await payrollRows(month);
    await logAdmin(req, 'payroll.export', 'export', month, {});
    sendCsv(res, `telnexa-payroll-${month}`, [
      ['employee', 'email', 'month', 'days', 'regular_hours', 'overtime_hours', 'hourly_rate', 'currency', 'gross_pay'],
      ...rows.map((r) => [r.name, r.email, r.month, r.daysWorked, r.regularHours,
        r.overtimeHours, r.hourlyRate, r.currency, r.grossPay]),
    ]);
  }));

  /* ================= onboarding (19) ================= */
  app.get('/api/admin/v9/onboarding', auth, staffOnly, wrap(async (req, res) => {
    const me = staffUser(req);
    const canManage = isSuperAdmin(me) || hasPermission(me, 'onboarding.manage');
    const canViewAll = canManage || hasPermission(me, 'onboarding.view');
    const [templates, records, staff] = await Promise.all([
      store.v8List('onboarding_templates'), store.v8List('onboarding_records'), staffUsers(),
    ]);
    const byId = new Map(staff.map((u) => [u.id, u]));
    res.json({
      templates, canManage,
      records: records.filter((r) => canViewAll || r.userId === me.id)
        .map((r) => ({
          ...r, userName: nameOf(byId.get(r.userId)),
          progress: v9.onboardingProgress(r),
        })),
      staff: staff.map((u) => publicUser(u)),
      defaultSteps: v9.DEFAULT_ONBOARDING_STEPS,
    });
  }));
  app.post('/api/admin/v9/onboarding/templates', auth, anyPerm('onboarding.manage'), wrap(async (req, res) => {
    const name = clean(req.body?.name, 120);
    if (!name) throw fail(400, 'Template name is required');
    const template = await store.v8Create('onboarding_templates', {
      name, steps: v9.normalizeOnboardingSteps(req.body?.steps), createdBy: req.user.id,
    });
    await logAdmin(req, 'onboarding.template.create', 'onboarding_template', template.id, { name });
    res.status(201).json({ template });
  }));
  app.patch('/api/admin/v9/onboarding/templates/:id', auth, anyPerm('onboarding.manage'), wrap(async (req, res) => {
    const existing = await store.v8Get('onboarding_templates', req.params.id);
    if (!existing) throw fail(404, 'Template not found');
    const template = await store.v8Update('onboarding_templates', existing.id, {
      name: clean(req.body?.name, 120) || existing.name,
      steps: req.body?.steps ? v9.normalizeOnboardingSteps(req.body.steps) : existing.steps,
    });
    await logAdmin(req, 'onboarding.template.update', 'onboarding_template', template.id, {});
    res.json({ template });
  }));
  app.delete('/api/admin/v9/onboarding/templates/:id', auth, anyPerm('onboarding.manage'), wrap(async (req, res) => {
    if (!(await store.v8Delete('onboarding_templates', req.params.id))) throw fail(404, 'Template not found');
    await logAdmin(req, 'onboarding.template.delete', 'onboarding_template', req.params.id, {});
    res.json({ ok: true });
  }));
  app.post('/api/admin/v9/onboarding/assign', auth, anyPerm('onboarding.manage'), wrap(async (req, res) => {
    const target = await store.findUserById(req.body?.userId || '');
    if (!target || !isStaff(target)) throw fail(400, 'Assign onboarding to an employee');
    let steps = v9.normalizeOnboardingSteps(req.body?.steps);
    let templateName = clean(req.body?.templateName, 120) || 'Onboarding';
    if (req.body?.templateId) {
      const template = await store.v8Get('onboarding_templates', req.body.templateId);
      if (!template) throw fail(404, 'Template not found');
      steps = v9.normalizeOnboardingSteps(template.steps);
      templateName = template.name;
    }
    const record = await store.v8Create('onboarding_records', {
      userId: target.id, templateId: req.body?.templateId || null, templateName,
      steps: steps.map((s) => ({ ...s, done: false, document: null, note: '', doneAt: null })),
      signedOffBy: null, signedOffAt: null,
    });
    await logAdmin(req, 'onboarding.assign', 'onboarding_record', record.id, { user: target.email });
    await adminV8.notifyStaff([target.id], 'Onboarding checklist', `Your ${templateName} checklist is ready in Admin → Onboarding.`);
    res.status(201).json({ record });
  }));
  app.patch('/api/admin/v9/onboarding/records/:id/step', auth, staffOnly, wrap(async (req, res) => {
    const me = staffUser(req);
    const record = await store.v8Get('onboarding_records', req.params.id);
    if (!record) throw fail(404, 'Onboarding record not found');
    const canManage = isSuperAdmin(me) || hasPermission(me, 'onboarding.manage');
    if (record.userId !== me.id && !canManage) throw fail(403, 'Not your onboarding checklist', 'permission_denied');
    const stepId = clean(req.body?.stepId, 40);
    let document = null;
    if (req.body?.document) {
      try {
        document = v9.validateAttachment(req.body.document, {
          kinds: ['image', 'gif', 'video', 'document', 'link'], label: 'Onboarding document',
        });
      } catch (e) { throw fail(e.status || 400, e.message); }
    }
    let found = false;
    const steps = (record.steps || []).map((s) => {
      if (s.id !== stepId) return s;
      found = true;
      if (s.kind === 'signoff' && !canManage) {
        throw fail(403, 'Manager sign-off must be done by an admin', 'permission_denied');
      }
      return {
        ...s,
        done: req.body?.done !== false,
        doneAt: req.body?.done !== false ? new Date().toISOString() : null,
        ...(document ? { document } : {}),
        ...(req.body?.note !== undefined ? { note: clean(req.body.note, 500) } : {}),
      };
    });
    if (!found) throw fail(404, 'Step not found');
    const updated = await store.v8Update('onboarding_records', record.id, { steps });
    await logAdmin(req, 'onboarding.step', 'onboarding_record', record.id, { stepId });
    res.json({ record: { ...updated, progress: v9.onboardingProgress(updated) } });
  }));
  app.post('/api/admin/v9/onboarding/records/:id/signoff', auth, anyPerm('onboarding.manage'), wrap(async (req, res) => {
    const record = await store.v8Get('onboarding_records', req.params.id);
    if (!record) throw fail(404, 'Onboarding record not found');
    const steps = (record.steps || []).map((s) => (s.kind === 'signoff'
      ? { ...s, done: true, doneAt: new Date().toISOString() } : s));
    const updated = await store.v8Update('onboarding_records', record.id, {
      steps, signedOffBy: req.user.id, signedOffAt: new Date().toISOString(),
    });
    await logAdmin(req, 'onboarding.signoff', 'onboarding_record', record.id, {});
    await adminV8.notifyStaff([record.userId], 'Onboarding signed off', 'Your onboarding is complete. Welcome aboard!');
    res.json({ record: { ...updated, progress: v9.onboardingProgress(updated) } });
  }));

  /* ================= knowledge base / SOPs (20) ================= */
  app.get('/api/admin/v9/kb', auth, anyPerm('kb.view', 'kb.edit'), wrap(async (req, res) => {
    const articles = await store.v8List('kb_articles');
    const categories = [...new Set(articles.map((a) => a.category).filter(Boolean))].sort();
    res.json({
      articles: v9.kbSearch(articles, req.query.q || '', req.query.category || ''),
      categories,
      categoryCounts: categories.map((c) => ({ category: c, count: articles.filter((a) => a.category === c).length })),
    });
  }));
  const kbBody = (req, base = {}) => {
    const article = v9.normalizeKbArticle(req.body || {}, base);
    if (!article) throw fail(400, 'Article title is required');
    return article;
  };
  app.post('/api/admin/v9/kb', auth, anyPerm('kb.edit'), wrap(async (req, res) => {
    const article = await store.v8Create('kb_articles', { ...kbBody(req), createdBy: req.user.id });
    await logAdmin(req, 'kb.create', 'kb_article', article.id, { title: article.title });
    res.status(201).json({ article });
  }));
  app.patch('/api/admin/v9/kb/:id', auth, anyPerm('kb.edit'), wrap(async (req, res) => {
    const existing = await store.v8Get('kb_articles', req.params.id);
    if (!existing) throw fail(404, 'Article not found');
    const article = await store.v8Update('kb_articles', existing.id,
      { ...kbBody(req, existing), updatedBy: req.user.id });
    await logAdmin(req, 'kb.update', 'kb_article', article.id, { title: article.title });
    res.json({ article });
  }));
  app.delete('/api/admin/v9/kb/:id', auth, anyPerm('kb.edit'), wrap(async (req, res) => {
    if (!(await store.v8Delete('kb_articles', req.params.id))) throw fail(404, 'Article not found');
    await logAdmin(req, 'kb.delete', 'kb_article', req.params.id, {});
    res.json({ ok: true });
  }));

  /* ================= meetings (25) ================= */
  async function syncMeetingTasks(meeting, actorId) {
    const items = v9.normalizeActionItems(meeting.actionItems);
    let changed = false;
    for (const item of items) {
      if (item.taskId || !item.assigneeId) continue;
      const assignee = await store.findUserById(item.assigneeId).catch(() => null);
      if (!assignee || !isStaff(assignee)) continue;
      const task = await store.v8Create('staff_tasks', {
        title: item.title, description: `From meeting: ${meeting.title}`,
        priority: 'normal', deadline: item.deadline || null, status: 'todo',
        assigneeId: assignee.id, assignerId: actorId,
        linkedUserId: null, linkedChannelId: null, comments: [], completedAt: null,
        meetingId: meeting.id,
      });
      item.taskId = task.id; changed = true;
      await adminV8.notifyStaff([assignee.id], 'Meeting action item', item.title);
    }
    if (changed) await store.v8Update('meetings', meeting.id, { actionItems: items });
    return items;
  }
  app.get('/api/admin/v9/meetings', auth, staffOnly, wrap(async (req, res) => {
    const me = staffUser(req);
    const canManage = isSuperAdmin(me) || hasPermission(me, 'meetings.manage');
    const canViewAll = canManage || hasPermission(me, 'meetings.view');
    const [meetings, staff] = await Promise.all([store.v8List('meetings'), staffUsers()]);
    const byId = new Map(staff.map((u) => [u.id, u]));
    res.json({
      meetings: meetings
        .filter((m) => canViewAll || m.organizerId === me.id || (m.attendeeIds || []).includes(me.id))
        .map((m) => ({
          ...m, organizerName: nameOf(byId.get(m.organizerId)),
          attendeeNames: (m.attendeeIds || []).map((id) => nameOf(byId.get(id))).filter(Boolean),
        }))
        .sort((a, b) => new Date(a.startsAt) - new Date(b.startsAt)),
      staff: staff.map((u) => publicUser(u)), canManage,
    });
  }));
  const meetingBody = (req, base = {}) => {
    const title = clean(req.body?.title ?? base.title, 200);
    if (!title) throw fail(400, 'Meeting title is required');
    const startsAt = req.body?.startsAt ?? base.startsAt;
    if (!startsAt || Number.isNaN(new Date(startsAt).getTime())) {
      throw fail(400, 'A valid meeting start time is required');
    }
    return {
      title, startsAt: new Date(startsAt).toISOString(),
      endsAt: (req.body?.endsAt ?? base.endsAt)
        ? new Date(req.body?.endsAt ?? base.endsAt).toISOString() : null,
      agenda: clean(req.body?.agenda ?? base.agenda, 5000),
      minutes: clean(req.body?.minutes ?? base.minutes, 20000),
      location: clean(req.body?.location ?? base.location, 200),
      attendeeIds: Array.isArray(req.body?.attendeeIds)
        ? [...new Set(req.body.attendeeIds)].slice(0, 100) : (base.attendeeIds || []),
      actionItems: req.body?.actionItems !== undefined
        ? v9.normalizeActionItems(req.body.actionItems) : (base.actionItems || []),
    };
  };
  app.post('/api/admin/v9/meetings', auth, anyPerm('meetings.manage'), wrap(async (req, res) => {
    const meeting = await store.v8Create('meetings', {
      ...meetingBody(req), organizerId: req.user.id,
    });
    meeting.actionItems = await syncMeetingTasks(meeting, req.user.id);
    await logAdmin(req, 'meeting.create', 'meeting', meeting.id, { title: meeting.title });
    await adminV8.notifyStaff(meeting.attendeeIds, 'Meeting booked',
      `${meeting.title} — ${new Date(meeting.startsAt).toLocaleString('en-GB')}`);
    res.status(201).json({ meeting });
  }));
  app.patch('/api/admin/v9/meetings/:id', auth, staffOnly, wrap(async (req, res) => {
    const me = staffUser(req);
    const existing = await store.v8Get('meetings', req.params.id);
    if (!existing) throw fail(404, 'Meeting not found');
    const canManage = isSuperAdmin(me) || hasPermission(me, 'meetings.manage')
      || existing.organizerId === me.id;
    if (!canManage) throw fail(403, 'Only the organiser or meetings manager can edit this', 'permission_denied');
    let meeting = await store.v8Update('meetings', existing.id, meetingBody(req, existing));
    meeting = { ...meeting, actionItems: await syncMeetingTasks(meeting, req.user.id) };
    await logAdmin(req, 'meeting.update', 'meeting', meeting.id, { title: meeting.title });
    res.json({ meeting });
  }));
  app.delete('/api/admin/v9/meetings/:id', auth, anyPerm('meetings.manage'), wrap(async (req, res) => {
    if (!(await store.v8Delete('meetings', req.params.id))) throw fail(404, 'Meeting not found');
    await logAdmin(req, 'meeting.delete', 'meeting', req.params.id, {});
    res.json({ ok: true });
  }));

  /* ================= staff files (26) ================= */
  app.get('/api/admin/v9/files', auth, anyPerm('files.view', 'files.manage'), wrap(async (req, res) => {
    const me = staffUser(req);
    const perms = effectivePermissions(me);
    const [folders, files, staff] = await Promise.all([
      store.v8List('staff_folders'), store.v8List('staff_files'), staffUsers(),
    ]);
    const visibleFolders = folders.filter((f) => v9.folderVisible(f, perms, isSuperAdmin(me)));
    const visibleIds = new Set(visibleFolders.map((f) => f.id));
    const byId = new Map(staff.map((u) => [u.id, u]));
    const canSeeFile = (f) => {
      if (isSuperAdmin(me) || hasPermission(me, 'files.manage') || f.uploadedBy === me.id) return true;
      const vis = f.visibility || 'staff'; // legacy GTPL files stay staff-visible
      if (vis === 'staff' || vis === 'public') return visibleIds.has(f.folderId);
      if ((f.sharedWith || []).includes(me.id)) return true;
      if ((f.sharedRoles || []).some((r) => perms.includes(r))) return true;
      return false;
    };
    res.json({
      folders: visibleFolders,
      files: files.filter(canSeeFile)
        .map((f) => ({ ...mediaRefs.stripRow('staff_files', f), uploaderName: nameOf(byId.get(f.uploadedBy)) })),
      staff: staff.map((u) => ({ id: u.id, name: nameOf(u), email: u.email, role: u.role })),
      canManage: isSuperAdmin(me) || hasPermission(me, 'files.manage'),
      maxUploadMb: process.env.DB_SAVER === '0' ? 5 : 2,
    });
  }));
  const folderBody = (req, base = {}) => {
    const name = clean(req.body?.name ?? base.name, 120);
    if (!name) throw fail(400, 'Folder name is required');
    return {
      name, description: clean(req.body?.description ?? base.description, 300),
      allowedPermissions: normalizePermissions(
        req.body?.allowedPermissions ?? base.allowedPermissions ?? []),
      uploadPermissions: normalizePermissions(
        req.body?.uploadPermissions ?? base.uploadPermissions ?? []),
    };
  };
  app.post('/api/admin/v9/files/folders', auth, anyPerm('files.manage'), wrap(async (req, res) => {
    const folder = await store.v8Create('staff_folders', { ...folderBody(req), createdBy: req.user.id });
    await logAdmin(req, 'files.folder.create', 'staff_folder', folder.id, { name: folder.name });
    res.status(201).json({ folder });
  }));
  app.patch('/api/admin/v9/files/folders/:id', auth, anyPerm('files.manage'), wrap(async (req, res) => {
    const existing = await store.v8Get('staff_folders', req.params.id);
    if (!existing) throw fail(404, 'Folder not found');
    const folder = await store.v8Update('staff_folders', existing.id, folderBody(req, existing));
    await logAdmin(req, 'files.folder.update', 'staff_folder', folder.id, { name: folder.name });
    res.json({ folder });
  }));
  app.delete('/api/admin/v9/files/folders/:id', auth, anyPerm('files.manage'), wrap(async (req, res) => {
    const files = await store.v8List('staff_files');
    for (const f of files.filter((x) => x.folderId === req.params.id)) {
      await store.v8Delete('staff_files', f.id);
    }
    if (!(await store.v8Delete('staff_folders', req.params.id))) throw fail(404, 'Folder not found');
    await logAdmin(req, 'files.folder.delete', 'staff_folder', req.params.id, {});
    res.json({ ok: true });
  }));
  app.post('/api/admin/v9/files', auth, anyPerm('files.view', 'files.manage'), wrap(async (req, res) => {
    const me = staffUser(req);
    const folder = await store.v8Get('staff_folders', req.body?.folderId || '');
    if (!folder) throw fail(404, 'Folder not found');
    const perms = effectivePermissions(me);
    if (!v9.folderVisible(folder, perms, isSuperAdmin(me))) {
      throw fail(403, 'You do not have access to that folder', 'permission_denied');
    }
    const uploadPerms = folder.uploadPermissions || [];
    if (uploadPerms.length && !isSuperAdmin(me)
      && !uploadPerms.some((k) => perms.includes(k))) {
      throw fail(403, 'Uploading to this folder needs a permission you do not have', 'permission_denied');
    }
    // v11.4.9: ANY file kind allowed (no extension whitelist), size
    // cap with clear message, never executed server-side.
    const input = req.body?.file || req.body;
    const url = String(input?.url || '').trim();
    if (!url) throw fail(400, 'Choose a file to upload or paste a link');
    const maxMb = process.env.DB_SAVER === '0' ? 5 : 2;
    let bytes = null; let mime = String(input?.mime || '');
    const decoded = dbSaver.decodeDataUrl(url);
    if (decoded) {
      bytes = decoded.buffer.length; mime = mime || decoded.contentType;
      if (bytes > maxMb * 1024 * 1024) {
        throw fail(413, `File is too large (${(bytes / 1048576).toFixed(1)}MB) — max ${maxMb}MB in Staff Files. Use a link or device video upload for bigger files.`);
      }
    } else if (!/^https:\/\//i.test(url)) {
      throw fail(400, 'Upload a file from your device or paste an https link');
    }
    const name = clean(req.body?.name, 200) || clean(input?.name, 200) || 'Untitled file';
    const ext = (name.split('.').pop() || '').toLowerCase();
    const kind = mime.startsWith('image/') ? 'image' : mime.startsWith('video/') ? 'video'
      : mime.startsWith('audio/') ? 'audio' : mime === 'application/pdf' ? 'pdf'
      : mime.startsWith('text/') || ['txt','md','csv','log'].includes(ext) ? 'text' : 'file';
    const visibility = ['private', 'specific', 'staff', 'public'].includes(req.body?.visibility)
      ? req.body.visibility : 'staff';
    if (visibility === 'public' && !isSuperAdmin(me) && !hasPermission(me, 'files.manage')) {
      throw fail(403, 'Only admin can make a file public', 'permission_denied');
    }
    const file = await store.v8Create('staff_files', {
      folderId: folder.id, name,
      description: clean(req.body?.description, 500),
      url, kind, bytes, mime, visibility,
      sharedWith: Array.isArray(req.body?.sharedWith) ? req.body.sharedWith.slice(0, 100) : [],
      sharedRoles: Array.isArray(req.body?.sharedRoles) ? req.body.sharedRoles.slice(0, 20) : [],
      executableWarning: ['exe','msi','bat','cmd','sh','apk','dmg','pkg','scr','ps1'].includes(ext),
      uploadedBy: me.id,
    });
    await logAdmin(req, 'files.upload', 'staff_file', file.id, { name: file.name, folder: folder.name });
    res.status(201).json({ file: mediaRefs.stripRow('staff_files', file) });
  }));

  /* v11.4.9 Staff Files view/download/print, accurate:
   * correct Content-Type (by stored mime, else extension), correct
   * filename (Content-Disposition inline for view/print, attachment
   * for download), folder permission checked, no app chrome. */
  const FILE_MIME = { pdf:'application/pdf', txt:'text/plain; charset=utf-8',
    md:'text/plain; charset=utf-8', csv:'text/csv; charset=utf-8',
    png:'image/png', jpg:'image/jpeg', jpeg:'image/jpeg', webp:'image/webp',
    gif:'image/gif', svg:'image/svg+xml',
    xlsx:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    xls:'application/vnd.ms-excel',
    docx:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    doc:'application/msword', mp4:'video/mp4', webm:'video/webm' };
  app.get('/api/admin/v9/files/:id/content', auth, anyPerm('files.view', 'files.manage'), wrap(async (req, res) => {
    const me = staffUser(req);
    const file = await store.v8Get('staff_files', req.params.id);
    if (!file) throw fail(404, 'File not found');
    const folder = await store.v8Get('staff_folders', file.folderId);
    const perms = effectivePermissions(me);
    const isOwnerAdmin = isSuperAdmin(me) || hasPermission(me, 'files.manage') || file.uploadedBy === me.id;
    const vis = file.visibility || 'staff';
    let allowed = isOwnerAdmin
      || (file.sharedWith || []).includes(me.id)
      || (file.sharedRoles || []).some((r) => perms.includes(r))
      || ((vis === 'staff' || vis === 'public') && folder
        && v9.folderVisible(folder, perms, isSuperAdmin(me)));
    // Signed share link: expiring + login-required + still only for
    // allowed users — a copied link does NOT open for anyone else.
    if (req.query.share) {
      const [exp, sig] = String(req.query.share).split('.');
      const expect = require('crypto').createHmac('sha256', process.env.JWT_SECRET || 'telnexa-dev-secret')
        .update(`fileshare:${file.id}:${exp}`).digest('hex').slice(0, 32);
      if (!exp || Number(exp) < Date.now() || sig !== expect) {
        throw fail(403, 'Share link expired or invalid', 'share_invalid');
      }
      if (!allowed && vis !== 'public') {
        throw fail(403, 'This file was not shared with you — ask the owner to add you', 'share_denied');
      }
      allowed = true;
    }
    if (!allowed) throw fail(403, 'You do not have access to this file', 'permission_denied');
    const mode = ['view', 'download', 'print'].includes(req.query.mode) ? req.query.mode : 'view';
    const name = String(file.name || 'file').replace(/[\r\n"]/g, '');
    const ext = (name.split('.').pop() || '').toLowerCase();
    const disposition = `${mode === 'download' ? 'attachment' : 'inline'}; filename="${name}"; filename*=UTF-8''${encodeURIComponent(name)}`;
    if (/^https:\/\//i.test(file.url || '')) {
      if (mode === 'download') return res.redirect(302, file.url);
      return res.redirect(302, file.url);
    }
    const decoded = dbSaver.decodeDataUrl(file.url || '');
    if (!decoded) throw fail(404, 'File content not found');
    const type = (decoded.contentType && decoded.contentType !== 'application/octet-stream')
      ? decoded.contentType : (FILE_MIME[ext] || 'application/octet-stream');
    res.set({ 'Content-Type': type, 'Content-Disposition': disposition,
      'Content-Length': decoded.buffer.length, 'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, no-store' });
    return res.end(decoded.buffer);
  }));
  app.post('/api/admin/v9/files/:id/share', auth, anyPerm('files.view', 'files.manage'), wrap(async (req, res) => {
    const me = staffUser(req);
    const file = await store.v8Get('staff_files', req.params.id);
    if (!file) throw fail(404, 'File not found');
    if (file.uploadedBy !== me.id && !isSuperAdmin(me) && !hasPermission(me, 'files.manage')) {
      throw fail(403, 'Only the owner or admin can share this file', 'permission_denied');
    }
    const visibility = ['private', 'specific', 'staff', 'public'].includes(req.body?.visibility)
      ? req.body.visibility : (file.visibility || 'staff');
    if (visibility === 'public' && !isSuperAdmin(me) && !hasPermission(me, 'files.manage')) {
      throw fail(403, 'Only admin can make a file public', 'permission_denied');
    }
    const updated = await store.v8Update('staff_files', file.id, {
      visibility,
      sharedWith: Array.isArray(req.body?.sharedWith) ? req.body.sharedWith.slice(0, 100) : (file.sharedWith || []),
      sharedRoles: Array.isArray(req.body?.sharedRoles) ? req.body.sharedRoles.slice(0, 20) : (file.sharedRoles || []),
    });
    const exp = Date.now() + 7 * 86400000;
    const sig = require('crypto').createHmac('sha256', process.env.JWT_SECRET || 'telnexa-dev-secret')
      .update(`fileshare:${file.id}:${exp}`).digest('hex').slice(0, 32);
    res.json({ file: mediaRefs.stripRow('staff_files', updated),
      sharePath: `/admin?tab=files&file=${file.id}&share=${exp}.${sig}`,
      note: 'Link expires in 7 days, needs login, and only opens for allowed users.' });
  }));
  app.patch('/api/admin/v9/files/:id', auth, anyPerm('files.view', 'files.manage'), wrap(async (req, res) => {
    const me = staffUser(req);
    const file = await store.v8Get('staff_files', req.params.id);
    if (!file) throw fail(404, 'File not found');
    if (file.uploadedBy !== me.id && !isSuperAdmin(me) && !hasPermission(me, 'files.manage')) {
      throw fail(403, 'Only the owner or admin can rename/move this file', 'permission_denied');
    }
    const patch = {};
    if (req.body?.name) patch.name = clean(req.body.name, 200);
    if (req.body?.folderId) {
      const folder = await store.v8Get('staff_folders', req.body.folderId);
      if (!folder) throw fail(404, 'Folder not found');
      patch.folderId = folder.id;
    }
    if (req.body?.description !== undefined) patch.description = clean(req.body.description, 500);
    const updated = await store.v8Update('staff_files', file.id, patch);
    res.json({ file: mediaRefs.stripRow('staff_files', updated) });
  }));
  app.delete('/api/admin/v9/files/:id', auth, anyPerm('files.view', 'files.manage'), wrap(async (req, res) => {
    const me = staffUser(req);
    const file = await store.v8Get('staff_files', req.params.id);
    if (!file) throw fail(404, 'File not found');
    const canManage = isSuperAdmin(me) || hasPermission(me, 'files.manage');
    if (file.uploadedBy !== me.id && !canManage) {
      throw fail(403, 'You can only delete your own files', 'permission_denied');
    }
    await store.v8Delete('staff_files', file.id);
    await logAdmin(req, 'files.delete', 'staff_file', file.id, { name: file.name });
    res.json({ ok: true });
  }));

  /* ================= attendance admin control (A) ================= */
  const recordView = (r, byId) => {
    const u = byId.get(r.userId);
    return {
      ...r, userName: nameOf(u), userEmail: u?.email || '',
      workedSeconds: v8.workedSeconds(r), onBreak: v8.onBreak(r),
      flags: [
        ...(r.autoClosed ? ['auto-closed'] : []),
        ...(r.needsReview ? ['needs-review'] : []),
        ...(r.status && r.status !== 'present' ? [r.status] : []),
        ...(r.bypass ? ['bypass'] : []),
        ...(r.adminEdited ? ['admin-edited'] : []),
      ],
    };
  };
  app.get('/api/admin/v9/attendance/manage', auth, anyPerm('attendance.manage'), wrap(async (req, res) => {
    await adminV8.autoCloseStaleAll().catch(() => 0);
    const days = Math.max(1, Math.min(90, Number(req.query.days) || 14));
    const since = Date.now() - days * 86400000;
    const [records, staff] = await Promise.all([
      store.v8List('attendance_records'), staffUsers(),
    ]);
    const byId = new Map(staff.map((u) => [u.id, u]));
    const visible = records.filter((r) => new Date(r.clockInAt).getTime() >= since)
      .map((r) => recordView(r, byId));
    res.json({
      records: visible,
      staff: staff.map((u) => ({
        ...publicUser(u),
        clockedIn: !!records.find((r) => r.userId === u.id && !r.clockOutAt
          && tz.dayKey(r.clockInAt) === tz.dayKey(new Date())),
        faceEnrolled: !!metaOf(u).face?.descriptor,
      })),
      needsReview: visible.filter((r) => r.needsReview),
    });
  }));
  /** Clock any staff member in/out, or start/end their break. */
  app.post('/api/admin/v9/attendance/manage/clock', auth, anyPerm('attendance.manage'), wrap(async (req, res) => {
    const target = await store.findUserById(req.body?.userId || '');
    if (!target || !isStaff(target)) throw fail(404, 'Staff member not found');
    const action = clean(req.body?.action, 20);
    const reason = clean(req.body?.reason, 300);
    const at = req.body?.at && !Number.isNaN(new Date(req.body.at).getTime())
      ? new Date(req.body.at).toISOString() : new Date().toISOString();
    await adminV8.autoCloseStaleFor(target.id);
    const open = await adminV8.openRecord(target.id);
    let record;
    if (action === 'clock-in') {
      if (open) throw fail(400, `${nameOf(target)} is already clocked in`);
      record = await store.v8Create('attendance_records', {
        userId: target.id, clockInAt: at, clockOutAt: null, breaks: [],
        status: 'present', adminEdited: true, editedBy: req.user.id,
        note: reason || 'Clocked in by admin',
      });
    } else if (!open) throw fail(400, `${nameOf(target)} is not clocked in`);
    else if (action === 'clock-out') {
      record = await store.v8Update('attendance_records', open.id, {
        clockOutAt: at, adminEdited: true, editedBy: req.user.id, needsReview: false,
        breaks: (open.breaks || []).map((b) => (b.endAt ? b : { ...b, endAt: at })),
        note: [open.note, reason || 'Clocked out by admin'].filter(Boolean).join(' · '),
      });
    } else if (action === 'break-start') {
      if (v8.onBreak(open)) throw fail(400, 'Already on a break');
      record = await store.v8Update('attendance_records', open.id, {
        breaks: [...(open.breaks || []), { startAt: at, endAt: null }],
        adminEdited: true, editedBy: req.user.id,
      });
    } else if (action === 'break-end') {
      if (!v8.onBreak(open)) throw fail(400, 'Not on a break');
      record = await store.v8Update('attendance_records', open.id, {
        breaks: (open.breaks || []).map((b) => (b.endAt ? b : { ...b, endAt: at })),
        adminEdited: true, editedBy: req.user.id,
      });
    } else throw fail(400, 'action must be clock-in, clock-out, break-start or break-end');
    await logAdmin(req, `attendance.admin.${action}`, 'attendance', record.id,
      { user: target.email, reason });
    await adminV8.notifyStaff([target.id], 'Attendance updated by admin',
      `Admin recorded ${action.replace('-', ' ')} for you${reason ? `: ${reason}` : ''}.`);
    const staff = await staffUsers();
    res.json({ record: recordView(record, new Map(staff.map((u) => [u.id, u]))) });
  }));
  /** Add a manual entry / mark absent or on leave. */
  app.post('/api/admin/v9/attendance/manage/records', auth, anyPerm('attendance.manage'), wrap(async (req, res) => {
    const target = await store.findUserById(req.body?.userId || '');
    if (!target || !isStaff(target)) throw fail(404, 'Staff member not found');
    const status = ['present', 'absent', 'leave'].includes(req.body?.status)
      ? req.body.status : 'present';
    const clockInAt = req.body?.clockInAt && !Number.isNaN(new Date(req.body.clockInAt).getTime())
      ? new Date(req.body.clockInAt).toISOString() : null;
    if (!clockInAt) throw fail(400, 'clockInAt (date/time) is required');
    const clockOutAt = status !== 'present'
      ? clockInAt
      : (req.body?.clockOutAt && !Number.isNaN(new Date(req.body.clockOutAt).getTime())
        ? new Date(req.body.clockOutAt).toISOString() : null);
    if (clockOutAt && new Date(clockOutAt) < new Date(clockInAt)) {
      throw fail(400, 'Clock out cannot be before clock in');
    }
    const record = await store.v8Create('attendance_records', {
      userId: target.id, clockInAt, clockOutAt, status,
      breaks: Array.isArray(req.body?.breaks) ? req.body.breaks.slice(0, 10) : [],
      adminEdited: true, editedBy: req.user.id,
      note: clean(req.body?.reason, 300) || `Marked ${status} by admin`,
    });
    await logAdmin(req, 'attendance.admin.add', 'attendance', record.id,
      { user: target.email, status, reason: clean(req.body?.reason, 300) });
    res.status(201).json({ record });
  }));
  /** Edit any entry: times, breaks, status, review flag. */
  app.patch('/api/admin/v9/attendance/manage/records/:id', auth, anyPerm('attendance.manage'), wrap(async (req, res) => {
    const existing = await store.v8Get('attendance_records', req.params.id);
    if (!existing) throw fail(404, 'Attendance record not found');
    const patch = { adminEdited: true, editedBy: req.user.id };
    const timeField = (key) => {
      if (req.body?.[key] === undefined) return;
      if (req.body[key] === null) { patch[key] = null; return; }
      const d = new Date(req.body[key]);
      if (Number.isNaN(d.getTime())) throw fail(400, `${key} is not a valid date/time`);
      patch[key] = d.toISOString();
    };
    timeField('clockInAt'); timeField('clockOutAt');
    if (req.body?.breaks !== undefined) {
      patch.breaks = (Array.isArray(req.body.breaks) ? req.body.breaks : []).slice(0, 10)
        .map((b) => ({
          startAt: b.startAt ? new Date(b.startAt).toISOString() : null,
          endAt: b.endAt ? new Date(b.endAt).toISOString() : null,
        })).filter((b) => b.startAt);
    }
    if (req.body?.status !== undefined) {
      if (!['present', 'absent', 'leave'].includes(req.body.status)) {
        throw fail(400, 'status must be present, absent or leave');
      }
      patch.status = req.body.status;
    }
    if (req.body?.needsReview !== undefined) patch.needsReview = !!req.body.needsReview;
    const reason = clean(req.body?.reason, 300);
    patch.note = [existing.note, reason || 'Edited by admin'].filter(Boolean).join(' · ');
    const merged = { ...existing, ...patch };
    if (merged.clockOutAt && new Date(merged.clockOutAt) < new Date(merged.clockInAt)) {
      throw fail(400, 'Clock out cannot be before clock in');
    }
    const record = await store.v8Update('attendance_records', existing.id, patch);
    await logAdmin(req, 'attendance.admin.edit', 'attendance', record.id, { reason });
    res.json({ record });
  }));
  app.delete('/api/admin/v9/attendance/manage/records/:id', auth, anyPerm('attendance.manage'), wrap(async (req, res) => {
    const existing = await store.v8Get('attendance_records', req.params.id);
    if (!existing) throw fail(404, 'Attendance record not found');
    const approval = await adminV8.maybeApproval(req, 'attendance.delete',
      { recordId: existing.id, reason: clean(req.body?.reason, 300) },
      `Delete attendance record for ${existing.userId} (${existing.clockInAt})`);
    if (approval) return adminV8.approvalResponse(res, approval);
    await store.v8Delete('attendance_records', existing.id);
    await logAdmin(req, 'attendance.admin.delete', 'attendance', existing.id,
      { reason: clean(req.body?.reason, 300) });
    res.json({ ok: true });
  }));

  /* ================= face clock + gate (E) ================= */
  async function clockStatusFor(user) {
    const staleClosed = await adminV8.autoCloseStaleFor(user.id).catch(() => []);
    const open = await adminV8.openRecord(user.id).catch(() => null);
    const meta = metaOf(user);
    const bypass = meta.clockBypass;
    return {
      clockedIn: !!open,
      openRecord: open ? {
        id: open.id, clockInAt: open.clockInAt,
        workedSeconds: v8.workedSeconds(open), onBreak: v8.onBreak(open),
        bypass: !!open.bypass,
      } : null,
      staleClosed: staleClosed.map((r) => ({
        id: r.id, clockInAt: r.clockInAt, clockOutAt: r.clockOutAt,
        autoClosed: !!r.autoClosed, needsReview: !!r.needsReview,
      })),
      faceEnrolled: !!meta.face?.descriptor,
      faceEnrolledAt: meta.face?.enrolledAt || null,
      demoFace: !!meta.face?.demo,
      clockInRequired: settings().staff?.clockInRequired !== false,
      faceClockRequired: settings().staff?.faceClockRequired !== false,
      isSuperAdmin: isSuperAdmin(user),
      bypassAvailable: !!(bypass?.expiresAt
        && new Date(bypass.expiresAt).getTime() > Date.now()),
      bypassExpiresAt: bypass?.expiresAt || null,
    };
  }
  app.get('/api/admin/v9/clock-status', auth, staffOnly, wrap(async (req, res) => {
    res.json(await clockStatusFor(staffUser(req)));
  }));
  /** Register / update own face (descriptor only, never a photo). */
  app.post('/api/admin/v9/face/enrol', auth, staffOnly, wrap(async (req, res) => {
    const me = staffUser(req);
    const samples = Array.isArray(req.body?.descriptors)
      ? req.body.descriptors : [req.body?.descriptor];
    const descriptor = v9.averageDescriptors(samples);
    if (!descriptor) {
      throw fail(400, 'No valid face descriptor received — allow camera access, face the camera in good light, and try again.');
    }
    const firstTime = !metaOf(me).face?.descriptor;
    const updated = await updateMeta(me, {
      face: {
        descriptor, samples: samples.length,
        enrolledAt: metaOf(me).face?.enrolledAt || new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    });
    await logAdmin(req, firstTime ? 'face.enrol' : 'face.update', 'user', me.id, { email: me.email });
    if (!firstTime) {
      await adminV8.notifySupers('Employee face updated', `${me.email} re-registered their clock-in face.`);
    }
    res.json({
      faceEnrolled: true, firstTime,
      message: firstTime
        ? 'Face registered. You can now clock in with a face scan.'
        : 'Face updated. Use the new face scan for clock in/out.',
      clock: await clockStatusFor(updated),
    });
  }));
  app.post('/api/admin/v9/face/verify', auth, staffOnly, wrap(async (req, res) => {
    const me = staffUser(req);
    const enrolled = metaOf(me).face?.descriptor;
    if (!enrolled) throw fail(403, 'Register your face first', 'face_not_enrolled');
    const live = v9.validateDescriptor(req.body?.descriptor);
    if (!live) throw fail(400, 'No valid face descriptor received', 'face_required');
    const result = v9.faceMatch(enrolled, live, settings().staff?.faceThreshold);
    res.json(result);
  }));
  app.post('/api/admin/v9/face/reset/:userId', auth, anyPerm('face.manage', 'attendance.manage'), wrap(async (req, res) => {
    const target = await store.findUserById(req.params.userId);
    if (!target || !isStaff(target)) throw fail(404, 'Staff member not found');
    await updateMeta(target, { face: null });
    await logAdmin(req, 'face.reset', 'user', target.id, { email: target.email });
    await adminV8.notifyStaff([target.id], 'Face registration reset',
      'Admin reset your clock-in face. Register your face again on the clock screen.');
    res.json({ ok: true, message: `Face reset for ${target.email} — they must register again.` });
  }));
  /** One-time bypass: admin grants, employee consumes it to clock in. */
  app.post('/api/admin/v9/clock/bypass-grant', auth, anyPerm('face.manage', 'attendance.manage'), wrap(async (req, res) => {
    const target = await store.findUserById(req.body?.userId || '');
    if (!target || !isStaff(target)) throw fail(404, 'Staff member not found');
    const hours = v9.clampNum(req.body?.hours, 1, 72, 12);
    const expiresAt = new Date(Date.now() + hours * 3600000).toISOString();
    await updateMeta(target, {
      clockBypass: {
        grantedBy: req.user.id, grantedAt: new Date().toISOString(),
        expiresAt, reason: clean(req.body?.reason, 300),
      },
    });
    await logAdmin(req, 'clock.bypass.grant', 'user', target.id,
      { email: target.email, hours, reason: clean(req.body?.reason, 300) });
    await adminV8.notifyStaff([target.id], 'Clock-in bypass granted',
      `Admin gave you a one-time clock-in bypass (valid ${hours}h). Open Admin and use it on the clock screen.`);
    res.json({ ok: true, expiresAt, message: `One-time bypass granted to ${target.email} (valid ${hours}h).` });
  }));
  app.post('/api/admin/v9/clock/bypass-use', auth, staffOnly, wrap(async (req, res) => {
    const me = staffUser(req);
    const bypass = metaOf(me).clockBypass;
    if (!bypass?.expiresAt || new Date(bypass.expiresAt).getTime() <= Date.now()) {
      throw fail(403, 'No valid bypass — ask the admin to grant a one-time clock-in bypass.', 'bypass_unavailable');
    }
    await adminV8.autoCloseStaleFor(me.id);
    const open = await adminV8.openRecord(me.id);
    if (open) throw fail(400, 'You are already clocked in');
    const record = await store.v8Create('attendance_records', {
      userId: me.id, clockInAt: new Date().toISOString(), clockOutAt: null,
      breaks: [], status: 'present', bypass: true,
      note: `Clocked in with admin bypass${bypass.reason ? `: ${bypass.reason}` : ''}`,
    });
    await updateMeta(me, { clockBypass: null }); // one-time: consumed
    await logAdmin(req, 'clock.bypass.use', 'attendance', record.id, {});
    await adminV8.notifySupers('Clock bypass used', `${me.email} clocked in with a one-time bypass.`);
    res.json({
      record: { ...record, workedSeconds: 0, onBreak: false },
      message: 'Clocked in with admin bypass. Face scan will be required next time.',
    });
  }));

  /**
   * Clock-in gate for /api/admin (called from adminV8 middleware).
   * Employees cannot use the staff area until clocked in today.
   * Exempt: super admin, suspended (permissions deny anyway), the
   * clock/face/profile endpoints needed to get clocked in.
   */
  const GATE_EXEMPT = [
    /^\/me$/, /^\/v9\/clock-status$/, /^\/v9\/face\//, /^\/v9\/clock\/bypass-use$/,
    /^\/attendance\/(clock-in|clock-out|break-start|break-end)$/,
    /^\/v9\/my-profile$/,
  ];
  async function checkClockGate(req, me) {
    if (!me || isSuperAdmin(me) || !isEmployee(me) || me.staffSuspended) return null;
    if (settings().staff?.clockInRequired === false) return null;
    const path = req.path || '';
    if (GATE_EXEMPT.some((re) => re.test(path))) return null;
    if (/^\/v9\/staff-profiles\/[^/]+$/.test(path) && req.method === 'PATCH'
      && path.endsWith(`/${me.id}`)) return null; // update own face/profile
    const status = await clockStatusFor(me).catch(() => null);
    if (status?.clockedIn) return null;
    return fail(403,
      status?.faceEnrolled
        ? 'Clock in first — complete the face scan on the clock screen to open the staff area.'
        : 'Clock in first — register your face, then complete the face scan to open the staff area.',
      'clock_in_required');
  }

  /* Approvals executor for v9 major actions. */
  adminV8.setApprovalExecutor(async (approval, actor) => {
    const p = approval.payload || {};
    if (approval.action === 'premium.grant') {
      const target = await store.findUserById(p.userId);
      if (!target) return 'User no longer exists';
      await grantPremium(target, { days: p.days || 30, source: 'admin-approved' });
      return `Granted ${p.days || 30} days premium to ${target.email}`;
    }
    if (approval.action === 'promo.create') {
      const existing = await store.v8List('promo_codes');
      if (existing.some((x) => x.code === p.promo?.code)) return `Promo ${p.promo.code} already exists`;
      const promo = await store.v8Create('promo_codes', { ...p.promo, createdBy: approval.requestedBy });
      return `Created promo code ${promo.code}`;
    }
    if (approval.action === 'attendance.delete') {
      await store.v8Delete('attendance_records', p.recordId);
      return 'Attendance record deleted';
    }
    if (approval.action === 'payroll.export') {
      return 'Payroll export approved — requester can now download it';
    }
    return null;
  });

  return {
    checkClockGate, clockStatusFor, stripeConfigured,
    jobs: async () => { await adminV8.autoCloseStaleAll().catch(() => 0); },
  };
}

module.exports = { createAdminV9 };
