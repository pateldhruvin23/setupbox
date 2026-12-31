'use strict';
/**
 * v10 routes: Telnexa AI (built-in engine, optional OpenAI polish),
 * uploader opt-in/approval, per-channel notification toggle.
 * All AI features work with no AI API key; YouTube population uses the
 * existing YOUTUBE_API_KEY search and degrades with a clear message.
 */
const v10 = require('./v10');
const { normalizeProgramming } = require('./programming');
const v81 = require('./v81');
const v105 = require('./v105');
const geminiImage = require('./geminiImage');

function createAiV10(deps) {
  const {
    app, store, io, auth, wrap, fail, adminV8, publicUser, staffUser,
    isSuperAdmin, isStaff, requireUploader, ensureUploader, searchYoutube,
    decorateChannel, emitShowUpdated, emitChannelUpdated, sendPushToUsers,
    requireChannelRole, assertLimit, logAdmin, requirePermission, publicShow, assertPremiumOnlyAllowed,
  } = deps;

  const aiSettings = () => adminV8.settings().ai || { enabled: true };
  function guardAi(feature) {
    const ai = aiSettings();
    if (ai.enabled === false || (feature && ai[feature] === false)) {
      throw fail(403, 'This AI feature is turned off by the admin', 'feature_disabled');
    }
  }
  const engineLabel = () => v105.aiStatus().label;

  /** v10.5 Smart AI brain: Gemini/Groq/OpenAI plan, built-in fallback. */
  async function smartPlan(idea, body = {}) {
    const ai = aiSettings();
    let plan = v10.planChannel(idea, body);
    let brain = null;
    if (ai.smartBrain !== false) {
      brain = await v105.callAiBrain(idea, body).catch(() => null);
    }
    plan = v105.enhancePlan(plan, body, brain);
    if (ai.logoMaker === false) { plan.logoStyles = []; plan.bannerUrl = ''; }
    if (ai.nameWriter === false) { plan.nameOptions = [plan.name]; plan.tagline = ''; }
    if (ai.premiumBuilder === false) {
      plan.premium = { recommended: false, premiumOnly: false, reason: 'Premium builder off by admin', priceLabel: null, planDays: 30, freePreviewShows: 0 };
    }
    return plan;
  }
  const polishPlan = async (plan) => plan; // legacy name, smartPlan supersedes

  async function searchForTopic(topic, { count = 24, excludeVideoIds = [], minDurationSec = 0, skipShorts = true, skipLive = true, queries: givenQueries = null, minScore = 30 } = {}) {
    const queries = (givenQueries && givenQueries.length ? givenQueries : v10.expandQueries(topic)).slice(0, 6);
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
    const rankOpts = { limit: count, excludeVideoIds, minDurationSec, skipShorts, skipLive, minScore };
    return {
      shows: aiSettings().smartScoring === false
        ? v10.rankShows(all, topic, rankOpts)
        : v105.rankSmart(all, topic, rankOpts),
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
    scheduleTime: null, mediaType: v.episodeNumber ? 'episode' : 'show',
    seasonNumber: v.seasonNumber ?? v.series?.season ?? null,
    episodeNumber: v.episodeNumber ?? v.series?.episode ?? v.series?.part ?? null,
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
    if (!idea) throw fail(400, 'Tell Telnexa AI your channel idea, e.g. "gujarati bhajan morning"');
    const plan = await smartPlan(idea, req.body || {});
    const count = v10.clampInt(req.body?.count, 4, 50, 24);
    const { shows, warning } = await searchForTopic(plan.topic, { count, queries: plan.queries });
    if (aiSettings().premiumBuilder !== false && !plan.brainProvider) {
      plan.premium = v105.premiumSuggestion(plan, shows);
    }
    // Re-roll: rotate the ranked list so a fresh mix surfaces.
    const roll = v10.clampInt(req.body?.roll, 0, 20, 0);
    const rotated = roll && shows.length > 4
      ? [...shows.slice(roll % shows.length), ...shows.slice(0, roll % shows.length)] : shows;
    res.json({
      plan: { ...plan, logoUrl: plan.logoUrl },
      shows: rotated, warning,
      engine: plan.engine || 'builtin', engineLabel: engineLabel(), ai: v105.aiStatus(),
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
    const premiumChoice = body.premium && typeof body.premium === 'object' ? body.premium : plan.premium;
    const premiumOnly = aiSettings().premiumBuilder !== false && !!(body.premiumOnly ?? premiumChoice?.premiumOnly ?? premiumChoice?.recommended);
    if (premiumOnly && assertPremiumOnlyAllowed) assertPremiumOnlyAllowed(req, { premiumOnly: true });
    const logoStyle = (plan.logoStyles || []).find((x) => x.id === body.logoStyleId) || (plan.logoStyles || [])[0] || null;
    const channel = await store.createChannel({
      ownerId: req.user.id, name,
      description: v10.clean(body.description ?? plan.description, 400),
      logoUrl: body.logoUrl || logoStyle?.logoUrl || plan.logoUrl || v10.generatedLogo(name, plan.category),
      isPublic: !!body.isPublic, premiumOnly,
      category: v10.clean(body.category || plan.category, 40),
      programmingSettings: normalizeProgramming({ enabled: true, shuffle: true, dayparts: true,
        seriesOrder: aiSettings().seriesOrder !== false,
        ai: { tagline: v10.clean(body.tagline || plan.tagline, 90),
          bannerUrl: body.bannerUrl || logoStyle?.bannerUrl || plan.bannerUrl || '',
          logoStyleId: logoStyle?.id || null, tags: plan.tags || [], dayparts: plan.dayparts || [],
          languageMix: plan.languageMix || null, brainProvider: plan.brainProvider || null,
          premium: premiumOnly ? { priceLabel: premiumChoice?.priceLabel || null,
            planDays: premiumChoice?.planDays || 30,
            freePreviewShows: v10.clampInt(body.freePreviewShows ?? premiumChoice?.freePreviewShows, 0, 20, 3),
            freePreviewShowIds: [] } : null } }),
      logoOverlay: v81.normalizeLogoOverlay(logoStyle?.overlay || { enabled: true }),
    });
    const videos = Array.isArray(body.shows) ? body.shows.slice(0, 100) : [];
    const { added, batch } = await addShowsBatch(channel, videos, {
      source: 'ai-channel', userId: req.user.id, category: channel.category,
    });
    if (premiumOnly && added.length) {
      const ps = normalizeProgramming(channel.programmingSettings);
      const n = ps.ai?.premium?.freePreviewShows ?? 3;
      ps.ai.premium.freePreviewShowIds = added.slice(0, n).map((x) => x.id);
      await store.updateChannel(channel.id, { programmingSettings: ps });
      channel.programmingSettings = ps;
    }
    // Optional recurring top-up / weekly auto-refresh rule from creation.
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
        refreshEnabled: body.refreshEnabled !== false && aiSettings().autoRefresh !== false,
        refreshMode: body.refreshMode === 'auto' ? 'auto' : 'approve',
        lastRefreshAt: new Date().toISOString(),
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
      refreshEnabled: body.refreshEnabled !== false,
      refreshMode: body.refreshMode === 'auto' ? 'auto' : 'approve',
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
      // v10.5 weekly auto-refresh (quota-aware: same 6-hourly saver job,
      // one search batch per due channel per week).
      if (aiSettings().autoRefresh !== false && v105.refreshDue(rule)) {
        // eslint-disable-next-line no-await-in-loop
        const ch = await store.getChannel(rule.channelId).catch(() => null);
        if (ch) {
          try {
            // eslint-disable-next-line no-await-in-loop
            const preview = await refreshPreview(ch, rule);
            if (rule.refreshMode === 'auto') {
              // eslint-disable-next-line no-await-in-loop
              await applyRefresh(ch, rule, preview);
            } else {
              // eslint-disable-next-line no-await-in-loop
              await store.v8Create('ai_refresh_history', {
                channelId: ch.id, status: 'pending-approval', undone: false,
                removed: preview.plan.remove, addedIds: [],
                addedTitles: preview.plan.add.map((x) => x.title),
                summary: preview.plan.summary });
              // eslint-disable-next-line no-await-in-loop
              await store.v8Update('ai_autofill_rules', rule.id,
                { lastRefreshAt: new Date().toISOString() });
              io.to(`user:${ch.ownerId}`).emit('notification:youtube-sync', {
                title: `${ch.name}: AI refresh ready to approve`,
                message: `${ch.name}: AI refresh ready to approve`,
                body: preview.plan.summary, channelId: ch.id, url: '/studio' });
            }
            ran += 1;
          } catch (e) { console.error('[ai-refresh]', e.message); }
        }
      }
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


  /* ---------------- v10.5 logo/name/premium/refresh ---------------- */
  app.post('/api/ai/logo-maker', auth, wrap(async (req, res) => {
    guardAi('logoMaker'); await requireUploader(req);
    const name = v10.clean(req.body?.name, 60); if (!name) throw fail(400, 'Channel name is required');
    const category = v10.clean(req.body?.category, 40) || 'General';
    const styles = v105.logoStyles(name, category,
      v10.clean(req.body?.tagline, 90), v10.clampInt(req.body?.roll, 0, 20, 0));
    // v11.4.7: media/image generation routes to Gemini first.
    const img = await geminiImage.generateGeminiImage(
      geminiImage.logoPrompt(name, category), { kind: 'logo' });
    if (img.ok) styles.unshift({ id: 'gemini', label: 'Gemini AI logo', logoUrl: img.dataUrl, provider: 'gemini' });
    res.json({ styles, engineLabel: engineLabel(),
      mediaAi: geminiImage.mediaAiStatus().media,
      mediaMessage: img.ok ? 'Logo generated with Gemini.' : img.message });
  }));

  // v11.4.7: all image/media generation (logo/banner/poster) -> Gemini.
  app.post('/api/ai/image', auth, wrap(async (req, res) => {
    guardAi('logoMaker'); await requireUploader(req);
    const kind = ['logo', 'banner', 'poster', 'image'].includes(req.body?.kind) ? req.body.kind : 'image';
    const title = v10.clean(req.body?.title || req.body?.name, 120);
    const prompt = v10.clean(req.body?.prompt, 900)
      || (kind === 'logo' ? geminiImage.logoPrompt(title, req.body?.category)
        : geminiImage.bannerPrompt(title, v10.clean(req.body?.subtitle, 160)));
    if (!prompt || prompt.length < 8) throw fail(400, 'Give a title or image prompt');
    const img = await geminiImage.generateGeminiImage(prompt, { kind });
    if (!img.ok) {
      // Graceful fallback: built-in SVG logo/banner, flow never breaks.
      const fallback = kind === 'logo'
        ? v105.logoStyles(title || 'Telnexa', v10.clean(req.body?.category, 40) || 'General', '', 0)[0]?.logoUrl
        : v10.generatedLogo(title || 'Telnexa', req.body?.category || 'General');
      return res.json({ ok: false, provider: 'builtin', imageUrl: fallback,
        message: img.message, mediaAi: geminiImage.mediaAiStatus().media });
    }
    res.json({ ok: true, provider: 'gemini', model: img.model, cached: !!img.cached,
      imageUrl: img.dataUrl, message: 'Image generated with Gemini.',
      mediaAi: geminiImage.mediaAiStatus().media });
  }));

  app.post('/api/ai/name-writer', auth, wrap(async (req, res) => {
    guardAi('nameWriter'); await requireUploader(req);
    const idea = v10.clean(req.body?.idea || req.body?.name, 200);
    if (!idea) throw fail(400, 'Give an idea or channel name');
    const plan = await smartPlan(idea, req.body || {});
    res.json({ nameOptions: plan.nameOptions, tagline: plan.tagline,
      description: plan.description, tags: plan.tags, category: plan.category,
      premium: plan.premium, engine: plan.engine, engineLabel: engineLabel() });
  }));

  app.post('/api/channels/:id/ai-premium', auth, wrap(async (req, res) => {
    guardAi('premiumBuilder'); await requireUploader(req);
    await requireChannelRole(req.user.id, req.params.id, 'editor');
    const channel = await store.getChannel(req.params.id);
    if (!channel) throw fail(404, 'Channel not found');
    const shows = await store.listShows(channel.id);
    const scored = shows.map((sh) => ({ ...sh, aiScore: v105.scoreShow(sh, { keywords: [channel.category] }).score }));
    const suggestion = v105.premiumSuggestion(
      { name: channel.name, category: channel.category }, scored);
    if (!req.body?.apply) return res.json({ suggestion, channel: decorateChannel(channel, 'editor', req.user.id) });
    const premiumOnly = req.body.premiumOnly !== undefined ? !!req.body.premiumOnly : suggestion.premiumOnly;
    if (premiumOnly && assertPremiumOnlyAllowed) assertPremiumOnlyAllowed(req, { premiumOnly: true });
    const ps = normalizeProgramming(channel.programmingSettings);
    const freePreviewShows = v10.clampInt(req.body.freePreviewShows ?? suggestion.freePreviewShows, 0, 20, 3);
    ps.ai = { ...(ps.ai || {}), premium: premiumOnly ? {
      priceLabel: v10.clean(req.body.priceLabel || suggestion.priceLabel, 40),
      planDays: v10.clampInt(req.body.planDays ?? suggestion.planDays, 1, 366, 30),
      freePreviewShows, freePreviewShowIds: shows.slice(0, freePreviewShows).map((x) => x.id),
    } : null };
    const updated = await store.updateChannel(channel.id, { premiumOnly, programmingSettings: ps });
    await emitChannelUpdated(updated);
    return res.json({ suggestion, applied: true, premiumOnly,
      channel: decorateChannel(updated, 'editor', req.user.id),
      message: premiumOnly ? `Premium on — first ${freePreviewShows} show(s) free preview, rest locked.` : 'Channel is free for everyone.' });
  }));

  async function refreshPreview(channel, rule) {
    const existing = await store.listShows(channel.id);
    const topic = v10.detectTopic(rule?.topic || channel.name, {
      language: rule?.language, category: rule?.category || channel.category });
    const { shows: candidates, warning } = await searchForTopic(topic, {
      count: 25, excludeVideoIds: existing.map((x) => x.youtubeVideoId).filter(Boolean) });
    const plan = v105.refreshPlan(existing, candidates, { topic });
    return { existing, candidates, warning, plan };
  }

  async function applyRefresh(channel, rule, preview, { notify = true } = {}) {
    const removedSnapshots = preview.plan.remove.map((x) => ({ ...x }));
    for (const sh of preview.plan.remove) {
      // eslint-disable-next-line no-await-in-loop
      await store.deleteShow(sh.id).catch(() => {});
    }
    const { added, batch } = await addShowsBatch(channel, preview.plan.add, {
      source: 'ai-refresh', userId: rule?.ownerId || channel.ownerId, category: channel.category });
    const history = await store.v8Create('ai_refresh_history', {
      channelId: channel.id, status: 'applied', undone: false,
      removed: removedSnapshots, addedIds: added.map((x) => x.id),
      addedTitles: added.map((x) => x.title), summary: preview.plan.summary,
    });
    if (rule?.id) await store.v8Update('ai_autofill_rules', rule.id, {
      lastRefreshAt: new Date().toISOString(), lastRunAt: new Date().toISOString() });
    const shows = await store.listShows(channel.id);
    await emitShowUpdated(channel.id, { shows, added });
    if (notify) {
      const payload = { title: `${channel.name}: AI weekly refresh`,
        body: preview.plan.summary, url: '/studio' };
      io.to(`user:${channel.ownerId}`).emit('notification:youtube-sync',
        { ...payload, message: payload.title, channelId: channel.id });
      sendPushToUsers([channel.ownerId], payload, 'aiAdds', channel.id).catch(() => {});
    }
    return { added, batch, history, removed: removedSnapshots };
  }

  app.get('/api/channels/:id/ai-refresh', auth, wrap(async (req, res) => {
    await requireChannelRole(req.user.id, req.params.id, 'viewer');
    const history = (await store.v8List('ai_refresh_history'))
      .filter((h) => h.channelId === req.params.id).slice(0, 10);
    res.json({ rule: await ruleFor(req.params.id), history, engineLabel: engineLabel() });
  }));

  app.put('/api/channels/:id/ai-refresh', auth, wrap(async (req, res) => {
    guardAi('autoRefresh'); await requireUploader(req);
    await requireChannelRole(req.user.id, req.params.id, 'editor');
    const channel = await store.getChannel(req.params.id);
    if (!channel) throw fail(404, 'Channel not found');
    const patch = { refreshEnabled: req.body?.enabled !== false,
      refreshMode: req.body?.mode === 'auto' ? 'auto' : 'approve' };
    const existing = await ruleFor(channel.id);
    const rule = existing
      ? await store.v8Update('ai_autofill_rules', existing.id, patch)
      : await store.v8Create('ai_autofill_rules', {
        channelId: channel.id, ownerId: req.user.id, topic: channel.name,
        keywords: [], language: null, category: channel.category, count: 10,
        frequency: 'weekly', mode: 'approve', enabled: true,
        minDurationSec: 0, skipShorts: true, skipLive: true,
        seenVideoIds: [], lastRunAt: null, lastAddedCount: 0,
        lastRefreshAt: null, ...patch });
    res.json({ rule });
  }));

  app.post('/api/channels/:id/ai-refresh/preview', auth, wrap(async (req, res) => {
    guardAi('autoRefresh'); await requireUploader(req);
    await requireChannelRole(req.user.id, req.params.id, 'editor');
    const channel = await store.getChannel(req.params.id);
    if (!channel) throw fail(404, 'Channel not found');
    const preview = await refreshPreview(channel, await ruleFor(channel.id));
    res.json({ warning: preview.warning, summary: preview.plan.summary,
      remove: preview.plan.remove.map(publicShow), add: preview.plan.add,
      engineLabel: engineLabel() });
  }));

  app.post('/api/channels/:id/ai-refresh/run', auth, wrap(async (req, res) => {
    guardAi('autoRefresh'); await requireUploader(req);
    await requireChannelRole(req.user.id, req.params.id, 'editor');
    const channel = await store.getChannel(req.params.id);
    if (!channel) throw fail(404, 'Channel not found');
    const rule = await ruleFor(channel.id);
    const preview = await refreshPreview(channel, rule);
    const out = await applyRefresh(channel, rule, preview);
    res.json({ ok: true, removedCount: out.removed.length, addedCount: out.added.length,
      historyId: out.history.id, warning: preview.warning,
      message: `AI refresh done: removed ${out.removed.length}, added ${out.added.length}. Undo available.` });
  }));

  app.post('/api/channels/:id/ai-refresh/undo', auth, wrap(async (req, res) => {
    await requireUploader(req);
    await requireChannelRole(req.user.id, req.params.id, 'editor');
    const histories = (await store.v8List('ai_refresh_history'))
      .filter((h) => h.channelId === req.params.id && !h.undone && h.status === 'applied');
    const history = req.body?.historyId ? histories.find((h) => h.id === req.body.historyId) : histories[0];
    if (!history) throw fail(404, 'No AI refresh to undo');
    for (const sid of history.addedIds || []) {
      // eslint-disable-next-line no-await-in-loop
      await store.deleteShow(sid).catch(() => {});
    }
    let restored = 0;
    for (const snap of history.removed || []) {
      const { id, createdAt, ...fields } = snap;
      // eslint-disable-next-line no-await-in-loop
      await store.createShow({ ...fields, channelId: req.params.id }).catch(() => {});
      restored += 1;
    }
    await store.v8Update('ai_refresh_history', history.id, { undone: true });
    const shows = await store.listShows(req.params.id);
    await emitShowUpdated(req.params.id, { shows });
    res.json({ ok: true, restored, message: `Refresh undone — ${restored} show(s) restored.` });
  }));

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
    // v11.4.5: one batched query instead of up to 40 sequential ones.
    const searchChannels = channels.slice(0, 40);
    const byChannel = await store.listShowsForChannels(searchChannels.map((c) => c.id))
      .catch(() => new Map());
    for (const c of searchChannels) {
      shows.push(...(byChannel.get(c.id) || []).map((s) => ({ ...s, channelName: c.name })));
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
    const base = v10.describeChannel({ ...req.body, shows });
    const plan = v105.enhancePlan(v10.planChannel(req.body?.name || 'My Channel', req.body || {}), {});
    res.json({ ...base, nameOptions: plan.nameOptions, tagline: plan.tagline,
      tags: [...new Set([...(base.tags || []), ...(plan.tags || [])])].slice(0, 12),
      engineLabel: engineLabel() });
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
