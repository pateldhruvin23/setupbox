'use strict';
/**
 * v10.1 routes: AI what-to-watch chat, subtitle translate, channel
 * health, best-time poster, title fixer, duplicate/broken checker,
 * playlist-to-channel, AI staff scheduler.
 * Built-in Telnexa AI — no AI key required. Optional
 * OPENAI_API_KEY / TRANSLATE_API_URL only enhance translation.
 */
const v10 = require('./v10');
const v101 = require('./v101');
const tz = require('./timezone');
const { normalizeProgramming } = require('./programming');
const { hasPermission } = require('./permissions');
const { youtubeId, parsePlaylistId, parseIsoDuration } = require('./youtube');
const { fetchLatestUploads } = require('./ytSync');
const { safeFetch } = require('./security'); // v11.4 SSRF guard

function createAiV101(deps) {
  const {
    app, store, io, auth, wrap, fail, adminV8, staffUser,
    isSuperAdmin, isStaff, requireUploader, decorateChannel,
    emitShowUpdated, emitChannelUpdated, requireChannelRole,
    assertLimit, logAdmin, publicShow, fetchPlaylistVideos,
    resolveYoutubeChannel, sendPushToUsers,
  } = deps;

  const aiSettings = () => adminV8.settings().ai || { enabled: true };
  function guardAi(feature) {
    const ai = aiSettings();
    if (ai.enabled === false || (feature && ai[feature] === false)) {
      throw fail(403, 'This AI feature is turned off by the admin', 'feature_disabled');
    }
  }
  const engineLabel = () => (process.env.OPENAI_API_KEY
    ? 'Telnexa AI (built-in + AI polish)' : 'Telnexa AI (built-in)');

  async function editorChannel(req, channelId) {
    await requireUploader(req);
    await requireChannelRole(req.user.id, channelId, 'editor');
    const channel = await store.getChannel(channelId);
    if (!channel) throw fail(404, 'Channel not found');
    return channel;
  }

  /* ============ 2. AI what-to-watch chat ============ */
  app.post('/api/ai/what-to-watch', auth, wrap(async (req, res) => {
    guardAi('whatToWatch');
    const message = v10.clean(req.body?.message, 300);
    if (!message) throw fail(400, 'Tell me what you feel like watching');
    const intent = v101.parseWatchRequest(message, req.body?.context || {});
    const mine = await store.listChannelsForUser(req.user.id);
    const pub = await store.listPublicChannels('').catch(() => []);
    const mineIds = new Set(mine.map((c) => c.id));
    const all = [...new Map([...mine, ...pub].map((c) => [c.id, c])).values()].slice(0, 60);
    const entries = [];
    // v11.4.5: one batched query instead of up to 60 sequential ones.
    const byChannel = await store.listShowsForChannels(all.map((c) => c.id))
      .catch(() => new Map());
    for (const c of all) {
      const shows = byChannel.get(c.id) || [];
      if (shows.length) entries.push({ channel: c, shows, inLineup: mineIds.has(c.id) });
    }
    const hour = tz.zonedParts(new Date()).hour;
    const { picks, reply } = v101.rankWatch({ channels: entries, intent, hour });
    res.json({
      reply, intent, engineLabel: engineLabel(),
      picks: picks.map((p) => ({
        channel: decorateChannel(p.channel, p.channel.myRole || null, req.user.id),
        show: publicShow(p.show), why: p.why, inLineup: p.inLineup, score: p.score,
      })),
      suggestions: ['Something light for family tonight', 'Bachon ke liye cartoon',
        'Devotional morning', 'Shorter', 'Gujarati only', 'Not comedy'],
    });
  }));

  /* ============ 5. AI subtitles translate ============ */
  const translateCache = new Map();
  async function translateText(text, target, source = 'en') {
    const cleanText = String(text || '').trim().slice(0, 500);
    if (!cleanText || target === source) return cleanText;
    const cacheKey = `${source}|${target}|${cleanText}`;
    if (translateCache.has(cacheKey)) return translateCache.get(cacheKey);
    let out = null;
    const timeoutFetch = async (url, opts = {}, ms = 6000) => {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), ms);
      try { return await fetch(url, { ...opts, signal: ctrl.signal }); }
      finally { clearTimeout(timer); }
    };
    // 1) Admin-configured LibreTranslate-compatible endpoint.
    if (!out && process.env.TRANSLATE_API_URL) {
      try {
        const r = await timeoutFetch(process.env.TRANSLATE_API_URL, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ q: cleanText, source, target, format: 'text' }),
        });
        if (r.ok) out = (await r.json())?.translatedText || null;
      } catch { /* fall through */ }
    }
    // 2) Optional OpenAI-compatible polish/translate.
    if (!out && process.env.OPENAI_API_KEY) {
      try {
        const base = String(process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, '');
        const langName = { en: 'English', hi: 'Hindi', gu: 'Gujarati' }[target] || target;
        const r = await timeoutFetch(`${base}/chat/completions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.OPENAI_API_KEY}` },
          body: JSON.stringify({
            model: process.env.OPENAI_MODEL || 'gpt-4o-mini', max_tokens: 300,
            messages: [
              { role: 'system', content: `Translate the subtitle line to ${langName}. Reply with the translation only.` },
              { role: 'user', content: cleanText },
            ],
          }),
        });
        if (r.ok) out = (await r.json())?.choices?.[0]?.message?.content?.trim() || null;
      } catch { /* fall through */ }
    }
    // 3) Free keyless MyMemory endpoint.
    if (!out) {
      try {
        const r = await timeoutFetch(
          `https://api.mymemory.translated.net/get?q=${encodeURIComponent(cleanText)}&langpair=${source}|${target}`,
        );
        if (r.ok) {
          const data = await r.json();
          const t = data?.responseData?.translatedText;
          if (t && !/QUERY LENGTH LIMIT|INVALID/i.test(t)) out = t;
        }
      } catch { /* fall through */ }
    }
    if (!out) {
      throw fail(502, 'Translation service is unavailable right now — showing original subtitles. Try again in a bit, or ask the admin to set TRANSLATE_API_URL.', 'translate_unavailable');
    }
    if (translateCache.size > 2000) translateCache.clear();
    translateCache.set(cacheKey, out);
    return out;
  }

  app.post('/api/ai/subtitles/translate', auth, wrap(async (req, res) => {
    guardAi('subtitles');
    const target = v101.normalizeSubtitleLang(req.body?.target, 'en');
    const source = v101.normalizeSubtitleLang(req.body?.source, 'en');
    const texts = (Array.isArray(req.body?.texts) ? req.body.texts : [req.body?.text])
      .filter((t) => typeof t === 'string').slice(0, 50);
    if (!texts.length) throw fail(400, 'Send text or texts[] to translate');
    const out = [];
    for (const t of texts) {
      // eslint-disable-next-line no-await-in-loop
      out.push(await translateText(t, target, source === 'off' ? 'en' : source));
    }
    res.json({ target, source, texts: out, engineLabel: engineLabel() });
  }));

  app.get('/api/me/subtitle-lang', auth, wrap(async (req, res) => {
    res.json({
      subtitleLang: v101.normalizeSubtitleLang(req.dbUser.staffMeta?.subtitleLang),
      languages: v101.SUBTITLE_LANGS,
    });
  }));
  app.patch('/api/me/subtitle-lang', auth, wrap(async (req, res) => {
    guardAi('subtitles');
    const subtitleLang = v101.normalizeSubtitleLang(req.body?.subtitleLang ?? req.body?.lang);
    await store.updateUser(req.user.id, {
      staffMeta: { ...(req.dbUser.staffMeta || {}), subtitleLang },
      captionsEnabled: subtitleLang !== 'off',
    });
    res.json({ subtitleLang });
  }));

  /** Studio: subtitle file/link per show (upload = data URL of VTT/SRT text). */
  app.patch('/api/channels/:id/shows/:showId/subtitle', auth, wrap(async (req, res) => {
    guardAi('subtitles');
    await editorChannel(req, req.params.id);
    const show = await store.getShow(req.params.showId);
    if (!show || show.channelId !== req.params.id) throw fail(404, 'Show not found');
    const subtitleUrl = String(req.body?.subtitleUrl ?? '').trim();
    if (subtitleUrl.length > 1500000) throw fail(400, 'Subtitle file is too large (max ~1MB of text)');
    if (subtitleUrl && !/^(https?:\/\/|data:text\/(vtt|plain|x-subrip)[;,])/i.test(subtitleUrl)) {
      throw fail(400, 'Subtitle must be an https link to a .vtt/.srt file, or an uploaded subtitle file');
    }
    if (subtitleUrl.startsWith('data:')) {
      const text = Buffer.from(subtitleUrl.split(',')[1] || '', 'base64').toString('utf8');
      if (!v101.parseSubtitles(text).length) {
        throw fail(400, 'That file has no readable subtitle cues — upload a .vtt or .srt file');
      }
    }
    const subtitleLang = v101.normalizeSubtitleLang(req.body?.subtitleLang, 'en');
    const updated = await store.updateShow(show.id, { subtitleUrl, subtitleLang });
    await emitShowUpdated(req.params.id, { show: updated });
    res.json({ show: publicShow(updated) });
  }));

  async function loadSubtitleCues(show) {
    const url = show.subtitleUrl || '';
    if (!url) return null;
    let text = '';
    if (url.startsWith('data:')) {
      text = Buffer.from(url.split(',')[1] || '', 'base64').toString('utf8');
    } else {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 8000);
      try {
        const r = await safeFetch(url, { signal: ctrl.signal });
        if (!r.ok) throw fail(502, `Subtitle link returned ${r.status}`);
        text = (await r.text()).slice(0, 2000000);
      } catch (e) {
        if (e.status) throw e;
        throw fail(502, 'Could not fetch the subtitle file from its link');
      } finally { clearTimeout(timer); }
    }
    return v101.parseSubtitles(text);
  }

  app.get('/api/shows/:id/subtitles', auth, wrap(async (req, res) => {
    guardAi('subtitles');
    const show = await store.getShow(req.params.id);
    if (!show) throw fail(404, 'Show not found');
    const channel = await store.getChannel(show.channelId);
    if (!channel?.isPublic) await requireChannelRole(req.user.id, show.channelId, 'viewer');
    const target = v101.normalizeSubtitleLang(req.query.lang, 'en');
    const sourceLang = v101.normalizeSubtitleLang(show.subtitleLang, 'en');
    const cues = await loadSubtitleCues(show);
    if (!cues || !cues.length) {
      return res.json({
        cues: [], target, sourceLang, translated: false,
        note: show.sourceType === 'youtube'
          ? 'No subtitle file on this show. YouTube captions (if the video has them) show in your chosen language where YouTube allows; Telnexa overlay translation needs a subtitle file added in Studio.'
          : 'No subtitle file on this show yet — the uploader can add a .vtt/.srt file or link in Studio.',
      });
    }
    if (target === 'off' || target === sourceLang) {
      return res.json({ cues, target, sourceLang, translated: false });
    }
    // Translate in small batches; on failure return originals + note.
    try {
      const translated = [];
      for (let i = 0; i < cues.length; i += 25) {
        const batch = cues.slice(i, i + 25);
        // eslint-disable-next-line no-await-in-loop
        const texts = await Promise.all(
          batch.map((c) => translateText(c.text, target, sourceLang === 'off' ? 'en' : sourceLang)),
        );
        batch.forEach((c, j) => translated.push({ ...c, text: texts[j] }));
      }
      return res.json({ cues: translated, target, sourceLang, translated: true });
    } catch (e) {
      return res.json({
        cues, target, sourceLang, translated: false,
        note: e.message || 'Translation unavailable — showing original subtitles.',
      });
    }
  }));

  /* ============ 9. AI channel health score ============ */
  async function healthFor(channel) {
    const shows = await store.listShows(channel.id).catch(() => []);
    const lastCheck = (await store.v8List('ai_link_checks').catch(() => []))
      .find((r) => r.channelId === channel.id);
    return v101.channelHealth(channel, shows, {
      brokenCount: lastCheck ? (lastCheck.summary?.broken || 0) : undefined,
    });
  }
  app.get('/api/channels/:id/ai-health', auth, wrap(async (req, res) => {
    guardAi('channelHealth');
    const channel = await editorChannel(req, req.params.id);
    res.json({ health: await healthFor(channel), engineLabel: engineLabel() });
  }));
  app.post('/api/channels/:id/ai-health/fix', auth, wrap(async (req, res) => {
    guardAi('channelHealth');
    const channel = await editorChannel(req, req.params.id);
    const fix = v10.clean(req.body?.fix, 40);
    const shows = await store.listShows(channel.id);
    let message = '';
    if (fix === 'ai-description') {
      const { description } = v10.describeChannel({
        name: channel.name, category: channel.category, shows,
      });
      const patch = { description };
      if (!channel.category || channel.category === 'General') {
        patch.category = v10.detectTopic(`${channel.name} ${shows.map((s) => s.title).join(' ')}`).category;
      }
      await store.updateChannel(channel.id, patch);
      message = 'AI description (and category) applied.';
    } else if (fix === 'add-logo') {
      await store.updateChannel(channel.id, {
        logoUrl: v10.generatedLogo(channel.name, channel.category),
      });
      message = 'Generated logo applied — upload your own any time in Studio.';
    } else if (fix === 'enable-247') {
      await store.updateChannel(channel.id, {
        programmingSettings: normalizeProgramming({ enabled: true }, channel.programmingSettings),
      });
      message = '24/7 auto programming on — schedule gaps are filled automatically.';
    } else if (fix === 'logo-overlay') {
      const overlay = { ...(channel.logoOverlay || {}), enabled: true };
      await store.updateChannel(channel.id, { logoOverlay: overlay });
      message = 'Logo on video turned on for this channel.';
    } else if (fix === 'dedupe') {
      const groups = v101.findDuplicates(shows);
      let removed = 0;
      for (const g of groups) {
        for (const s of g.shows) {
          if (s.id === g.keepId) continue;
          // eslint-disable-next-line no-await-in-loop
          await store.deleteShow(s.id); removed += 1;
        }
      }
      message = removed ? `Removed ${removed} duplicate show(s).` : 'No duplicates found.';
    } else {
      throw fail(400, 'Unknown fix — use AI Auto-fill / link checker for show fixes');
    }
    const updated = await store.getChannel(channel.id);
    await emitChannelUpdated(updated);
    res.json({ message, health: await healthFor(updated) });
  }));
  app.get('/api/admin/ai/channel-health', auth, wrap(async (req, res) => {
    guardAi('channelHealth');
    const me = staffUser(req);
    if (!isSuperAdmin(me) && !hasPermission(me, 'channels.view')) {
      throw fail(403, 'You do not have permission: channels.view', 'permission_denied');
    }
    const channels = await store.listAllChannels('').catch(() => []);
    const rows = [];
    for (const c of channels.slice(0, 200)) {
      // eslint-disable-next-line no-await-in-loop
      rows.push({ ...(await healthFor(c)), ownerEmail: c.ownerEmail || '' });
    }
    rows.sort((a, b) => a.score - b.score);
    res.json({ channels: rows, engineLabel: engineLabel() });
  }));

  /* ============ 10. AI best-time poster ============ */
  async function bestTimeFor(channel) {
    const shows = await store.listShows(channel.id).catch(() => []);
    const since = new Date(Date.now() - 90 * 86400000);
    let events = await store.listAnalyticsEvents({ since, channelId: channel.id }).catch(() => []);
    if (events.filter((e) => e.type === 'play').length < 20) {
      // Fall back to category-wide viewing so new channels still learn.
      const all = await store.listAnalyticsEvents({ since }).catch(() => []);
      const sameCat = new Set((await store.listAllChannels('').catch(() => []))
        .filter((c) => (c.category || 'General') === (channel.category || 'General'))
        .map((c) => c.id));
      const catEvents = all.filter((e) => sameCat.has(e.channelId));
      if (catEvents.length > events.length) events = catEvents;
    }
    return v101.bestTimes({
      category: channel.category || 'General', events, shows,
      hourOf: (d) => tz.zonedParts(d).hour,
    });
  }
  app.get('/api/channels/:id/ai-best-time', auth, wrap(async (req, res) => {
    guardAi('bestTime');
    const channel = await editorChannel(req, req.params.id);
    res.json({ ...(await bestTimeFor(channel)), engineLabel: engineLabel() });
  }));
  app.post('/api/channels/:id/ai-best-time/apply', auth, wrap(async (req, res) => {
    guardAi('bestTime');
    const channel = await editorChannel(req, req.params.id);
    const plan = await bestTimeFor(channel);
    const pins = plan.suggestions.filter((s) => s.showId)
      .map((s) => ({ showId: s.showId, time: s.time, days: null }));
    if (!pins.length) throw fail(400, 'Add some shows first, then apply best times');
    const updated = await store.updateChannel(channel.id, {
      programmingSettings: normalizeProgramming(
        { enabled: true, pins }, channel.programmingSettings),
    });
    await emitChannelUpdated(updated);
    res.json({
      ...plan, applied: true, pins,
      message: `Pinned shows at ${pins.map((p) => p.time).join(', ')} — 24/7 fills the rest.`,
    });
  }));

  /* ============ 11. AI title fixer ============ */
  app.get('/api/channels/:id/ai-title-fixes', auth, wrap(async (req, res) => {
    guardAi('titleFixer');
    await editorChannel(req, req.params.id);
    const shows = await store.listShows(req.params.id);
    const batches = (await store.v8List('ai_title_batches').catch(() => []))
      .filter((b) => b.channelId === req.params.id && !b.undone);
    res.json({
      fixes: v101.titleFixes(shows), totalShows: shows.length,
      lastBatchId: batches[0]?.id || null, engineLabel: engineLabel(),
    });
  }));
  app.post('/api/channels/:id/ai-title-fixes/apply', auth, wrap(async (req, res) => {
    guardAi('titleFixer');
    await editorChannel(req, req.params.id);
    const shows = await store.listShows(req.params.id);
    const wanted = Array.isArray(req.body?.showIds) && req.body.showIds.length
      ? new Set(req.body.showIds) : null;
    const fixes = v101.titleFixes(shows).filter((f) => !wanted || wanted.has(f.showId));
    if (!fixes.length) return res.json({ applied: 0, message: 'Titles already look clean.' });
    for (const f of fixes) {
      // eslint-disable-next-line no-await-in-loop
      await store.updateShow(f.showId, { title: f.to });
    }
    const batch = await store.v8Create('ai_title_batches', {
      channelId: req.params.id, userId: req.user.id, undone: false,
      changes: fixes.map((f) => ({ showId: f.showId, from: f.from, to: f.to })),
    });
    await emitShowUpdated(req.params.id, { shows: await store.listShows(req.params.id) });
    return res.json({
      applied: fixes.length, batchId: batch.id,
      message: `Cleaned ${fixes.length} title(s). Undo is available.`,
    });
  }));
  app.post('/api/channels/:id/ai-title-fixes/undo', auth, wrap(async (req, res) => {
    guardAi('titleFixer');
    await editorChannel(req, req.params.id);
    const batches = (await store.v8List('ai_title_batches').catch(() => []))
      .filter((b) => b.channelId === req.params.id && !b.undone);
    const batch = req.body?.batchId
      ? batches.find((b) => b.id === req.body.batchId) : batches[0];
    if (!batch) throw fail(404, 'No title-fix batch to undo');
    for (const change of batch.changes || []) {
      // eslint-disable-next-line no-await-in-loop
      await store.updateShow(change.showId, { title: change.from }).catch(() => null);
    }
    await store.v8Update('ai_title_batches', batch.id, { undone: true });
    await emitShowUpdated(req.params.id, { shows: await store.listShows(req.params.id) });
    res.json({ undone: (batch.changes || []).length, message: 'Original titles restored.' });
  }));

  /* ============ 12. AI duplicate + broken link checker ============ */
  async function checkYoutubeIds(ids) {
    // Returns Map videoId -> {exists, durationSec, status}
    const out = new Map();
    const unique = [...new Set(ids.filter(Boolean))];
    if (!unique.length) return out;
    if (process.env.YOUTUBE_API_KEY) {
      for (let i = 0; i < unique.length; i += 50) {
        const batch = unique.slice(i, i + 50);
        try {
          // eslint-disable-next-line no-await-in-loop
          const r = await fetch(`https://www.googleapis.com/youtube/v3/videos?part=status,contentDetails&id=${batch.join(',')}&key=${process.env.YOUTUBE_API_KEY}`);
          if (!r.ok) throw new Error(`YouTube API ${r.status}`);
          // eslint-disable-next-line no-await-in-loop
          const data = await r.json();
          const found = new Map((data.items || []).map((v) => [v.id, v]));
          for (const id of batch) {
            const v = found.get(id);
            out.set(id, v ? {
              exists: v.status?.privacyStatus !== 'private',
              privacy: v.status?.privacyStatus || 'public',
              durationSec: parseIsoDuration(v.contentDetails?.duration),
            } : { exists: false, privacy: 'deleted', durationSec: null });
          }
        } catch {
          for (const id of batch) if (!out.has(id)) out.set(id, { exists: null });
        }
      }
      return out;
    }
    // No key: oEmbed tells us public vs private/deleted (capped).
    for (const id of unique.slice(0, 50)) {
      try {
        // eslint-disable-next-line no-await-in-loop
        const r = await fetch(`https://www.youtube.com/oembed?url=${encodeURIComponent(`https://www.youtube.com/watch?v=${id}`)}&format=json`);
        out.set(id, { exists: r.ok, privacy: r.ok ? 'public' : 'private-or-deleted', durationSec: null });
      } catch { out.set(id, { exists: null }); }
    }
    return out;
  }

  async function runLinkCheck(channel, userId) {
    const shows = await store.listShows(channel.id);
    const issues = [];
    const duplicates = v101.findDuplicates(shows);
    for (const g of duplicates) {
      for (const s of g.shows) {
        if (s.id === g.keepId) continue;
        issues.push({
          showId: s.id, title: s.title, kind: 'duplicate',
          detail: g.reason, action: 'remove',
        });
      }
    }
    const ytShows = shows.filter((s) => s.youtubeVideoId);
    const yt = await checkYoutubeIds(ytShows.map((s) => s.youtubeVideoId));
    for (const s of ytShows) {
      const info = yt.get(s.youtubeVideoId);
      if (!info || info.exists === null) continue;
      if (!info.exists) {
        issues.push({
          showId: s.id, title: s.title, kind: 'broken',
          detail: info.privacy === 'private'
            ? 'YouTube video is private — viewers cannot play it'
            : 'YouTube video deleted or unavailable',
          action: 'remove',
        });
      } else if (info.durationSec && (!s.durationSec
        || Math.abs(info.durationSec - s.durationSec) > 60)) {
        issues.push({
          showId: s.id, title: s.title, kind: 'duration',
          detail: `Duration ${s.durationSec ? `${Math.round(s.durationSec / 60)} min` : 'missing'} → real ${Math.round(info.durationSec / 60)} min`,
          action: 'repair-duration', repairDurationSec: info.durationSec,
        });
      }
    }
    // Custom sources: HEAD check (https only, capped, short timeout).
    const custom = shows.filter((s) => !s.youtubeVideoId && s.sourceUrl
      && /^https?:\/\//i.test(s.sourceUrl)).slice(0, 30);
    for (const s of custom) {
      try {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 5000);
        // eslint-disable-next-line no-await-in-loop
        const r = await safeFetch(s.sourceUrl, { method: 'HEAD', signal: ctrl.signal });
        clearTimeout(timer);
        if (r.status === 404 || r.status === 410) {
          issues.push({
            showId: s.id, title: s.title, kind: 'broken',
            detail: `Custom source link is dead (HTTP ${r.status})`, action: 'remove',
          });
        }
      } catch { /* unreachable != proven dead; do not flag */ }
    }
    for (const s of shows) {
      if (!s.youtubeVideoId && !s.sourceUrl) {
        issues.push({
          showId: s.id, title: s.title, kind: 'broken',
          detail: 'Show has no video source at all', action: 'remove',
        });
      }
    }
    const summary = {
      totalShows: shows.length,
      duplicates: issues.filter((i) => i.kind === 'duplicate').length,
      broken: issues.filter((i) => i.kind === 'broken').length,
      durations: issues.filter((i) => i.kind === 'duration').length,
      checkedWith: process.env.YOUTUBE_API_KEY ? 'YouTube API' : 'YouTube oEmbed (no API key)',
    };
    const report = await store.v8Create('ai_link_checks', {
      channelId: channel.id, channelName: channel.name, userId,
      checkedAt: new Date().toISOString(), issues, duplicates, summary,
    });
    return report;
  }

  app.post('/api/channels/:id/ai-link-check', auth, wrap(async (req, res) => {
    guardAi('linkChecker');
    const channel = await editorChannel(req, req.params.id);
    const report = await runLinkCheck(channel, req.user.id);
    res.json({ report, engineLabel: engineLabel() });
  }));
  app.get('/api/channels/:id/ai-link-check', auth, wrap(async (req, res) => {
    guardAi('linkChecker');
    await editorChannel(req, req.params.id);
    const report = (await store.v8List('ai_link_checks').catch(() => []))
      .find((r) => r.channelId === req.params.id) || null;
    res.json({ report });
  }));
  app.post('/api/ai/link-check/mine', auth, wrap(async (req, res) => {
    guardAi('linkChecker');
    await requireUploader(req);
    const mine = (await store.listChannelsForUser(req.user.id))
      .filter((c) => ['owner', 'editor'].includes(c.myRole));
    const reports = [];
    for (const c of mine.slice(0, 20)) {
      // eslint-disable-next-line no-await-in-loop
      reports.push(await runLinkCheck(c, req.user.id));
    }
    res.json({ reports, engineLabel: engineLabel() });
  }));
  app.post('/api/channels/:id/ai-link-check/fix', auth, wrap(async (req, res) => {
    guardAi('linkChecker');
    await editorChannel(req, req.params.id);
    const report = (await store.v8List('ai_link_checks').catch(() => []))
      .find((r) => r.channelId === req.params.id);
    if (!report) throw fail(404, 'Run the checker first');
    const action = v10.clean(req.body?.action, 30); // remove | repair-duration | all
    const wanted = Array.isArray(req.body?.showIds) && req.body.showIds.length
      ? new Set(req.body.showIds) : null;
    let removed = 0; let repaired = 0;
    for (const issue of report.issues || []) {
      if (wanted && !wanted.has(issue.showId)) continue;
      if ((action === 'remove' || action === 'all') && issue.action === 'remove') {
        // eslint-disable-next-line no-await-in-loop
        await store.deleteShow(issue.showId).catch(() => null);
        removed += 1;
      } else if ((action === 'repair-duration' || action === 'all')
        && issue.action === 'repair-duration' && issue.repairDurationSec) {
        // eslint-disable-next-line no-await-in-loop
        await store.updateShow(issue.showId, { durationSec: issue.repairDurationSec }).catch(() => null);
        repaired += 1;
      }
    }
    await emitShowUpdated(req.params.id, { shows: await store.listShows(req.params.id) });
    res.json({
      removed, repaired,
      message: `Removed ${removed} broken/duplicate show(s), repaired ${repaired} duration(s). Re-run the checker to confirm.`,
    });
  }));

  /** Weekly auto-check for channels whose owner opted in (meta flag
   *  via Studio toggle stored on the channel programming settings is
   *  overkill — checks every uploader channel weekly, notifies owner
   *  only when issues are found, respecting notification prefs). */
  async function runWeeklyLinkChecks() {
    if (aiSettings().enabled === false || aiSettings().linkChecker === false) return 0;
    const channels = await store.listAllChannels('').catch(() => []);
    const lastChecks = await store.v8List('ai_link_checks').catch(() => []);
    const lastByChannel = new Map();
    for (const r of lastChecks) {
      if (!lastByChannel.has(r.channelId)) lastByChannel.set(r.channelId, r);
    }
    let ran = 0;
    for (const channel of channels.slice(0, 100)) {
      const last = lastByChannel.get(channel.id);
      const age = last ? Date.now() - new Date(last.checkedAt || last.createdAt).getTime() : Infinity;
      if (age < 7 * 86400000) continue;
      // eslint-disable-next-line no-await-in-loop
      const report = await runLinkCheck(channel, channel.ownerId).catch(() => null);
      if (!report) continue;
      ran += 1;
      const total = report.summary.duplicates + report.summary.broken + report.summary.durations;
      if (total > 0 && channel.ownerId) {
        const owner = await store.findUserById(channel.ownerId).catch(() => null);
        if (owner && v10.shouldNotify(owner.notificationPrefs, 'aiAdds', channel.id)) {
          io.to(`user:${owner.id}`).emit('notification:ai', {
            title: `AI checker: ${channel.name}`,
            body: `${total} issue(s) found — duplicates, broken or wrong durations. Open Studio to fix in one tap.`,
            url: '/studio',
          });
          await sendPushToUsers([owner.id], {
            title: `AI checker: ${channel.name}`,
            body: `${total} issue(s) found. Open Studio to fix.`, url: '/studio',
          }, 'aiAdds', channel.id).catch(() => null);
        }
      }
    }
    return ran;
  }

  /* ============ 13. AI playlist-to-channel ============ */
  async function videosFromInput(input) {
    const text = String(input || '').trim();
    if (!text) throw fail(400, 'Paste a playlist link, channel @handle, or video links');
    const lines = text.split(/[\s,]+/).filter(Boolean);
    const ids = [...new Set(lines.map((l) => youtubeId(l)).filter(Boolean))];
    // A list of video links (2+ ids, or single watch link).
    if (ids.length >= 2 || (ids.length === 1 && !parsePlaylistId(text))) {
      if (!process.env.YOUTUBE_API_KEY) {
        // oEmbed titles, keyless.
        const videos = [];
        for (const id of ids.slice(0, 50)) {
          let title = `YouTube ${id}`;
          try {
            // eslint-disable-next-line no-await-in-loop
            const r = await fetch(`https://www.youtube.com/oembed?url=${encodeURIComponent(`https://www.youtube.com/watch?v=${id}`)}&format=json`);
            if (r.ok) title = (await r.json())?.title || title;
          } catch { /* keep fallback title */ }
          videos.push({ videoId: id, title, durationSec: null });
        }
        return { videos, source: 'links' };
      }
      const videos = [];
      for (let i = 0; i < ids.length; i += 50) {
        const batch = ids.slice(i, i + 50);
        // eslint-disable-next-line no-await-in-loop
        const r = await fetch(`https://www.googleapis.com/youtube/v3/videos?part=snippet,contentDetails&id=${batch.join(',')}&key=${process.env.YOUTUBE_API_KEY}`);
        if (!r.ok) throw fail(502, 'YouTube API error fetching those videos');
        // eslint-disable-next-line no-await-in-loop
        const data = await r.json();
        for (const v of data.items || []) {
          videos.push({
            videoId: v.id, title: v.snippet?.title || `YouTube ${v.id}`,
            channelTitle: v.snippet?.channelTitle || '',
            durationSec: parseIsoDuration(v.contentDetails?.duration),
            thumbnail: v.snippet?.thumbnails?.medium?.url || '',
          });
        }
      }
      return { videos, source: 'links' };
    }
    const playlistId = parsePlaylistId(text);
    if (playlistId) {
      if (!process.env.YOUTUBE_API_KEY) {
        throw fail(501, 'Playlist import needs YOUTUBE_API_KEY on the server — or paste the individual video links instead.', 'youtube_key_missing');
      }
      const items = await fetchPlaylistVideos(playlistId);
      return {
        source: 'playlist',
        videos: items.map((v) => ({
          videoId: v.youtube_video_id, title: v.title,
          durationSec: v.duration_sec ?? null, thumbnail: v.thumbnail,
        })),
      };
    }
    // Channel @handle / URL / UC id.
    const resolved = await resolveYoutubeChannel(text);
    const channelId = resolved.channelId || resolved.youtube_channel_id;
    if (!channelId) throw fail(404, 'Could not find that YouTube channel');
    if (process.env.YOUTUBE_API_KEY && /^UC[\w-]{22}$/.test(channelId)) {
      try {
        const items = await fetchPlaylistVideos(`UU${channelId.slice(2)}`);
        return {
          source: 'channel',
          videos: items.map((v) => ({
            videoId: v.youtube_video_id, title: v.title,
            durationSec: v.duration_sec ?? null, thumbnail: v.thumbnail,
          })),
        };
      } catch { /* fall back to latest uploads */ }
    }
    const latest = await fetchLatestUploads({ youtubeChannelId: channelId, uploadsPlaylistId: null });
    const videos = (latest.videos || []).map((v) => ({
      videoId: v.videoId || v.youtube_video_id, title: v.title,
      durationSec: v.durationSec ?? v.duration_sec ?? null,
      thumbnail: v.thumbnail || '',
    })).filter((v) => v.videoId);
    if (!videos.length) throw fail(400, 'No public videos found for that channel');
    return { videos, source: 'channel' };
  }

  app.post('/api/ai/playlist-channels/preview', auth, wrap(async (req, res) => {
    guardAi('playlistChannels');
    await requireUploader(req);
    const { videos, source } = await videosFromInput(req.body?.input);
    const proposals = v101.groupVideos(videos);
    res.json({
      source, totalVideos: videos.length, proposals, engineLabel: engineLabel(),
      note: 'AI grouped by topic, language and length. Pick the channels to create — 24/7 programming and logo overlay switch on automatically.',
    });
  }));
  app.post('/api/ai/playlist-channels/create', auth, wrap(async (req, res) => {
    guardAi('playlistChannels');
    await requireUploader(req);
    const proposals = Array.isArray(req.body?.proposals) ? req.body.proposals.slice(0, 8) : [];
    if (!proposals.length) throw fail(400, 'Pick at least one channel proposal');
    const mine = await store.listChannelsForUser(req.user.id);
    assertLimit('channels', mine.filter((c) => c.myRole === 'owner').length, req);
    const created = [];
    for (const p of proposals) {
      const name = v10.clean(p.name, 80) || 'AI Channel';
      // eslint-disable-next-line no-await-in-loop
      const channel = await store.createChannel({
        ownerId: req.user.id, name,
        description: v10.clean(p.description, 400),
        logoUrl: String(p.logoUrl || '').startsWith('data:image/svg')
          ? p.logoUrl : v10.generatedLogo(name, p.category),
        isPublic: !!req.body?.isPublic,
        category: v10.clean(p.category, 40) || 'General',
        programmingSettings: normalizeProgramming({ enabled: true, shuffle: true, noRepeatHours: 2 }),
        logoOverlay: { enabled: true, position: 'top-right', sizePct: 6, opacity: 0.92, pill: true },
      });
      const seen = new Set();
      let order = 0;
      for (const v of (p.videos || []).slice(0, 100)) {
        const videoId = v.videoId || v.youtube_video_id;
        if (!videoId || seen.has(videoId)) continue;
        seen.add(videoId);
        // eslint-disable-next-line no-await-in-loop
        await store.createShow({
          channelId: channel.id,
          title: v10.clean(v.title, 300) || 'Untitled show',
          youtubeVideoId: videoId,
          youtubeUrl: `https://www.youtube.com/watch?v=${videoId}`,
          sourceType: 'youtube', sourceUrl: '',
          posterUrl: v.thumbnail || `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`,
          durationSec: v.durationSec ?? null,
          category: v10.clean(p.category, 40) || 'General',
          description: '', scheduleTime: null, mediaType: 'show',
          sortOrder: order, autoAddedAt: new Date(),
        });
        order += 1;
      }
      created.push({ channel: decorateChannel(channel, 'owner', req.user.id), showCount: order });
      // eslint-disable-next-line no-await-in-loop
      await emitChannelUpdated(channel);
    }
    res.status(201).json({
      created,
      message: `Created ${created.length} channel(s) with ${created.reduce((s, c) => s + c.showCount, 0)} shows.`,
    });
  }));

  /* ============ 16. AI staff scheduler ============ */
  const metaOf = (u) => (u?.staffMeta && typeof u.staffMeta === 'object' ? u.staffMeta : {});
  async function staffUsers() {
    const users = await store.listAllUsers('', 10000).catch(() => []);
    return users.filter((u) => isStaff(u) && !u.staffSuspended);
  }
  const mondayOf = (dateStr) => {
    const d = new Date(`${dateStr || tz.dayKey(new Date())}T00:00:00Z`);
    if (Number.isNaN(d.getTime())) throw fail(400, 'weekStart must be YYYY-MM-DD');
    d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
    return d.toISOString().slice(0, 10);
  };
  const weekDates = (weekStart) => Array.from({ length: 7 }, (_, i) => {
    const d = new Date(`${weekStart}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + i);
    return d.toISOString().slice(0, 10);
  });
  function requireScheduler(req) {
    guardAi('staffScheduler');
    const me = staffUser(req);
    if (!isStaff(me)) throw fail(403, 'Admin access required');
    if (!isSuperAdmin(me) && !hasPermission(me, 'rota.ai') && !hasPermission(me, 'rota.manage')) {
      throw fail(403, 'You do not have permission: rota.ai', 'permission_denied');
    }
    return me;
  }

  app.get('/api/admin/v101/availability', auth, wrap(async (req, res) => {
    const me = staffUser(req);
    if (!isStaff(me)) throw fail(403, 'Admin access required');
    res.json({
      availability: v101.normalizeAvailability(metaOf(me).availability),
      days: v101.DAYS, labels: v101.DAY_LABELS,
    });
  }));
  app.patch('/api/admin/v101/availability', auth, wrap(async (req, res) => {
    const me = staffUser(req);
    if (!isStaff(me)) throw fail(403, 'Admin access required');
    const availability = v101.normalizeAvailability(req.body?.availability || req.body);
    await store.updateUser(me.id, { staffMeta: { ...metaOf(me), availability } });
    await logAdmin(req, 'rota.availability', 'user', me.id, {});
    res.json({ availability, message: 'Availability saved — the AI scheduler will use it.' });
  }));

  async function buildAiRota(req) {
    const weekStart = mondayOf(v10.clean(req.body?.weekStart, 10) || undefined);
    const dates = weekDates(weekStart);
    const [staff, leave, holidays, existing, events] = await Promise.all([
      staffUsers(), store.v8List('leave_requests').catch(() => []),
      store.v8List('holidays').catch(() => []),
      store.v8List('shift_rota').catch(() => []),
      store.listAnalyticsEvents({ since: new Date(Date.now() - 60 * 86400000) }).catch(() => []),
    ]);
    const requirements = existing.filter((s) => s.kind === 'requirement');
    const minStaff = {};
    for (const date of dates) {
      minStaff[date] = req.body?.minStaff != null
        ? v10.clampInt(req.body.minStaff, 0, 50, 2)
        : (requirements.find((r) => r.date === date)?.minStaff ?? 2);
    }
    const demand = v101.demandFromEvents(events, dates);
    const plan = v101.generateRota({
      staff: staff.map((u) => ({
        id: u.id, name: u.name || u.email,
        availability: metaOf(u).availability,
      })),
      dates, leave, holidays, minStaff, demand,
      maxHoursPerWeek: v10.clampInt(req.body?.maxHoursPerWeek, 4, 80, 40),
      shiftRole: v10.clean(req.body?.role, 60),
    });
    return { weekStart, dates, demand, ...plan };
  }

  app.post('/api/admin/v101/ai-rota/preview', auth, wrap(async (req, res) => {
    requireScheduler(req);
    const plan = await buildAiRota(req);
    res.json({
      ...plan, engineLabel: engineLabel(),
      note: 'Preview only — edit shifts, then publish. Publishing replaces AI/manual shifts for that week (requirements stay).',
    });
  }));

  async function publishAiRota({ weekStart, shifts, createdBy, replace = true }) {
    const dates = weekDates(weekStart);
    const existing = await store.v8List('shift_rota').catch(() => []);
    let removed = 0;
    if (replace) {
      for (const s of existing.filter((x) => dates.includes(x.date) && x.kind !== 'requirement')) {
        // eslint-disable-next-line no-await-in-loop
        await store.v8Delete('shift_rota', s.id);
        removed += 1;
      }
    }
    const created = [];
    const staff = await staffUsers();
    const staffIds = new Set(staff.map((u) => u.id));
    for (const s of (shifts || []).slice(0, 300)) {
      if (!staffIds.has(s.userId) || !dates.includes(s.date)) continue;
      if (!/^\d{2}:\d{2}$/.test(s.start || '') || !/^\d{2}:\d{2}$/.test(s.end || '')) continue;
      if (s.end <= s.start) continue; // invalid edited shift
      // eslint-disable-next-line no-await-in-loop
      created.push(await store.v8Create('shift_rota', {
        userId: s.userId, date: s.date, start: s.start, end: s.end,
        role: v10.clean(s.role, 60), notes: v10.clean(s.notes, 200) || 'AI rota',
        createdBy, aiGenerated: true,
      }));
    }
    const notifyIds = [...new Set(created.map((s) => s.userId))];
    if (notifyIds.length) {
      await adminV8.notifyStaff(notifyIds, 'Your rota is published',
        `Week of ${weekStart}: ${created.length} shift(s) scheduled by the AI scheduler. Check Admin → Shift rota.`);
    }
    return { created: created.length, removed, notified: notifyIds.length };
  }

  app.post('/api/admin/v101/ai-rota/publish', auth, wrap(async (req, res) => {
    const me = requireScheduler(req);
    const weekStart = mondayOf(v10.clean(req.body?.weekStart, 10) || undefined);
    const shifts = Array.isArray(req.body?.shifts) ? req.body.shifts : [];
    if (!shifts.length) throw fail(400, 'Generate a preview first — no shifts to publish');
    // Major action: employees go through super-admin approval.
    const approval = await adminV8.maybeApproval(
      req, 'rota.ai.publish',
      { weekStart, shifts, replace: req.body?.replace !== false },
      `Publish AI rota for week of ${weekStart} (${shifts.length} shifts)`,
    );
    if (approval) return adminV8.approvalResponse(res, approval);
    const result = await publishAiRota({
      weekStart, shifts, createdBy: me.id, replace: req.body?.replace !== false,
    });
    await logAdmin(req, 'rota.ai.publish', 'shift_rota', weekStart, result);
    return res.json({
      ...result,
      message: `Rota published: ${result.created} shift(s), ${result.notified} staff notified.`,
    });
  }));

  adminV8.setApprovalExecutor(async (approval) => {
    if (approval.action !== 'rota.ai.publish') return null;
    const p = approval.payload || {};
    const result = await publishAiRota({
      weekStart: p.weekStart, shifts: p.shifts || [],
      createdBy: approval.requestedBy, replace: p.replace !== false,
    });
    return `Published AI rota for week of ${p.weekStart}: ${result.created} shifts, ${result.notified} staff notified`;
  });

  return { runWeeklyLinkChecks, engineLabel, translateText };
}

module.exports = { createAiV101 };
