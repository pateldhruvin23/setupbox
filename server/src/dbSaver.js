'use strict';
/* v10.2 DB quota-saver + graceful degradation.
 *
 * Why: Neon free = 100 CU-hours/month/project, 1GB storage, 5GB egress.
 * A DB that is queried every 20s never scales to zero, so compute burns
 * 24/7 (~0.25 CU minimum => 100 CU-hours gone in ~17 days) and Neon then
 * suspends compute with "Your account or project has exceeded the quota".
 * Data is NOT deleted; compute just refuses connections until upgrade/reset.
 *
 * Rules here:
 *  - classify DB errors (quota vs unreachable) so the API can answer a
 *    friendly 503 {code:'db_quota'} instead of crash-looping;
 *  - one in-memory job scheduler: timers only check a due-time table and
 *    touch the DB when work is actually due, batched into fewer windows,
 *    with optional quiet hours;
 *  - analytics aggregated in memory, flushed in batches;
 *  - data-URL media never rides along in list payloads (egress): it is
 *    replaced by a cached /api/media/... reference.
 */

const saverEnabled = () => process.env.DB_SAVER !== '0';

function classifyDbError(e) {
  const msg = String((e && e.message) || e || '');
  if (/exceeded the quota|quota|compute.*suspend|suspended|project.*disabled|too many connections/i.test(msg)) {
    return 'quota';
  }
  if (/ECONNREFUSED|ENOTFOUND|ETIMEDOUT|ECONNRESET|EPIPE|connection terminated|timeout expired|Connection terminated|server closed the connection|57P03|cannot connect/i.test(msg)
    || ['ECONNREFUSED', 'ENOTFOUND', 'ETIMEDOUT', 'ECONNRESET', 'EPIPE'].includes(e && e.code)) {
    return 'unreachable';
  }
  return null;
}

/** Tag a DB error so wrap() answers 503 db_quota / db_unavailable. */
function tagDbError(e) {
  const kind = classifyDbError(e);
  if (kind && e && typeof e === 'object') {
    e.dbKind = kind;
    e.status = 503;
    e.code = kind === 'quota' ? 'db_quota' : 'db_unavailable';
    e.friendly = kind === 'quota'
      ? 'Database limit reached — SetupBox is in maintenance mode until the database quota resets or is upgraded. Your data is safe.'
      : 'Database is temporarily unreachable — please retry in a moment.';
  }
  return e;
}

const isDataUrl = (v) => typeof v === 'string' && v.startsWith('data:');
const dataUrlBytes = (v) => (isDataUrl(v) ? Math.round((v.length * 3) / 4) : 0);

/**
 * Replace a data-URL with a lightweight media reference (egress saver).
 * Small inline SVGs (generated logos, a few hundred bytes) stay inline.
 */
function mediaRef(value, refPath) {
  if (!isDataUrl(value)) return value || '';
  if (value.length <= 2048) return value;
  return refPath;
}

/** Deep-strip big data-URLs from generic JSON payloads (banners, offers,
 *  chat attachments, staff files...). refFor(path) may return a media URL;
 *  otherwise the field becomes '' and a sibling `<key>HasMedia:true` is set. */
function stripDataUrlsDeep(value, refFor, path = []) {
  if (Array.isArray(value)) return value.map((v, i) => stripDataUrlsDeep(v, refFor, [...path, i]));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (isDataUrl(v) && v.length > 2048) {
        const ref = refFor ? refFor([...path, k], value) : null;
        out[k] = ref || '';
        out[`${k}HasMedia`] = true;
        out[`${k}Bytes`] = dataUrlBytes(v);
      } else {
        out[k] = stripDataUrlsDeep(v, refFor, [...path, k]);
      }
    }
    return out;
  }
  return value;
}

/** Parse a data URL into {contentType, buffer} for the media endpoint. */
function decodeDataUrl(value) {
  const m = /^data:([^;,]+)?(;base64)?,([\s\S]*)$/.exec(String(value || ''));
  if (!m) return null;
  const contentType = m[1] || 'application/octet-stream';
  try {
    const buffer = m[2]
      ? Buffer.from(m[3], 'base64')
      : Buffer.from(decodeURIComponent(m[3]), 'utf8');
    return { contentType, buffer };
  } catch { return null; }
}

/* ---------- in-memory job scheduler ---------- */
// Quiet hours (London wall clock), e.g. DB_SAVER_QUIET=2-6. Non-critical
// jobs wait; the schedule/reminder tick is critical and always runs when
// someone is actually watching.
function inQuietHours(now = new Date()) {
  const spec = process.env.DB_SAVER_QUIET || '';
  const m = /^(\d{1,2})-(\d{1,2})$/.exec(spec.trim());
  if (!m) return false;
  let hour;
  try {
    hour = Number(new Intl.DateTimeFormat('en-GB', {
      timeZone: process.env.APP_TIMEZONE || 'Europe/London', hour: 'numeric', hour12: false,
    }).format(now)) % 24;
  } catch { hour = now.getHours(); }
  const [from, to] = [Number(m[1]) % 24, Number(m[2]) % 24];
  return from <= to ? (hour >= from && hour < to) : (hour >= from || hour < to);
}

function createScheduler({ isDegraded = () => false, tickMs = 30000 } = {}) {
  const jobs = new Map();
  let timer = null;
  function register(name, intervalMs, fn, opts = {}) {
    jobs.set(name, {
      name,
      intervalMs,
      fn,
      critical: !!opts.critical,
      nextDueAt: Date.now() + (opts.initialDelayMs ?? intervalMs),
      lastRunAt: null,
      lastError: null,
      runs: 0,
      skippedDegraded: 0,
      running: false,
    });
  }
  async function tick() {
    const now = Date.now();
    for (const job of jobs.values()) {
      if (job.running || now < job.nextDueAt) continue; // in-memory check only — no DB
      if (!job.critical && inQuietHours()) { job.nextDueAt = now + 15 * 60000; continue; }
      if (isDegraded()) {
        job.skippedDegraded += 1;
        job.nextDueAt = now + Math.min(job.intervalMs, 5 * 60000);
        continue;
      }
      job.running = true;
      job.nextDueAt = now + job.intervalMs;
      try {
        // eslint-disable-next-line no-await-in-loop
        await job.fn();
        job.lastRunAt = new Date().toISOString();
        job.lastError = null;
        job.runs += 1;
      } catch (e) {
        job.lastError = e.message;
        console.error(`[job:${job.name}]`, e.message);
      } finally { job.running = false; }
    }
  }
  function start() {
    if (timer) return;
    timer = setInterval(() => { tick().catch(() => {}); }, tickMs);
    timer.unref();
  }
  function status() {
    return [...jobs.values()].map((j) => ({
      name: j.name,
      intervalMinutes: Math.round(j.intervalMs / 60000),
      critical: j.critical,
      nextDueAt: new Date(j.nextDueAt).toISOString(),
      lastRunAt: j.lastRunAt,
      lastError: j.lastError,
      runs: j.runs,
      skippedWhileDegraded: j.skippedDegraded,
    }));
  }
  return { register, start, tick, status, jobs };
}

/* ---------- analytics aggregation buffer ---------- */
// Viewers heartbeat every ~30s; writing each one is a DB write per viewer
// per 30s and keeps Neon awake. Aggregate by user/channel/show/type/hour
// in memory and flush one row per bucket every few minutes.
function createAnalyticsBuffer({ flush, flushMs = 5 * 60000, maxBuckets = 5000 } = {}) {
  const buckets = new Map();
  let timer = null;
  let totalQueued = 0;
  let totalFlushed = 0;
  function add(event) {
    const hour = new Date(event.createdAt || Date.now());
    hour.setMinutes(0, 0, 0);
    const key = [event.userId || '', event.channelId || '', event.showId || '',
      event.type, hour.toISOString()].join('|');
    const cur = buckets.get(key) || {
      userId: event.userId || null, channelId: event.channelId || null,
      showId: event.showId || null, type: event.type, seconds: 0,
      count: 0, createdAt: hour,
    };
    cur.seconds += Number(event.seconds) || 0;
    cur.count += 1;
    buckets.set(key, cur);
    totalQueued += 1;
    if (buckets.size >= maxBuckets) flushNow().catch(() => {});
    return cur;
  }
  async function flushNow() {
    if (!buckets.size) return 0;
    const rows = [...buckets.values()];
    buckets.clear();
    let written = 0;
    for (const row of rows) {
      try {
        // eslint-disable-next-line no-await-in-loop
        await flush(row);
        written += 1;
      } catch (e) {
        // DB down/quota: keep the bucket for the next flush (capped).
        const key = [row.userId || '', row.channelId || '', row.showId || '',
          row.type, new Date(row.createdAt).toISOString()].join('|');
        if (buckets.size < maxBuckets && !buckets.has(key)) buckets.set(key, row);
      }
    }
    totalFlushed += written;
    return written;
  }
  function start() {
    if (timer) return;
    timer = setInterval(() => { flushNow().catch(() => {}); }, flushMs);
    timer.unref();
  }
  function status() {
    return {
      bufferedBuckets: buckets.size, totalQueued, totalFlushed,
      flushEveryMinutes: Math.round(flushMs / 60000),
    };
  }
  return { add, flushNow, start, status, buckets };
}

const NEON_FREE = {
  computeCuHoursPerMonth: 100,
  storageGb: 1,
  egressGbPerMonth: 5,
  note: '100 CU-hours ≈ 400 hours at the 0.25 CU minimum. A database kept awake 24/7 exhausts it in about 17 days; saver mode lets Neon scale to zero after ~5 idle minutes.',
};

module.exports = {
  saverEnabled, classifyDbError, tagDbError,
  isDataUrl, dataUrlBytes, mediaRef, stripDataUrlsDeep, decodeDataUrl,
  inQuietHours, createScheduler, createAnalyticsBuffer, NEON_FREE,
};
