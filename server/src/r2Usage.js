'use strict';
/* v11.4.1 Cloudflare R2 free-tier guard.
 *
 * Dhruvin asked to be notified BEFORE the R2 free tier ends:
 *   10 GB storage, 1M Class A ops/month, 10M Class B ops/month.
 * Telnexa tracks its OWN usage (labelled "Telnexa-tracked estimate"):
 *   - storage: bytes of every image Telnexa PUTs to R2, keyed by object
 *     key (content-hash keys, so re-uploading the same image never
 *     double-counts). Cumulative — storage does not reset monthly.
 *     Tracking starts with v11.4.1; images put in the bucket by other
 *     tools (or before this version) are only seen via the optional
 *     Cloudflare API check below.
 *   - Class A approx: PUT/POST/LIST ops Telnexa makes server-side
 *     (image uploads incl. failed attempts, migration, test probe).
 *   - Class B approx: GET/HEAD Telnexa makes server-side (media
 *     redirects to R2) PLUS a browser estimate: the client counts
 *     <img> loads from the R2 public host and beacons ONE batched
 *     count per minute (see client/src/r2Views.js). Browser loads are
 *     real Class B ops the server cannot see directly, so that part is
 *     an estimate (cached images may not hit R2 at all).
 * Ops counters reset each calendar month (UTC); alerts fire once per
 * threshold per month (dedupe in the same state row).
 *
 * Optional real numbers: set CF_API_TOKEN + CF_ACCOUNT_ID (see
 * R2-SETUP.md) and the daily check queries Cloudflare's GraphQL
 * analytics API (r2OperationsAdaptiveGroups / r2StorageAdaptiveGroups,
 * https://developers.cloudflare.com/r2/platform/metrics-analytics/)
 * for this bucket. Without a token nothing leaves the server.
 *
 * Hard guard (default ON, admin can change): at >=95% of the storage
 * limit new R2 uploads stop and images fall back to database storage
 * (the site never breaks); admin sees a banner until usage drops or
 * the guard is turned off. Ops limits do not block uploads (uploads
 * are Class A; blocking them at 95% Class A is the same switch —
 * see guardReason: storage only, by design, because DB fallback for
 * a month of Class A overage costs more DB than the R2 overage).
 *
 * Persistence: ONE row (id "main") in the auto-migrated r2_usage
 * generic table (store.js) holding objects {key: bytes}, monthly
 * counters, alert dedupe, settings, history snapshots and the cached
 * Cloudflare result. Writes are batched (flush at most every 30s, on
 * alert/settings/check) — quota-saver friendly, no DB write per image
 * view. Losing <30s of counters in a crash is acceptable for an
 * estimate; storage bytes are re-derivable from object keys on the
 * next upload of the same image.
 */
const LIMITS = {
  storageBytes: 10 * 1024 * 1024 * 1024, // 10 GB free
  classA: 1000000, // 1M Class A ops / month free
  classB: 10000000, // 10M Class B ops / month free
};
const DEFAULT_SETTINGS = { hardGuard: true, thresholds: [70, 85, 95], guardAtPct: 95 };
const monthKey = (d = new Date()) =>
  `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
const dayKey = (d = new Date()) => d.toISOString().slice(0, 10);
const pctOf = (used, limit) => (limit > 0 ? (used / limit) * 100 : 0);
const round1 = (n) => Math.round(n * 10) / 10;

function normalizeSettings(input, current = DEFAULT_SETTINGS) {
  const src = (input && typeof input === 'object') ? input : {};
  const out = { ...DEFAULT_SETTINGS, ...(current || {}) };
  if (src.hardGuard !== undefined) out.hardGuard = !!src.hardGuard;
  if (Array.isArray(src.thresholds)) {
    const ts = [...new Set(src.thresholds.map(Number)
      .filter((n) => Number.isFinite(n) && n >= 1 && n <= 99)
      .map((n) => Math.round(n)))].sort((a, b) => a - b).slice(0, 5);
    if (ts.length) out.thresholds = ts;
  }
  if (src.guardAtPct !== undefined) {
    const g = Number(src.guardAtPct);
    if (Number.isFinite(g)) out.guardAtPct = Math.max(50, Math.min(100, Math.round(g)));
  }
  out.thresholds = [...out.thresholds].sort((a, b) => a - b);
  return out;
}

function emptyState() {
  return {
    objects: {}, // key -> bytes (storage sum source of truth)
    months: {}, // 'YYYY-MM' -> {classA, classBServer, classBBrowser, storageAddedBytes}
    alertsSent: {}, // 'YYYY-MM:metric:threshold' -> ISO time
    settings: { ...DEFAULT_SETTINGS },
    history: [], // [{date, storageBytes, classA, classB}] daily, cap 62
    lastCheckAt: null, lastDailyCheckDate: null,
    cf: null, // cached Cloudflare API result {at, storageBytes, objectCount, classA, classB, error}
    fallbackSince: null,
  };
}
function normalizeState(raw) {
  const s = { ...emptyState(), ...((raw && typeof raw === 'object') ? raw : {}) };
  if (!s.objects || typeof s.objects !== 'object' || Array.isArray(s.objects)) s.objects = {};
  if (!s.months || typeof s.months !== 'object') s.months = {};
  if (!s.alertsSent || typeof s.alertsSent !== 'object') s.alertsSent = {};
  if (!Array.isArray(s.history)) s.history = [];
  s.settings = normalizeSettings(s.settings, DEFAULT_SETTINGS);
  return s;
}
const storageBytesOf = (state) =>
  Object.values(state.objects || {}).reduce((a, b) => a + (Number(b) || 0), 0);
function monthOf(state, now = new Date()) {
  const k = monthKey(now);
  if (!state.months[k]) {
    state.months[k] = { classA: 0, classBServer: 0, classBBrowser: 0, storageAddedBytes: 0 };
  }
  return state.months[k];
}
/** Drop month counters / alert dedupe older than 13 months. */
function prune(state, now = new Date()) {
  const cutoff = monthKey(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 13, 1)));
  for (const k of Object.keys(state.months)) if (k < cutoff) delete state.months[k];
  for (const k of Object.keys(state.alertsSent)) if (k.slice(0, 7) < cutoff) delete state.alertsSent[k];
  state.history = state.history.slice(-62);
}

/** Projected date a limit is hit at the current rate (null = no rate /
 * not this month for ops). Ops: month-to-date daily average. Storage:
 * growth from history snapshots (<=30d) or this month's added bytes. */
function projection({ used, limit, now, monthStart, monthEnd, dailyRate }) {
  if (used >= limit) return { projectedDate: dayKey(now), projectedMonthEnd: used, dailyRate };
  if (!dailyRate || dailyRate <= 0) return { projectedDate: null, projectedMonthEnd: used, dailyRate: 0 };
  const daysToLimit = (limit - used) / dailyRate;
  // >5 years out is "not a concern", not a date (also avoids Date overflow).
  if (daysToLimit > 1825) {
    return { projectedDate: null, projectedMonthEnd: Math.round(used
      + dailyRate * Math.max(0, (monthEnd - now) / 86400000)), dailyRate };
  }
  const date = new Date(now.getTime() + daysToLimit * 86400000);
  const daysLeftInMonth = Math.max(0, (monthEnd - now) / 86400000);
  return {
    projectedDate: dayKey(date),
    projectedMonthEnd: Math.round(used + dailyRate * daysLeftInMonth),
    dailyRate,
    withinMonth: date <= monthEnd,
    monthStart: dayKey(monthStart),
  };
}
function usageSummary(state, now = new Date(), { configured = false, provider = null } = {}) {
  const s = normalizeState(state);
  const m = monthOf(s, now);
  const storageBytes = storageBytesOf(s);
  const classB = (m.classBServer || 0) + (m.classBBrowser || 0);
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const monthEnd = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  const elapsedDays = Math.max((now - monthStart) / 86400000, 1 / 24);
  // Storage growth rate: oldest snapshot within 30 days, else this
  // month's added bytes over elapsed days.
  let storageDailyRate = (m.storageAddedBytes || 0) / elapsedDays;
  const snap = s.history.find((h) => h && h.date
    && (now - new Date(`${h.date}T00:00:00Z`)) / 86400000 >= 1
    && (now - new Date(`${h.date}T00:00:00Z`)) / 86400000 <= 30);
  if (snap) {
    const days = (now - new Date(`${snap.date}T00:00:00Z`)) / 86400000;
    storageDailyRate = Math.max(0, (storageBytes - (Number(snap.storageBytes) || 0)) / days);
  }
  const metric = (key, label, used, limit, dailyRate, extra = {}) => ({
    key, label, used, limit, pct: round1(pctOf(used, limit)),
    remaining: Math.max(0, limit - used),
    ...projection({ used, limit, now, monthStart, monthEnd, dailyRate }),
    ...extra,
  });
  const storage = metric('storage', 'Storage', storageBytes, LIMITS.storageBytes, storageDailyRate,
    { objectCount: Object.keys(s.objects).length });
  const classA = metric('classA', 'Class A ops (writes)', m.classA || 0, LIMITS.classA,
    (m.classA || 0) / elapsedDays);
  const classBMetric = metric('classB', 'Class B ops (reads)', classB, LIMITS.classB,
    classB / elapsedDays,
    { server: m.classBServer || 0, browserEstimate: m.classBBrowser || 0 });
  const guardActive = !!(s.settings.hardGuard && storage.pct >= s.settings.guardAtPct);
  return {
    configured, provider,
    source: s.cf && !s.cf.error ? 'cloudflare-api+telnexa-estimate' : 'telnexa-tracked-estimate',
    sourceLabel: s.cf && !s.cf.error
      ? 'Cloudflare API (daily) + Telnexa-tracked estimate'
      : 'Telnexa-tracked estimate',
    month: monthKey(now),
    limits: { ...LIMITS },
    storage, classA, classB: classBMetric,
    settings: s.settings,
    guardActive,
    fallbackActive: guardActive,
    fallbackSince: guardActive ? (s.fallbackSince || null) : null,
    lastCheckAt: s.lastCheckAt,
    cloudflare: s.cf ? {
      configured: true, at: s.cf.at, error: s.cf.error || null,
      storageBytes: s.cf.storageBytes ?? null, objectCount: s.cf.objectCount ?? null,
      classA: s.cf.classA ?? null, classB: s.cf.classB ?? null,
      storagePct: s.cf.storageBytes != null ? round1(pctOf(s.cf.storageBytes, LIMITS.storageBytes)) : null,
    } : { configured: false },
    note: 'Browser image loads are Class B ops counted by a batched client estimate; '
      + 'cached images may not reach R2. Storage counts images Telnexa uploaded since v11.4.1'
      + (s.cf && !s.cf.error ? '; Cloudflare figures above are the real bucket totals.' : '.'),
  };
}

/** Thresholds crossed but not yet alerted this month. One alert per
 * metric (highest crossed); lower crossed thresholds are marked sent
 * too so a jump 0->96% sends ONE message, not three. */
function pendingAlerts(state, now = new Date()) {
  const s = normalizeState(state);
  const summary = usageSummary(s, now);
  const out = [];
  for (const metric of [summary.storage, summary.classA, summary.classB]) {
    const crossed = s.settings.thresholds.filter((t) => metric.pct >= t
      && !s.alertsSent[`${summary.month}:${metric.key}:${t}`]);
    if (!crossed.length) continue;
    out.push({ metric: metric.key, label: metric.label, threshold: Math.max(...crossed),
      crossed, pct: metric.pct, used: metric.used, limit: metric.limit,
      projectedDate: metric.projectedDate, month: summary.month });
  }
  return out;
}
function markAlertsSent(state, alerts, now = new Date()) {
  for (const a of alerts) {
    for (const t of a.crossed) state.alertsSent[`${a.month}:${a.metric}:${t}`] = now.toISOString();
  }
}
const fmtBytes = (b) => (b >= 1024 ** 3 ? `${(b / 1024 ** 3).toFixed(2)} GB`
  : b >= 1024 ** 2 ? `${(b / 1024 ** 2).toFixed(1)} MB` : `${Math.round(b / 1024)} KB`);
const fmtUsed = (a) => (a.metric === 'storage'
  ? `${fmtBytes(a.used)} of ${fmtBytes(a.limit)}`
  : `${a.used.toLocaleString('en-GB')} of ${a.limit.toLocaleString('en-GB')} this month`);
function alertText(a, guardActive) {
  const title = `R2 free tier: ${a.label} at ${a.pct}%`;
  const body = `Cloudflare R2 ${a.label} has reached ${a.pct}% of the free tier `
    + `(${fmtUsed(a)}; alert threshold ${a.threshold}%).`
    + (a.projectedDate ? ` At the current rate the free limit is reached around ${a.projectedDate}.` : '')
    + (a.metric === 'storage' && guardActive
      ? ' Hard guard is ON: new image uploads now fall back to database storage so the site keeps working and R2 stays inside the free tier.'
      : ' Check Admin → System health → R2 free-tier guard.');
  return { title, body };
}

/* ---- optional Cloudflare GraphQL analytics (real bucket usage) ---- */
const CF_CLASS_A = new Set(['PutObject', 'CopyObject', 'CompleteMultipartUpload',
  'CreateMultipartUpload', 'ListMultipartUploads', 'ListObjects', 'UploadPart',
  'PutBucket', 'PutBucketEncryption', 'PutBucketCors', 'PutBucketLifecycleConfiguration']);
const CF_CLASS_B = new Set(['GetObject', 'HeadObject', 'HeadBucket', 'UsageSummary']);
function parseCfResponse(json) {
  const account = json?.data?.viewer?.accounts?.[0];
  if (!account) {
    const msg = json?.errors?.[0]?.message || 'Cloudflare API returned no account data';
    throw new Error(msg);
  }
  let classA = 0; let classB = 0;
  for (const row of account.r2OperationsAdaptiveGroups || []) {
    const n = Number(row?.sum?.requests) || 0;
    const action = row?.dimensions?.actionType;
    if (CF_CLASS_A.has(action)) classA += n;
    else if (CF_CLASS_B.has(action)) classB += n;
  }
  let storageBytes = null; let objectCount = null;
  for (const row of account.r2StorageAdaptiveGroups || []) {
    const payload = Number(row?.max?.payloadSize);
    if (Number.isFinite(payload)) storageBytes = Math.max(storageBytes || 0, payload);
    const count = Number(row?.max?.objectCount);
    if (Number.isFinite(count)) objectCount = Math.max(objectCount || 0, count);
  }
  return { classA, classB, storageBytes, objectCount };
}
async function fetchCfUsage({ token, accountId, bucket, now = new Date(), fetchImpl }) {
  const doFetch = fetchImpl || globalThis.fetch;
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
  const query = `query R2Usage($accountTag: String!, $bucket: String!, $start: Time!, $end: Time!) {
    viewer { accounts(filter: { accountTag: $accountTag }) {
      r2OperationsAdaptiveGroups(limit: 1000, filter: { datetime_geq: $start, datetime_leq: $end, bucketName: $bucket }) {
        sum { requests } dimensions { actionType } }
      r2StorageAdaptiveGroups(limit: 100, filter: { datetime_geq: $start, datetime_leq: $end, bucketName: $bucket }) {
        max { payloadSize objectCount } dimensions { bucketName } }
    } } }`;
  const res = await doFetch('https://api.cloudflare.com/client/v4/graphql', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, variables: {
      accountTag: accountId, bucket, start, end: now.toISOString(),
    } }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Cloudflare API HTTP ${res.status}: ${json?.errors?.[0]?.message || 'request failed'}`);
  return parseCfResponse(json);
}

/**
 * Tracker bound to the store. deps.notify(alert, summary) delivers
 * in-app + email + push (wired in index.js); deps.bucketName() names
 * the R2 bucket for the Cloudflare check. All methods fail soft:
 * usage tracking must never break an upload or a page.
 */
function createR2UsageTracker({ store, notify, bucketName, env = process.env, nowFn = () => new Date() } = {}) {
  let state = emptyState();
  let loaded = false;
  let dirty = false;
  let lastFlushAt = 0;
  let pendingBrowserViews = 0;
  let flushPromise = null;

  async function load() {
    if (loaded) return state;
    // Uploads counted before the DB state loaded (boot race) are merged
    // in, never overwritten.
    const early = state;
    try {
      const row = store ? await store.v8Get('r2_usage', 'main') : null;
      if (row) state = normalizeState(row.state || row);
    } catch (e) { console.error('[r2-usage] load failed:', e.message); }
    for (const [k, bytes] of Object.entries(early.objects)) {
      if (!(k in state.objects)) state.objects[k] = bytes;
    }
    for (const [mk, m] of Object.entries(early.months)) {
      const cur = monthOf(state, new Date(`${mk}-01T00:00:00Z`));
      for (const f of ['classA', 'classBServer', 'classBBrowser', 'storageAddedBytes']) {
        cur[f] = (cur[f] || 0) + (m[f] || 0);
      }
    }
    loaded = true;
    // Demo-only seed for screenshots/preview (memory mode, explicit env).
    if (env.R2_USAGE_DEMO_SEED === '1' && store?.mode === 'memory'
      && !Object.keys(state.objects).length) {
      const now = nowFn();
      const m = monthOf(state, now);
      const seedBytes = Math.round(LIMITS.storageBytes * 0.74);
      state.objects = { 'setupbox/demo/seed-images': seedBytes };
      m.classA = 820000; m.classBServer = 1200000; m.classBBrowser = 5600000;
      m.storageAddedBytes = Math.round(seedBytes * 0.2);
      state.history = [{ date: dayKey(new Date(now - 10 * 86400000)),
        storageBytes: Math.round(seedBytes * 0.9), classA: 400000, classB: 3000000 }];
      dirty = true;
      await flush(true).catch(() => {});
    }
    return state;
  }
  async function flush(force = false) {
    if (!loaded) await load(); // never overwrite DB state with an empty cache
    if (!store || !dirty) return;
    if (!force && Date.now() - lastFlushAt < 30000) return;
    if (flushPromise) return flushPromise;
    flushPromise = (async () => {
      try {
        const row = await store.v8Get('r2_usage', 'main').catch(() => null);
        const payload = { state: normalizeState(state) };
        if (row) await store.v8Update('r2_usage', 'main', payload);
        else await store.v8Create('r2_usage', { id: 'main', ...payload });
        dirty = false; lastFlushAt = Date.now();
      } catch (e) { console.error('[r2-usage] save failed:', e.message); }
      finally { flushPromise = null; }
    })();
    return flushPromise;
  }
  const touch = () => { dirty = true; flush(false).catch(() => {}); };

  function applyPendingBrowserViews(now) {
    if (!pendingBrowserViews) return;
    monthOf(state, now).classBBrowser += pendingBrowserViews;
    pendingBrowserViews = 0;
    dirty = true;
  }
  /** Synchronous guard for mediaStorage (state is cached in memory). */
  function guardReason() {
    const pct = pctOf(storageBytesOf(state), LIMITS.storageBytes);
    if (state.settings.hardGuard && pct >= state.settings.guardAtPct) {
      return `R2 storage is at ${round1(pct)}% of the 10 GB free tier (guard at ${state.settings.guardAtPct}%)`;
    }
    return null;
  }
  async function evaluateAlerts(now = nowFn()) {
    if (!loaded) await load();
    applyPendingBrowserViews(now);
    prune(state, now);
    const alerts = pendingAlerts(state, now);
    if (!alerts.length) { await flush(false); return []; }
    markAlertsSent(state, alerts, now);
    const summary = usageSummary(state, now);
    if (summary.guardActive && !state.fallbackSince) state.fallbackSince = now.toISOString();
    if (!summary.guardActive) state.fallbackSince = null;
    dirty = true;
    await flush(true); // dedupe persisted BEFORE notifying: never double-send
    for (const a of alerts) {
      try { if (notify) await notify({ ...a, ...alertText(a, summary.guardActive) }, summary); }
      catch (e) { console.error('[r2-usage] notify failed:', e.message); }
    }
    return alerts;
  }
  /** mediaStorage hook: one Class A op per PUT attempt; storage bytes
   * only on success, keyed so identical re-uploads don't double-count. */
  function recordUpload({ key, bytes, ok }) {
    const now = nowFn();
    const m = monthOf(state, now);
    m.classA += 1;
    if (ok && key && Number(bytes) > 0) {
      const prev = Number(state.objects[key]) || 0;
      state.objects[key] = Number(bytes);
      if (Number(bytes) > prev) m.storageAddedBytes += Number(bytes) - prev;
    }
    touch();
    evaluateAlerts(now).catch(() => {});
  }
  function recordServerClassB(n = 1) {
    monthOf(state, nowFn()).classBServer += Math.max(0, Number(n) || 0);
    touch();
  }
  /** Browser estimate beacon: memory only, flushed with the next
   * batched write / daily check — no DB write per image or request. */
  function noteBrowserViews(count) {
    const n = Math.max(0, Math.min(500, Math.round(Number(count) || 0)));
    pendingBrowserViews += n;
    return n;
  }
  async function summary(opts = {}) {
    await load();
    applyPendingBrowserViews(nowFn());
    return usageSummary(state, nowFn(), opts);
  }
  async function updateSettings(input) {
    await load();
    state.settings = normalizeSettings(input, state.settings);
    if (!usageSummary(state, nowFn()).guardActive) state.fallbackSince = null;
    dirty = true;
    await flush(true);
    return state.settings;
  }
  /** Daily check (piggybacks the existing scheduler tick): snapshot,
   * optional Cloudflare fetch, threshold alerts. Runs at most once
   * per UTC day unless forced from Admin. */
  async function dailyCheck({ force = false, fetchImpl } = {}) {
    await load();
    const now = nowFn();
    if (!force && state.lastDailyCheckDate === dayKey(now)) {
      applyPendingBrowserViews(now); await flush(false);
      return { ran: false, alerts: [] };
    }
    state.lastDailyCheckDate = dayKey(now);
    state.lastCheckAt = now.toISOString();
    applyPendingBrowserViews(now);
    const m = monthOf(state, now);
    const snap = { date: dayKey(now), storageBytes: storageBytesOf(state),
      classA: m.classA, classB: m.classBServer + m.classBBrowser };
    state.history = [...state.history.filter((h) => h.date !== snap.date), snap].slice(-62);
    const token = String(env.CF_API_TOKEN || '').trim();
    const accountId = String(env.CF_ACCOUNT_ID || '').trim();
    if (token && accountId) {
      try {
        const cf = await fetchCfUsage({ token, accountId,
          bucket: bucketName ? bucketName() : '', now, fetchImpl });
        state.cf = { at: now.toISOString(), ...cf, error: null };
      } catch (e) {
        // Keep last good figures; record the error (never the token).
        state.cf = { ...(state.cf || {}), at: now.toISOString(),
          error: String(e.message || e).slice(0, 300) };
      }
    }
    dirty = true;
    const alerts = await evaluateAlerts(now);
    await flush(true);
    return { ran: true, alerts };
  }
  return {
    load, flush, summary, updateSettings, dailyCheck, evaluateAlerts,
    recordUpload, recordServerClassB, noteBrowserViews, guardReason,
    _state: () => state,
    _setStateForTest: (s) => { state = normalizeState(s); loaded = true; dirty = true; },
  };
}

module.exports = {
  LIMITS, DEFAULT_SETTINGS, monthKey, dayKey, normalizeSettings, normalizeState,
  emptyState, storageBytesOf, monthOf, prune, usageSummary, pendingAlerts,
  markAlertsSent, alertText, fmtBytes, parseCfResponse, fetchCfUsage,
  createR2UsageTracker,
};
