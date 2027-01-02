'use strict';
/* v11.4.9 Bills + Financial management + ID-card QR verify.
 * Bills/finance in v8 JSON collections (auto-migrated tables).
 * QR token: HMAC-signed user id, unforgeable, no private data in it;
 * public verify page shows only admin-allowed fields. */
const crypto = require('crypto');
const { hasPermission, isSuperAdmin, isStaff } = require('./permissions');

const money = (n) => Math.round((Number(n) || 0) * 100) / 100;
function billTotals(items, { taxPct = 0, discount = 0 } = {}) {
  const lines = (Array.isArray(items) ? items : []).map((i) => ({
    name: String(i.name || '').slice(0, 200),
    qty: Math.max(0, Number(i.qty) || 0),
    rate: money(i.rate),
    amount: money((Number(i.qty) || 0) * money(i.rate)),
  })).filter((i) => i.name || i.amount);
  const subtotal = money(lines.reduce((a, i) => a + i.amount, 0));
  const tax = money(subtotal * (Math.max(0, Number(taxPct) || 0) / 100));
  const disc = money(Math.min(subtotal + tax, Math.max(0, Number(discount) || 0)));
  return { items: lines, subtotal, tax, discount: disc, total: money(subtotal + tax - disc) };
}
function billStatus(bill, now = new Date()) {
  if (bill.status === 'paid') return 'paid';
  if (bill.dueDate && new Date(bill.dueDate) < now) return 'overdue';
  return bill.status === 'draft' ? 'draft' : 'pending';
}
function financeSummary(entries, bills, adsRevenue = 0) {
  const byMonth = {}; const byCategory = {};
  let income = 0; let expense = 0;
  for (const e of entries) {
    const amt = money(e.amount); const month = String(e.date || '').slice(0, 7) || 'unknown';
    byMonth[month] = byMonth[month] || { income: 0, expense: 0 };
    byCategory[e.category || 'Other'] = byCategory[e.category || 'Other'] || { income: 0, expense: 0 };
    if (e.type === 'income') { income += amt; byMonth[month].income += amt; byCategory[e.category || 'Other'].income += amt; }
    else { expense += amt; byMonth[month].expense += amt; byCategory[e.category || 'Other'].expense += amt; }
  }
  const billsPaid = money(bills.filter((b) => b.status === 'paid').reduce((a, b) => a + money(b.total), 0));
  const billsPending = money(bills.filter((b) => b.status !== 'paid').reduce((a, b) => a + money(b.total), 0));
  return { income: money(income), expense: money(expense),
    profit: money(income - expense), billsPaid, billsPending,
    adsRevenue: money(adsRevenue),
    byMonth: Object.entries(byMonth).sort().map(([month, v]) => ({ month, ...v, profit: money(v.income - v.expense) })),
    byCategory: Object.entries(byCategory).map(([category, v]) => ({ category, ...v })) };
}
const secret = () => process.env.JWT_SECRET || 'telnexa-dev-secret';
function idToken(userId) {
  const sig = crypto.createHmac('sha256', secret()).update(`idcard:${userId}`).digest('hex').slice(0, 32);
  return `${Buffer.from(String(userId)).toString('base64url')}.${sig}`;
}
function verifyIdToken(token) {
  const [b64, sig] = String(token || '').split('.');
  if (!b64 || !sig) return null;
  let userId; try { userId = Buffer.from(b64, 'base64url').toString(); } catch { return null; }
  const expect = crypto.createHmac('sha256', secret()).update(`idcard:${userId}`).digest('hex').slice(0, 32);
  if (sig.length !== expect.length
    || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expect))) return null;
  return userId;
}

function createFinance({ app, store, auth, wrap, fail, staffUser, logAdmin }) {
  const need = (key) => (req, _res, next) => {
    const me = staffUser(req);
    if (isSuperAdmin(me) || hasPermission(me, key)) return next();
    return next(fail(403, `You do not have permission: ${key}`, 'permission_denied'));
  };
  const decorateBill = (b) => ({ ...b, status: billStatus(b) });

  app.get('/api/admin/bills', auth, need('bills.manage'), wrap(async (req, res) => {
    const bills = (await store.v8List('bills')).map(decorateBill)
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    res.json({ bills, totals: {
      paid: money(bills.filter((b) => b.status === 'paid').reduce((a, b) => a + b.total, 0)),
      pending: money(bills.filter((b) => b.status === 'pending').reduce((a, b) => a + b.total, 0)),
      overdue: money(bills.filter((b) => b.status === 'overdue').reduce((a, b) => a + b.total, 0)),
    } });
  }));
  const billBody = (body, base = {}) => {
    const t = billTotals(body.items ?? base.items, {
      taxPct: body.taxPct ?? base.taxPct, discount: body.discount ?? base.discount });
    return { customer: String(body.customer ?? base.customer ?? '').slice(0, 200),
      customerEmail: String(body.customerEmail ?? base.customerEmail ?? '').slice(0, 200),
      dueDate: String(body.dueDate ?? base.dueDate ?? '').slice(0, 20),
      notes: String(body.notes ?? base.notes ?? '').slice(0, 500),
      taxPct: Math.max(0, Number(body.taxPct ?? base.taxPct) || 0), ...t };
  };
  app.post('/api/admin/bills', auth, need('bills.manage'), wrap(async (req, res) => {
    if (!String(req.body?.customer || '').trim()) throw fail(400, 'Customer name is required');
    const all = await store.v8List('bills');
    const bill = await store.v8Create('bills', { ...billBody(req.body),
      billNo: `TLX-${new Date().getFullYear()}-${String(all.length + 1).padStart(4, '0')}`,
      status: req.body.status === 'paid' ? 'paid' : 'pending',
      paidAt: req.body.status === 'paid' ? new Date().toISOString() : null,
      createdBy: req.user.id });
    await logAdmin(req, 'bills.create', 'bill', bill.id, { billNo: bill.billNo, total: bill.total }).catch(() => {});
    res.status(201).json({ bill: decorateBill(bill) });
  }));
  app.patch('/api/admin/bills/:id', auth, need('bills.manage'), wrap(async (req, res) => {
    const existing = await store.v8Get('bills', req.params.id);
    if (!existing) throw fail(404, 'Bill not found');
    const patch = billBody(req.body, existing);
    if (['paid', 'pending', 'draft'].includes(req.body.status)) {
      patch.status = req.body.status;
      patch.paidAt = req.body.status === 'paid' ? new Date().toISOString() : null;
    }
    const bill = await store.v8Update('bills', existing.id, patch);
    res.json({ bill: decorateBill(bill) });
  }));
  app.delete('/api/admin/bills/:id', auth, need('bills.manage'), wrap(async (req, res) => {
    if (!(await store.v8Delete('bills', req.params.id))) throw fail(404, 'Bill not found');
    res.json({ ok: true });
  }));

  app.get('/api/admin/finance', auth, need('finance.manage'), wrap(async (req, res) => {
    const [entries, bills, ads] = await Promise.all([
      store.v8List('finance_entries'), store.v8List('bills'), store.v8List('ad_campaigns')]);
    const adsRevenue = ads.filter((a) => a.paymentStatus === 'paid')
      .reduce((s, a) => s + money(a.amountGbp), 0);
    res.json({ entries: entries.sort((a, b) => String(b.date).localeCompare(String(a.date))),
      summary: financeSummary(entries, bills.map(decorateBill), adsRevenue) });
  }));
  app.post('/api/admin/finance', auth, need('finance.manage'), wrap(async (req, res) => {
    const amount = money(req.body?.amount);
    if (!amount || amount <= 0) throw fail(400, 'Amount must be more than 0');
    const entry = await store.v8Create('finance_entries', {
      type: req.body.type === 'income' ? 'income' : 'expense',
      category: String(req.body.category || 'Other').slice(0, 80),
      amount, date: String(req.body.date || new Date().toISOString().slice(0, 10)).slice(0, 20),
      note: String(req.body.note || '').slice(0, 300), createdBy: req.user.id });
    res.status(201).json({ entry });
  }));
  app.delete('/api/admin/finance/:id', auth, need('finance.manage'), wrap(async (req, res) => {
    if (!(await store.v8Delete('finance_entries', req.params.id))) throw fail(404, 'Entry not found');
    res.json({ ok: true });
  }));

  /* ID card data (own card always; others need staffprofile.view) */
  app.get('/api/admin/id-card/:userId', auth, wrap(async (req, res) => {
    const me = staffUser(req);
    if (req.params.userId !== req.user.id && !isSuperAdmin(me)
      && !hasPermission(me, 'staffprofile.view')) throw fail(403, 'Permission denied', 'permission_denied');
    const user = await store.findUserById(req.params.userId);
    if (!user) throw fail(404, 'User not found');
    const profile = user.staffMeta?.employeeProfile || {};
    res.json({ card: {
      name: user.name || user.email, email: user.email,
      phone: profile.phone || user.phone || '',
      role: profile.jobTitle || user.role, department: profile.department || '',
      employeeCode: profile.employeeCode || `TLX-${String(user.id).slice(0, 8).toUpperCase()}`,
      photoUrl: profile.photoUrl || user.avatarUrl || '',
      joiningDate: profile.joiningDate || '',
      verifyToken: idToken(user.id),
      publicFields: { email: !!user.staffMeta?.idPublic?.email, phone: !!user.staffMeta?.idPublic?.phone },
    } });
  }));
  app.patch('/api/admin/id-card/:userId/public-fields', auth, need('staffprofile.manage'), wrap(async (req, res) => {
    const user = await store.findUserById(req.params.userId);
    if (!user) throw fail(404, 'User not found');
    await store.updateUser(user.id, { staffMeta: { ...(user.staffMeta || {}),
      idPublic: { email: !!req.body?.email, phone: !!req.body?.phone } } });
    res.json({ ok: true });
  }));
  /* Public QR verify — safe fields only, never private data. */
  app.get('/api/verify/:token', wrap(async (req, res) => {
    const userId = verifyIdToken(req.params.token);
    if (!userId) throw fail(404, 'This ID card could not be verified', 'verify_invalid');
    const user = await store.findUserById(userId);
    if (!user || user.banned) throw fail(404, 'This ID card could not be verified', 'verify_invalid');
    const profile = user.staffMeta?.employeeProfile || {};
    const pub = user.staffMeta?.idPublic || {};
    res.json({ verified: true, person: {
      name: user.name || 'Telnexa member',
      role: profile.jobTitle || (isStaff(user) ? 'Telnexa staff' : 'Telnexa member'),
      department: profile.department || '',
      employeeCode: profile.employeeCode || `TLX-${String(user.id).slice(0, 8).toUpperCase()}`,
      photoUrl: profile.photoUrl || user.avatarUrl || '',
      status: 'active',
      ...(pub.email ? { email: user.email } : {}),
      ...(pub.phone && (profile.phone || user.phone) ? { phone: profile.phone || user.phone } : {}),
    } });
  }));
  return {};
}
module.exports = { createFinance, billTotals, billStatus, financeSummary, idToken, verifyIdToken };
