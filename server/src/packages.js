'use strict';
/* v11.4.9 Premium packages: admin creates/edits price + allowances,
 * users see enabled packages. Stripe price ID optional per package
 * (Stripe deferred; manual/promo activation unchanged). */
const { hasPermission, isSuperAdmin } = require('./permissions');

const SEED = {
  name: 'Premium Monthly', price: 4.99, currency: 'GBP', durationDays: 30,
  enabled: true, recommended: true, stripePriceId: '',
  allowances: { adFree: true, backgroundPlay: true, devices: 3,
    channelAccess: 'All channels incl. premium-only', downloadLimit: 'Standard',
    uploadLimit: 'Standard', discountPct: 0 },
};
function normalizePackage(body, base = {}) {
  const a = { ...(base.allowances || {}), ...(body.allowances || {}) };
  return {
    name: String(body.name ?? base.name ?? '').slice(0, 100),
    price: Math.max(0, Math.round((Number(body.price ?? base.price) || 0) * 100) / 100),
    currency: String(body.currency ?? base.currency ?? 'GBP').slice(0, 8).toUpperCase(),
    durationDays: Math.max(1, Math.min(3650, Math.floor(Number(body.durationDays ?? base.durationDays) || 30))),
    enabled: body.enabled !== undefined ? !!body.enabled : base.enabled !== false,
    recommended: body.recommended !== undefined ? !!body.recommended : !!base.recommended,
    stripePriceId: String(body.stripePriceId ?? base.stripePriceId ?? '').slice(0, 100),
    allowances: {
      adFree: !!a.adFree, backgroundPlay: !!a.backgroundPlay,
      devices: Math.max(1, Math.min(50, Math.floor(Number(a.devices) || 1))),
      channelAccess: String(a.channelAccess || 'Standard').slice(0, 120),
      downloadLimit: String(a.downloadLimit || 'Standard').slice(0, 80),
      uploadLimit: String(a.uploadLimit || 'Standard').slice(0, 80),
      discountPct: Math.max(0, Math.min(100, Number(a.discountPct) || 0)),
    },
  };
}
function createPackages({ app, store, auth, wrap, fail, staffUser, logAdmin }) {
  const need = (req, _res, next) => {
    const me = staffUser(req);
    if (isSuperAdmin(me) || hasPermission(me, 'billing.manage') || hasPermission(me, 'billing.view')) return next();
    return next(fail(403, 'You do not have permission: billing.manage', 'permission_denied'));
  };
  async function list() {
    let pkgs = await store.v8List('premium_packages');
    if (!pkgs.length) {
      const seeded = await store.v8Create('premium_packages', { ...SEED, seeded: true });
      pkgs = [seeded];
    }
    return pkgs;
  }
  app.get('/api/premium/packages', wrap(async (req, res) => {
    const pkgs = (await list()).filter((p) => p.enabled !== false);
    res.json({ packages: pkgs });
  }));
  app.get('/api/admin/premium/packages', auth, need, wrap(async (req, res) => {
    res.json({ packages: await list() });
  }));
  app.post('/api/admin/premium/packages', auth, need, wrap(async (req, res) => {
    const pkg = normalizePackage(req.body || {});
    if (!pkg.name) throw fail(400, 'Package name is required');
    if (pkg.recommended) {
      for (const p of await list()) if (p.recommended) await store.v8Update('premium_packages', p.id, { recommended: false });
    }
    const created = await store.v8Create('premium_packages', pkg);
    await logAdmin(req, 'packages.create', 'premium_package', created.id, { name: pkg.name, price: pkg.price }).catch(() => {});
    res.status(201).json({ package: created });
  }));
  app.patch('/api/admin/premium/packages/:id', auth, need, wrap(async (req, res) => {
    const existing = await store.v8Get('premium_packages', req.params.id);
    if (!existing) throw fail(404, 'Package not found');
    const pkg = normalizePackage(req.body || {}, existing);
    if (pkg.recommended) {
      for (const p of await list()) if (p.id !== existing.id && p.recommended) {
        await store.v8Update('premium_packages', p.id, { recommended: false });
      }
    }
    const updated = await store.v8Update('premium_packages', existing.id, pkg);
    await logAdmin(req, 'packages.update', 'premium_package', existing.id, { name: pkg.name, price: pkg.price }).catch(() => {});
    res.json({ package: updated });
  }));
  app.delete('/api/admin/premium/packages/:id', auth, need, wrap(async (req, res) => {
    if (!(await store.v8Delete('premium_packages', req.params.id))) throw fail(404, 'Package not found');
    res.json({ ok: true });
  }));
  return {};
}
module.exports = { createPackages, normalizePackage, SEED };
