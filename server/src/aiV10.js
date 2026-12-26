'use strict';
/**
 * v10 routes: SetupBox AI (built-in engine, optional OpenAI polish),
 * uploader opt-in/approval, per-channel notification toggle.
 * All AI features work with no AI API key; YouTube population uses the
 * existing YOUTUBE_API_KEY search and degrades with a clear message.
 */
const v10 = require('./v10');
const { normalizeProgramming } = require('./programming');
const v81 = require('./v81');

function createAiV10(deps) {
  const {
    app, store, io, auth, wrap, fail, adminV8, publicUser, staffUser,
    isSuperAdmin, isStaff, requireUploader, ensureUploader, searchYoutube,
    decorateChannel, emitShowUpdated, emitChannelUpdated, sendPushToUsers,
    requireChannelRole, assertLimit, logAdmin, requirePermission, publicShow,
  } = deps;

  const aiSettings = () => adminV8.settings().ai || { enabled: true };
  function guardAi(feature) {
    const ai = aiSettings();
    if (ai.enabled === false || (feature && ai[feature] === false)) {
      throw fail(403, 'This AI feature is turned off by the admin', 'feature_disabled');
    }
  }
  const engineLabel = () => (process.env.OPENAI_API_KEY
    ? 'SetupBox AI (built-in + AI polish)' : 'SetupBox AI (built-in)');

  /** Optional OpenAI-compatible polish of name/description. Never required. */
  async function polishPlan(plan) {
    const key = process.env.OPENAI_API_KEY;
    if (!key) return { ...plan, engine: 'builtin' };
    try {
      const base = String(process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, '');
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 4000);
      const r = await fetch(`${base}/chat/completions`, {
        method: 'POST', signal: ctrl.signal,
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
        body: JSON.stringify({
          model: process.env.OPENAI_MODEL || 'gpt-4o-mini',
          messages: [
            { role: 'system', content: 'Reply with JSON only: {"name":"...","description":"..."} for a TV channel. Name max 5 words.' },
            { role: 'user', content: `Idea: ${plan.topic.idea}. Draft name: ${plan.name}. Category: ${plan.category}.` },
          ],
          max_tokens: 200,
        }),
      });
      clearTimeout(timer);
      if (!r.ok) return { ...plan, engine: 'builtin' };
      const data = await r.json();
      const text = data.choices?.[0]?.message?.content || '';
      const parsed = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1));
      const name = v10.clean(parsed.name, 60) || plan.name;
      return {
        ...plan, name,
        description: v10.clean(parsed.description, 400) || plan.description,
        logoUrl: v10.generatedLogo(name, plan.category),
        engine: 'builtin+openai',
      };
    } catch { return { ...plan, engine: 'builtin' }; }
  }

  async function searchForTopic(topic, { count = 24, excludeVideoIds = [], minDurationSec = 0, skipShorts = true, skipLive = true } = {}) {
    const queries = v10.expandQueries(topic);
    const all = []; let warning = null;
    for (const q of queries) {
      if (all.length >= count * 2) break;
      try {
        // eslint-disable-next-line no-await-in-loop
        const results = await searchYoutube(q, 25);
        all.push(...results);
      } catch (e) {
        warning = e.code === 'youtube_key_missing'
          ? 'YouTube search is not configured on the server (YOUTUBE_API_KEY missing), so AI could not fetch shows automatically. Create the channel, then add shows manually in Studio — or ask the admin to set the key.'
          : `YouTube search failed: ${e.message}. You can still create the channel and add shows manually.`;
        break;
      }
    }
    return {
      shows: v10.rankShows(all, topic, {
        limit: count, excludeVideoIds, minDurationSec, skipShorts, skipLive,
      }),
      warning,
    };
  }

  const showFields = (v, category) => ({
    title: v10.clean(v.title, 300) || 'Untitled show',
    youtubeVideoId: v.videoId || v.youtube_video_id || v.youtubeVideoId || '',
    youtubeUrl: v.youtubeUrl || (v.videoId ? `https://www.youtube.com/watch?v=${v.videoId}` : ''),
    sourceType: 'youtube', sourceUrl: '',
    posterUrl: v.thumbnail || v.posterUrl || '',
    durationSec: v.durationSec ?? v.duration_sec ?? null,
    category: category || v.category || 'General',
    description: v10.clean(v.description, 500),
    scheduleTime: null, mediaType: 'show',
  });

  async function addShowsBatch(channel, videos, { source, userId, category }) {
    const existing = await store.listShows(channel.id);
    const seen = new Set(existing.map((s) => s.youtubeVideoId).filter(Boolean));
    const added = [];
    for (const v of videos || []) {
      const f = showFields(v, category);
      if (!f.youtubeVideoId || seen.has(f.youtubeVideoId)) continue;
      seen.add(f.youtubeVideoId);
      // eslint-disable-next-line no-await-in-loop
      added.push(await store.createShow({
        ...f, channelId: channel.id, sortOrder: existing.length + added.length,
        autoAddedAt: new Date(),
      }));
    }
    const batch = await store.v8Create('ai_batches', {
      channelId: channel.id, source, userId,
      showIds: added.map((s) => s.id),
      titles: added.map((s) => s.title),
      undone: false,
    });
    if (added.length) {
      const shows = await store.listShows(channel.id);
      await emitShowUpdated(channel.id, { shows, added });
    }
    return { added, batch };
  }

  /* ---------------- uploader opt-in ---------------- */
  app.get('/api/uploader/me', auth, wrap(async (req, res) => {
    const user = await ensureUploader(req.dbUser);
    res.json({
      status: v10.uploaderStatus(user, await store.listChannelsForUser(user.id)),
      isUploader: v10.isUploader(user, await store.listChannelsForUser(user.id)),
      approvalRequired: !!adminV8.settings().uploader?.approvalRequired,
      user: publicUser(user),
    });
  }));

  app.post('/api/uploader/become', auth, wrap(async (req, res) => {
    const channels = await store.listChannelsForUser(req.user.id);
    const status = v10.uploaderStatus(req.dbUser, channels);
    if (status === 'approved') {
      const user = await ensureUploader(req.dbUser);
      return res.json({ status: 'approved', isUploader: true, user: publicUser(user), message: 'You are already an uploader — Studio is open.' });
    }
    if (status === 'revoked') {
      throw fail(403, 'Uploader access was removed by the admin. Please contact the admin to restore it.', 'uploader_revoked');
    }
    const approvalRequired = !!adminV8.settings().uploader?.approvalRequired;
    const meta = { ...(req.dbUser.staffMeta || {}) };
    if (approvalRequired) {
      meta.uploader = { status: 'pending', since: new Date().toISOString(), source: 'self' };
      const user = await store.updateUser(req.user.id, { staffMeta: meta });
      await store.v8Create('uploader_requests', {
        userId: req.user.id, email: req.dbUser.email, name: req.dbUser.name || '', status: 'pending',
      });
      return res.json({
        status: 'pending', isUploader: false, user: publicUser(user || req.dbUser),
        message: 'Request sent — an admin will approve your uploader access.',
      });
    }
    meta.uploader = { status: 'approved', since: new Date().toISOString(), source: 'self' };
    const user = await store.updateUser(req.user.id, { staffMeta: meta });
    return res.json({
      status: 'approved', isUploader: true, user: publicUser(user || req.dbUser),
      message: 'Welcome, uploader! Studio is now in your menu.',
    });
  }));

  app.get('/api/admin/uploader-requests', auth, wrap(async (req, res) => {
    if (!isStaff(staffUser(req))) throw fail(403, 'Admin access required');
    const requests = await store.v8List('uploader_requests');
    res.json({ requests: requests.slice(0, 100) });
  }));

  app.patch('/api/admin/users/:id/uploader', auth, wrap(async (req, res) => {
    if (!isSuperAdmin(staffUser(req))) throw fail(403, 'Super admin access required');
    const target = await store.findUserById(req.params.id);
    if (!target) throw fail(404, 'User not found');
    const status = ['approved', 'pending', 'revoked', 'none'].includes(req.body?.status)
      ? req.body.status : null;
    if (!status) throw fail(400, 'status must be approved, pending, revoked or none');
    const meta = { ...(target.staffMeta || {}) };
    if (status === 'none') delete meta.uploader;
    else meta.uploader = { status, since: new Date().toISOString(), source: 'admin' };
    const user = await store.updateUser(target.id, { staffMeta: meta });
    for (const r of await store.v8List('uploader_requests')) {
      if (r.userId === target.id && r.status === 'pending') {
        // eslint-disable-next-line no-await-in-loop
        await store.v8Update('uploader_requests', r.id, { status });
      }
    }
    await logAdmin(req, `uploader.${status}`, 'user', target.id, target.email);
    io.to(`user:${target.id}`).emit('uploader:updated', { status });
    res.json({ user: publicUser(user || target), status });
  }));

  /* ---------------- per-channel notification toggle ---------------- */
  app.post('/api/me/notifications/channel', auth, wrap(async (req, res) => {
    const channelId = v10.clean(req.body?.channelId, 80);
    if (!channelId) throw fail(400, 'channelId is required');
    const prefs = v10.normalizeNotificationPrefs(req.dbUser.notificationPrefs);
    if (req.body?.enabled === false) prefs.channels[channelId] = false;
    else delete prefs.channels[channelId];
    const user = await store.updateUser(req.user.id, { notificationPrefs: prefs });
    res.json({ prefs: v10.normalizeNotificationPrefs(user?.notificationPrefs || prefs) });
  }));

  /* ---------------- AI channel generator ---------------- */
  app.post('/api/ai/channel/preview', auth, wrap(async (req, res) => {
    guardAi('channelGenerator');
    await requireUploader(req);
    const idea = v10.clean(req.body?.idea, 200);
    if (!idea) throw fail(400, 'Tell SetupBox AI your channel idea, e.g. "gujarati bhajan morning"');
    let plan = v10.planChannel(idea, req.body || {});
    plan = await polishPlan(plan);
    const count = v10.clampInt(req.body?.count, 4, 50, 24);
    const { shows, warning } = await searchForTopic(plan.topic, { count });
    // Re-roll: rotate the ranked list so a fresh mix surfaces.
    const roll = v10.clampInt(req.body?.roll, 0, 20, 0);
    const rotated = roll && shows.length > 4
      ? [...shows.slice(roll % shows.length), ...shows.slice(0, roll % shows.length)] : shows;
    res.json({
      plan: { ...plan, logoUrl: plan.logoUrl },
      shows: rotated, warning,
      engine: plan.engine || 'builtin', engineLabel: engineLabel(),
    });
  }));

  app.post('/api/ai/channel/create', auth, wrap(async (req, res) => {
    guardAi('channelGenerator');
    await requireUploader(req);
    const body = req.body || {};
    const plan = body.plan || v10.planChannel(body.idea || 'My Channel', body);
    const name = v10.clean(body.name || plan.name, 80);
    if (!name) throw fail(400, 'Channel name is required');
    const ownedCount = (await store.listChannelsForUser(req.user.id))
      .filter((c) => c.ownerId === req.user.id).length;
    assertLimit('channels', ownedCount, req);
    const channel = await store.createChannel({
      ownerId: req.user.id, name,
      description: v10.clean(body.description ?? plan.description, 400),
      logoUrl: body.logoUrl || plan.logoUrl || v10.generatedLogo(name, plan.category),
      isPublic: !!body.isPublic,
      category: v10.clean(body.category || plan.category, 40),
      programmingSettings: normalizeProgramming({ enabled: true, shuffle: true, dayparts: true }),
      logoOverlay: v81.normalizeLogoOverlay({ enabled: true }),
    });
    const videos = Array.isArray(body.shows) ? body.shows.slice(0, 100) : [];
    const { added, batch } = await addShowsBatch(channel, videos, {
      source: 'ai-channel', userId: req.user.id, category: channel.category,
    });
    // Optional recurring top-up rule from creation.
    let rule = null;
    if (['daily', 'weekly'].includes(body.frequency)) {
      rule = await store.v8Create('ai_autofill_rules', {
        channelId: channel.id, ownerId: req.user.id,
        topic: body.idea || name, keywords: plan.topic?.keywords || [],
        language: plan.topic?.language || null, category: channel.category,
        count: v10.clampInt(body.count, 1, 50, 10),
        frequency: body.frequency, mode: 'auto', enabled: true,
        minDurationSec: 0, skipShorts: true, skipLive: true,
        seenVideoIds: added.map((s) => s.youtubeVideoId),
        lastRunAt: new Date().toISOString(), lastAddedCount: added.length,
      });
    }
    res.status(201).json({
      channel: decorateChannel(channel, { role: 'owner', source: 'owner' }, req.user.id),
      addedCount: added.length, batchId: batch.id, rule,
      message: `“${name}” is live with ${added.length} shows, 24/7 auto programming and logo on video.`,
    });
  }));

  /* ---------------- AI auto-fill for existing channels ---------------- */
  const ruleFor = async (channelId) => (await store.v8List('ai_autofill_rules'))
    .find((r) => r.channelId === channelId) || null;

  app.get('/api/channels/:id/ai-autofill', auth, wrap(async (req, res) => {
    await requireChannelRole(req.user.id, req.params.id, 'viewer');
    const history = (await store.v8List('ai_batches'))
      .filter((b) => b.channelId === req.params.id).slice(0, 10);
    res.json({ rule: await ruleFor(req.params.id), history, engineLabel: engineLabel() });
  }));

  app.put('/api/channels/:id/ai-autofill', auth, wrap(async (req, res) => {
    guardAi('autoFill');
    await requireUploader(req);
    await requireChannelRole(req.user.id, req.params.id, 'editor');
    const channel = await store.getChannel(req.params.id);
    if (!channel) throw fail(404, 'Channel not found');
    const body = req.body || {};
    const topic = v10.detectTopic(body.topic || body.keywords || channel.name, {
      language: body.language, category: body.category || channel.category,
    });
    const patch = {
      channelId: channel.id, ownerId: req.user.id,
      topic: v10.clean(body.topic || body.keywords || channel.name, 200),
      keywords: topic.keywords, language: topic.language,
      category: topic.category,
      count: v10.clampInt(body.count, 1, 50, 10),
      frequency: ['once', 'daily', 'weekly'].includes(body.frequency) ? body.frequency : 'once',
      mode: body.mode === 'auto' ? 'auto' : 'approve',
      enabled: body.enabled !== false,
      minDurationSec: v10.clampInt(body.minDurationSec, 0, 86400, 0),
      skipShorts: body.skipShorts !== false,
      skipLive: body.skipLive !== false,
    };
    const existing = await ruleFor(channel.id);
    const rule = existing
      ? await store.v8Update('ai_autofill_rules', existing.id, patch)
      : await store.v8Create('ai_autofill_rules', {
        ...patch, seenVideoIds: [], lastRunAt: null, lastAddedCount: 0,
      });
    res.json({ rule });
  }));

  async function previewAutofill(channel, rule) {
    const existing = await store.listShows(channel.id);
    const exclude = [
      ...existing.map((s) => s.youtubeVideoId).filter(Boolean),
      ...(rule.seenVideoIds || []),
    ];
    const topic = v10.detectTopic(rule.topic || channel.name, {
      language: rule.language, category: rule.category || channel.category,
    });
    return searchForTopic(topic, {
      count: rule.count || 10, excludeVideoIds: exclude,
      minDurationSec: rule.minDurationSec || 0,
      skipShorts: rule.skipShorts !== false, skipLive: rule.skipLive !== false,
    });
  }

  app.post('/api/channels/:id/ai-autofill/preview', auth, wrap(async (req, res) => {
    guardAi('autoFill');
    await requireUploader(req);
    await requireChannelRole(req.user.id, req.params.id, 'editor');
    const channel = await store.getChannel(req.params.id);
    if (!channel) throw fail(404, 'Channel not found');
    let rule = await ruleFor(channel.id);
    if (!rule) {
      // One-off preview straight from the form, without saving a rule.
      rule = {
        topic: req.body?.topic || channel.name, count: req.body?.count || 10,
        language: req.body?.language, category: req.body?.category || channel.category,
        minDurationSec: req.body?.minDurationSec || 0,
        skipShorts: req.body?.skipShorts !== false, skipLive: req.body?.skipLive !== false,
        seenVideoIds: [],
      };
    }
    const { shows, warning } = await previewAutofill(channel, rule);
    res.json({ shows, warning, engineLabel: engineLabel() });
  }));

  async function runAutofill(channel, rule, { approvedShows = null, notify = true } = {}) {
    let videos = approvedShows;
    let warning = null;
    if (!videos) {
      const out = await previewAutofill(channel, rule);
      videos = out.shows; warning = out.warning;
    }
    const { added, batch } = await addShowsBatch(channel, videos, {
      source: 'ai-autofill', userId: rule.ownerId, category: rule.category || channel.category,
    });
    const seen = [...new Set([...(rule.seenVideoIds || []),
      ...videos.map((v) => v.videoId || v.youtube_video_id).filter(Boolean)])].slice(-500);
    if (rule.id) {
      await store.v8Update('ai_autofill_rules', rule.id, {
        seenVideoIds: seen, lastRunAt: new Date().toISOString(),
        lastAddedCount: added.length,
      });
    }
    if (notify && added.length) {
      const members = await store.listMembers(channel.id).catch(() => []);
      const ids = members.map((m) => m.userId);
      const payload = {
        title: `${channel.name}: ${added.length} new show${added.length === 1 ? '' : 's'} added by AI`,
        body: added.slice(0, 3).map((s) => s.title).join(' · '),
        url: '/guide',
      };
      for (const uid of ids) {
        const u = await store.findUserById(uid).catch(() => null);
        if (u && v10.shouldNotify(u.notificationPrefs, 'aiAdds', channel.id)) {
          io.to(`user:${uid}`).emit('notification:youtube-sync', {
            ...payload, message: payload.title, channelId: channel.id,
          });
        }
      }
      sendPushToUsers(ids, payload, 'aiAdds', channel.id).catch(() => {});
    }
    return { added, batch, warning };
  }

  app.post('/api/channels/:id/ai-autofill/run', auth, wrap(async (req, res) => {
    guardAi('autoFill');
    await requireUploader(req);
    await requireChannelRole(req.user.id, req.params.id, 'editor');
    const channel = await store.getChannel(req.params.id);
    if (!channel) throw fail(404, 'Channel not found');
    const rule = (await ruleFor(channel.id)) || {
      topic: req.body?.topic || channel.name, count: req.body?.count || 10,
      ownerId: req.user.id, category: channel.category, seenVideoIds: [],
    };
    const approved = Array.isArray(req.body?.shows) ? req.body.shows.slice(0, 100) : null;
    const { added, batch, warning } = await runAutofill(channel, rule, { approvedShows: approved });
    res.json({
      addedCount: added.length, added: added.map(publicShow), batchId: batch.id, warning,
      message: added.length ? `${added.length} shows added to ${channel.name}.` : 'No new shows found — try different keywords.',
    });
  }));

  app.post('/api/channels/:id/ai-autofill/undo', auth, wrap(async (req, res) => {
    await requireUploader(req);
    await requireChannelRole(req.user.id, req.params.id, 'editor');
    const batches = (await store.v8List('ai_batches'))
      .filter((b) => b.channelId === req.params.id && !b.undone);
    const batch = req.body?.batchId
      ? batches.find((b) => b.id === req.body.batchId) : batches[0];
    if (!batch) throw fail(404, 'No AI batch to undo');
    let removed = 0;
    for (const sid of batch.showIds || []) {
      // eslint-disable-next-line no-await-in-loop
      await store.deleteShow(sid).catch(() => {});
      removed += 1;
    }
    await store.v8Update('ai_batches', batch.id, { undone: true });
    const shows = await store.listShows(req.params.id);
    await emitShowUpdated(req.params.id, { shows, deletedId: null });
    res.json({ ok: true, removed, message: `Removed ${removed} AI-added shows.` });
  }));

  /** Scheduled top-ups (called on an interval from index.js). */
  async function runDueAutofills() {
    if (aiSettings().enabled === false || aiSettings().autoFill === false) return 0;
    const rules = await store.v8List('ai_autofill_rules').catch(() => []);
    let ran = 0;
    for (const rule of rules) {
      if (!v10.autofillDue(rule) || rule.mode !== 'auto') continue;
      // eslint-disable-next-line no-await-in-loop
      const channel = await store.getChannel(rule.channelId).catch(() => null);
      if (!channel) continue;
      try {
        // eslint-disable-next-line no-await-in-loop
        await runAutofill(channel, rule);
        ran += 1;
      } catch (e) { console.error('[ai-autofill]', e.message); }
    }
    return ran;
  }

  /* ---------------- AI extras ---------------- */
  app.get('/api/ai/recommendations', auth, wrap(async (req, res) => {
    guardAi('recommendations');
    const channels = await store.listChannelsForUser(req.user.id);
    const pub = await store.listPublicChannels('').catch(() => []);
    const byId = new Map([...pub, ...channels].map((c) => [c.id, c]));
    let favourites = []; let recent = [];
    try {
      favourites = JSON.parse(req.query.favourites || '[]');
      recent = JSON.parse(req.query.recent || '[]');
    } catch { /* ignore */ }
    const watchedCategories = channels
      .filter((c) => favourites.includes(c.id) || recent.includes(c.id))
      .map((c) => c.category).filter(Boolean);
    const recs = v10.recommend({
      channels: [...byId.values()], favourites, recent, watchedCategories,
    });
    res.json({
      recommendations: recs.map((r) => ({
        channel: decorateChannel(r.channel, r.channel.myRole || null, req.user.id),
        score: r.score, why: r.why,
      })),
      engineLabel: engineLabel(),
    });
  }));

  app.post('/api/ai/search', auth, wrap(async (req, res) => {
    guardAi('smartSearch');
    const q = v10.clean(req.body?.query, 200);
    if (!q) throw fail(400, 'Type what you feel like watching');
    const mine = await store.listChannelsForUser(req.user.id);
    const pub = await store.listPublicChannels('').catch(() => []);
    const channels = [...new Map([...pub, ...mine].map((c) => [c.id, c])).values()];
    const shows = [];
    for (const c of channels.slice(0, 40)) {
      // eslint-disable-next-line no-await-in-loop
      const list = await store.listShows(c.id).catch(() => []);
      shows.push(...list.map((s) => ({ ...s, channelName: c.name })));
    }
    const out = v10.smartSearch(q, { channels, shows });
    res.json({
      topic: out.topic,
      channels: out.channels.map((x) => ({
        channel: decorateChannel(x.channel, x.channel.myRole || null, req.user.id), score: x.score,
      })),
      shows: out.shows.map((x) => ({ show: publicShow(x.show), channelName: x.show.channelName, score: x.score })),
      engineLabel: engineLabel(),
    });
  }));

  app.post('/api/ai/describe', auth, wrap(async (req, res) => {
    guardAi('writer');
    await requireUploader(req);
    const shows = req.body?.channelId
      ? await store.listShows(req.body.channelId).catch(() => []) : [];
    res.json({ ...v10.describeChannel({ ...req.body, shows }), engineLabel: engineLabel() });
  }));

  app.post('/api/channels/:id/ai-schedule', auth, wrap(async (req, res) => {
    guardAi('writer');
    await requireUploader(req);
    await requireChannelRole(req.user.id, req.params.id, 'editor');
    const channel = await store.getChannel(req.params.id);
    if (!channel) throw fail(404, 'Channel not found');
    const shows = await store.listShows(channel.id);
    const plan = v10.scheduleOptimiser({ category: channel.category, shows });
    if (req.body?.apply) {
      const pins = plan.suggestions.filter((s) => s.showId)
        .map((s) => ({ showId: s.showId, time: s.time, days: null }));
      const updated = await store.updateChannel(channel.id, {
        programmingSettings: normalizeProgramming(
          { enabled: true, pins }, channel.programmingSettings),
      });
      await emitChannelUpdated(updated);
      return res.json({ ...plan, applied: true, message: 'AI schedule applied — shows pinned, 24/7 fills the rest.' });
    }
    return res.json({ ...plan, applied: false });
  }));

  app.get('/api/channels/:id/ai-cleanup', auth, wrap(async (req, res) => {
    guardAi('cleanup');
    await requireUploader(req);
    await requireChannelRole(req.user.id, req.params.id, 'editor');
    const shows = await store.listShows(req.params.id);
    res.json({ suggestions: v10.cleanupSuggestions(shows), engineLabel: engineLabel() });
  }));

  app.post('/api/ai/write', auth, wrap(async (req, res) => {
    guardAi('writer');
    if (!isStaff(staffUser(req))) throw fail(403, 'Staff access required');
    res.json({ ...v10.writeAnnouncement(req.body || {}), engineLabel: engineLabel() });
  }));

  app.get('/api/ai/insights', auth, requirePermission('analytics.view'), wrap(async (req, res) => {
    guardAi('insights');
    const users = await store.listAllUsers('', 10000).catch(() => []);
    const channels = await store.listPublicChannels('').catch(() => []);
    const weekAgo = Date.now() - 7 * 24 * 3600e3;
    const stats = {
      totalUsers: users.length,
      activeUsers7: users.filter((u) => u.lastActiveAt && new Date(u.lastActiveAt).getTime() > weekAgo).length,
      newUsers7: users.filter((u) => u.createdAt && new Date(u.createdAt).getTime() > weekAgo).length,
      premiumUsers: users.filter((u) => u.staffMeta?.premium?.until
        && new Date(u.staffMeta.premium.until).getTime() > Date.now()).length,
      topChannel: channels.sort((a, b) => (b.showCount || 0) - (a.showCount || 0))[0]?.name || null,
    };
    res.json({ stats, ...v10.analyticsInsights(stats), engineLabel: engineLabel() });
  }));

  app.post('/api/ai/help', auth, wrap(async (req, res) => {
    guardAi('helpAssistant');
    const kb = await store.v8List('kb_articles').catch(() => []);
    res.json(v10.helpAnswer(req.body?.question || '', kb));
  }));

  return { runDueAutofills, engineLabel };
}

module.exports = { createAiV10 };
