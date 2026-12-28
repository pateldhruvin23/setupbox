'use strict';
/**
 * v10.10 advanced remote access service + routes.
 * Data lives in generic JSON collections (auto-migrated in memory + PG):
 * remote_devices, remote_grants, remote_scenes, remote_audit,
 * remote_requests, tv_remote_settings.
 */
const crypto = require('crypto');
const v = require('./v1010');

function createRemoteAccess(ctx) {
  const { store, io, fail, adminV8, sendPushToUsers, bcrypt, code } = ctx;
  const S = () => (adminV8.settings().v1010 || {});
  const on = (k) => S()[k] !== false;
  const guard = (k, label) => {
    if (!on(k)) throw fail(503, `${label} is turned off by the admin`, 'feature_disabled');
  };
  const limiter = v.createAttemptLimiter({ max: 5, windowMs: 10 * 60000 });
  const presence = new Map(); // socketId -> {tvId, role, deviceId, userId, guestId, at}
  let runner = null; // applyRemoteCommand, injected by index.js
  let emitPlaybackFn = null;

  const list = (c) => store.v8List(c).catch(() => []);
  async function settingsFor(tvId) {
    const all = await list('tv_remote_settings');
    const row = all.find((r) => r.tvId === tvId);
    return row || { tvId, lockMode: 'off', kidsPinHash: null, approveMode: false };
  }
  async function saveSettings(tvId, patch) {
    const cur = await settingsFor(tvId);
    const data = { ...cur, ...patch, tvId };
    delete data.id; delete data.createdAt; delete data.updatedAt;
    const saved = cur.id
      ? await store.v8Update('tv_remote_settings', cur.id, data)
      : await store.v8Create('tv_remote_settings', data);
    return saved;
  }
  async function grantFor({ guestId, tvId, userId }) {
    const all = await list('remote_grants');
    return all.find((g) => (guestId && g.guestId === guestId)
      || (userId && g.tvId === tvId && g.userId === userId)) || null;
  }
  async function audit(entry) {
    try {
      await store.v8Create('remote_audit', {
        at: new Date().toISOString(), ...entry,
      });
    } catch { /* audit never breaks control */ }
  }
  async function alertOwner(tv, title, body) {
    if (!tv?.ownerId) return;
    io.to(`user:${tv.ownerId}`).emit('notification', { title, body, url: '/remote' });
    io.to(`user:${tv.ownerId}`).emit('remote:alert', { tvId: tv.id, title, body });
    try { sendPushToUsers([tv.ownerId], { title, body, url: '/remote' }, 'announcements'); } catch { /* push optional */ }
  }

  function onlineFor(tvId) {
    const now = Date.now();
    return [...presence.values()].filter((p) => p.tvId === tvId && now - p.at < 90000);
  }

  /**
   * Gate every remote command: lock mode + per-person permissions +
   * premium/kids channel rules. Owner + TV-local always pass.
   * Returns {perms, mode} or throws 403 with a plain reason.
   */
  async function authorizeCommand({ tv, userId, guest, tvLocal, cmd }) {
    if (!on('advancedRemote') || tvLocal || (userId && userId === tv.ownerId)) {
      return { perms: v.FULL_PERMS, mode: 'off' };
    }
    const settings = await settingsFor(tv.id);
    const mode = tv.remoteLocked && settings.lockMode === 'off' ? 'owner' : (settings.lockMode || 'off');
    let grant = null;
    if (guest) grant = await grantFor({ guestId: guest.guestId || guest.id });
    else if (userId) grant = await grantFor({ tvId: tv.id, userId });
    if (grant?.revoked) throw fail(403, 'Your remote access was revoked by the owner');
    if (grant?.expiresAt && new Date(grant.expiresAt) <= new Date()) {
      throw fail(403, 'Your remote access has expired — ask the owner for a new link');
    }
    // Approve mode: an approved, unexpired request lets a guest through.
    let approved = false;
    if (mode === 'approve' && guest) {
      const reqs = await list('remote_requests');
      approved = reqs.some((r) => r.tvId === tv.id && r.guestId === (guest.guestId || guest.id)
        && r.status === 'approved' && new Date(r.expiresAt) > new Date());
    }
    const lockReason = approved ? null
      : v.lockDenial(mode, { isOwner: false, tvLocal: false, isGuest: !!guest, cmd });
    if (lockReason) throw fail(403, lockReason, 'remote_locked');
    let perms = grant ? v.normalizePerms(grant.permissions) : v.FULL_PERMS;
    if (mode === 'party') perms = v.PARTY_PERMS;
    // Resolve target channel for premium/kids checks.
    let channel = null;
    if (cmd?.type === 'selectChannel' && cmd.channelId) channel = await store.getChannel(cmd.channelId).catch(() => null);
    else if (cmd?.type === 'selectShow' && cmd.showId) {
      const show = await store.getShow(cmd.showId).catch(() => null);
      if (show) channel = await store.getChannel(show.channelId).catch(() => null);
    } else if (cmd?.type === 'selectChannelNumber' && tv.ownerId) {
      const channels = await store.listChannelsForUser(tv.ownerId).catch(() => []);
      channel = channels.find((c) => c.channelNumber === Number(cmd.channelNumber)) || null;
    }
    const denial = v.commandDenial(perms, cmd, channel);
    if (denial) throw fail(403, denial, 'remote_permission');
    return { perms, mode, grant };
  }

  async function registerDevice({ tvId, userId, guestId, name, kind, userAgent, sessionExpiresAt }) {
    if (!on('deviceManager')) return null;
    const all = await list('remote_devices');
    const existing = all.find((d) => d.tvId === tvId && !d.revoked
      && ((guestId && d.guestId === guestId) || (userId && d.userId === userId && d.kind === (kind || 'remote'))));
    const patch = {
      tvId, userId: userId || null, guestId: guestId || null,
      kind: kind || 'remote',
      name: String(name || '').trim().slice(0, 60) || v.deviceNameGuess(userAgent),
      lastSeenAt: new Date().toISOString(),
      sessionExpiresAt: sessionExpiresAt || null,
    };
    if (existing) return store.v8Update('remote_devices', existing.id, patch);
    return store.v8Create('remote_devices', { ...patch, revoked: false });
  }

  async function devicesFor(tv) {
    const [devices, guests, settings] = await Promise.all([
      list('remote_devices'), store.listGuestsForTv(tv.id).catch(() => []), settingsFor(tv.id),
    ]);
    const online = onlineFor(tv.id);
    const isOnline = (d) => online.some((p) => (d.guestId && p.guestId === d.guestId)
      || (d.userId && p.userId === d.userId && p.role !== 'tv')
      || (d.kind === 'tv' && p.role === 'tv'));
    const tvDevice = devices.find((d) => d.tvId === tv.id && d.kind === 'tv');
    return {
      tv: {
        id: tv.id, name: tv.name, pairingCode: tv.pairingCode,
        remoteLocked: !!tv.remoteLocked, lockMode: settings.lockMode || 'off',
        online: online.some((p) => p.role === 'tv'),
        lastSeenAt: tvDevice?.lastSeenAt || null,
        controllersOnline: online.filter((p) => p.role !== 'tv').length,
      },
      devices: devices.filter((d) => d.tvId === tv.id)
        .map((d) => ({ ...d, online: isOnline(d) }))
        .sort((a, b) => new Date(b.lastSeenAt || 0) - new Date(a.lastSeenAt || 0)),
      guests,
      settings: { lockMode: settings.lockMode || 'off', kidsPinSet: !!settings.kidsPinHash },
    };
  }

  async function runScene(scene, tvId, userId) {
    if (!runner) throw fail(503, 'Remote runner not ready');
    let channelId = scene.channelId || null;
    if (!channelId && scene.category) {
      const channels = await store.listChannelsForUser(userId).catch(() => []);
      const match = channels.find((c) => String(c.category || '').toLowerCase()
        === String(scene.category).toLowerCase());
      channelId = match?.id || null;
    }
    let payload = null;
    for (const cmd of v.sceneCommands(scene, channelId)) {
      // eslint-disable-next-line no-await-in-loop
      payload = await runner(userId, tvId, cmd, { actorName: `Scene: ${scene.name}` });
    }
    io.to(`tv:${tvId}`).emit('remote:scene', {
      name: scene.name, lights: scene.lights, subtitleLang: scene.subtitleLang,
    });
    await audit({ tvId, actorId: userId, actorName: 'Scene', action: `ran scene ${scene.name}`, kind: 'scene' });
    return payload;
  }

  /* ---------------- routes ---------------- */
  function registerRoutes(rctx) {
    const { app, auth, optionalAuth, wrap, requireVerified } = rctx;
    const requireOwner = async (req) => {
      const tv = await store.getTv(req.params.id);
      if (!tv) throw fail(404, 'TV not found');
      if (tv.ownerId !== req.user.id) throw fail(403, 'Only the TV owner can manage remote access');
      return tv;
    };
    const requireAccess = async (req) => {
      const tv = await store.getTv(req.params.id);
      if (!tv) throw fail(404, 'TV not found');
      if (!(await store.hasRemotePermission(tv.id, req.user.id))) {
        throw fail(403, 'No remote access to this TV');
      }
      return tv;
    };

    // Device manager
    app.get('/api/tvs/:id/devices', auth, wrap(async (req, res) => {
      guard('deviceManager', 'Device manager');
      const tv = await requireAccess(req);
      res.json(await devicesFor(tv));
    }));
    app.patch('/api/tvs/:id/rename', auth, wrap(async (req, res) => {
      const tv = await requireOwner(req);
      const name = String(req.body?.name || '').trim().slice(0, 60);
      if (!name) throw fail(400, 'TV name is required (e.g. Living Room)');
      const updated = await store.updateTv(tv.id, { name });
      await audit({ tvId: tv.id, actorId: req.user.id, action: `renamed TV to ${name}`, kind: 'device' });
      if (emitPlaybackFn) await emitPlaybackFn(tv.id).catch(() => {});
      res.json({ tv: updated });
    }));
    app.post('/api/tvs/:id/devices/:deviceId/revoke', auth, wrap(async (req, res) => {
      const tv = await requireOwner(req);
      const device = await store.v8Get('remote_devices', req.params.deviceId);
      if (!device || device.tvId !== tv.id) throw fail(404, 'Device not found');
      await store.v8Update('remote_devices', device.id, { revoked: true, revokedAt: new Date().toISOString() });
      if (device.guestId) await store.revokeGuest(device.guestId).catch(() => {});
      const grant = await grantFor({ guestId: device.guestId, tvId: tv.id, userId: device.userId });
      if (grant) await store.v8Update('remote_grants', grant.id, { revoked: true });
      io.to(`tv:${tv.id}`).emit('remote:revoked', { deviceId: device.id, guestId: device.guestId, userId: device.userId });
      await audit({ tvId: tv.id, actorId: req.user.id, action: `revoked device ${device.name}`, kind: 'device' });
      res.json({ ok: true });
    }));
    app.post('/api/tvs/:id/devices/revoke-all', auth, wrap(async (req, res) => {
      const tv = await requireOwner(req);
      const devices = (await list('remote_devices')).filter((d) => d.tvId === tv.id && !d.revoked && d.kind !== 'tv');
      for (const d of devices) {
        // eslint-disable-next-line no-await-in-loop
        await store.v8Update('remote_devices', d.id, { revoked: true, revokedAt: new Date().toISOString() });
        if (d.guestId) await store.revokeGuest(d.guestId).catch(() => {}); // eslint-disable-line no-await-in-loop
      }
      const grants = (await list('remote_grants')).filter((g) => g.tvId === tv.id && !g.revoked);
      for (const g of grants) await store.v8Update('remote_grants', g.id, { revoked: true }); // eslint-disable-line no-await-in-loop
      // Rotate pairing code so old codes/links stop working.
      const pairingCode = code(6);
      await store.updateTv(tv.id, { pairingCode });
      io.to(`tv:${tv.id}`).emit('remote:revoked', { all: true });
      await audit({ tvId: tv.id, actorId: req.user.id, action: 'revoked all remote devices + rotated pairing code', kind: 'security' });
      res.json({ ok: true, revoked: devices.length, pairingCode });
    }));
    app.post('/api/tvs/:id/pairing/rotate', auth, wrap(async (req, res) => {
      const tv = await requireOwner(req);
      const pairingCode = code(6);
      const updated = await store.updateTv(tv.id, { pairingCode });
      io.to(`tv:${tv.id}`).emit('tv:claimed', { tv: updated });
      await audit({ tvId: tv.id, actorId: req.user.id, action: 'rotated pairing code', kind: 'security' });
      res.json({ tv: updated, pairingCode });
    }));

    // Lock modes + kids PIN
    app.post('/api/tvs/:id/lock-mode', auth, wrap(async (req, res) => {
      guard('lockModes', 'Remote lock modes');
      const tv = await requireOwner(req);
      const mode = v.LOCK_MODES.includes(req.body?.mode) ? req.body.mode : null;
      if (!mode) throw fail(400, `Lock mode must be one of: ${v.LOCK_MODES.join(', ')}`);
      const patch = { lockMode: mode };
      if (req.body?.kidsPin !== undefined) {
        const pin = String(req.body.kidsPin || '');
        if (pin && !/^\d{4,8}$/.test(pin)) throw fail(400, 'Kids PIN must be 4-8 digits');
        patch.kidsPinHash = pin ? await bcrypt.hash(pin, 10) : null;
      }
      if (mode === 'kids' && !patch.kidsPinHash && !(await settingsFor(tv.id)).kidsPinHash) {
        throw fail(400, 'Set a kids PIN first (4-8 digits) so you can unlock');
      }
      const settings = await saveSettings(tv.id, patch);
      const updated = await store.updateTv(tv.id, { remoteLocked: mode === 'owner' });
      io.to(`tv:${tv.id}`).emit('remote:lock-mode', { tvId: tv.id, mode });
      if (emitPlaybackFn) await emitPlaybackFn(tv.id).catch(() => {});
      await audit({ tvId: tv.id, actorId: req.user.id, action: `set lock mode ${mode}`, kind: 'lock' });
      res.json({ tv: updated, lockMode: settings.lockMode, kidsPinSet: !!settings.kidsPinHash });
    }));
    app.post('/api/tvs/:id/kids-unlock', optionalAuth, wrap(async (req, res) => {
      const tv = await store.getTv(req.params.id);
      if (!tv) throw fail(404, 'TV not found');
      const settings = await settingsFor(tv.id);
      if (settings.lockMode !== 'kids') return res.json({ ok: true, lockMode: settings.lockMode });
      const pin = String(req.body?.pin || '');
      const key = `kids:${tv.id}:${req.ip || 'ip'}`;
      if (limiter.blocked(key)) throw fail(429, 'Too many PIN attempts — try again in 10 minutes');
      if (!settings.kidsPinHash || !(await bcrypt.compare(pin, settings.kidsPinHash))) {
        const r = limiter.fail(key);
        if (r.suspicious) await alertOwner(tv, '⚠️ Suspicious remote attempt', `Repeated wrong kids PIN for ${tv.name || 'your TV'}.`);
        throw fail(401, 'Wrong PIN');
      }
      limiter.clear(key);
      await saveSettings(tv.id, { lockMode: 'off' });
      io.to(`tv:${tv.id}`).emit('remote:lock-mode', { tvId: tv.id, mode: 'off' });
      await audit({ tvId: tv.id, actorName: 'Kids PIN', action: 'unlocked kids lock with PIN', kind: 'lock' });
      return res.json({ ok: true, lockMode: 'off' });
    }));

    // Per-person / guest permissions + guest link
    app.post('/api/tvs/:id/grants', auth, wrap(async (req, res) => {
      guard('remotePermissions', 'Remote permissions');
      if (requireVerified) requireVerified(req);
      const tv = await requireOwner(req);
      const preset = v.EXPIRY_PRESETS.includes(req.body?.preset) ? req.body.preset : 'custom';
      const expiresAt = v.expiryForPreset(preset, new Date(), req.body?.hours);
      const permissions = v.normalizePerms(req.body?.permissions);
      // Registered person by email
      if (req.body?.email) {
        const other = await store.findUserByEmail(String(req.body.email).toLowerCase());
        if (!other) throw fail(404, 'No account with that email — ask them to register first, or create a guest link');
        await store.addRemotePermission(tv.id, other.id);
        const grant = await store.v8Create('remote_grants', {
          tvId: tv.id, userId: other.id, guestId: null,
          name: other.name || other.email, permissions, preset,
          expiresAt: expiresAt.toISOString(), revoked: false,
        });
        await audit({ tvId: tv.id, actorId: req.user.id, action: `granted remote to ${other.email} (${preset})`, kind: 'grant' });
        return res.status(201).json({ grant });
      }
      // Guest link + QR (code + PIN, same claim flow, with permissions)
      const pin = String(req.body?.pin || '');
      if (!/^\d{4,8}$/.test(pin)) throw fail(400, 'Guest PIN must be 4-8 digits');
      let guestCode = code(6);
      while (await store.getGuestByCode(guestCode)) guestCode = code(6); // eslint-disable-line no-await-in-loop
      const session = await store.createGuestSession({
        tvId: tv.id, guestCode, pinHash: await bcrypt.hash(pin, 10),
        name: String(req.body?.name || '').trim().slice(0, 60), expiresAt,
      });
      const grant = await store.v8Create('remote_grants', {
        tvId: tv.id, userId: null, guestId: session.id,
        name: session.name || 'Guest', permissions, preset,
        expiresAt: expiresAt.toISOString(), revoked: false,
      });
      await audit({ tvId: tv.id, actorId: req.user.id, action: `created guest link ${guestCode} (${preset})`, kind: 'grant' });
      return res.status(201).json({
        grant,
        guest: { id: session.id, guestCode, name: session.name, expiresAt, permissions },
        pin,
        link: `/remote?guest=${guestCode}`,
      });
    }));
    app.get('/api/tvs/:id/grants', auth, wrap(async (req, res) => {
      const tv = await requireOwner(req);
      const grants = (await list('remote_grants')).filter((g) => g.tvId === tv.id);
      res.json({ grants });
    }));
    app.patch('/api/tvs/:id/grants/:grantId', auth, wrap(async (req, res) => {
      const tv = await requireOwner(req);
      const grant = await store.v8Get('remote_grants', req.params.grantId);
      if (!grant || grant.tvId !== tv.id) throw fail(404, 'Grant not found');
      const patch = {};
      if (req.body?.permissions) patch.permissions = v.normalizePerms(req.body.permissions, grant.permissions);
      if (req.body?.preset && v.EXPIRY_PRESETS.includes(req.body.preset)) {
        patch.preset = req.body.preset;
        patch.expiresAt = v.expiryForPreset(req.body.preset, new Date(), req.body?.hours).toISOString();
        if (grant.guestId) await store.updateGuest(grant.guestId, { expiresAt: new Date(patch.expiresAt) }).catch(() => {});
      }
      if (req.body?.revoked !== undefined) {
        patch.revoked = !!req.body.revoked;
        if (patch.revoked && grant.guestId) await store.revokeGuest(grant.guestId).catch(() => {});
      }
      const updated = await store.v8Update('remote_grants', grant.id, patch);
      await audit({ tvId: tv.id, actorId: req.user.id, action: `updated grant for ${grant.name}`, kind: 'grant' });
      res.json({ grant: updated });
    }));

    // Approve-request flow
    app.post('/api/tvs/:id/request-access', optionalAuth, wrap(async (req, res) => {
      guard('lockModes', 'Remote lock modes');
      const tv = await store.getTv(req.params.id);
      if (!tv) throw fail(404, 'TV not found');
      const name = String(req.body?.name || req.dbUser?.name || 'Guest').trim().slice(0, 60);
      const request = await store.v8Create('remote_requests', {
        tvId: tv.id, guestId: req.body?.guestId || null, userId: req.user?.id || null,
        name, status: 'pending',
        expiresAt: new Date(Date.now() + 3600000).toISOString(),
      });
      io.to(`user:${tv.ownerId}`).emit('remote:request', { request, tvName: tv.name });
      await alertOwner(tv, '📺 Remote request', `${name} wants to control ${tv.name || 'your TV'} — approve in Remote → Advanced.`);
      await audit({ tvId: tv.id, actorName: name, action: 'requested remote access', kind: 'request' });
      res.status(201).json({ request, message: 'Request sent to the owner — wait for approval.' });
    }));
    app.get('/api/tvs/:id/requests', auth, wrap(async (req, res) => {
      const tv = await requireOwner(req);
      const requests = (await list('remote_requests')).filter((r) => r.tvId === tv.id);
      res.json({ requests });
    }));
    app.post('/api/tvs/:id/requests/:requestId/decide', auth, wrap(async (req, res) => {
      const tv = await requireOwner(req);
      const request = await store.v8Get('remote_requests', req.params.requestId);
      if (!request || request.tvId !== tv.id) throw fail(404, 'Request not found');
      const approve = !!req.body?.approve;
      const updated = await store.v8Update('remote_requests', request.id, {
        status: approve ? 'approved' : 'denied',
        decidedBy: req.user.id, decidedAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + (approve ? 4 * 3600000 : 0)).toISOString(),
      });
      io.to(`tv:${tv.id}`).emit('remote:request-decided', { request: updated });
      await audit({ tvId: tv.id, actorId: req.user.id, action: `${approve ? 'approved' : 'denied'} remote request from ${request.name}`, kind: 'request' });
      res.json({ request: updated });
    }));

    // Scenes / macros
    app.get('/api/remote/scenes', auth, wrap(async (req, res) => {
      const mine = (await list('remote_scenes')).filter((s) => s.ownerId === req.user.id);
      res.json({ scenes: mine, presets: v.SCENE_PRESETS });
    }));
    app.post('/api/remote/scenes', auth, wrap(async (req, res) => {
      guard('scenes', 'Remote scenes');
      const scene = await store.v8Create('remote_scenes', {
        ...v.normalizeScene(req.body || {}), ownerId: req.user.id,
        tvId: req.body?.tvId || null,
      });
      res.status(201).json({ scene });
    }));
    app.patch('/api/remote/scenes/:id', auth, wrap(async (req, res) => {
      const cur = await store.v8Get('remote_scenes', req.params.id);
      if (!cur || cur.ownerId !== req.user.id) throw fail(404, 'Scene not found');
      const scene = await store.v8Update('remote_scenes', cur.id, {
        ...v.normalizeScene(req.body || {}, cur), tvId: req.body?.tvId ?? cur.tvId,
      });
      res.json({ scene });
    }));
    app.delete('/api/remote/scenes/:id', auth, wrap(async (req, res) => {
      const cur = await store.v8Get('remote_scenes', req.params.id);
      if (!cur || cur.ownerId !== req.user.id) throw fail(404, 'Scene not found');
      await store.v8Delete('remote_scenes', cur.id);
      res.json({ ok: true });
    }));
    app.post('/api/remote/scenes/:id/run', auth, wrap(async (req, res) => {
      guard('scenes', 'Remote scenes');
      const scene = await store.v8Get('remote_scenes', req.params.id);
      if (!scene || scene.ownerId !== req.user.id) throw fail(404, 'Scene not found');
      const tvIds = Array.isArray(req.body?.tvIds) && req.body.tvIds.length
        ? req.body.tvIds : [req.body?.tvId || scene.tvId].filter(Boolean);
      if (!tvIds.length) throw fail(400, 'Pick a TV first');
      const results = [];
      for (const tvId of tvIds) {
        // eslint-disable-next-line no-await-in-loop
        results.push({ tvId, payload: await runScene(scene, tvId, req.user.id) });
      }
      res.json({ ok: true, results: results.map((r) => r.tvId), lights: scene.lights, subtitleLang: scene.subtitleLang });
    }));
    // One-tap preset scene (no save needed)
    app.post('/api/remote/scenes/preset/:key/run', auth, wrap(async (req, res) => {
      guard('scenes', 'Remote scenes');
      const preset = v.SCENE_PRESETS.find((p) => p.key === req.params.key);
      if (!preset) throw fail(404, 'Scene preset not found');
      const tvIds = Array.isArray(req.body?.tvIds) && req.body.tvIds.length
        ? req.body.tvIds : [req.body?.tvId].filter(Boolean);
      if (!tvIds.length) throw fail(400, 'Pick a TV first');
      const scene = v.normalizeScene(preset);
      for (const tvId of tvIds) await runScene(scene, tvId, req.user.id); // eslint-disable-line no-await-in-loop
      res.json({ ok: true, scene, tvIds });
    }));

    // Multi-TV: send channel to specific / all TVs
    app.post('/api/remote/send-channel', auth, wrap(async (req, res) => {
      guard('multiTv', 'Multi-TV remote');
      if (!runner) throw fail(503, 'Remote runner not ready');
      const channelId = req.body?.channelId;
      if (!channelId) throw fail(400, 'channelId is required');
      let tvIds = Array.isArray(req.body?.tvIds) ? req.body.tvIds : [];
      if (req.body?.allTvs) {
        tvIds = (await store.listTvsForUser(req.user.id)).map((t) => t.id);
      }
      if (!tvIds.length) throw fail(400, 'Pick at least one TV');
      const sent = [];
      for (const tvId of tvIds) {
        // eslint-disable-next-line no-await-in-loop
        await runner(req.user.id, tvId, { type: 'selectChannel', channelId }, {});
        sent.push(tvId);
      }
      await audit({ tvId: sent[0], actorId: req.user.id, action: `sent channel to ${sent.length} TV(s)`, kind: 'multi-tv' });
      res.json({ ok: true, tvIds: sent });
    }));

    // Find my remote / ping TV
    app.post('/api/tvs/:id/ping-tv', auth, wrap(async (req, res) => {
      guard('findRemote', 'Find my remote');
      const tv = await requireAccess(req);
      const codeShown = code(4);
      io.to(`tv:${tv.id}`).emit('remote:ping-tv', {
        tvId: tv.id, code: codeShown, sound: req.body?.sound !== false,
        from: req.dbUser?.name || 'Phone remote', at: Date.now(),
      });
      await audit({ tvId: tv.id, actorId: req.user.id, action: 'pinged TV (find my remote)', kind: 'ping' });
      res.json({ ok: true, code: codeShown, tvOnline: onlineFor(tv.id).some((p) => p.role === 'tv') });
    }));

    // Audit / activity log
    app.get('/api/tvs/:id/remote-audit', auth, wrap(async (req, res) => {
      const tv = await requireOwner(req);
      const entries = (await list('remote_audit')).filter((a) => a.tvId === tv.id).slice(0, 100);
      res.json({ audit: entries });
    }));

    // Health probe (client measures round-trip; server stamps time)
    app.get('/api/remote/health', optionalAuth, wrap(async (req, res) => {
      res.json({ ok: true, serverNow: new Date().toISOString(), clients: io.engine?.clientsCount || 0 });
    }));
  }

  /* Socket presence + touchpad/cursor/search/health */
  function socketHandlers(socket) {
    socket.on('remote:presence', async ({ tvId, role, deviceName } = {}) => {
      if (!tvId) return;
      presence.set(socket.id, {
        tvId, role: role === 'tv' ? 'tv' : 'remote',
        userId: socket.userId || null, guestId: socket.guest?.guestId || null,
        at: Date.now(),
      });
      socket.join(`tv:${tvId}`);
      if (role === 'tv') {
        await registerDevice({ tvId, kind: 'tv', name: deviceName || 'TV screen' }).catch(() => {});
      } else if (socket.userId || socket.guest) {
        await registerDevice({
          tvId, userId: socket.userId, guestId: socket.guest?.guestId,
          name: deviceName, userAgent: socket.handshake.headers['user-agent'],
        }).catch(() => {});
      }
      io.to(`tv:${tvId}`).emit('remote:presence', { tvId, online: onlineFor(tvId).length });
    });
    socket.on('remote:health-ping', (payload, ack) => {
      const p = presence.get(socket.id);
      if (p) p.at = Date.now();
      ack?.({ ok: true, serverNow: Date.now(), echo: payload?.at || null });
    });
    socket.on('remote:cursor', ({ tvId, dx, dy, action } = {}) => {
      if (!tvId || (!socket.userId && !socket.guest)) return;
      io.to(`tv:${tvId}`).emit('remote:cursor', {
        dx: Math.max(-200, Math.min(200, Number(dx) || 0)),
        dy: Math.max(-200, Math.min(200, Number(dy) || 0)),
        action: ['move', 'click', 'back'].includes(action) ? action : 'move',
      });
    });
    socket.on('remote:search-text', ({ tvId, text } = {}) => {
      if (!tvId || (!socket.userId && !socket.guest)) return;
      io.to(`tv:${tvId}`).emit('remote:search-text', { text: String(text || '').slice(0, 120) });
    });
    socket.on('remote:ping-back', ({ tvId, code: c } = {}) => {
      if (!tvId) return;
      io.to(`tv:${tvId}`).emit('remote:ping-back', { tvId, code: c, at: Date.now() });
    });
    socket.on('disconnect', () => {
      const p = presence.get(socket.id);
      presence.delete(socket.id);
      if (p) io.to(`tv:${p.tvId}`).emit('remote:presence', { tvId: p.tvId, online: onlineFor(p.tvId).length });
    });
  }

  return {
    registerRoutes, socketHandlers, authorizeCommand, audit, alertOwner,
    registerDevice, settingsFor, saveSettings, grantFor, limiter, onlineFor,
    setRunner(fn, emitFn) { runner = fn; emitPlaybackFn = emitFn; },
    async runDueScenes(parts, lastRunKey) {
      if (!on('scenes') || !runner) return lastRunKey;
      const key = `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`;
      if (key === lastRunKey) return lastRunKey;
      const scenes = await list('remote_scenes');
      for (const scene of scenes) {
        if (scene.tvId && v.sceneDue(scene, parts)) {
          // eslint-disable-next-line no-await-in-loop
          await runScene(scene, scene.tvId, scene.ownerId).catch((e) => console.error('[scene]', e.message));
        }
      }
      return key;
    },
  };
}

module.exports = { createRemoteAccess };
