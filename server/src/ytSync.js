'use strict';
/**
 * YouTube auto-sync: follow a YouTube channel and automatically add its
 * new uploads as shows on a SetupBox channel.
 *
 * Timing (honest): there is no free push/webhook for this, so the server
 * checks every YT_SYNC_MINUTES (default 15, minimum 5). A new upload
 * therefore appears within about one check interval of going live on
 * YouTube — not the same second. If the Render free backend is asleep
 * (keep-alive off), checks wait until it wakes.
 *
 * Fetch strategy per check:
 *  - YOUTUBE_API_KEY set: uploads playlist via the Data API
 *    (playlistItems + videos = 2 quota units once the uploads playlist
 *    id is cached on the follow, 3 on the first check). Gives duration
 *    and live/premiere state, so Shorts/live/premiere filters work well.
 *  - No key (or API failure): the public RSS feed
 *    https://www.youtube.com/feeds/videos.xml?channel_id=UC...
 *    (latest 15 uploads, no key, no quota). No duration/live state, so
 *    Shorts filtering falls back to a #shorts tag in the title and
 *    live/premiere filtering is best-effort only.
 *
 * Dedupe: every fetched video id is remembered in seenVideoIds (bounded)
 * once it has been added, already existed, or was terminally filtered
 * (e.g. a Short), so deleting an auto-added show never re-adds it and
 * several uploads sharing one timestamp are handled by id, not time.
 * Live/premiere videos that are skipped are "held" instead: when the
 * stream ends and becomes a normal video it can still be added (unless
 * it was a premiere and skipPremieres is on).
 */
const { parseIsoDuration } = require('./youtube');

const MAX_SEEN = 200;
const FETCH_LIMIT = 25;

const syncIntervalMinutes = (env = process.env) => {
  const n = Number(env.YT_SYNC_MINUTES);
  // v10.2 quota-saver: hourly by default so Neon can scale to zero between
  // checks (15-min checks kept compute awake and burned the free quota).
  if (!Number.isFinite(n) || n <= 0) return env.DB_SAVER === '0' ? 15 : 60;
  return Math.max(5, Math.min(1440, Math.round(n)));
};

/* ---------------- settings ---------------- */
const INCLUDE_LATEST_OPTIONS = [0, 5, 10, 25];
const MAX_SHOWS_OPTIONS = [null, 50, 100];

function normalizeFollowSettings(body = {}, current = {}) {
  const pick = (camel, snake) => (body[camel] !== undefined ? body[camel] : body[snake]);
  const out = { ...current };
  const position = pick('position', 'position');
  if (position !== undefined) {
    if (!['beginning', 'end'].includes(position)) {
      throw Object.assign(new Error('Position must be beginning or end'), { status: 400 });
    }
    out.position = position;
  }
  const includeLatest = pick('includeLatest', 'include_latest');
  if (includeLatest !== undefined) {
    const n = Number(includeLatest);
    if (!INCLUDE_LATEST_OPTIONS.includes(n)) {
      throw Object.assign(new Error('includeLatest must be 0, 5, 10 or 25'), { status: 400 });
    }
    out.includeLatest = n;
  }
  for (const [camel, snake] of [
    ['skipShorts', 'skip_shorts'], ['skipLive', 'skip_live'],
    ['skipPremieres', 'skip_premieres'], ['notifications', 'notifications'],
    ['enabled', 'enabled'],
  ]) {
    const v = pick(camel, snake);
    if (v !== undefined) out[camel] = !!v;
  }
  const maxShows = pick('maxShows', 'max_shows');
  if (maxShows !== undefined) {
    const n = maxShows === null || maxShows === '' || maxShows === 'none' ? null : Number(maxShows);
    if (!MAX_SHOWS_OPTIONS.includes(n)) {
      throw Object.assign(new Error('maxShows must be none, 50 or 100'), { status: 400 });
    }
    out.maxShows = n;
  }
  return {
    position: out.position || 'end',
    includeLatest: out.includeLatest ?? 5,
    skipShorts: out.skipShorts ?? true,
    skipLive: out.skipLive ?? true,
    skipPremieres: out.skipPremieres ?? false,
    maxShows: out.maxShows ?? null,
    notifications: out.notifications ?? true,
    enabled: out.enabled ?? true,
  };
}

/* ---------------- video classification / filtering ---------------- */
/** 'live' | 'premiere' | 'short' | 'video' — best effort from API/RSS data. */
function classifyVideo(video = {}) {
  const liveState = String(video.liveBroadcastContent || '').toLowerCase();
  if (video.isLive || liveState === 'live') return 'live';
  if (liveState === 'upcoming' || video.isPremiere
    || (video.scheduledStartAt && !video.actualStartAt)) return 'premiere';
  const duration = video.durationSec ?? video.duration_sec ?? null;
  if ((duration != null && Number(duration) > 0 && Number(duration) <= 60)
    || /#shorts\b/i.test(video.title || '')) return 'short';
  return 'video';
}

/**
 * Decide what to do with one fetched video.
 * Returns { action: 'add' } | { action: 'skip', terminal: bool, reason }.
 * Non-terminal skips (live/premiere still in progress) are held and
 * re-checked next time; terminal skips are remembered as seen.
 */
function filterDecision(video, settings, heldReason = null) {
  const kind = classifyVideo(video);
  if (kind === 'live' && settings.skipLive) {
    return { action: 'skip', terminal: false, reason: 'live' };
  }
  if (kind === 'premiere' && settings.skipPremieres) {
    return { action: 'skip', terminal: false, reason: 'premiere' };
  }
  if (kind === 'video' && heldReason === 'premiere' && settings.skipPremieres) {
    // It was a premiere when first seen; now it is a normal video, but
    // the user asked to skip premieres, so skip it for good.
    return { action: 'skip', terminal: true, reason: 'premiere' };
  }
  if (kind === 'short' && settings.skipShorts) {
    return { action: 'skip', terminal: true, reason: 'short' };
  }
  return { action: 'add', kind };
}

const byPublishedDesc = (a, b) =>
  new Date(b.publishedAt || 0) - new Date(a.publishedAt || 0);
const byPublishedAsc = (a, b) =>
  new Date(a.publishedAt || 0) - new Date(b.publishedAt || 0);

/**
 * Pick which fetched videos to add.
 *  - initial (includeLatest != null): the newest N that pass the filters
 *    become shows; every other fetched video is baselined as seen so the
 *    back catalogue is never added later. Live/premiere skips are held.
 *  - regular: anything not seen/held-terminal/already in the channel
 *    that passes the filters.
 * Returns { toAdd, seenIds, held } where held is [{videoId, reason}].
 */
function selectNewVideos({ videos, settings, seenIds = [], held = [], existingVideoIds = [], includeLatest = null }) {
  const seen = new Set(seenIds);
  const existing = new Set(existingVideoIds);
  const heldMap = new Map((held || []).map((h) => [h.videoId, h.reason]));
  const sorted = [...videos].filter((v) => v && v.videoId).sort(byPublishedDesc);
  const toAdd = [];
  const nextHeld = new Map(heldMap);

  for (const video of sorted) {
    const id = video.videoId;
    if (seen.has(id)) { nextHeld.delete(id); continue; }
    if (existing.has(id)) { seen.add(id); nextHeld.delete(id); continue; }
    const decision = filterDecision(video, settings, heldMap.get(id) || null);
    if (decision.action === 'add') {
      if (includeLatest == null || toAdd.length < includeLatest) {
        toAdd.push(video);
      }
      // Added now, or baselined during the initial import: either way
      // it must never be (re-)added by a later check.
      seen.add(id);
      nextHeld.delete(id);
    } else if (decision.terminal) {
      seen.add(id);
      nextHeld.delete(id);
    } else {
      nextHeld.set(id, decision.reason);
    }
  }
  // Held entries that fell out of the fetch window stay held (bounded),
  // so a long premiere is still recognised when it finishes.
  return {
    toAdd,
    seenIds: [...seen].slice(-MAX_SEEN),
    held: [...nextHeld.entries()].slice(-50).map(([videoId, reason]) => ({ videoId, reason })),
  };
}

/** Order a batch of new shows for insertion at the chosen position. */
function orderBatch(videos, position) {
  const sorted = [...videos].sort(byPublishedAsc);
  // End: chronological, so the newest upload is last in rotation.
  // Beginning: newest first, so the latest upload plays first.
  return position === 'beginning' ? sorted.reverse() : sorted;
}

/* ---------------- RSS fallback ---------------- */
const decodeEntities = (s) => String(s || '')
  .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
  .replace(/&#39;|&apos;/g, "'").replace(/&#(\d+);/g, (_m, n) => String.fromCodePoint(Number(n)))
  .replace(/&amp;/g, '&')
  .trim();
const tagText = (xml, tag) => {
  const m = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`).exec(xml);
  return m ? decodeEntities(m[1]) : '';
};

/** Parse youtube.com/feeds/videos.xml into upload rows (latest 15). */
function parseRssFeed(xml) {
  const text = String(xml || '');
  const feedTitle = tagText(text.split('<entry>')[0] || '', 'title');
  const videos = [];
  for (const entry of text.split('<entry>').slice(1)) {
    const videoId = tagText(entry, 'yt:videoId');
    if (!/^[\w-]{11}$/.test(videoId)) continue;
    const thumb = /<media:thumbnail[^>]*\burl="([^"]+)"/.exec(entry);
    videos.push({
      videoId,
      title: tagText(entry, 'title') || `YouTube ${videoId}`,
      channelId: tagText(entry, 'yt:channelId') || null,
      channelTitle: tagText(entry, 'name') || feedTitle || '',
      publishedAt: tagText(entry, 'published') || null,
      thumbnail: thumb ? decodeEntities(thumb[1])
        : `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
      durationSec: null, // RSS has no duration
      liveBroadcastContent: null, // ...and no live/premiere state
      source: 'rss',
    });
  }
  return { channelTitle: feedTitle || '', videos };
}

/* ---------------- Data API uploads ---------------- */
function parseApiUploads(playlistItems = [], videoDetails = []) {
  const details = new Map((videoDetails || []).map((v) => [v.id, v]));
  const videos = [];
  for (const item of playlistItems || []) {
    const videoId = item.contentDetails?.videoId || item.snippet?.resourceId?.videoId;
    if (!videoId) continue;
    const snippet = item.snippet || {};
    // Deleted/private videos stay in uploads playlists with these titles.
    if (['Deleted video', 'Private video'].includes(snippet.title)) continue;
    const detail = details.get(videoId) || {};
    const dSnippet = detail.snippet || {};
    const live = detail.liveStreamingDetails || {};
    const thumbs = snippet.thumbnails || dSnippet.thumbnails || {};
    videos.push({
      videoId,
      title: dSnippet.title || snippet.title || `YouTube ${videoId}`,
      channelId: snippet.videoOwnerChannelId || dSnippet.channelId || null,
      channelTitle: snippet.videoOwnerChannelTitle || dSnippet.channelTitle || '',
      publishedAt: item.contentDetails?.videoPublishedAt || snippet.publishedAt
        || dSnippet.publishedAt || null,
      thumbnail: thumbs.medium?.url || thumbs.high?.url || thumbs.default?.url
        || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
      durationSec: parseIsoDuration(detail.contentDetails?.duration),
      liveBroadcastContent: dSnippet.liveBroadcastContent || null,
      scheduledStartAt: live.scheduledStartTime || null,
      actualStartAt: live.actualStartTime || null,
      source: 'api',
    });
  }
  return videos;
}

const fetchWithTimeout = async (fetchImpl, url, ms = 15000) => {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), ms) : null;
  try {
    return await fetchImpl(url, controller ? { signal: controller.signal } : undefined);
  } finally {
    if (timer) clearTimeout(timer);
  }
};

/**
 * Latest uploads for a followed channel.
 * Returns { videos, channelTitle, channelThumbnail, uploadsPlaylistId, source }.
 * Throws only when both the API (if keyed) and RSS fail.
 */
async function fetchLatestUploads(follow, { fetchImpl = fetch, apiKey = process.env.YOUTUBE_API_KEY, limit = FETCH_LIMIT } = {}) {
  const ytChannelId = follow.youtubeChannelId;
  let apiError = null;
  if (apiKey) {
    try {
      const api = async (pathAndQuery) => {
        const r = await fetchWithTimeout(fetchImpl,
          `https://www.googleapis.com/youtube/v3/${pathAndQuery}&key=${apiKey}`);
        const data = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(data.error?.message || `YouTube API error (HTTP ${r.status})`);
        return data;
      };
      let uploadsPlaylistId = follow.uploadsPlaylistId || null;
      let channelTitle = follow.youtubeTitle || '';
      let channelThumbnail = follow.youtubeThumbnail || '';
      if (!uploadsPlaylistId) {
        const data = await api(`channels?part=snippet,contentDetails&id=${encodeURIComponent(ytChannelId)}`);
        const item = (data.items || [])[0];
        if (!item) throw new Error('YouTube channel not found');
        uploadsPlaylistId = item.contentDetails?.relatedPlaylists?.uploads || null;
        channelTitle = item.snippet?.title || channelTitle;
        const t = item.snippet?.thumbnails || {};
        channelThumbnail = t.medium?.url || t.high?.url || t.default?.url || channelThumbnail;
        if (!uploadsPlaylistId) throw new Error('That channel has no public uploads playlist');
      }
      const page = await api(
        `playlistItems?part=snippet,contentDetails&maxResults=${Math.min(50, limit)}`
        + `&playlistId=${encodeURIComponent(uploadsPlaylistId)}`,
      );
      const items = page.items || [];
      const ids = items
        .map((i) => i.contentDetails?.videoId || i.snippet?.resourceId?.videoId)
        .filter(Boolean);
      let details = [];
      if (ids.length) {
        const data = await api(
          `videos?part=contentDetails,snippet,liveStreamingDetails&id=${encodeURIComponent(ids.join(','))}`,
        );
        details = data.items || [];
      }
      return {
        videos: parseApiUploads(items, details),
        channelTitle, channelThumbnail, uploadsPlaylistId, source: 'api',
      };
    } catch (e) {
      apiError = e; // fall through to RSS so sync keeps working
    }
  }
  const r = await fetchWithTimeout(fetchImpl,
    `https://www.youtube.com/feeds/videos.xml?channel_id=${encodeURIComponent(ytChannelId)}`);
  if (!r.ok) {
    throw new Error(apiError
      ? `${apiError.message}; RSS fallback failed (HTTP ${r.status})`
      : `Could not fetch the channel feed (HTTP ${r.status}) — is the channel public?`);
  }
  const parsed = parseRssFeed(await r.text());
  return {
    videos: parsed.videos,
    channelTitle: parsed.channelTitle || follow.youtubeTitle || '',
    channelThumbnail: follow.youtubeThumbnail || '',
    uploadsPlaylistId: follow.uploadsPlaylistId || null,
    source: 'rss',
    ...(apiError ? { apiError: apiError.message } : {}),
  };
}

/* ---------------- sync engine ---------------- */
/**
 * deps: { store, fetchUploads(follow)->result, onAdded(result), log }
 * onAdded receives { follow, channel, added, pruned, shows, initial }
 * after shows are written, for socket broadcasts/notifications.
 */
function createSyncEngine({ store, fetchUploads, onAdded, log = console }) {
  const inFlight = new Set();

  async function pruneChannel(channel, settings) {
    if (!settings.maxShows) return [];
    let shows = await store.listShows(channel.id);
    if (shows.length <= settings.maxShows) return [];
    const playingIds = new Set(
      (await store.listAllPlayback().catch(() => []))
        .filter((p) => p.channelId === channel.id && p.showId)
        .map((p) => p.showId),
    );
    // Oldest auto-added first; manual shows and the show on TV now are
    // never pruned, even if that leaves the channel over the cap.
    const candidates = shows
      .filter((s) => s.autoFollowId && !playingIds.has(s.id))
      .sort((a, b) => new Date(a.autoAddedAt || a.createdAt || 0)
        - new Date(b.autoAddedAt || b.createdAt || 0));
    const pruned = [];
    for (const candidate of candidates) {
      if (shows.length <= settings.maxShows) break;
      await store.deleteShow(candidate.id);
      pruned.push(candidate);
      shows = shows.filter((s) => s.id !== candidate.id);
    }
    if (pruned.length) await store.reorderShows(channel.id, shows.map((s) => s.id));
    return pruned;
  }

  async function syncFollow(follow, { includeLatest = null, manual = false } = {}) {
    if (inFlight.has(follow.id)) {
      return { follow, added: [], pruned: [], skipped: 'already-syncing' };
    }
    inFlight.add(follow.id);
    const checkedAt = new Date();
    try {
      const channel = await store.getChannel(follow.channelId);
      if (!channel) {
        await store.deleteYoutubeFollow(follow.id).catch(() => {});
        return { follow, added: [], pruned: [], skipped: 'channel-gone' };
      }
      const settings = normalizeFollowSettings({}, follow);
      const result = await fetchUploads(follow);
      const existing = await store.listShows(channel.id);
      const selection = selectNewVideos({
        videos: result.videos,
        settings,
        seenIds: follow.seenVideoIds || [],
        held: follow.heldVideos || [],
        existingVideoIds: existing.map((s) => s.youtubeVideoId).filter(Boolean),
        includeLatest,
      });
      const batch = orderBatch(selection.toAdd, settings.position);
      const added = [];
      for (const video of batch) {
        added.push(await store.createShow({
          channelId: channel.id,
          title: video.title,
          youtubeVideoId: video.videoId,
          youtubeUrl: `https://www.youtube.com/watch?v=${video.videoId}`,
          sourceType: 'youtube', sourceUrl: '',
          posterUrl: video.thumbnail || '',
          mediaType: 'show', seasonNumber: null, episodeNumber: null,
          scheduleTime: null, durationSec: video.durationSec ?? null,
          sortOrder: existing.length + added.length,
          autoFollowId: follow.id, autoAddedAt: new Date(),
        }));
      }
      if (added.length) {
        const orderedIds = existing.map((s) => s.id);
        if (settings.position === 'beginning') orderedIds.unshift(...added.map((s) => s.id));
        else orderedIds.push(...added.map((s) => s.id));
        await store.reorderShows(channel.id, orderedIds);
      }
      const pruned = await pruneChannel(channel, settings);
      const published = result.videos.map((v) => v.publishedAt).filter(Boolean).sort();
      const updated = await store.updateYoutubeFollow(follow.id, {
        youtubeTitle: result.channelTitle || follow.youtubeTitle,
        youtubeThumbnail: result.channelThumbnail || follow.youtubeThumbnail,
        uploadsPlaylistId: result.uploadsPlaylistId || follow.uploadsPlaylistId || null,
        seenVideoIds: selection.seenIds,
        heldVideos: selection.held,
        lastCheckedAt: checkedAt,
        lastVideoPublishedAt: published.length
          ? published[published.length - 1] : follow.lastVideoPublishedAt || null,
        ...(added.length ? {
          lastAddedAt: new Date(),
          lastAddedTitle: added[added.length - 1].title,
          lastAddedVideoId: added[added.length - 1].youtubeVideoId,
        } : {}),
        lastError: null,
      });
      const finalFollow = updated || follow;
      const shows = await store.listShows(channel.id);
      if ((added.length || pruned.length) && onAdded) {
        await onAdded({
          follow: finalFollow, channel, added, pruned, shows,
          initial: includeLatest != null, manual,
        });
      }
      return { follow: finalFollow, added, pruned, source: result.source };
    } catch (e) {
      const updated = await store.updateYoutubeFollow(follow.id, {
        lastCheckedAt: checkedAt,
        lastError: String(e.message || e).slice(0, 500),
      }).catch(() => null);
      log.error?.(`[yt-sync] ${follow.youtubeTitle || follow.youtubeChannelId}: ${e.message}`);
      return { follow: updated || follow, added: [], pruned: [], error: e.message };
    } finally {
      inFlight.delete(follow.id);
    }
  }

  async function syncAll() {
    const follows = (await store.listAllYoutubeFollows()).filter((f) => f.enabled);
    const results = [];
    for (const follow of follows) {
      // Sequential on purpose: gentle on YouTube quota / RSS.
      results.push(await syncFollow(follow));
    }
    return results;
  }

  return { syncFollow, syncAll };
}

module.exports = {
  MAX_SEEN, FETCH_LIMIT, INCLUDE_LATEST_OPTIONS, MAX_SHOWS_OPTIONS,
  syncIntervalMinutes, normalizeFollowSettings, classifyVideo,
  filterDecision, selectNewVideos, orderBatch, parseRssFeed,
  parseApiUploads, fetchLatestUploads, createSyncEngine,
};
