'use strict';
/**
 * v8 advanced admin + employees.
 * Custom roles, activity, tasks, attendance, performance, internal
 * chat, approvals for major actions, IP/device security, bulk actions,
 * scheduled announcements, banners, live dashboard, advanced analytics,
 * dashboard widgets, alerts, feature flags + maintenance, system health.
 * Every section is permission-toggle controlled and server-enforced.
 */
const jwt = require('jsonwebtoken');
const {
  PERMISSION_DEFS, PERMISSION_KEYS, PRESETS, normalizePermissions,
  isSuperAdmin, isEmployee, isStaff, effectivePermissions, hasPermission, isManager,
} = require('./permissions');
const v8 = require('./v8');
const v81 = require('./v81');
const v9 = require('./v9');
const tz = require('./timezone');
const mediaRefs = require('./mediaRefs');
const dbSaver = require('./dbSaver');
const v112 = require('./v112');

function createAdminV8(ctx) {
  const {
    app, store, io, auth, wrap, fail, logAdmin, publicUser, staffUser,
    sendPushToUsers, sendLinkEmail, appUrl, emailConfigured, emailProvider,
    pushConfigured, JWT_SECRET, adminEmails, decorateChannel, clockGate, version,
    perfCache, perfTtls,
  } = ctx;

  const startedAt = new Date();
  let lastPingAt = null; let pingCount = 0;
  let ytCalls = 0; let ytUnitsEstimate = 0;
  const errorLog = [];
  const presence = new Map(); // userId -> { sockets:Set, lastSeen, channelId }
  let flagsCache = v8.defaultFlags();
  let flagsLoaded = false;
  let settingsCache = v81.defaultGlobalSettings();
  let settingsLoaded = false;

  const metaOf = (u) => (u?.staffMeta && typeof u.staffMeta === 'object' ? u.staffMeta : {});
  const perm = (key) => (req, _res, next) => {
    if (hasPermission(staffUser(req), key)) return next();
    return next(fail(403, `You do not have permission: ${key}`, 'permission_denied'));
  };
  const anyPerm = (...keys) => (req, _res, next) => {
    const me = staffUser(req);
    if (isSuperAdmin(me) || keys.some((k) => hasPermission(me, k))) return next();
    return next(fail(403, `You do not have permission: ${keys.join(' or ')}`, 'permission_denied'));
  };
  const staffOnly = (req, _res, next) => (isStaff(staffUser(req))
    ? next() : next(fail(403, 'Admin access required')));
  const superOnly = (req, _res, next) => (isSuperAdmin(staffUser(req))
    ? next() : next(fail(403, 'Super admin access required', 'super_admin_required')));
  const clean = (v, max = 500) => String(v || '').trim().slice(0, max);
  const csvCell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const sendCsv = (res, name, rows) => {
    res.set('Content-Type', 'text/csv; charset=utf-8');
    res.set('Content-Disposition', `attachment; filename="${name}.csv"`);
    res.send(rows.map((r) => r.map(csvCell).join(',')).join('\n'));
  };

  async function staffUsers() {
    const users = await store.listAllUsers('', 10000);
    return users.filter((u) => isStaff(u) || adminEmails().includes(u.email));
  }
  async function notifyStaff(userIds, title, body, url = '/admin') {
    const ids = [...new Set((userIds || []).filter(Boolean))];
    for (const id of ids) io.to(`user:${id}`).emit('notification:staff', { title, body, url });
    if (ids.length) sendPushToUsers(ids, { title, body, url }, 'announcements').catch(() => {});
  }
  async function notifySupers(title, body) {
    const supers = (await staffUsers()).filter((u) => isSuperAdmin(u) || adminEmails().includes(u.email));
    await notifyStaff(supers.map((u) => u.id), title, body);
  }

  /* ---------- feature flags + maintenance ---------- */
  async function loadSettings() {
    try {
      const row = await store.v8Get('global_settings', 'main');
      if (row?.settings) {
        settingsCache = v81.normalizeGlobalSettings(row.settings);
      } else {
        // First run after v8.1: seed global settings from existing flags
        // so nothing the admin already configured changes.
        const flagRow = await store.v8Get('feature_flags', 'main').catch(() => null);
        const seeded = v81.defaultGlobalSettings();
        if (flagRow?.flags) Object.assign(seeded.features, v8.normalizeFlags(flagRow.flags));
        settingsCache = v81.normalizeGlobalSettings(seeded);
      }
    } catch { settingsCache = v81.defaultGlobalSettings(); }
    settingsLoaded = true;
    flagsCache = v8.normalizeFlags(v81.flagsFromSettings(settingsCache));
    flagsLoaded = true;
    return settingsCache;
  }
  async function loadFlags() {
    if (!settingsLoaded) await loadSettings();
    return flagsCache;
  }
  const settings = () => settingsCache;
  async function saveSettings(next, actorId) {
    settingsCache = v81.normalizeGlobalSettings(next, settingsCache);
    settingsLoaded = true;
    flagsCache = v8.normalizeFlags(v81.flagsFromSettings(settingsCache));
    flagsLoaded = true;
    const existing = await store.v8Get('global_settings', 'main').catch(() => null);
    if (existing) await store.v8Update('global_settings', 'main', { settings: settingsCache, updatedBy: actorId });
    else await store.v8Create('global_settings', { id: 'main', settings: settingsCache, updatedBy: actorId });
    // Keep the legacy flags row in sync (health / older clients).
    const flagRow = await store.v8Get('feature_flags', 'main').catch(() => null);
    if (flagRow) await store.v8Update('feature_flags', 'main', { flags: flagsCache, updatedBy: actorId });
    else await store.v8Create('feature_flags', { id: 'main', flags: flagsCache, updatedBy: actorId });
    io.emit('config:settings', { settings: v81.publicGlobalSettings(settingsCache), flags: flagsCache });
    io.emit('config:flags', { flags: flagsCache });
    return settingsCache;
  }
  const flags = () => flagsCache;
  const flagOn = (key) => flagsCache[key] !== false;
  async function saveFlags(next, actorId) {
    if (!settingsLoaded) await loadSettings();
    const merged = v81.normalizeGlobalSettings({
      ...settingsCache,
      features: { ...settingsCache.features, ...v8.normalizeFlags(next, flagsCache) },
    }, settingsCache);
    await saveSettings(merged, actorId);
    return flagsCache;
  }
  const guardFlag = (key, label) => (_req, _res, next) => {
    if (flagOn(key)) return next();
    return next(fail(503, `${label || key} is currently turned off by the admin`, 'feature_disabled'));
  };
  // Maintenance mode: normal users get a clear 503; staff bypass.
  app.use('/api', (req, _res, next) => {
    if (!flagsLoaded || !flagsCache.maintenance) return next();
    const allowed = ['/auth/login', '/auth/me', '/public/config', '/health', '/ping', '/profile'];
    if (allowed.some((p) => req.path.startsWith(p)) || req.path.startsWith('/admin')) return next();
    try {
      const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
      const payload = token ? jwt.verify(token, JWT_SECRET) : null;
      if (payload && ['super_admin', 'admin', 'employee'].includes(payload.role)) return next();
    } catch { /* fall through */ }
    return next(fail(503, settingsCache.maintenanceMessage || 'Telnexa is under maintenance — please try again soon', 'maintenance'));
  });

  /* ---------- IP / device restriction gate for /api/admin ---------- */
  const clientIp = (req) => String(req.headers['x-forwarded-for'] || req.ip || req.socket?.remoteAddress || '')
    .split(',')[0].trim().replace(/^::ffff:/i, '');
  app.use('/api/admin', (req, res, next) => {
    // Run auth first (route handlers run it again harmlessly), then gate.
    auth(req, res, async (err) => {
      if (err) return next(); // let the route's own auth produce the error
      try {
        const me = staffUser(req);
        if (!me || isSuperAdmin(me)) return next(); // super admin exempt (logged via audit on actions)
        if (!isEmployee(me)) return next();
        const meta = metaOf(me);
        if (Array.isArray(meta.allowedIps) && meta.allowedIps.length
          && !v8.ipAllowed(clientIp(req), meta.allowedIps)) {
          return next(fail(403, `Admin access is restricted to approved IP addresses (your IP: ${clientIp(req) || 'unknown'})`, 'ip_restricted'));
        }
        if (meta.deviceRestriction) {
          const deviceId = clean(req.headers['x-device-id'], 120);
          if (!deviceId) return next(fail(403, 'This account needs a trusted device for admin access', 'device_required'));
          const devices = await store.v8List('trusted_devices');
          const mine = devices.find((d) => d.userId === me.id && d.deviceId === deviceId);
          if (!mine) {
            await store.v8Create('trusted_devices', {
              userId: me.id, deviceId, status: 'pending',
              label: v8.deviceLabel(req.headers['user-agent']),
              userAgent: clean(req.headers['user-agent'], 300), ip: clientIp(req),
            });
            await notifySupers('New employee device pending approval', `${me.email} tried admin from a new device.`);
            return next(fail(403, 'This device is pending super-admin approval for admin access', 'device_pending'));
          }
          if (mine.status !== 'approved') {
            return next(fail(403, 'This device is not approved for admin access', 'device_pending'));
          }
        }
        // v9 clock-in gate: employees must be clocked in (face-verified)
        // before using the staff area. Super admin exempt (above).
        if (clockGate) {
          const gateError = await clockGate(req, me);
          if (gateError) return next(gateError);
        }
        return next();
      } catch (e) { return next(e); }
    });
  });

  const publicBanner = (b) => ({
    id: b.id, title: b.title, text: b.text,
    imageUrl: mediaRefs.genericRef('banners', b, 'imageUrl', b.imageUrl || ''),
    mediaUrl: mediaRefs.genericRef('banners', b, 'mediaUrl', b.mediaUrl || b.imageUrl || ''),
    mediaType: b.mediaType || 'image',
    linkUrl: b.linkUrl || '', ctaLabel: b.ctaLabel || '',
    bg: b.bg || '#0e7490', fg: b.fg || '#ffffff',
    kind: b.kind || 'banner', audience: b.audience || 'all',
  });

  /* ---------- public config + banners ---------- */
  app.get('/api/public/config', wrap(async (req, res) => {
    // v11.4.5: cached (same payload for everyone; mutations clear it).
    const cachedConfig = perfCache?.get('config:public');
    if (cachedConfig) return res.json(cachedConfig);
    if (!settingsLoaded) await loadSettings();
    const allBanners = await store.v8List('banners');
    const banners = settingsCache.home.banners
      ? allBanners.filter((b) => !v9.OFFER_KINDS.includes(b.kind) && v8.bannerActive(b)) : [];
    // v9 homepage offers for guests/free users (premium audience needs
    // the signed-in endpoint /api/home/offers).
    const offers = settingsCache.home.offers !== false
      ? allBanners.filter((b) => v9.OFFER_KINDS.includes(b.kind)
        && v9.offerVisibleTo(b, { premium: false })) : [];
    const payload = {
      settings: v81.publicGlobalSettings(settingsCache),
      dbSaver: {
        enabled: dbSaver.saverEnabled(),
        db: (() => { try { return store.dbState(); } catch { return null; } })(),
        neonFree: dbSaver.NEON_FREE,
        note: 'Full job schedule + storage report: GET /api/admin/db-saver',
      },
      flags: flagsCache, maintenance: !!flagsCache.maintenance,
      maintenanceMessage: settingsCache.maintenanceMessage,
      banners: banners.map(publicBanner),
      offers: offers.map(publicBanner),
    };
    perfCache?.set('config:public', payload, perfTtls?.config || 0);
    return res.json(payload);
  }));

  /* ---------- presence (online / watching) ---------- */
  function presenceSocket(socket) {
    if (!socket.userId) return;
    const row = presence.get(socket.userId) || { sockets: new Set(), lastSeen: Date.now(), channelId: null };
    row.sockets.add(socket.id); row.lastSeen = Date.now();
    presence.set(socket.userId, row);
    socket.on('presence:watching', ({ channelId } = {}) => {
      row.channelId = channelId || null; row.lastSeen = Date.now();
    });
    socket.on('staff:typing', ({ channelId, dmUserId } = {}) => {
      if (channelId) socket.to(`staffchat:${channelId}`).emit('staff:typing', { userId: socket.userId, channelId });
      if (dmUserId) io.to(`user:${dmUserId}`).emit('staff:typing', { userId: socket.userId, dmUserId: socket.userId });
    });
    socket.on('disconnect', () => {
      row.sockets.delete(socket.id); row.lastSeen = Date.now();
      if (!row.sockets.size) setTimeout(() => {
        if (!row.sockets.size) presence.delete(socket.userId);
      }, 30000).unref?.();
    });
  }
  const onlineIds = () => [...presence.entries()]
    .filter(([, r]) => r.sockets.size > 0 || Date.now() - r.lastSeen < 6 * 60000)
    .map(([id]) => id);
  // v10.2: presence is in-memory only — verify the JWT without a DB lookup
  // (auth middleware queried the user row on every 60s beat per viewer).
  app.post('/api/presence', wrap(async (req, res) => {
    const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    let payload;
    try { payload = jwt.verify(token, JWT_SECRET); } catch { throw fail(401, 'Login required'); }
    if (payload.type === 'guest') throw fail(401, 'Guest token cannot be used here');
    req.user = { id: payload.sub };
    const row = presence.get(req.user.id) || { sockets: new Set(), lastSeen: Date.now(), channelId: null };
    row.lastSeen = Date.now();
    if (req.body?.channelId !== undefined) row.channelId = req.body.channelId || null;
    presence.set(req.user.id, row);
    res.json({ ok: true });
  }));

  /* ---------- announcements (shared sender) ---------- */
  async function sendAnnouncement({ title, body, url = '/', target = 'all', createdBy }) {
    const announcement = await store.createAnnouncement({ title, body, url, createdBy });
    const users = await store.listAllUsers('', 10000);
    // v11.2: 'all' means every non-banned account. Breakdown is
    // returned/stored so "sent to X" can never look like missing users
    // (push reach is separate from in-app recipients).
    const { targets, breakdown } = v112.announcementAudience(
      users, target, (u) => v9.isPremium(u));
    // v10: in-app announcements respect master/per-type prefs too.
    const v10 = require('./v10');
    for (const u of targets) {
      if (v10.shouldNotify(u.notificationPrefs, 'announcements')) {
        io.to(`user:${u.id}`).emit('notification:announcement', { announcement });
      }
    }
    const push = flagOn('push')
      ? await sendPushToUsers(targets.map((u) => u.id), { title, body, url }, 'announcements')
      : null;
    return { announcement, recipients: targets.length, breakdown, push };
  }

  /* ---------- approvals for major actions ---------- */
  async function approvalRequiredFor(user, action) {
    if (!user || isSuperAdmin(user)) return false;
    // v11.2 Manager: global settings / announcements / channel work
    // run directly (no super-admin approval loop). Destructive or
    // money/export actions still need super-admin approval.
    if (isManager(user) && !['user.delete', 'bulk.delete', 'data.export', 'payroll.export', 'premium.grant'].includes(action)) return false;
    const meta = metaOf(user);
    if (Array.isArray(meta.approvalRequired)) return meta.approvalRequired.includes(action);
    if (meta.roleId) {
      const role = await store.v8Get('staff_roles', meta.roleId).catch(() => null);
      if (role && Array.isArray(role.approvalRequired)) return role.approvalRequired.includes(action);
    }
    return v8.DEFAULT_APPROVAL_REQUIRED.includes(action);
  }
  async function maybeApproval(req, action, payload, summary) {
    const me = staffUser(req);
    if (!(await approvalRequiredFor(me, action))) return null;
    const approval = await store.v8Create('approvals', {
      kind: 'action', action, payload, summary, status: 'pending',
      requestedBy: me.id, requesterEmail: me.email,
      reason: clean(req.body?.reason, 500),
    });
    await logAdmin(req, 'approval.request', 'approval', approval.id, { action, summary });
    await notifySupers('Approval needed', `${me.email}: ${summary}`);
    return approval;
  }
  const approvalResponse = (res, approval) => res.status(202).json({
    ok: false, approvalRequired: true, approval,
    message: 'This is a major action — it has been sent to the super admin for approval and has not run yet.',
  });

  const extraApprovalExecutors = [];
  async function executeApproval(approval, actor) {
    const p = approval.payload || {};
    if (approval.action === 'user.delete') {
      const target = await store.findUserById(p.userId);
      if (target && !isSuperAdmin(target)) await store.deleteUser(target.id);
      return `Deleted user ${target?.email || p.userId}`;
    }
    if (approval.action === 'channel.delete') {
      const target = await store.getChannel(p.channelId);
      if (target) {
        const members = await store.listMembers(target.id).catch(() => []);
        await store.deleteChannel(target.id);
        io.to(`channel:${target.id}`).emit('channel:updated', { channel: null, deletedId: target.id });
        for (const m of members) io.to(`user:${m.userId}`).emit('channel:updated', { channel: null, deletedId: target.id });
      }
      return `Deleted channel ${target?.name || p.channelId}`;
    }
    if (approval.action === 'user.ban') {
      const target = await store.findUserById(p.userId);
      if (target) await store.updateUser(target.id, {
        banned: !!p.banned,
        ...(p.banned ? { tokenVersion: (Number(target.tokenVersion) || 0) + 1 } : {}),
      });
      return `${p.banned ? 'Banned' : 'Unbanned'} ${target?.email || p.userId}`;
    }
    if (approval.action === 'bulk.delete' || approval.action === 'bulk.action') {
      const result = await runBulk(p.kind, p.action, p.ids || [], actor);
      return `Bulk ${p.action} on ${p.kind}: ${result.done} done, ${result.failed} failed`;
    }
    if (approval.action === 'flags.change') {
      await saveFlags(p.flags, actor.id);
      return 'Feature flags updated';
    }
    if (approval.action === 'settings.change') {
      await saveSettings(p.settings, actor.id);
      return 'Global settings updated for all users';
    }
    if (approval.action === 'announcement.all') {
      const r = await sendAnnouncement({ ...p, createdBy: approval.requestedBy });
      return `Announcement sent to ${r.recipients} users — ${r.breakdown?.note || ''}`;
    }
    if (approval.action === 'data.export') return 'Export approved — requester can now download it';
    for (const fn of extraApprovalExecutors) {
      // eslint-disable-next-line no-await-in-loop
      const done = await fn(approval, actor);
      if (done) return done;
    }
    return 'Done';
  }

  app.get('/api/admin/approvals', auth, staffOnly, wrap(async (req, res) => {
    const me = staffUser(req);
    const canViewAll = isSuperAdmin(me) || hasPermission(me, 'approvals.view') || hasPermission(me, 'approvals.decide');
    const all = await store.v8List('approvals');
    res.json({
      approvals: canViewAll ? all : all.filter((a) => a.requestedBy === me.id),
      approvalActions: v8.APPROVAL_ACTIONS,
      defaultRequired: v8.DEFAULT_APPROVAL_REQUIRED,
    });
  }));
  app.post('/api/admin/approvals/:id/decide', auth, anyPerm('approvals.decide'), wrap(async (req, res) => {
    const me = staffUser(req);
    const approval = await store.v8Get('approvals', req.params.id);
    if (!approval) throw fail(404, 'Approval not found');
    if (approval.status !== 'pending') throw fail(400, 'This request has already been decided');
    if (approval.requestedBy === me.id && !isSuperAdmin(me)) {
      throw fail(403, 'You cannot approve your own request', 'permission_denied');
    }
    const approve = !!req.body?.approve;
    const note = clean(req.body?.note, 500);
    let result = null;
    if (approve && approval.kind === 'action') result = await executeApproval(approval, me);
    const updated = await store.v8Update('approvals', approval.id, {
      status: approve ? 'approved' : 'rejected', decidedBy: me.id,
      decidedAt: new Date().toISOString(), decisionNote: note, result,
    });
    await logAdmin(req, approve ? 'approval.approve' : 'approval.reject', 'approval', approval.id,
      { action: approval.action, summary: approval.summary, note, result });
    await notifyStaff([approval.requestedBy],
      approve ? 'Approved' : 'Rejected',
      `${approval.summary || approval.title || 'Your request'} — ${approve ? 'approved and done' : 'rejected'}${note ? `: ${note}` : ''}`);
    res.json({ approval: updated });
  }));
  app.post('/api/admin/problems', auth, staffOnly, wrap(async (req, res) => {
    const title = clean(req.body?.title, 200);
    if (!title) throw fail(400, 'title is required');
    let attachments = [];
    try { attachments = v9.validateAttachments(req.body?.attachments, { label: 'Proof' }); }
    catch (e) { throw fail(e.status || 400, e.message); }
    const problem = await store.v8Create('approvals', {
      kind: 'problem', action: 'problem.report', title, attachments,
      summary: title, body: clean(req.body?.body, 2000),
      priority: ['low', 'normal', 'high', 'urgent'].includes(req.body?.priority) ? req.body.priority : 'normal',
      status: 'pending', requestedBy: req.user.id, requesterEmail: staffUser(req).email,
    });
    await logAdmin(req, 'problem.report', 'approval', problem.id, { title, priority: problem.priority });
    await notifySupers(`Problem reported (${problem.priority})`, `${staffUser(req).email}: ${title}`);
    res.status(201).json({ problem });
  }));

  /* ---------- custom roles (2) ---------- */
  async function recomputeEmployee(user) {
    const meta = metaOf(user);
    let base = normalizePermissions(user.staffPermissions);
    let approvalRequired = meta.approvalRequired;
    if (meta.roleId) {
      const role = await store.v8Get('staff_roles', meta.roleId).catch(() => null);
      if (role) {
        base = normalizePermissions(role.permissions);
        if (!Array.isArray(meta.approvalRequired) && Array.isArray(role.approvalRequired)) {
          approvalRequired = role.approvalRequired;
        }
      }
    }
    const add = normalizePermissions(meta.overrides?.add || []);
    const remove = new Set(normalizePermissions(meta.overrides?.remove || []));
    const effective = [...new Set([...base, ...add])].filter((k) => !remove.has(k));
    return store.updateUser(user.id, {
      staffPermissions: effective,
      staffMeta: { ...meta, ...(approvalRequired !== undefined ? { approvalRequired } : {}) },
    });
  }
  app.get('/api/admin/roles', auth, anyPerm('roles.manage'), wrap(async (_req, res) => {
    const [roles, users] = await Promise.all([store.v8List('staff_roles'), store.listAllUsers('', 10000)]);
    res.json({
      roles: roles.map((r) => ({
        ...r, memberCount: users.filter((u) => metaOf(u).roleId === r.id).length,
      })),
      presets: PRESETS, permissionDefs: PERMISSION_DEFS, approvalActions: v8.APPROVAL_ACTIONS,
    });
  }));
  const roleBody = (req) => {
    const name = clean(req.body?.name, 80);
    if (!name) throw fail(400, 'Role name is required');
    const permissions = normalizePermissions(req.body?.permissions || []);
    const me = staffUser(req);
    if (!isSuperAdmin(me)) {
      const mine = effectivePermissions(me);
      const beyond = permissions.filter((k) => !mine.includes(k));
      if (beyond.length) throw fail(403, `You cannot grant permissions you do not have: ${beyond.join(', ')}`, 'permission_denied');
    }
    return {
      name, description: clean(req.body?.description, 300), permissions,
      approvalRequired: v8.normalizeApprovalRequired(req.body?.approvalRequired),
    };
  };
  app.post('/api/admin/roles', auth, anyPerm('roles.manage'), wrap(async (req, res) => {
    const data = roleBody(req);
    const role = await store.v8Create('staff_roles', { ...data, createdBy: req.user.id });
    await logAdmin(req, 'role.create', 'staff_role', role.id, { name: role.name });
    res.status(201).json({ role });
  }));
  app.post('/api/admin/roles/:id/clone', auth, anyPerm('roles.manage'), wrap(async (req, res) => {
    const src = await store.v8Get('staff_roles', req.params.id);
    if (!src) throw fail(404, 'Role not found');
    const role = await store.v8Create('staff_roles', {
      name: `${src.name} copy`.slice(0, 80), description: src.description || '',
      permissions: normalizePermissions(src.permissions),
      approvalRequired: v8.normalizeApprovalRequired(src.approvalRequired),
      createdBy: req.user.id,
    });
    await logAdmin(req, 'role.clone', 'staff_role', role.id, { from: src.id });
    res.status(201).json({ role });
  }));
  app.patch('/api/admin/roles/:id', auth, anyPerm('roles.manage'), wrap(async (req, res) => {
    const existing = await store.v8Get('staff_roles', req.params.id);
    if (!existing) throw fail(404, 'Role not found');
    const role = await store.v8Update('staff_roles', existing.id, roleBody(req));
    // Role changes propagate to every assigned employee immediately.
    const users = await store.listAllUsers('', 10000);
    for (const u of users.filter((x) => isEmployee(x) && metaOf(x).roleId === role.id)) {
      await recomputeEmployee(u).catch(() => {});
    }
    await logAdmin(req, 'role.update', 'staff_role', role.id, { name: role.name, permissions: role.permissions });
    res.json({ role });
  }));
  app.delete('/api/admin/roles/:id', auth, anyPerm('roles.manage'), wrap(async (req, res) => {
    const role = await store.v8Get('staff_roles', req.params.id);
    if (!role) throw fail(404, 'Role not found');
    const users = await store.listAllUsers('', 10000);
    for (const u of users.filter((x) => metaOf(x).roleId === role.id)) {
      const meta = { ...metaOf(u) }; delete meta.roleId;
      await store.updateUser(u.id, { staffMeta: meta }).catch(() => {});
    }
    await store.v8Delete('staff_roles', role.id);
    await logAdmin(req, 'role.delete', 'staff_role', role.id, { name: role.name });
    res.json({ ok: true });
  }));

  /* Employee meta: role, overrides, approvals, IP/device, shift (super) */
  app.patch('/api/admin/employees/:id/meta', auth, superOnly, wrap(async (req, res) => {
    const target = await store.findUserById(req.params.id);
    if (!target || !isEmployee(target)) throw fail(404, 'Employee not found');
    const body = req.body || {};
    const meta = { ...metaOf(target) };
    if (body.roleId !== undefined) {
      if (body.roleId) {
        const role = await store.v8Get('staff_roles', body.roleId);
        if (!role) throw fail(404, 'Role not found');
        meta.roleId = role.id;
        if (body.approvalRequired === undefined && Array.isArray(role.approvalRequired)) {
          meta.approvalRequired = role.approvalRequired;
        }
      } else delete meta.roleId;
    }
    if (body.overrides !== undefined) {
      meta.overrides = {
        add: normalizePermissions(body.overrides?.add || []),
        remove: normalizePermissions(body.overrides?.remove || []),
      };
    }
    if (body.approvalRequired !== undefined) {
      meta.approvalRequired = v8.normalizeApprovalRequired(body.approvalRequired);
    }
    if (body.allowedIps !== undefined) {
      const ips = (Array.isArray(body.allowedIps) ? body.allowedIps : String(body.allowedIps).split(/[\s,]+/))
        .map((x) => String(x).trim()).filter(Boolean);
      const bad = ips.filter((ip) => !v8.validIpRule(ip));
      if (bad.length) throw fail(400, `Invalid IP / CIDR: ${bad.join(', ')}`);
      meta.allowedIps = ips;
    }
    if (body.deviceRestriction !== undefined) meta.deviceRestriction = !!body.deviceRestriction;
    if (body.shiftStart !== undefined) meta.shiftStart = /^\d{2}:\d{2}$/.test(body.shiftStart || '') ? body.shiftStart : null;
    if (body.shiftEnd !== undefined) meta.shiftEnd = /^\d{2}:\d{2}$/.test(body.shiftEnd || '') ? body.shiftEnd : null;
    let user = await store.updateUser(target.id, { staffMeta: meta });
    user = await recomputeEmployee(user);
    await logAdmin(req, 'employee.meta', 'user', target.id, { email: target.email, meta });
    res.json({ employee: { ...publicUser(user), permissions: normalizePermissions(user.staffPermissions) } });
  }));

  /* ---------- activity (3) + live dashboard (19) ---------- */
  async function activityPayload() {
    const [staff, audit] = await Promise.all([staffUsers(), store.listAdminAudit(500)]);
    const online = new Set(onlineIds());
    const startToday = new Date(); startToday.setHours(0, 0, 0, 0);
    const weekAgo = Date.now() - 7 * 86400000;
    const employees = staff.map((u) => {
      const mine = audit.filter((a) => a.adminId === u.id);
      return {
        ...publicUser(u),
        online: online.has(u.id),
        lastLoginAt: metaOf(u).lastLoginAt || null,
        actionsToday: mine.filter((a) => new Date(a.createdAt) >= startToday).length,
        actionsWeek: mine.filter((a) => new Date(a.createdAt).getTime() >= weekAgo).length,
        recentActions: mine.slice(0, 5),
      };
    });
    const byId = new Map(staff.map((u) => [u.id, u]));
    return {
      employees,
      feed: audit.slice(0, 50).map((a) => ({
        ...a, actorName: byId.get(a.adminId)?.name || byId.get(a.adminId)?.email || 'System',
      })),
    };
  }
  app.get('/api/admin/activity', auth, anyPerm('activity.view'), wrap(async (_req, res) => {
    res.json(await activityPayload());
  }));
  app.get('/api/admin/activity/:id', auth, anyPerm('activity.view'), wrap(async (req, res) => {
    const data = await activityPayload();
    const employee = data.employees.find((e) => e.id === req.params.id);
    if (!employee) throw fail(404, 'Staff member not found');
    res.json({ employee });
  }));

  app.get('/api/admin/live', auth, anyPerm('live.view', 'overview.view'), wrap(async (_req, res) => {
    const [totals, users, channels, playbacks, audit, tasks, approvals, alerts] = await Promise.all([
      store.adminCounts(), store.listAllUsers('', 10000), store.listAllChannels(),
      store.listAllPlayback().catch(() => []), store.listAdminAudit(30),
      store.v8List('staff_tasks'), store.v8List('approvals'), store.v8List('alerts'),
    ]);
    const online = onlineIds();
    const startToday = new Date(); startToday.setHours(0, 0, 0, 0);
    const watchingByChannel = new Map();
    for (const p of playbacks) {
      if (p.playing && p.channelId) watchingByChannel.set(p.channelId, (watchingByChannel.get(p.channelId) || 0) + 1);
    }
    for (const [, row] of presence) {
      if (row.channelId && Date.now() - row.lastSeen < 90000) {
        watchingByChannel.set(row.channelId, (watchingByChannel.get(row.channelId) || 0) + 1);
      }
    }
    const channelName = new Map(channels.map((c) => [c.id, c.name]));
    const events = await store.listAnalyticsEvents({ since: new Date(Date.now() - 12 * 3600000) }).catch(() => []);
    const viewersChart = [];
    for (let i = 11; i >= 0; i -= 1) {
      const hourStart = Date.now() - (i + 1) * 3600000;
      const hourEnd = Date.now() - i * 3600000;
      const ids = new Set(events.filter((e) => e.userId
        && new Date(e.createdAt).getTime() >= hourStart
        && new Date(e.createdAt).getTime() < hourEnd).map((e) => e.userId));
      viewersChart.push({ hour: new Date(hourEnd).toISOString(), viewers: ids.size });
    }
    const byId = new Map(users.map((u) => [u.id, u]));
    res.json({
      totals, onlineNow: online.length,
      onlineStaff: (await staffUsers()).filter((u) => online.includes(u.id)).length,
      watchingNow: [...watchingByChannel.values()].reduce((a, b) => a + b, 0),
      watchingByChannel: [...watchingByChannel.entries()]
        .map(([channelId, viewers]) => ({ channelId, name: channelName.get(channelId) || 'Channel', viewers }))
        .sort((a, b) => b.viewers - a.viewers),
      signupsToday: users.filter((u) => new Date(u.createdAt) >= startToday).length,
      viewersChart,
      pendingApprovals: approvals.filter((a) => a.status === 'pending').length,
      openAlerts: alerts.filter((a) => !a.acknowledgedAt).length,
      overdueTasks: tasks.filter((t) => v8.taskOverdue(t)).length,
      activity: audit.slice(0, 20).map((a) => ({
        ...a, actorName: byId.get(a.adminId)?.name || byId.get(a.adminId)?.email || 'System',
      })),
      serverTime: new Date().toISOString(),
    });
  }));

  /* ---------- tasks (4) ---------- */
  const taskView = (t, users) => {
    const byId = new Map(users.map((u) => [u.id, u]));
    return {
      ...t, overdue: v8.taskOverdue(t),
      assigneeName: byId.get(t.assigneeId)?.name || byId.get(t.assigneeId)?.email || '',
      // v11.4.9 multi-member: legacy assignee migrates into members
      memberIds: [...new Set([t.assigneeId, ...(t.memberIds || [])].filter(Boolean))],
      members: [...new Set([t.assigneeId, ...(t.memberIds || [])].filter(Boolean))]
        .map((id) => ({ id, name: byId.get(id)?.name || byId.get(id)?.email || 'Member',
          avatarUrl: byId.get(id)?.avatarUrl || byId.get(id)?.avatar_url || '' })),
      assignerName: byId.get(t.assignerId)?.name || byId.get(t.assignerId)?.email || '',
    };
  };
  app.get('/api/admin/tasks', auth, staffOnly, wrap(async (req, res) => {
    const me = staffUser(req);
    const canAll = isSuperAdmin(me) || hasPermission(me, 'tasks.view') || hasPermission(me, 'tasks.assign');
    const [tasks, users] = await Promise.all([store.v8List('staff_tasks'), store.listAllUsers('', 10000)]);
    const visible = canAll ? tasks : tasks.filter((t) => t.assigneeId === me.id || t.assignerId === me.id || (t.memberIds || []).includes(me.id));
    res.json({
      tasks: visible.map((t) => taskView(t, users)),
      employees: users.filter((u) => isStaff(u)).map((u) => publicUser(u)),
    });
  }));
  app.post('/api/admin/tasks', auth, anyPerm('tasks.assign'), wrap(async (req, res) => {
    const title = clean(req.body?.title, 200);
    const wanted = [...new Set([req.body?.assigneeId, ...(Array.isArray(req.body?.memberIds) ? req.body.memberIds : [])].filter(Boolean))];
    const members = [];
    for (const id of wanted) { const u = await store.findUserById(id); if (u && isStaff(u)) members.push(u); }
    const assignee = members[0];
    if (!title) throw fail(400, 'Task title is required');
    if (!assignee) throw fail(400, 'Add at least one member to the task');
    const task = await store.v8Create('staff_tasks', {
      title, description: clean(req.body?.description, 2000),
      priority: ['low', 'normal', 'high', 'urgent'].includes(req.body?.priority) ? req.body.priority : 'normal',
      deadline: req.body?.deadline || null, status: 'todo',
      assigneeId: assignee.id, memberIds: members.map((u) => u.id), assignerId: req.user.id,
      linkedUserId: req.body?.linkedUserId || null,
      linkedChannelId: req.body?.linkedChannelId || null,
      comments: [], completedAt: null,
    });
    await logAdmin(req, 'task.create', 'staff_task', task.id, { title, assignee: assignee.email });
    await notifyStaff(members.map((u) => u.id), 'New task assigned', title);
    res.status(201).json({ task });
  }));
  app.patch('/api/admin/tasks/:id', auth, staffOnly, wrap(async (req, res) => {
    const me = staffUser(req);
    const task = await store.v8Get('staff_tasks', req.params.id);
    if (!task) throw fail(404, 'Task not found');
    const isAssignee = task.assigneeId === me.id || (task.memberIds || []).includes(me.id);
    const canManage = isSuperAdmin(me) || hasPermission(me, 'tasks.assign') || task.assignerId === me.id;
    if (!isAssignee && !canManage) throw fail(403, 'This task is not yours', 'permission_denied');
    const patch = {};
    if (req.body?.status !== undefined) {
      if (!['todo', 'in_progress', 'done'].includes(req.body.status)) throw fail(400, 'status must be todo, in_progress or done');
      patch.status = req.body.status;
      patch.completedAt = req.body.status === 'done' ? new Date().toISOString() : null;
    }
    if (canManage) {
      if (req.body?.title !== undefined) patch.title = clean(req.body.title, 200);
      if (req.body?.description !== undefined) patch.description = clean(req.body.description, 2000);
      if (req.body?.priority !== undefined) patch.priority = req.body.priority;
      if (req.body?.deadline !== undefined) patch.deadline = req.body.deadline || null;
      if (req.body?.assigneeId !== undefined) patch.assigneeId = req.body.assigneeId;
      if (Array.isArray(req.body?.memberIds)) {
        const ids = [...new Set(req.body.memberIds.filter(Boolean))].slice(0, 50);
        const valid = [];
        for (const id of ids) { const u = await store.findUserById(id); if (u && isStaff(u)) valid.push(id); }
        if (!valid.length) throw fail(400, 'Task needs at least one member');
        patch.memberIds = valid;
        patch.assigneeId = valid[0];
        const added = valid.filter((id) => !(task.memberIds || [task.assigneeId]).includes(id));
        if (added.length) await notifyStaff(added, 'Added to a task', task.title);
      }
    }
    if (req.body?.comment) {
      patch.comments = [...(task.comments || []), {
        id: `${Date.now()}`, userId: me.id, name: me.name || me.email,
        text: clean(req.body.comment, 1000), createdAt: new Date().toISOString(),
      }];
    }
    const updated = await store.v8Update('staff_tasks', task.id, patch);
    await logAdmin(req, 'task.update', 'staff_task', task.id, { status: patch.status || task.status });
    if (patch.status === 'done') await notifyStaff([task.assignerId], 'Task completed', task.title);
    if (patch.assigneeId && patch.assigneeId !== task.assigneeId) {
      await notifyStaff([patch.assigneeId], 'Task assigned to you', task.title);
    }
    res.json({ task: updated });
  }));
  app.delete('/api/admin/tasks/:id', auth, anyPerm('tasks.assign'), wrap(async (req, res) => {
    const task = await store.v8Get('staff_tasks', req.params.id);
    if (!task) throw fail(404, 'Task not found');
    await store.v8Delete('staff_tasks', task.id);
    await logAdmin(req, 'task.delete', 'staff_task', task.id, { title: task.title });
    res.json({ ok: true });
  }));

  /* ---------- attendance (5) + v9 stale-shift fix + face clock ---------- */
  /**
   * Auto-close any stale open shift for a user (clocked in on an earlier
   * London day and forgot to clock out). Flagged needsReview so admin
   * can correct it. Returns the closed records. This is the fix for
   * "next day they cannot clock out / clock in again".
   */
  async function autoCloseStaleFor(userId, now = new Date()) {
    const records = await store.v8List('attendance_records');
    const stale = records.filter((r) => r.userId === userId && v9.isStaleOpen(r, now));
    if (!stale.length) return [];
    const user = await store.findUserById(userId).catch(() => null);
    const closed = [];
    for (const record of stale) {
      const updated = await store.v8Update('attendance_records', record.id,
        v9.autoClosePatch(record, metaOf(user).shiftEnd, now));
      closed.push(updated);
      await notifyStaff([userId], 'Shift auto-closed',
        'Your forgotten clock-out was auto-closed and flagged for admin review. You can clock in again now.').catch(() => {});
    }
    return closed;
  }
  async function autoCloseStaleAll(now = new Date()) {
    const records = await store.v8List('attendance_records');
    const userIds = [...new Set(records.filter((r) => v9.isStaleOpen(r, now)).map((r) => r.userId))];
    let count = 0;
    for (const userId of userIds) count += (await autoCloseStaleFor(userId, now)).length;
    return count;
  }
  /** Today's open record (after auto-closing stale ones). */
  async function openRecord(userId, now = new Date()) {
    await autoCloseStaleFor(userId, now);
    const records = await store.v8List('attendance_records');
    return records.find((r) => r.userId === userId && !r.clockOutAt
      && tz.dayKey(r.clockInAt) === tz.dayKey(now)) || null;
  }
  /**
   * Face verification for clock in/out. Employees only; super admin is
   * exempt. Throws clear errors — never silently allows. A one-time
   * admin bypass is consumed through /api/admin/v9/clock/bypass-use,
   * which creates the clock-in record itself.
   */
  async function verifyFaceForClock(req, action) {
    const me = staffUser(req);
    if (!isEmployee(me)) return null;
    if (!settingsLoaded) await loadSettings();
    if (!settingsCache.staff?.faceClockRequired) return null;
    const enrolled = metaOf(me).face?.descriptor;
    if (!enrolled) {
      throw fail(403, 'Register your face first — open the clock screen and complete face registration before clocking in or out.', 'face_not_enrolled');
    }
    const live = v9.validateDescriptor(req.body?.faceDescriptor);
    if (!live) {
      throw fail(403, `Face scan required to clock ${action === 'clock-in' ? 'in' : 'out'} — allow camera access and look at the camera. If the camera or face models cannot load, ask the admin for a one-time bypass.`, 'face_required');
    }
    const result = v9.faceMatch(enrolled, live, settingsCache.staff?.faceThreshold);
    if (!result.match) {
      throw fail(403, 'Face did not match your registered face. Try again in good light, facing the camera. If it keeps failing, ask the admin to reset your face or grant a bypass.', 'face_mismatch');
    }
    return result;
  }
  app.post('/api/admin/attendance/:action', auth, staffOnly, wrap(async (req, res) => {
    const action = req.params.action;
    if (!['clock-in', 'clock-out', 'break-start', 'break-end'].includes(action)) {
      throw fail(404, 'Unknown attendance action');
    }
    // Face scan is required for clock in AND clock out (employees).
    let face = null;
    if (action === 'clock-in' || action === 'clock-out') {
      face = await verifyFaceForClock(req, action);
    }
    const staleClosed = await autoCloseStaleFor(req.user.id);
    const open = await openRecord(req.user.id);
    let record;
    if (action === 'clock-in') {
      if (open) throw fail(400, 'You are already clocked in');
      record = await store.v8Create('attendance_records', {
        userId: req.user.id, clockInAt: new Date().toISOString(), clockOutAt: null,
        breaks: [], status: 'present',
        faceVerifiedIn: !!face, faceDistanceIn: face?.distance ?? null,
      });
    } else if (!open) {
      // Manual clock-out of a stale shift lands here after auto-close:
      // explain clearly instead of the old dead-end.
      if (action === 'clock-out' && staleClosed.length) {
        record = staleClosed[0];
        await logAdmin(req, 'attendance.clock-out-stale', 'attendance', record.id, { autoClosed: true });
        return res.json({
          record: { ...record, workedSeconds: v8.workedSeconds(record), onBreak: false },
          staleClosed,
          message: 'Your previous shift was auto-closed (flagged for admin review). You can clock in fresh now.',
        });
      }
      throw fail(400, 'Clock in first');
    } else if (action === 'clock-out') {
      const breaks = (open.breaks || []).map((b) => (b.endAt ? b : { ...b, endAt: new Date().toISOString() }));
      record = await store.v8Update('attendance_records', open.id, {
        clockOutAt: new Date().toISOString(), breaks,
        faceVerifiedOut: !!face, faceDistanceOut: face?.distance ?? null,
      });
    } else if (action === 'break-start') {
      if (v8.onBreak(open)) throw fail(400, 'You are already on a break');
      record = await store.v8Update('attendance_records', open.id, {
        breaks: [...(open.breaks || []), { startAt: new Date().toISOString(), endAt: null }],
      });
    } else if (action === 'break-end') {
      if (!v8.onBreak(open)) throw fail(400, 'You are not on a break');
      record = await store.v8Update('attendance_records', open.id, {
        breaks: (open.breaks || []).map((b) => (b.endAt ? b : { ...b, endAt: new Date().toISOString() })),
      });
    }
    await logAdmin(req, `attendance.${action}`, 'attendance', record.id,
      { faceVerified: !!face, staleClosed: staleClosed.length });
    res.json({
      record: { ...record, workedSeconds: v8.workedSeconds(record), onBreak: v8.onBreak(record) },
      ...(staleClosed.length ? { staleClosed } : {}),
    });
  }));
  app.get('/api/admin/attendance', auth, staffOnly, wrap(async (req, res) => {
    const me = staffUser(req);
    await autoCloseStaleFor(me.id).catch(() => {});
    const canAll = isSuperAdmin(me) || hasPermission(me, 'attendance.view') || hasPermission(me, 'attendance.manage');
    const days = Math.max(1, Math.min(90, Number(req.query.days) || 7));
    const since = Date.now() - days * 86400000;
    const [records, users] = await Promise.all([store.v8List('attendance_records'), store.listAllUsers('', 10000)]);
    const byId = new Map(users.map((u) => [u.id, u]));
    const visible = records
      .filter((r) => new Date(r.clockInAt).getTime() >= since && (canAll || r.userId === me.id))
      .map((r) => {
        const u = byId.get(r.userId);
        return {
          ...r, userName: u?.name || u?.email || '', userEmail: u?.email || '',
          workedSeconds: v8.workedSeconds(r), onBreak: v8.onBreak(r),
          flags: [...v8.attendanceFlags(r, metaOf(u).shiftStart, v8.dayKey(r.clockInAt)), ...(r.autoClosed ? ['auto-closed'] : []), ...(r.needsReview ? ['needs-review'] : []), ...(r.status && r.status !== 'present' ? [r.status] : [])],
        };
      });
    const today = v8.dayKey(new Date());
    const absent = canAll ? users.filter((u) => isEmployee(u) && metaOf(u).shiftStart
      && !records.some((r) => r.userId === u.id && v8.dayKey(r.clockInAt) === today)
      && v8.attendanceFlags(null, metaOf(u).shiftStart, today).includes('absent'))
      .map((u) => ({ userId: u.id, userName: u.name || u.email, shiftStart: metaOf(u).shiftStart })) : [];
    res.json({
      records: visible, absent, mine: visible.filter((r) => r.userId === me.id), canAll,
      staff: canAll ? users.filter((u) => isStaff(u)).map((u) => publicUser(u)) : [],
      needsReview: visible.filter((r) => r.needsReview).length,
    });
  }));
  app.get('/api/admin/attendance/export', auth, anyPerm('attendance.manage', 'data.export'), wrap(async (req, res) => {
    const [records, users] = await Promise.all([store.v8List('attendance_records'), store.listAllUsers('', 10000)]);
    const byId = new Map(users.map((u) => [u.id, u]));
    await logAdmin(req, 'attendance.export', 'export', 'attendance', {});
    sendCsv(res, 'telnexa-attendance', [
      ['employee', 'email', 'date', 'clock_in', 'clock_out', 'worked_hours', 'flags'],
      ...records.map((r) => {
        const u = byId.get(r.userId);
        return [u?.name || '', u?.email || '', v8.dayKey(r.clockInAt), r.clockInAt, r.clockOutAt || '',
          (v8.workedSeconds(r) / 3600).toFixed(2),
          v8.attendanceFlags(r, metaOf(u).shiftStart, v8.dayKey(r.clockInAt)).join(' ')];
      }),
    ]);
  }));

  /* ---------- performance (6) ---------- */
  async function performanceRows(period) {
    const days = period === 'month' ? 30 : 7;
    const until = new Date(); const since = new Date(Date.now() - days * 86400000);
    const [staff, tasks, audit, attendance, approvals] = await Promise.all([
      staffUsers(), store.v8List('staff_tasks'), store.listAdminAudit(500),
      store.v8List('attendance_records'), store.v8List('approvals'),
    ]);
    return staff.map((u) => ({
      ...v8.performanceFor({ userId: u.id, tasks, audit, attendance, approvals, since, until }),
      name: u.name || u.email, email: u.email, role: u.role,
    })).sort((a, b) => b.tasksDone - a.tasksDone || b.actions - a.actions);
  }
  app.get('/api/admin/performance', auth, anyPerm('performance.view'), wrap(async (req, res) => {
    const period = req.query.period === 'month' ? 'month' : 'week';
    res.json({ period, rows: await performanceRows(period) });
  }));
  app.get('/api/admin/performance/export', auth, anyPerm('performance.view', 'data.export'), wrap(async (req, res) => {
    const period = req.query.period === 'month' ? 'month' : 'week';
    const rows = await performanceRows(period);
    await logAdmin(req, 'performance.export', 'export', period, {});
    sendCsv(res, `telnexa-performance-${period}`, [
      ['employee', 'email', 'tasks_assigned', 'tasks_done', 'on_time_rate', 'overdue', 'actions', 'attendance_hours', 'approvals_handled'],
      ...rows.map((r) => [r.name, r.email, r.tasksAssigned, r.tasksDone, r.onTimeRate ?? '', r.tasksOverdue, r.actions, r.attendanceHours, r.approvalsHandled]),
    ]);
  }));

  /* ---------- internal chat (7) ---------- */
  async function ensureGeneralChannel() {
    const channels = await store.v8List('staff_chat_channels');
    let general = channels.find((c) => c.slug === 'general');
    if (!general) {
      general = await store.v8Create('staff_chat_channels', {
        slug: 'general', name: 'general', description: 'All staff', createdBy: null,
      });
    }
    return general;
  }
  app.get('/api/admin/chat/channels', auth, anyPerm('chat.use'), wrap(async (req, res) => {
    await ensureGeneralChannel();
    const [channels, messages, staff] = await Promise.all([
      store.v8List('staff_chat_channels'), store.v8List('staff_messages'), staffUsers(),
    ]);
    const me = staffUser(req);
    const readAt = metaOf(me).chatReadAt || {};
    const unreadFor = (pred, key) => messages.filter((m) => pred(m)
      && m.senderId !== me.id
      && new Date(m.createdAt).getTime() > new Date(readAt[key] || 0).getTime()).length;
    res.json({
      channels: channels.map((c) => ({ ...c, unread: unreadFor((m) => m.channelId === c.id, `ch:${c.id}`) })),
      staff: staff.filter((u) => u.id !== me.id).map((u) => ({
        ...publicUser(u), online: onlineIds().includes(u.id),
        unread: unreadFor((m) => m.dmUserId === me.id && m.senderId === u.id, `dm:${u.id}`),
      })),
    });
  }));
  app.post('/api/admin/chat/channels', auth, anyPerm('chat.use'), wrap(async (req, res) => {
    const name = clean(req.body?.name, 60).replace(/^#/, '');
    if (!name) throw fail(400, 'Channel name is required');
    const channel = await store.v8Create('staff_chat_channels', {
      slug: name.toLowerCase().replace(/[^a-z0-9-]+/g, '-'), name,
      description: clean(req.body?.description, 200), createdBy: req.user.id,
    });
    await logAdmin(req, 'chat.channel.create', 'staff_chat_channel', channel.id, { name });
    res.status(201).json({ channel });
  }));
  app.get('/api/admin/chat/messages', auth, anyPerm('chat.use'), wrap(async (req, res) => {
    const me = staffUser(req);
    const messages = (await store.v8List('staff_messages')).slice().reverse();
    const q = String(req.query.q || '').toLowerCase();
    const visible = messages.filter((m) => !m.deleted).filter((m) => {
      if (req.query.channelId) return m.channelId === req.query.channelId;
      if (req.query.dmUserId) {
        return (m.senderId === me.id && m.dmUserId === req.query.dmUserId)
          || (m.senderId === req.query.dmUserId && m.dmUserId === me.id);
      }
      return false;
    }).filter((m) => !q || String(m.text || '').toLowerCase().includes(q)).slice(-200);
    res.json({ messages: visible.map((m) => mediaRefs.stripRow('staff_messages', m)) });
  }));
  app.post('/api/admin/chat/messages', auth, anyPerm('chat.use'), wrap(async (req, res) => {
    const me = staffUser(req);
    const text = clean(req.body?.text, 2000);
    let attachments = [];
    try { attachments = v9.validateAttachments(req.body?.attachments, { label: 'Chat attachment' }); }
    catch (e) { throw fail(e.status || 400, e.message); }
    if (!text && !attachments.length) throw fail(400, 'Message text or an image/video attachment is required');
    if (!req.body?.channelId && !req.body?.dmUserId) throw fail(400, 'channelId or dmUserId is required');
    let replyTo = null;
    if (req.body?.replyToId) {
      const orig = await store.v8Get('staff_messages', req.body.replyToId);
      if (orig) replyTo = { id: orig.id, senderName: orig.senderName, text: String(orig.text || '').slice(0, 200) };
    }
    const staff = await staffUsers();
    const mentions = staff.filter((u) => u.id !== me.id && text
      && new RegExp(`@${(u.name || '').split(' ')[0]}`, 'i').test(text)).map((u) => u.id);
    const message = await store.v8Create('staff_messages', {
      channelId: req.body.channelId || null, dmUserId: req.body.dmUserId || null,
      senderId: me.id, senderName: me.name || me.email, text, attachments, pinned: false,
      replyTo, reactions: {}, mentions, editedAt: null,
      voiceNote: !!req.body?.voiceNote,
    });
    if (mentions.length) await notifyStaff(mentions, 'You were mentioned in staff chat', text.slice(0, 120));
    const publicMessage = mediaRefs.stripRow('staff_messages', message);
    if (message.channelId) io.to(`staffchat:${message.channelId}`).emit('staff:message', { message: publicMessage });
    else {
      io.to(`user:${message.dmUserId}`).emit('staff:message', { message: publicMessage });
      io.to(`user:${me.id}`).emit('staff:message', { message: publicMessage });
    }
    res.status(201).json({ message: publicMessage });
  }));
  app.post('/api/admin/chat/messages/:id/pin', auth, anyPerm('chat.use'), wrap(async (req, res) => {
    const message = await store.v8Get('staff_messages', req.params.id);
    if (!message) throw fail(404, 'Message not found');
    const updated = await store.v8Update('staff_messages', message.id, { pinned: !message.pinned });
    res.json({ message: updated });
  }));
  app.post('/api/admin/chat/messages/:id/react', auth, anyPerm('chat.use'), wrap(async (req, res) => {
    const me = staffUser(req);
    const message = await store.v8Get('staff_messages', req.params.id);
    if (!message) throw fail(404, 'Message not found');
    const emoji = String(req.body?.emoji || '❤️').slice(0, 8);
    const reactions = { ...(message.reactions || {}) };
    const list = new Set(reactions[emoji] || []);
    if (list.has(me.id)) list.delete(me.id); else list.add(me.id);
    reactions[emoji] = [...list];
    const updated = await store.v8Update('staff_messages', message.id, { reactions });
    io.emit('staff:message', { message: mediaRefs.stripRow('staff_messages', updated) });
    res.json({ message: updated });
  }));
  app.patch('/api/admin/chat/messages/:id', auth, anyPerm('chat.use'), wrap(async (req, res) => {
    const me = staffUser(req);
    const message = await store.v8Get('staff_messages', req.params.id);
    if (!message) throw fail(404, 'Message not found');
    if (message.senderId !== me.id && !isSuperAdmin(me)) throw fail(403, 'Only your own messages can be edited', 'permission_denied');
    const updated = await store.v8Update('staff_messages', message.id,
      { text: clean(req.body?.text, 2000), editedAt: new Date().toISOString() });
    io.emit('staff:message', { message: mediaRefs.stripRow('staff_messages', updated) });
    res.json({ message: updated });
  }));
  app.delete('/api/admin/chat/messages/:id', auth, anyPerm('chat.use'), wrap(async (req, res) => {
    const me = staffUser(req);
    const message = await store.v8Get('staff_messages', req.params.id);
    if (!message) throw fail(404, 'Message not found');
    if (message.senderId !== me.id && !isSuperAdmin(me)) throw fail(403, 'Only your own messages can be deleted', 'permission_denied');
    await store.v8Update('staff_messages', message.id, { deleted: true, text: '', attachments: [] });
    io.emit('staff:message', { message: { id: message.id, deleted: true, channelId: message.channelId, dmUserId: message.dmUserId } });
    res.json({ ok: true });
  }));
  app.post('/api/admin/chat/read', auth, anyPerm('chat.use'), wrap(async (req, res) => {
    const me = staffUser(req);
    const key = req.body?.channelId ? `ch:${req.body.channelId}` : `dm:${req.body?.dmUserId}`;
    const meta = { ...metaOf(me), chatReadAt: { ...(metaOf(me).chatReadAt || {}), [key]: new Date().toISOString() } };
    await store.updateUser(me.id, { staffMeta: meta });
    res.json({ ok: true });
  }));
  app.post('/api/admin/chat/join', auth, anyPerm('chat.use'), wrap(async (req, res) => {
    // Socket room join is done client-side via staffchat:join below; this
    // endpoint exists so the UI can validate access before joining.
    res.json({ ok: true, channelId: req.body?.channelId || null });
  }));

  /* ---------- security devices (10) ---------- */
  app.get('/api/admin/security/devices', auth, anyPerm('security.manage'), wrap(async (_req, res) => {
    const [devices, users] = await Promise.all([store.v8List('trusted_devices'), store.listAllUsers('', 10000)]);
    const byId = new Map(users.map((u) => [u.id, u]));
    res.json({
      devices: devices.map((d) => ({
        ...d, userName: byId.get(d.userId)?.name || '', userEmail: byId.get(d.userId)?.email || '',
      })),
      employees: users.filter((u) => isEmployee(u)).map((u) => publicUser(u)),
    });
  }));
  app.patch('/api/admin/security/devices/:id', auth, anyPerm('security.manage'), wrap(async (req, res) => {
    const device = await store.v8Get('trusted_devices', req.params.id);
    if (!device) throw fail(404, 'Device not found');
    const status = req.body?.status;
    if (!['approved', 'rejected', 'pending'].includes(status)) throw fail(400, 'status must be approved, rejected or pending');
    const updated = await store.v8Update('trusted_devices', device.id, { status, decidedBy: req.user.id });
    await logAdmin(req, `device.${status}`, 'trusted_device', device.id, { userId: device.userId });
    await notifyStaff([device.userId], 'Device access updated', `Your admin device was ${status}.`);
    res.json({ device: updated });
  }));

  /* ---------- bulk actions (16) ---------- */
  async function runBulk(kind, action, ids, actor) {
    let done = 0; let failed = 0; const results = [];
    for (const id of [...new Set(ids)].slice(0, 200)) {
      try {
        if (kind === 'users') {
          const target = await store.findUserById(id);
          if (!target || isSuperAdmin(target) || target.id === actor.id) throw new Error('skipped');
          if (action === 'ban') await store.updateUser(id, { banned: true, tokenVersion: (Number(target.tokenVersion) || 0) + 1 });
          else if (action === 'unban') await store.updateUser(id, { banned: false });
          else if (action === 'verify') await store.updateUser(id, { emailVerified: true });
          else if (action === 'delete') await store.deleteUser(id);
          else throw new Error('unknown action');
        } else if (kind === 'channels') {
          const target = await store.getChannel(id);
          if (!target) throw new Error('not found');
          if (action === 'feature') await store.updateChannel(id, { featured: true });
          else if (action === 'unfeature') await store.updateChannel(id, { featured: false });
          else if (action === 'hide') await store.updateChannel(id, { hiddenFromStore: true });
          else if (action === 'unhide') await store.updateChannel(id, { hiddenFromStore: false });
          else if (action === 'delete') await store.deleteChannel(id);
          else throw new Error('unknown action');
        } else throw new Error('kind must be users or channels');
        done += 1; results.push({ id, ok: true });
      } catch (e) { failed += 1; results.push({ id, ok: false, error: e.message }); }
    }
    return { done, failed, results };
  }
  const BULK_PERM = {
    users: { ban: 'users.ban', unban: 'users.ban', verify: 'users.verify', delete: 'users.delete' },
    channels: { feature: 'channels.feature', unfeature: 'channels.feature', hide: 'channels.feature', unhide: 'channels.feature', delete: 'channels.delete' },
  };
  app.post('/api/admin/bulk', auth, anyPerm('bulk.actions'), wrap(async (req, res) => {
    const me = staffUser(req);
    const kind = req.body?.kind; const action = req.body?.action;
    const ids = Array.isArray(req.body?.ids) ? req.body.ids : [];
    const needed = BULK_PERM[kind]?.[action];
    if (!needed) throw fail(400, 'Unknown bulk kind/action');
    if (!hasPermission(me, needed)) throw fail(403, `You do not have permission: ${needed}`, 'permission_denied');
    if (!ids.length) throw fail(400, 'Select at least one item');
    if (action === 'delete') {
      const approval = await maybeApproval(req, 'bulk.delete',
        { kind, action, ids }, `Bulk delete ${ids.length} ${kind}`);
      if (approval) return approvalResponse(res, approval);
    }
    if (kind === 'users' && action === 'ban') {
      const approval = await maybeApproval(req, 'user.ban',
        { kind, action, ids }, `Bulk ban ${ids.length} users`);
      if (approval) {
        // bulk ban approval executes through bulk path
        await store.v8Update('approvals', approval.id, { action: 'bulk.action' });
        return approvalResponse(res, approval);
      }
    }
    const result = await runBulk(kind, action, ids, me);
    await logAdmin(req, `bulk.${kind}.${action}`, kind, null, { count: ids.length, ...result, results: undefined });
    res.json({ ok: true, ...result });
  }));

  /* ---------- scheduled announcements (17) ---------- */
  app.get('/api/admin/scheduled-announcements', auth, anyPerm('announcements.schedule', 'announcements.send'), wrap(async (_req, res) => {
    res.json({ scheduled: await store.v8List('scheduled_announcements') });
  }));
  app.post('/api/admin/scheduled-announcements', auth, anyPerm('announcements.schedule', 'announcements.send'), wrap(async (req, res) => {
    const title = clean(req.body?.title, 200);
    if (!title) throw fail(400, 'title is required');
    const scheduledAt = req.body?.scheduledAt ? new Date(req.body.scheduledAt) : null;
    if (!scheduledAt || Number.isNaN(scheduledAt.getTime())) throw fail(400, 'A valid scheduledAt time is required');
    const row = await store.v8Create('scheduled_announcements', {
      title, body: clean(req.body?.body, 1000), url: clean(req.body?.url, 500) || '/',
      target: ['all', 'new', 'verified', 'premium'].includes(req.body?.target) ? req.body.target : 'all',
      scheduledAt: scheduledAt.toISOString(),
      recurrence: ['none', 'daily', 'weekly'].includes(req.body?.recurrence) ? req.body.recurrence : 'none',
      status: 'scheduled', createdBy: req.user.id, sentAt: null, recipients: null,
    });
    await logAdmin(req, 'announcement.schedule', 'scheduled_announcement', row.id, { title, scheduledAt: row.scheduledAt });
    res.status(201).json({ scheduled: row });
  }));
  app.delete('/api/admin/scheduled-announcements/:id', auth, anyPerm('announcements.schedule', 'announcements.send'), wrap(async (req, res) => {
    const row = await store.v8Get('scheduled_announcements', req.params.id);
    if (!row) throw fail(404, 'Scheduled announcement not found');
    const updated = await store.v8Update('scheduled_announcements', row.id, { status: 'cancelled' });
    await logAdmin(req, 'announcement.schedule.cancel', 'scheduled_announcement', row.id, {});
    res.json({ scheduled: updated });
  }));
  app.post('/api/admin/scheduled-announcements/:id/send-now', auth, anyPerm('announcements.schedule', 'announcements.send'), wrap(async (req, res) => {
    const row = await store.v8Get('scheduled_announcements', req.params.id);
    if (!row || row.status === 'cancelled') throw fail(404, 'Scheduled announcement not found');
    if (row.target === 'all') {
      const approval = await maybeApproval(req, 'announcement.all',
        { title: row.title, body: row.body, url: row.url, target: row.target },
        `Announcement to everyone: ${row.title}`);
      if (approval) return approvalResponse(res, approval);
    }
    const sent = await sendAnnouncement({ ...row, createdBy: req.user.id });
    const updated = await store.v8Update('scheduled_announcements', row.id, {
      status: 'sent', sentAt: new Date().toISOString(), recipients: sent.recipients,
    });
    await logAdmin(req, 'announcement.send-now', 'scheduled_announcement', row.id, { recipients: sent.recipients });
    res.json({ scheduled: updated, recipients: sent.recipients });
  }));

  /* ---------- banners (18) ---------- */
  app.get('/api/admin/banners', auth, anyPerm('banners.manage', 'offers.manage'), wrap(async (_req, res) => {
    res.json({ banners: (await store.v8List('banners')).map((b) => mediaRefs.stripRow('banners', b)) });
  }));
  const bannerBody = (req, existing = null) => {
    // Media by LINK or UPLOAD FROM DEVICE (image/GIF/short video).
    let rawMedia = String(req.body?.mediaUrl ?? req.body?.imageUrl ?? '').trim();
    // v10.2: client may send back our /api/media/... reference — keep the
    // stored original instead of saving the reference as the media.
    if (existing && rawMedia.includes('/api/media/generic/banners/')) {
      rawMedia = existing.mediaUrl || existing.imageUrl || '';
    }
    let mediaUrl = ''; let mediaType = 'image';
    if (rawMedia) {
      try {
        const att = v9.validateAttachment({ url: rawMedia }, { label: 'Banner media' });
        mediaUrl = att.url; mediaType = att.kind;
      } catch (e) { throw fail(e.status || 400, e.message); }
    }
    return {
      title: clean(req.body?.title, 120), text: clean(req.body?.text, 500),
      imageUrl: mediaType === 'video' ? '' : mediaUrl,
      mediaUrl, mediaType,
      linkUrl: clean(req.body?.linkUrl, 500), ctaLabel: clean(req.body?.ctaLabel, 60),
      bg: /^#[0-9a-f]{6}$/i.test(req.body?.bg || '') ? req.body.bg : '#0e7490',
      fg: /^#[0-9a-f]{6}$/i.test(req.body?.fg || '') ? req.body.fg : '#ffffff',
      kind: ['notice', 'offer', 'ad', 'announcement'].includes(req.body?.kind) ? req.body.kind : 'banner',
      audience: ['all', 'new', 'verified', 'premium', 'free'].includes(req.body?.audience) ? req.body.audience : 'all',
      startsAt: req.body?.startsAt || null, endsAt: req.body?.endsAt || null,
      enabled: req.body?.enabled !== false,
    };
  };
  app.post('/api/admin/banners', auth, anyPerm('banners.manage', 'offers.manage'), wrap(async (req, res) => {
    const data = bannerBody(req);
    if (!data.title && !data.text) throw fail(400, 'Banner title or text is required');
    const banner = await store.v8Create('banners', { ...data, createdBy: req.user.id });
    await logAdmin(req, 'banner.create', 'banner', banner.id, { title: banner.title });
    io.emit('config:banners', {});
    res.status(201).json({ banner: mediaRefs.stripRow('banners', banner) });
  }));
  app.patch('/api/admin/banners/:id', auth, anyPerm('banners.manage', 'offers.manage'), wrap(async (req, res) => {
    const existing = await store.v8Get('banners', req.params.id);
    if (!existing) throw fail(404, 'Banner not found');
    const banner = await store.v8Update('banners', existing.id,
      req.body?.enabled !== undefined && Object.keys(req.body).length === 1
        ? { enabled: !!req.body.enabled } : bannerBody(req, existing));
    await logAdmin(req, 'banner.update', 'banner', banner.id, { enabled: banner.enabled });
    io.emit('config:banners', {});
    res.json({ banner: mediaRefs.stripRow('banners', banner) });
  }));
  app.delete('/api/admin/banners/:id', auth, anyPerm('banners.manage', 'offers.manage'), wrap(async (req, res) => {
    if (!(await store.v8Delete('banners', req.params.id))) throw fail(404, 'Banner not found');
    await logAdmin(req, 'banner.delete', 'banner', req.params.id, {});
    io.emit('config:banners', {});
    res.json({ ok: true });
  }));

  /* ---------- advanced analytics (20) + search logs ---------- */
  async function recordSearch(userId, query, source) {
    const q = clean(query, 120);
    if (!q) return;
    await store.v8Create('search_logs', { userId: userId || null, query: q, source: source || 'app' })
      .catch(() => {});
  }
  app.get('/api/admin/analytics/advanced', auth, anyPerm('analytics.advanced', 'analytics.view'), wrap(async (req, res) => {
    const days = Math.max(1, Math.min(90, Number(req.query.days) || 30));
    const [users, events, searches, channels] = await Promise.all([
      store.listAllUsers('', 10000),
      store.listAnalyticsEvents({ since: new Date(Date.now() - 90 * 86400000) }),
      store.v8List('search_logs'), store.listAllChannels(),
    ]);
    res.json(v8.advancedAnalytics({ users, events, searches, channels, days }));
  }));
  app.get('/api/admin/analytics/advanced/export', auth, anyPerm('analytics.advanced', 'data.export'), wrap(async (req, res) => {
    const days = Math.max(1, Math.min(90, Number(req.query.days) || 30));
    const [users, events, searches, channels] = await Promise.all([
      store.listAllUsers('', 10000),
      store.listAnalyticsEvents({ since: new Date(Date.now() - 90 * 86400000) }),
      store.v8List('search_logs'), store.listAllChannels(),
    ]);
    const data = v8.advancedAnalytics({ users, events, searches, channels, days });
    await logAdmin(req, 'analytics.advanced.export', 'export', 'advanced', { days });
    sendCsv(res, 'telnexa-advanced-analytics', [
      ['day', 'signups', 'plays'],
      ...data.growth.map((g) => [g.day, g.signups, g.plays]),
      [], ['funnel_step', 'count', 'conversion_pct'],
      ...data.funnel.map((f) => [f.step, f.count, f.conversion]),
      [], ['top_search', 'count'],
      ...data.topSearches.map((s) => [s.query, s.count]),
    ]);
  }));

  /* ---------- dashboard widgets (21) ---------- */
  app.get('/api/admin/dashboard-layout', auth, staffOnly, wrap(async (req, res) => {
    res.json({
      layout: v8.normalizeLayout(metaOf(staffUser(req)).dashboardLayout),
      widgets: v8.WIDGETS,
    });
  }));
  app.put('/api/admin/dashboard-layout', auth, staffOnly, wrap(async (req, res) => {
    const me = staffUser(req);
    const layout = v8.normalizeLayout(req.body?.layout);
    await store.updateUser(me.id, { staffMeta: { ...metaOf(me), dashboardLayout: layout } });
    res.json({ layout, widgets: v8.WIDGETS });
  }));

  /* ---------- alerts (23) ---------- */
  async function evaluateAndStoreAlerts() {
    const [users, approvals, tasks] = await Promise.all([
      store.listAllUsers('', 10000), store.v8List('approvals'), store.v8List('staff_tasks'),
    ]);
    const hourAgo = Date.now() - 3600000;
    const dayAgo = Date.now() - 86400000;
    const signupsLastHour = users.filter((u) => new Date(u.createdAt).getTime() >= hourAgo).length;
    const signupsDay = users.filter((u) => new Date(u.createdAt).getTime() >= dayAgo).length;
    const found = v8.evaluateAlerts({
      signupsLastHour, signupsBaselineHourly: signupsDay / 24,
      pendingApprovals: approvals, overdueTasks: tasks,
      emailOk: emailConfigured(), pushOk: pushConfigured(),
    });
    const existing = await store.v8List('alerts');
    const created = [];
    for (const alert of found) {
      const dupe = existing.some((a) => a.type === alert.type && !a.acknowledgedAt
        && v8.dayKey(a.createdAt) === v8.dayKey(new Date()));
      if (dupe) continue;
      const row = await store.v8Create('alerts', { ...alert, acknowledgedAt: null, acknowledgedBy: null });
      created.push(row);
      await notifySupers(`Alert: ${alert.title}`, alert.body);
      if (emailConfigured()) {
        for (const email of adminEmails()) {
          sendLinkEmail(email, `Telnexa alert: ${alert.title}`, `${appUrl()}/admin`, alert.body).catch(() => false);
        }
      }
    }
    return created;
  }
  app.get('/api/admin/alerts', auth, anyPerm('alerts.view'), wrap(async (_req, res) => {
    res.json({ alerts: await store.v8List('alerts') });
  }));
  app.post('/api/admin/alerts/:id/ack', auth, anyPerm('alerts.view'), wrap(async (req, res) => {
    const alert = await store.v8Get('alerts', req.params.id);
    if (!alert) throw fail(404, 'Alert not found');
    const updated = await store.v8Update('alerts', alert.id, {
      acknowledgedAt: new Date().toISOString(), acknowledgedBy: req.user.id,
    });
    await logAdmin(req, 'alert.ack', 'alert', alert.id, { type: alert.type });
    res.json({ alert: updated });
  }));
  app.post('/api/admin/alerts/evaluate', auth, superOnly, wrap(async (_req, res) => {
    res.json({ created: await evaluateAndStoreAlerts() });
  }));

  /* ---------- feature flags (24) ---------- */
  app.get('/api/admin/flags', auth, staffOnly, wrap(async (_req, res) => {
    if (!flagsLoaded) await loadFlags();
    res.json({ flags: flagsCache, defs: v8.FEATURE_FLAGS });
  }));
  app.patch('/api/admin/flags', auth, anyPerm('flags.manage'), wrap(async (req, res) => {
    const next = v8.normalizeFlags(req.body?.flags || req.body, flagsCache);
    const approval = await maybeApproval(req, 'flags.change', { flags: next },
      `Feature flags change${next.maintenance !== flagsCache.maintenance
        ? ` (maintenance ${next.maintenance ? 'ON' : 'OFF'})` : ''}`);
    if (approval) return approvalResponse(res, approval);
    await saveFlags(next, req.user.id);
    await logAdmin(req, 'flags.change', 'feature_flags', 'main', { flags: flagsCache });
    res.json({ flags: flagsCache, defs: v8.FEATURE_FLAGS });
  }));

  /* ---------- v8.1 global user-side settings ---------- */
  app.get('/api/admin/settings', auth, staffOnly, wrap(async (req, res) => {
    if (!settingsLoaded) await loadSettings();
    const me = staffUser(req);
    if (!isSuperAdmin(me) && !hasPermission(me, 'settings.manage') && !hasPermission(me, 'flags.manage')) {
      throw fail(403, 'You do not have permission: settings.manage', 'permission_denied');
    }
    res.json({ settings: settingsCache, flagDefs: v8.FEATURE_FLAGS });
  }));
  app.patch('/api/admin/settings', auth, anyPerm('settings.manage'), wrap(async (req, res) => {
    if (!settingsLoaded) await loadSettings();
    const next = v81.normalizeGlobalSettings(req.body?.settings || req.body, settingsCache);
    // Site logo must be a sane image URL / small upload.
    if (next.site.logoUrl && !/^(https?:\/\/|data:image\/[\w.+-]+;base64,)/i.test(next.site.logoUrl)) {
      throw fail(400, 'Site logo must be an http(s) image URL or an uploaded image');
    }
    if (next.site.supportEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(next.site.supportEmail)) {
      throw fail(400, 'Support email does not look like an email address');
    }
    const approval = await maybeApproval(req, 'settings.change', { settings: next },
      'Global user-side settings change (applies to all users)');
    if (approval) return approvalResponse(res, approval);
    await saveSettings(next, req.user.id);
    await logAdmin(req, 'settings.change', 'global_settings', 'main', { settings: settingsCache });
    res.json({ settings: settingsCache, flags: flagsCache });
  }));

  /* ---------- system health (26) ---------- */
  app.get('/api/admin/health', auth, anyPerm('health.view'), wrap(async (_req, res) => {
    const db = await store.dbStats().catch((e) => ({ mode: store.mode, error: e.message, tables: {} }));
    const mem = process.memoryUsage();
    res.json({
      status: db.error ? 'degraded' : 'ok',
      version: version || 'unknown', uptimeSeconds: Math.round(process.uptime()),
      startedAt: startedAt.toISOString(), serverTime: new Date().toISOString(),
      mode: store.mode, database: db,
      youtube: {
        configured: !!process.env.YOUTUBE_API_KEY,
        apiCallsThisRun: ytCalls, quotaUnitsEstimateThisRun: ytUnitsEstimate,
        note: 'Estimate since server start (search ≈100 units, other calls ≈1). Daily quota resets midnight Pacific.',
      },
      email: { configured: emailConfigured(), provider: emailProvider() },
      push: { configured: pushConfigured() },
      billing: { stripeConfigured: !!(process.env.STRIPE_SECRET_KEY && process.env.STRIPE_PRICE_ID), stripe: require('./v109').stripeStatus(process.env, process.env.PUBLIC_API_URL || '') },
      staffClock: {
        clockInRequired: settingsCache.staff?.clockInRequired !== false,
        faceClockRequired: settingsCache.staff?.faceClockRequired !== false,
      },
      keepAlive: { lastPingAt, pingCount, startedAt: startedAt.toISOString(), uptimeSeconds: Math.round(process.uptime()), note: 'Render free tier sleeps after ~15 idle minutes; keep-alive pings every 5 min minimise wake-ups. First load after long idle can take up to a minute.' },
      memory: { rssMb: Math.round(mem.rss / 1048576), heapUsedMb: Math.round(mem.heapUsed / 1048576) },
      onlineNow: onlineIds().length,
      dbSaver: {
        enabled: dbSaver.saverEnabled(),
        db: (() => { try { return store.dbState(); } catch { return null; } })(),
        neonFree: dbSaver.NEON_FREE,
        note: 'Full job schedule + storage report: GET /api/admin/db-saver',
      },
      flags: flagsCache,
      recentErrors: errorLog.slice(-20).reverse(),
    });
  }));

  /* ---------- background jobs: scheduled + alerts ---------- */
  let lastAlertCheck = 0;
  async function jobs() {
    try { await autoCloseStaleAll(); } catch (e) { noteError(e); }
    try {
      const scheduled = await store.v8List('scheduled_announcements');
      for (const row of scheduled) {
        if (!v8.announcementDue(row)) continue;
        const sent = await sendAnnouncement({ ...row, createdBy: row.createdBy });
        const next = v8.nextRecurrence(row);
        await store.v8Update('scheduled_announcements', row.id, next ? {
          scheduledAt: next, sentAt: new Date().toISOString(), recipients: sent.recipients, status: 'scheduled',
        } : {
          status: 'sent', sentAt: new Date().toISOString(), recipients: sent.recipients,
        });
      }
    } catch (e) { noteError(e); }
    if (Date.now() - lastAlertCheck > 10 * 60000) {
      lastAlertCheck = Date.now();
      evaluateAndStoreAlerts().catch(noteError);
    }
  }
  function noteError(e) {
    errorLog.push({ at: new Date().toISOString(), message: String(e?.message || e).slice(0, 300) });
    if (errorLog.length > 50) errorLog.shift();
  }

  // Staff chat socket rooms.
  io.on('connection', (socket) => {
    socket.on('staffchat:join', async (channelId) => {
      if (!socket.userId || !channelId) return;
      const user = await store.findUserById(socket.userId).catch(() => null);
      if (user && isStaff(user) && hasPermission(user, 'chat.use')) {
        socket.join(`staffchat:${channelId}`);
      }
    });
  });

  return {
    loadFlags, flags, flagOn, guardFlag, maybeApproval, approvalResponse,
    loadSettings, settings, saveSettings,
    sendAnnouncement, recordSearch, presenceSocket, onlineIds, jobs,
    noteError, recomputeEmployee, metaOf, notifyStaff, notifySupers, staffUsers,
    openRecord, autoCloseStaleFor, autoCloseStaleAll, publicBanner,
    setApprovalExecutor: (fn) => { extraApprovalExecutors.push(fn); },
    notePing: () => { lastPingAt = new Date().toISOString(); pingCount += 1; },
    noteYtCall: (units = 1) => { ytCalls += 1; ytUnitsEstimate += units; },
    healthExtra: () => ({ adminV8: true, adminV9: true, lastPingAt }),
  };
}

module.exports = { createAdminV8 };
