'use strict';
/**
 * v11.4.5 performance helpers — no new dependencies.
 *
 * 1) gzipJson: gzip JSON responses > threshold when the client accepts
 *    it. The EPG for ~60 channels is megabytes of JSON uncompressed;
 *    gzip typically cuts it by 80-90%. Media/SSE/socket paths are
 *    skipped so ETag/304/range handling on /api/media is untouched.
 * 2) createTtlCache: tiny in-memory cache for hot read endpoints
 *    (epg/store/config/offers). Keys always include the user id (or
 *    'guest'), so one user's private guide is never served to another.
 *    Any successful mutation invalidates the whole cache (see index.js)
 *    so edits show up immediately; TTL is only the backstop.
 * 3) slim helpers for the EPG payload: drop snake_case duplicates and
 *    duplicated nested objects the client never reads from /api/epg
 *    (camelCase originals stay, shape otherwise backward compatible).
 */
const zlib = require('zlib');

const GZIP_THRESHOLD_BYTES = 1024;

function acceptsGzip(req) {
  const ae = String(req.headers?.['accept-encoding'] || '');
  // Respect an explicit "gzip;q=0" refusal.
  return /(^|,)\s*gzip\s*(;q=(?!0(\.0+)?\s*(,|$))[^,]*)?\s*(,|$)/i.test(ae)
    || /(^|,)\s*\*\s*(;q=(?!0(\.0+)?\s*(,|$))[^,]*)?\s*(,|$)/i.test(ae);
}

function gzipJson({ threshold = GZIP_THRESHOLD_BYTES } = {}) {
  return (req, res, next) => {
    const path = req.path || '';
    if (req.method === 'HEAD'
      || path.startsWith('/api/media')
      || path.startsWith('/socket.io')
      || !acceptsGzip(req)) return next();
    const originalJson = res.json.bind(res);
    let done = false;
    res.json = (body) => {
      if (done) return res;
      done = true;
      let text;
      try { text = JSON.stringify(body); } catch { return originalJson(body); }
      if (text === undefined || Buffer.byteLength(text) < threshold
        || res.headersSent || res.getHeader('Content-Encoding')) {
        return originalJson(body);
      }
      zlib.gzip(text, { level: 6 }, (err, buf) => {
        if (err || res.headersSent || res.writableEnded) {
          if (!res.headersSent && !res.writableEnded) originalJson(body);
          return;
        }
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Content-Encoding', 'gzip');
        res.setHeader('Content-Length', buf.length);
        const vary = res.getHeader('Vary');
        res.setHeader('Vary', vary ? `${vary}, Accept-Encoding` : 'Accept-Encoding');
        res.removeHeader('ETag'); // body changed; never 304 a gzipped variant wrongly
        res.end(buf);
      });
      return res;
    };
    return next();
  };
}

function createTtlCache({ maxEntries = 300, now = () => Date.now() } = {}) {
  const entries = new Map();
  const stats = { hits: 0, misses: 0, sets: 0, invalidations: 0 };
  return {
    stats,
    get(key) {
      const hit = entries.get(key);
      if (!hit) { stats.misses += 1; return undefined; }
      if (hit.expiresAt <= now()) { entries.delete(key); stats.misses += 1; return undefined; }
      stats.hits += 1;
      return hit.value;
    },
    set(key, value, ttlMs) {
      if (!(ttlMs > 0)) return value;
      if (entries.size >= maxEntries && !entries.has(key)) {
        // Drop oldest first (Map keeps insertion order).
        for (const oldest of entries.keys()) { entries.delete(oldest); break; }
      }
      entries.set(key, { value, expiresAt: now() + ttlMs });
      stats.sets += 1;
      return value;
    },
    invalidate(prefix) {
      stats.invalidations += 1;
      if (!prefix) { entries.clear(); return; }
      for (const key of entries.keys()) if (key.startsWith(prefix)) entries.delete(key);
    },
    size: () => entries.size,
  };
}

/** Env-tunable TTLs; PERF_CACHE=0 (or false/off) disables caching. */
function cacheTtls(env = process.env) {
  const off = /^(0|false|off|no)$/i.test(String(env.PERF_CACHE || '').trim());
  const num = (name, fallback) => {
    const n = Number(env[name]);
    return Number.isFinite(n) && n >= 0 ? n * 1000 : fallback;
  };
  if (off) return { epg: 0, store: 0, config: 0, offers: 0, enabled: false };
  return {
    enabled: true,
    epg: num('PERF_CACHE_EPG_SECONDS', 25000),
    store: num('PERF_CACHE_STORE_SECONDS', 45000),
    config: num('PERF_CACHE_CONFIG_SECONDS', 45000),
    offers: num('PERF_CACHE_OFFERS_SECONDS', 45000),
  };
}

/* ---- EPG payload slimming (camelCase kept, duplicates dropped) ---- */
const SHOW_DUPLICATE_KEYS = [
  'youtube_video_id', 'youtube_url', 'source_type', 'source_url',
  'poster_url', 'media_type', 'auto_follow_id', 'auto_added_at',
  'season_number', 'episode_number', 'subtitle_url', 'subtitle_lang',
  'channel_id', 'duration_sec', 'schedule_time', 'start_time',
  'sort_order', 'created_at',
];
function slimShow(show) {
  if (!show || typeof show !== 'object') return show;
  const out = { ...show };
  for (const k of SHOW_DUPLICATE_KEYS) delete out[k];
  return out;
}
const CHANNEL_DUPLICATE_KEYS = [
  'programming_settings', 'logo_overlay', 'premium_only',
  'hidden_from_store', 'logo_url',
];
function slimChannel(channel) {
  if (!channel || typeof channel !== 'object') return channel;
  const out = { ...channel };
  for (const k of CHANNEL_DUPLICATE_KEYS) delete out[k];
  return out;
}
/* Programme rows repeat the same show dozens of times a day; the guide
 * only reads title/poster/description from programme.show (full show
 * data stays in channel.shows + schedule.now for playback). */
const PROGRAMME_SHOW_KEYS = ['id', 'title', 'youtubeVideoId', 'posterUrl',
  'description', 'category', 'durationSec', 'mediaType',
  'seasonNumber', 'episodeNumber', 'channelId'];
function slimProgrammeShow(show) {
  if (!show || typeof show !== 'object') return show;
  const out = {};
  for (const k of PROGRAMME_SHOW_KEYS) if (show[k] !== undefined) out[k] = show[k];
  return out;
}
function slimProgramme(programme) {
  if (!programme || typeof programme !== 'object') return programme;
  return { ...programme, show: slimProgrammeShow(programme.show) };
}
function slimSchedule(schedule) {
  if (!schedule || typeof schedule !== 'object') return schedule;
  const entry = (e) => (e ? { ...e, show: slimShow(e.show) } : e);
  return {
    ...schedule,
    now: entry(schedule.now),
    next: entry(schedule.next),
    upcoming: Array.isArray(schedule.upcoming) ? schedule.upcoming.map(entry) : schedule.upcoming,
  };
}

module.exports = {
  GZIP_THRESHOLD_BYTES, acceptsGzip, gzipJson, createTtlCache, cacheTtls,
  slimShow, slimChannel, slimProgramme, slimProgrammeShow, slimSchedule,
};
